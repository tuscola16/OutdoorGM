import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { isPlayerRole } from './roles';
import { GAME_SECRETS, hardDeleteGame } from './gameSecrets';
import { randomInt } from 'crypto';

// Code alphabet excludes 0/O/1/I/L to avoid confusion when read aloud.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

// Flip to `true` only AFTER App Check is registered for both platforms in the
// Firebase console and verified working on real builds — otherwise every call
// from a legitimate client is rejected. See SECURITY notes.
const ENFORCE_APP_CHECK = false;

/** Cryptographically-secure random join code. */
function generateCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/** Strip control characters, trim, and cap length so user-supplied names can't
 *  smuggle newlines/control chars into push/SMS bodies or the UI. Implemented by
 *  char-code filtering (no control-char regex literal in source). */
function cleanName(input: unknown): string {
  let out = '';
  for (const ch of String(input ?? '')) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue; // drop C0 controls + DEL
    out += ch;
  }
  return out.trim().slice(0, 32);
}

function requireAuth(context: functions.https.CallableContext): string {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  if (ENFORCE_APP_CHECK && !context.app) {
    throw new functions.https.HttpsError('failed-precondition', 'App Check verification failed.');
  }
  return context.auth.uid;
}

/**
 * Per-UID fixed-window throttle (#26). Guards code-guessing on joinGameByCode: an
 * authenticated caller gets at most JOIN_RATELIMIT_MAX attempts per
 * JOIN_RATELIMIT_WINDOW_MS; beyond that we reject with `resource-exhausted` before
 * doing any code lookup. Defense-in-depth alongside App Check (the 32^6 code space
 * already makes blind guessing impractical; this stops automated enumeration).
 *
 * State lives in `rateLimits/{uid}` — an internal collection with NO client rules,
 * so it's admin-SDK-only (clients can't read or reset their own counter).
 */
const JOIN_RATELIMIT_MAX = 10;
const JOIN_RATELIMIT_WINDOW_MS = 60_000;

async function enforceJoinRateLimit(
  db: admin.firestore.Firestore,
  uid: string
): Promise<void> {
  const ref = db.collection('rateLimits').doc(uid);
  let limited = false;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    const data = snap.data();
    if (!data || now - (data.windowStart ?? 0) > JOIN_RATELIMIT_WINDOW_MS) {
      // Fresh window.
      tx.set(ref, { windowStart: now, count: 1, action: 'joinGameByCode' });
    } else if ((data.count ?? 0) >= JOIN_RATELIMIT_MAX) {
      limited = true; // decide outside the txn so we don't abort/retry on a thrown error
    } else {
      tx.update(ref, { count: (data.count ?? 0) + 1 });
    }
  });
  if (limited) {
    throw new functions.https.HttpsError(
      'resource-exhausted',
      'Too many join attempts. Wait a minute and try again.'
    );
  }
}

/**
 * Generate the join codes for a new game — none of them currently in use by an active game.
 *
 * #109 adds `crewCode`, the third: never-playing crew who hold the run sheet. It is
 * generated for every game whether or not the GM ever hands it out, so adding crew mid-setup
 * needs no migration.
 */
async function generateUniqueCodes(
  db: admin.firestore.Firestore
): Promise<{ playerCode: string; gmCode: string; crewCode: string }> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const playerCode = generateCode();
    const gmCode = generateCode();
    const crewCode = generateCode();
    // All three must differ — a collision would silently give one role another's access,
    // and the player/GM pair already guarded against exactly that.
    if (new Set([playerCode, gmCode, crewCode]).size !== 3) continue;

    const codes = [playerCode, gmCode, crewCode];
    const active = db.collection('games').where('status', '==', 'active');
    const secrets = db.collection(GAME_SECRETS);
    const hits = await Promise.all([
      active.where('playerCode', 'in', codes).limit(1).get(),
      secrets.where('gmCode', 'in', codes).limit(1).get(),
      secrets.where('crewCode', 'in', codes).limit(1).get(),
      // Games not yet through scripts/migrateJoinCodes.js still carry these on the game doc.
      active.where('gmCode', 'in', codes).limit(1).get(),
      active.where('crewCode', 'in', codes).limit(1).get(),
    ]);
    if (hits.every((h) => h.empty)) {
      return { playerCode, gmCode, crewCode };
    }
  }
  throw new functions.https.HttpsError('internal', 'Could not allocate a unique game code. Try again.');
}

/**
 * Create a game and the creator's GM membership atomically. Codes are generated
 * server-side (CSPRNG) and never accepted from the client.
 */
export const createGame = functions.https.onCall(async (data, context) => {
  const uid = requireAuth(context);
  const name = cleanName(data?.name);
  const displayName = cleanName(data?.displayName);
  const fcmToken = typeof data?.fcmToken === 'string' && data.fcmToken ? data.fcmToken : undefined;
  const isTest = data?.isTest === true;
  const practice = data?.practice === true;

  if (!name) {
    throw new functions.https.HttpsError('invalid-argument', 'A game name is required.');
  }
  if (!displayName) {
    throw new functions.https.HttpsError('invalid-argument', 'A display name is required.');
  }

  const db = admin.firestore();
  const { playerCode, gmCode, crewCode } = await generateUniqueCodes(db);

  const gameRef = db.collection('games').doc();
  const memberRef = gameRef.collection('members').doc(uid);
  const now = admin.firestore.FieldValue.serverTimestamp();

  const member: Record<string, unknown> = {
    userId: uid,
    role: 'gm',
    displayName,
    email: context.auth?.token.email ?? '',
    joinedAt: now,
  };
  if (fcmToken) member.fcmToken = fcmToken;

  const game: Record<string, unknown> = {
    name,
    playerCode, // gmCode + crewCode are secret from players — see gameSecrets.ts
    creatorId: uid,
    status: 'active',
    phase: 'setup',
    startedAt: null,
    endedAt: null,
    createdAt: now,
  };
  // #43: a disposable practice game — server-set so a client can't forge the flag.
  if (practice) game.practice = true;

  const batch = db.batch();
  if (isTest) {
    // A guided Test Event: short everything, defensive against premature ending
    // (eliminations in the walkthrough must not auto-declare a winner), and one
    // pre-authored checkpoint whose arrival-order queue demonstrates all event kinds.
    game.isTest = true;
    game.testStepIndex = 0;
    game.config = {
      durationMinutes: 30,
      rationsEnabled: true,
      rationIntervalMinutes: 2,
      starvationMode: 'gm-confirmed',
      enforceUniqueRationCards: false,
      playerCountBroadcast: false,
      winnerDetection: false,
      batterySaver: false,
    };
    // Sentinel location (0,0) → the Test Runner detects when the GM relocates it.
    const cpRef = gameRef.collection('checkpoints').doc();
    batch.set(cpRef, {
      name: 'Test Checkpoint',
      latitude: 0,
      longitude: 0,
      radius: 25,
      order: 0,
      visibility: 'hidden',
    });
    // One fixed-order runbook entry whose per-arrival slots demonstrate every effect kind (#60).
    const entryRef = gameRef.collection('runbook').doc();
    batch.set(entryRef, {
      checkpointId: cpRef.id,
      name: 'Arrival-order demo',
      priority: 0,
      trigger: 'fixed-order',
      effect: { kind: 'gm-notify' },
      queueSlots: [
        { kind: 'hazard', message: 'A beast attacks! (test hazard)' },
        { kind: 'boon', message: 'You found a cache. (test boon)' },
        { kind: 'notify', message: 'Message to the crossing player (test)', audience: 'crossing-player' },
        { kind: 'notify', message: 'Message to ALL players (test)', audience: 'all-players' },
        { kind: 'gm-notify' },
      ],
      createdAt: now,
    });
  }

  batch.set(gameRef, game);
  batch.set(db.collection(GAME_SECRETS).doc(gameRef.id), { gmCode, crewCode });
  batch.set(memberRef, member);
  await batch.commit();

  return { gameId: gameRef.id };
});

/**
 * Clone a game's **setup** into a fresh game (ROADMAP #65). Copies the boundary, rules,
 * config, checkpoints (new ids), and their runbook entries (re-keyed to the new checkpoint
 * ids) — and **nothing runtime/participant**: no members (the caller becomes sole GM), no
 * locations/arrivals/rations/trips/scheduled-events, no winner, no timestamps. The new game
 * starts in `setup` with fresh CSPRNG codes. GM-only (caller must be a GM of the source).
 */
export const cloneGame = functions.https.onCall(async (data, context) => {
  const uid = requireAuth(context);
  const sourceId = String(data?.sourceGameId ?? '').trim();
  const displayName = cleanName(data?.displayName);
  const fcmToken = typeof data?.fcmToken === 'string' && data.fcmToken ? data.fcmToken : undefined;

  if (!sourceId) {
    throw new functions.https.HttpsError('invalid-argument', 'A source game id is required.');
  }
  if (!displayName) {
    throw new functions.https.HttpsError('invalid-argument', 'A display name is required.');
  }

  const db = admin.firestore();
  const srcRef = db.collection('games').doc(sourceId);

  // Verify the source exists and the caller is one of its GMs.
  const [srcSnap, srcMemberSnap] = await Promise.all([
    srcRef.get(),
    srcRef.collection('members').doc(uid).get(),
  ]);
  if (!srcSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'That game no longer exists.');
  }
  if (!srcMemberSnap.exists || srcMemberSnap.data()?.role !== 'gm') {
    throw new functions.https.HttpsError('permission-denied', 'Only a Game Master can clone this game.');
  }

  const src = srcSnap.data() ?? {};
  // New name: explicit override, else "<source> (copy)".
  const name = cleanName(data?.name) || `${cleanName(src.name) || 'Game'} (copy)`;

  // Read the source's setup sub-collections.
  const [cpSnap, runbookSnap, rulesSnap, storylineSnap] = await Promise.all([
    srcRef.collection('checkpoints').get(),
    srcRef.collection('runbook').get(),
    srcRef.collection('rules').get(),
    srcRef.collection('storylines').get(),
  ]);

  const { playerCode, gmCode, crewCode } = await generateUniqueCodes(db);
  const now = admin.firestore.FieldValue.serverTimestamp();
  const newRef = db.collection('games').doc();

  // New game doc: copy setup only; reset all runtime/participant state.
  const game: Record<string, unknown> = {
    name,
    playerCode, // gmCode + crewCode are secret from players — see gameSecrets.ts
    creatorId: uid,
    status: 'active',
    phase: 'setup',
    startedAt: null,
    endedAt: null,
    createdAt: now,
  };
  if (src.boundary !== undefined) game.boundary = src.boundary;
  if (src.rules !== undefined) game.rules = src.rules;
  if (src.config !== undefined) game.config = src.config;

  const member: Record<string, unknown> = {
    userId: uid,
    role: 'gm',
    displayName,
    email: context.auth?.token.email ?? '',
    joinedAt: now,
  };
  if (fcmToken) member.fcmToken = fcmToken;

  const batch = db.batch();
  batch.set(newRef, game);
  batch.set(db.collection(GAME_SECRETS).doc(newRef.id), { gmCode, crewCode });
  batch.set(newRef.collection('members').doc(uid), member);

  // Checkpoints → new ids, dropping reveal-runtime fields. Build old→new id map for the runbook.
  const idMap = new Map<string, string>();
  for (const d of cpSnap.docs) {
    const data = d.data();
    delete data.revealedAt;
    delete data.revealedTo;
    const cpRef = newRef.collection('checkpoints').doc();
    idMap.set(d.id, cpRef.id);
    batch.set(cpRef, data);
  }

  /**
   * #117: storylines → new ids, and an old→new map so the entries below can be re-tagged.
   *
   * Skipping this would not orphan a *document*, it would silently untag the whole runbook:
   * every cloned entry would carry ids belonging to the source game's storylines, match
   * nothing, and land under "Untagged". Cloning is the main way a game gets authored, so this
   * is the common path, not an edge case.
   */
  const slMap = new Map<string, string>();
  for (const d of storylineSnap.docs) {
    const slRef = newRef.collection('storylines').doc();
    slMap.set(d.id, slRef.id);
    batch.set(slRef, d.data());
  }

  // Runbook entries → re-keyed checkpointId, fresh createdAt, dropping the gm-prompted firedAt latch.
  for (const d of runbookSnap.docs) {
    const data = d.data();
    const newCheckpointId = idMap.get(data.checkpointId as string);
    if (!newCheckpointId) continue; // orphaned entry (checkpoint gone) — skip
    data.checkpointId = newCheckpointId;
    delete data.firedAt;
    data.createdAt = now;
    // #96: a clone has no members yet, so any `playerIds` it carried name people who are
    // not in this game. Strip them and mark the copy **inert** rather than leaving an empty
    // list, which the server would read as "anyone" — a targeted trap silently becoming a
    // field-wide one is precisely the failure #96 exists to close.
    if (Array.isArray(data.playerIds) && data.playerIds.length > 0) {
      data.playerIds = [];
      data.targeted = true;
    }
    // #117: re-key the storyline tags through the map built above. A tag whose storyline
    // didn't survive is dropped rather than carried as a dangling id.
    if (Array.isArray(data.storylineIds)) {
      data.storylineIds = (data.storylineIds as string[])
        .map((id) => slMap.get(id))
        .filter((id): id is string => !!id);
    }
    batch.set(newRef.collection('runbook').doc(), data);
  }

  /**
   * #111: the rulebook carries forward verbatim.
   *
   * This is what makes *"update the rules with lessons learned"* — an actual row in the
   * workbook's to-do tab — a diff rather than a retype of 38 numbered rules. Nothing here
   * is runtime state, so unlike checkpoints and entries there is nothing to strip; the
   * numbers in particular are preserved, because players cite them aloud and renumbering
   * would break every conversation that refers to "rule 23".
   */
  for (const d of rulesSnap.docs) {
    batch.set(newRef.collection('rules').doc(d.id), d.data());
  }

  await batch.commit();
  return { gameId: newRef.id };
});

interface JoinMatch {
  role: 'player' | 'gm' | 'crew';
  gameId: string;
  gameData: admin.firestore.DocumentData;
}

/** Which active game a join code opens, and as what. Null when it opens nothing. */
async function resolveJoinCode(
  db: admin.firestore.Firestore,
  code: string
): Promise<JoinMatch | null> {
  const onGameDoc = async (field: string, role: JoinMatch['role']): Promise<JoinMatch | null> => {
    const snap = await db.collection('games')
      .where(field, '==', code).where('status', '==', 'active').limit(1).get();
    return snap.empty ? null : { role, gameId: snap.docs[0].id, gameData: snap.docs[0].data() };
  };
  const inSecrets = async (field: string, role: JoinMatch['role']): Promise<JoinMatch | null> => {
    const snap = await db.collection(GAME_SECRETS).where(field, '==', code).limit(1).get();
    if (snap.empty) return null;
    const game = await db.collection('games').doc(snap.docs[0].id).get();
    const gameData = game.data();
    return gameData?.status === 'active' ? { role, gameId: game.id, gameData } : null;
  };

  return (await onGameDoc('playerCode', 'player'))
    ?? (await inSecrets('gmCode', 'gm'))
    ?? (await inSecrets('crewCode', 'crew'))
    // Games not yet through scripts/migrateJoinCodes.js still carry these on the game doc.
    ?? (await onGameDoc('gmCode', 'gm'))
    ?? (await onGameDoc('crewCode', 'crew'));
}

/**
 * Join a game by code. The code is resolved server-side (clients can no longer
 * read game docs to discover codes), the role is derived from which code matched,
 * and email is taken from the verified auth token — not from client input.
 */
export const joinGameByCode = functions.https.onCall(async (data, context) => {
  const uid = requireAuth(context);
  const code = String(data?.code ?? '').trim().toUpperCase();
  const displayName = cleanName(data?.displayName);
  const fcmToken = typeof data?.fcmToken === 'string' && data.fcmToken ? data.fcmToken : undefined;

  if (code.length !== CODE_LENGTH) {
    throw new functions.https.HttpsError('invalid-argument', 'Enter the 6-character game code.');
  }
  if (!displayName) {
    throw new functions.https.HttpsError('invalid-argument', 'A display name is required.');
  }

  const db = admin.firestore();

  // Throttle before doing any lookup work, so code-guessing is capped per caller (#26).
  await enforceJoinRateLimit(db, uid);

  // Resolve the code to a game + role. #109 adds `crew` as a third code.
  const match = await resolveJoinCode(db, code);
  if (!match) {
    throw new functions.https.HttpsError('not-found', 'No active game found with that code.');
  }
  const { role, gameId, gameData } = match;

  const memberRef = db.collection('games').doc(gameId).collection('members').doc(uid);
  const existing = await memberRef.get();

  // #27 Late-join lock: once a game has left the lobby, a brand-new *player* join is
  // refused — an eliminated player can't slip back under a fresh name, and a stranger
  // can't wander into a live game. Three carve-outs: co-GMs (role 'gm' via the gmCode) may
  // join in any phase, an existing member reconnecting is always allowed, and — #109 —
  // **crew may join at any point too**. The lock exists to stop someone re-entering the
  // *game*; crew are never in it, and a helper turning up late to run a voucher site is
  // the ordinary case rather than the abuse.
  if (role === 'player' && !existing.exists) {
    const phase = gameData.phase ?? (gameData.status === 'ended' ? 'results' : 'play');
    if (phase !== 'lobby') {
      // `setup` means the GM hasn't opened the game to players yet — that's a
      // "come back in a moment", not a "you missed it". Only a game that has left
      // the lobby (play/endgame/results) is genuinely closed to new players.
      const msg =
        phase === 'setup'
          ? "This game isn't open to players yet. Ask your Game Master to open it, then try again."
          : 'This game has already started — joins are closed.';
      throw new functions.https.HttpsError('failed-precondition', msg);
    }
  }

  const member: Record<string, unknown> = {
    userId: uid,
    // Don't silently downgrade an existing GM who re-enters with the player code.
    role: existing.exists ? existing.data()?.role ?? role : role,
    displayName,
    email: context.auth?.token.email ?? '',
  };
  if (fcmToken) member.fcmToken = fcmToken;
  if (!existing.exists) {
    member.joinedAt = admin.firestore.FieldValue.serverTimestamp();
  }

  await memberRef.set(member, { merge: true });

  return { gameId, role: member.role };
});

/**
 * Delete a game. GM-only, and **any** GM of the game may do it — not only the creator
 * (ROADMAP #90). There is no age requirement.
 *
 * Two behaviours, chosen by the phase:
 *
 *  - **A game that never started** (`setup`/`lobby`) is hard-deleted immediately, as
 *    before. There is nothing to recover and nobody has a history in it.
 *  - **A finished game** (`results`) is **soft-deleted**: `deletedAt`/`deletedBy` are
 *    stamped and every document survives untouched. It disappears from everyone's list at
 *    once, a GM can undo it for 20 minutes, and `sweepDeletedGames` hard-deletes it after
 *    that. Leaving the data in place is what makes undo trivial.
 *
 * **A game in play still cannot be deleted at all** — the existing guard is relaxed, not
 * removed. Game docs aren't client-deletable (`allow delete: if false`) and Firestore
 * doesn't cascade subcollections, so the hard delete runs here.
 */
export const deleteGame = functions.https.onCall(async (data, context) => {
  const uid = requireAuth(context);
  const gameId = String(data?.gameId ?? '').trim();
  if (!gameId) {
    throw new functions.https.HttpsError('invalid-argument', 'A game id is required.');
  }

  const db = admin.firestore();
  const gameRef = db.collection('games').doc(gameId);
  const [gameSnap, memberSnap] = await Promise.all([
    gameRef.get(),
    gameRef.collection('members').doc(uid).get(),
  ]);

  if (!gameSnap.exists) {
    // Already gone — treat as success so a double-tap doesn't error.
    return { deleted: true };
  }
  if (!memberSnap.exists || memberSnap.data()?.role !== 'gm') {
    throw new functions.https.HttpsError('permission-denied', 'Only a Game Master can delete this game.');
  }

  const game = gameSnap.data() ?? {};
  // Resolve phase the same way gameService.gamePhase() does.
  const phase = game.phase ?? (game.status === 'ended' ? 'results' : 'play');
  const finished = phase === 'results' || game.status === 'ended';
  const neverStarted = !game.startedAt && (phase === 'setup' || phase === 'lobby');

  if (!finished && !neverStarted) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'A game in progress can\'t be deleted. End it first.'
    );
  }

  if (neverStarted) {
    await hardDeleteGame(db, gameRef);
    return { deleted: true, soft: false };
  }

  // Soft delete. Idempotent: re-deleting an already-deleted game leaves the original
  // stamp, so a double-tap can't quietly extend the recovery window.
  if (game.deletedAt) return { deleted: true, soft: true };
  await gameRef.update({
    deletedAt: admin.firestore.FieldValue.serverTimestamp(),
    deletedBy: uid,
  });
  functions.logger.info(`[audit] game ${gameId} soft-deleted by ${uid} — recoverable for 20 min`);
  return { deleted: true, soft: true };
});

/**
 * Undo a soft delete (ROADMAP #90) within the 20-minute window. Any GM of the game may
 * undo it, not only whoever deleted it — the person who notices the mistake is the one who
 * should be able to fix it.
 *
 * Refused once the window has passed, because at that point the sweep may already have run
 * and a "success" would be a lie. `sweepDeletedGames` is the authority on the deadline; the
 * check here is the same arithmetic, done early so a doomed undo fails loudly.
 */
export const undoDeleteGame = functions.https.onCall(async (data, context) => {
  const uid = requireAuth(context);
  const gameId = String(data?.gameId ?? '').trim();
  if (!gameId) throw new functions.https.HttpsError('invalid-argument', 'A game id is required.');

  const db = admin.firestore();
  const gameRef = db.collection('games').doc(gameId);
  const [gameSnap, memberSnap] = await Promise.all([
    gameRef.get(),
    gameRef.collection('members').doc(uid).get(),
  ]);

  if (!gameSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'That game has already been deleted for good.');
  }
  if (!memberSnap.exists || memberSnap.data()?.role !== 'gm') {
    throw new functions.https.HttpsError('permission-denied', 'Only a Game Master can restore this game.');
  }

  const deletedAt = gameSnap.data()?.deletedAt as admin.firestore.Timestamp | undefined;
  if (!deletedAt) return { restored: true }; // never deleted — nothing to undo
  if (Date.now() - deletedAt.toMillis() > DELETE_UNDO_WINDOW_MS) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'The 20-minute window to restore this game has passed.'
    );
  }

  await gameRef.update({ deletedAt: null, deletedBy: null });
  functions.logger.info(`[audit] game ${gameId} restored by ${uid}`);
  return { restored: true };
});

/**
 * ROADMAP #90: how long a soft-deleted game can be recovered. Mirrors
 * `DELETE_UNDO_WINDOW_MS` in `types/index.ts` — functions/ can't import the shared types.
 */
const DELETE_UNDO_WINDOW_MS = 20 * 60 * 1000;

/**
 * Hard-delete soft-deleted games once their recovery window has passed (ROADMAP #90).
 *
 * Runs every minute so a game vanishes for good close to its 20-minute mark rather than
 * lingering for an hour. Reuses `deleteGame`'s `recursiveDelete`, and **also clears the
 * game's Storage objects** — the ration-photo purge normally runs on the end transition,
 * which a game deleted from `results` may already be past, and the #42 arena overlay is up
 * to 15 MB that nothing else would ever remove.
 *
 * Same scheduled-sweep shape as `rationPings` and `starvationSweep`, so no new
 * infrastructure.
 */
export const sweepDeletedGames = functions.pubsub
  .schedule('every 1 minutes')
  .onRun(async () => {
    const db = admin.firestore();
    const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - DELETE_UNDO_WINDOW_MS);
    const due = await db.collection('games').where('deletedAt', '<=', cutoff).get();
    if (due.empty) return null;

    await Promise.all(
      due.docs.map(async (gameDoc) => {
        try {
          await Promise.allSettled([
            admin.storage().bucket().deleteFiles({ prefix: `games/${gameDoc.id}/`, force: true }),
          ]);
          await hardDeleteGame(db, gameDoc.ref);
          functions.logger.info(`[audit] game ${gameDoc.id} hard-deleted — undo window expired`);
        } catch (e) {
          // One bad game must not stall the others; the next sweep retries it in a minute.
          functions.logger.error(`[sweepDeletedGames] failed for ${gameDoc.id}`, e);
        }
      })
    );
    return null;
  });

/**
 * Reset a **practice** game (ROADMAP #43) so a dress rehearsal can be re-run. Clears all
 * runtime/participant *state* while keeping the setup (boundary, checkpoints, runbook, rules,
 * config) and the roster: deletes locations/arrivals/rations/trip-latches/markers, re-arms the
 * run-sheet (`firedAt → null`), revives every player, and drops the game back to `lobby` with
 * its timers cleared. GM-only, and refused on a non-practice game (so a real game's history can
 * never be wiped this way). Admin SDK → bypasses the client monotonic-phase guard (#22).
 */
export const resetPracticeGame = functions.https.onCall(async (data, context) => {
  const uid = requireAuth(context);
  const gameId = String(data?.gameId ?? '').trim();
  if (!gameId) throw new functions.https.HttpsError('invalid-argument', 'A game id is required.');

  const db = admin.firestore();
  const gameRef = db.collection('games').doc(gameId);
  const [gameSnap, memberSnap] = await Promise.all([
    gameRef.get(),
    gameRef.collection('members').doc(uid).get(),
  ]);
  if (!gameSnap.exists) throw new functions.https.HttpsError('not-found', 'That game no longer exists.');
  if (!memberSnap.exists || memberSnap.data()?.role !== 'gm') {
    throw new functions.https.HttpsError('permission-denied', 'Only a Game Master can reset this game.');
  }
  if (gameSnap.data()?.practice !== true) {
    throw new functions.https.HttpsError('failed-precondition', 'Only a practice game can be reset.');
  }

  // Purge transient runtime data + storage photos.
  await Promise.allSettled([
    admin.storage().bucket().deleteFiles({ prefix: `games/${gameId}/rations/`, force: true }),
    db.recursiveDelete(gameRef.collection('locations')),
    db.recursiveDelete(gameRef.collection('arrivals')),
    db.recursiveDelete(gameRef.collection('rations')),
    db.recursiveDelete(gameRef.collection('checkpointTrips')),
    db.recursiveDelete(gameRef.collection('entryTrips')),
    db.recursiveDelete(gameRef.collection('rationWindowPings')),
    db.recursiveDelete(gameRef.collection('starvationSweeps')),
    db.recursiveDelete(gameRef.collection('markers')),
    // Broadcasts must go too, and not only to clear the feed: death tolls are written at
    // the deterministic id `${userId}_death` inside a transaction that no-ops when the doc
    // already exists (#26). Leaving them behind would silently suppress the death
    // broadcast + push for every player who died in the previous run — exactly the path a
    // rehearsal exists to exercise. (revivePlayer deletes the toll for the same reason.)
    db.recursiveDelete(gameRef.collection('broadcasts')),
  ]);

  // Re-arm run-sheet rows, revive players, and drop the latched checkpoint reveals so a
  // fresh run re-reveals from scratch. Chunked at Firestore's 500-op batch limit.
  const [eventsSnap, membersSnap, cpSnap] = await Promise.all([
    gameRef.collection('scheduledEvents').get(),
    gameRef.collection('members').get(),
    gameRef.collection('checkpoints').get(),
  ]);

  const writes: { ref: FirebaseFirestore.DocumentReference; data: Record<string, unknown> }[] = [];
  for (const d of eventsSnap.docs) writes.push({ ref: d.ref, data: { firedAt: null } });
  for (const d of membersSnap.docs) {
    // #109: crew are never 'out', so reviving them would write meaningless fields.
    if (!isPlayerRole(d.data().role)) continue;
    writes.push({
      ref: d.ref,
      data: {
        out: false,
        outAt: null,
        cause: admin.firestore.FieldValue.delete(),
        sos: false,
        sosAt: null,
        sosAckAt: null,
        outOfBounds: false,
        deathLocation: admin.firestore.FieldValue.delete(),
      },
    });
  }
  for (const d of cpSnap.docs) {
    writes.push({
      ref: d.ref,
      data: {
        revealedAt: admin.firestore.FieldValue.delete(),
        revealedTo: admin.firestore.FieldValue.delete(),
      },
    });
  }
  // Back to the lobby with cleared timers, ready to start again. Last, so a partial run
  // never leaves the game in the lobby with stale per-doc state.
  writes.push({
    ref: gameRef,
    data: { phase: 'lobby', status: 'active', startedAt: null, endedAt: null },
  });

  const BATCH_LIMIT = 500;
  for (let i = 0; i < writes.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const w of writes.slice(i, i + BATCH_LIMIT)) batch.update(w.ref, w.data);
    await batch.commit();
  }

  return { reset: true };
});

/**
 * Sole-GM rescue for account deletion (#29). For each **active** game where the caller is the
 * only GM, hand the game off so it isn't orphaned (players left with no Game Master):
 *  - promote the longest-tenured **active** (non-out) player to GM, or
 *  - if no active player remains, end the game server-side (`status: 'ended'` →
 *    `cleanupRationPhotosOnGameEnd` purges its location/arrival data + ration photos).
 * Games that still have a co-GM are left untouched. Called from the client's `deleteAccount()`
 * flow **before** it removes the caller's memberships, so the membership query still resolves.
 * GM role changes stay server-authoritative (admin SDK) — never client-self-assigned.
 */
export const transferGmOrEndGame = functions.https.onCall(async (_data, context) => {
  const uid = requireAuth(context);
  const db = admin.firestore();

  // All of the caller's memberships (reuses the existing userId collection-group index;
  // role is filtered in-process to avoid a second composite index). The caller still has
  // these memberships because deleteAccount invokes this before scrubbing/deleting them.
  const memberships = await db
    .collectionGroup('members')
    .where('userId', '==', uid)
    .get();

  let transferred = 0;
  let ended = 0;

  await Promise.all(
    memberships.docs.map(async (memberDoc) => {
      if (memberDoc.data().role !== 'gm') return; // only GM memberships can orphan a game
      const gameRef = memberDoc.ref.parent.parent;
      if (!gameRef) return;

      const gameSnap = await gameRef.get();
      if (!gameSnap.exists || gameSnap.data()?.status !== 'active') return; // ended/inert game

      const membersSnap = await gameRef.collection('members').get();
      const others = membersSnap.docs.filter((d) => d.id !== uid);

      // Another GM already watches this game — the caller leaving doesn't orphan it.
      if (others.some((d) => d.data().role === 'gm')) return;

      // Longest-tenured active (non-out) player; missing joinedAt sorts last.
      const activePlayers = others
        // #109: a player, not crew — auto-promoting crew would hand them the whole
        // console, which is exactly what the role exists to avoid.
        .filter((d) => isPlayerRole(d.data().role) && d.data().out !== true)
        .sort((a, b) => {
          const am = a.data().joinedAt?.toMillis?.() ?? Infinity;
          const bm = b.data().joinedAt?.toMillis?.() ?? Infinity;
          return am - bm;
        });

      if (activePlayers.length > 0) {
        await activePlayers[0].ref.update({ role: 'gm' });
        functions.logger.info(`[transferGm] game ${gameRef.id}: promoted ${activePlayers[0].id} to GM (sole GM ${uid} leaving)`);
        transferred++;
      } else {
        await gameRef.update({
          status: 'ended',
          phase: 'results',
          endedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        functions.logger.info(`[transferGm] game ${gameRef.id}: ended (sole GM ${uid} leaving, no active players)`);
        ended++;
      }
    })
  );

  return { transferred, ended };
});
