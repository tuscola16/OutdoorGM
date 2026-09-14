import {
  doc,
  collection,
  collectionGroup,
  query,
  where,
  getDoc,
  getDocs,
  onSnapshot,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  serverTimestamp,
  deleteField,
  arrayUnion,
  Timestamp,
  type UpdateData,
  type DocumentData,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { ref as storageRef, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, functions, storage, Collections } from './firebase';
import {
  BASE_GAME_CONFIG,
  GM_BROADCAST_TARGET,
  type Game,
  type GameConfig,
  type Broadcast,
  type Checkpoint,
  type RunbookEntry,
  type GamePhase,
  type GameStatus,
  type MapBoundary,
  type EliminationCause,
  type FsTimestamp,
  type ScheduledEvent,
  type ScheduledActionType,
  type GameItem,
  type GameRule,
  type Storyline,
  type StorylineColor,
} from '@shared/types';

/** Ration eat-window math (Rules 6–9). Ported from the mobile gameService: given
 * a started game and "now", which 0-based interval we're in, how many total, the
 * interval deadline, and when/whether the eat-window is open (#21 — the last
 * `rationWindowMinutes` of each interval). */
export function rationInterval(
  game: Game | null | undefined,
  now: number = Date.now()
): {
  index: number;
  total: number;
  windowStartsAt: number;
  windowEndsAt: number;
  isPlaying: boolean;
  isOpen: boolean;
} | null {
  const cfg = gameConfig(game);
  const startedMs = game?.startedAt?.toMillis?.();
  if (!startedMs) return null;
  const windowMs = cfg.rationIntervalMinutes * 60_000;
  const total = Math.ceil(cfg.durationMinutes / cfg.rationIntervalMinutes);
  const elapsed = now - startedMs;
  const index = Math.floor(elapsed / windowMs);
  const windowEndsAt = startedMs + (index + 1) * windowMs;
  const openMs = Math.min(Math.max(cfg.rationWindowMinutes, 0), cfg.rationIntervalMinutes) * 60_000;
  const windowStartsAt = windowEndsAt - openMs;
  const isPlaying = index >= 0 && index < total;
  const isOpen = isPlaying && now >= windowStartsAt && now < windowEndsAt;
  return { index, total, windowStartsAt, windowEndsAt, isPlaying, isOpen };
}

/**
 * GM approves or rejects a card redemption (#106). Server-side, because approval is what
 * spends the card and cancels the player's #104 deadline — neither of which a client should
 * be able to do directly.
 */
export async function reviewRedemption(
  gameId: string,
  redemptionId: string,
  status: 'valid' | 'rejected',
  rejectReason?: string
): Promise<{ cancelledObligation: boolean }> {
  const callable = httpsCallable(functions, 'reviewRedemption');
  const res = await callable({ gameId, redemptionId, status, rejectReason: rejectReason ?? null });
  return {
    cancelledObligation: !!(res.data as { cancelledObligation?: boolean })?.cancelledObligation,
  };
}

/** GM marks a submitted ration valid or rejected (web mirror of the mobile
 * reviewRation). Players have no access; only GMs review. */
export async function reviewRation(
  gameId: string,
  rationId: string,
  status: 'valid' | 'rejected'
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.RATIONS, rationId), {
    status,
    reviewedAt: serverTimestamp(),
  });
}

/**
 * Every phase this build knows how to render — see the mobile `gameService.gamePhase`.
 */
const KNOWN_PHASES = new Set<string>([
  'setup', 'lobby', 'play', 'endgame', 'cleanup', 'results',
]);

/**
 * Resolve a game's phase, defaulting legacy games (created before the `phase` field
 * existed) to `play` while active and `results` once ended. Ported from the mobile app's
 * gameService.ts, including its #84 forward-compat clamp: a phase this build has never
 * heard of degrades to the game's `status` rather than matching no `phase === …` branch on
 * any screen and rendering nothing.
 */
export function gamePhase(game: { phase?: GamePhase; status?: GameStatus } | null | undefined): GamePhase {
  if (!game) return 'setup';
  if (game.phase && KNOWN_PHASES.has(game.phase)) return game.phase;
  return game.status === 'ended' ? 'results' : 'play';
}

/** Resolve a game's full config by layering its overrides over the base rules. */
export function gameConfig(game: { config?: Partial<GameConfig> } | null | undefined): GameConfig {
  return { ...BASE_GAME_CONFIG, ...(game?.config ?? {}) };
}

/**
 * Create a game via the createGame Cloud Function. Join codes are generated
 * server-side (CSPRNG) and the creator's GM membership is created atomically.
 */
export async function createGame(
  name: string,
  displayName: string,
  practice = false
): Promise<{ id: string }> {
  const callable = httpsCallable(functions, 'createGame');
  const res = await callable({ name, displayName, fcmToken: null, practice });
  return { id: (res.data as { gameId: string }).gameId };
}

/** Reset a practice game (#43) so it can be re-run: clears runtime data, re-arms the run-sheet,
 * revives players, and drops the game back to the lobby. GM-only; server-side. */
export async function resetPracticeGame(gameId: string): Promise<void> {
  const callable = httpsCallable(functions, 'resetPracticeGame');
  await callable({ gameId });
}

/**
 * Clone a game's setup into a fresh game (#65) via the cloneGame Cloud Function. Copies the
 * boundary, rules, config, checkpoints, and their runbook entries; resets everything
 * runtime/participant. The caller becomes sole GM and the new game starts in `setup`.
 */
export async function cloneGame(
  sourceGameId: string,
  displayName: string,
  name?: string
): Promise<{ id: string }> {
  const callable = httpsCallable(functions, 'cloneGame');
  const res = await callable({ sourceGameId, displayName, name: name ?? null, fcmToken: null });
  return { id: (res.data as { gameId: string }).gameId };
}

/**
 * Join a game by code via the joinGameByCode Cloud Function. The code is resolved
 * server-side and the role is derived from which code matched. A GM joins a web
 * dashboard with the GM code.
 */
export async function joinGameByCode(
  code: string,
  displayName: string
): Promise<{ gameId: string; role: 'player' | 'gm' }> {
  const callable = httpsCallable(functions, 'joinGameByCode');
  const res = await callable({ code, displayName, fcmToken: null });
  return res.data as { gameId: string; role: 'player' | 'gm' };
}

// --- Phase transitions ---

/** Read a game's resolved phase (for the #22 monotonic-transition guards). */
async function readPhase(gameId: string): Promise<GamePhase> {
  const snap = await getDoc(doc(db, Collections.GAMES, gameId));
  return gamePhase(snap.data() as { phase?: GamePhase; status?: GameStatus } | undefined);
}

/**
 * Open a game to players (phase: setup → lobby). #22: guarded + monotonic — a no-op if
 * already in the lobby, and refused from any later phase (a stale tap can't rewind play).
 */
export async function openLobby(gameId: string): Promise<void> {
  const phase = await readPhase(gameId);
  if (phase === 'lobby') return;
  if (phase !== 'setup') throw new Error('This game has already started.');
  await updateDoc(doc(db, Collections.GAMES, gameId), { phase: 'lobby' });
}

/**
 * Send a game back to setup (phase: lobby → setup) — the one sanctioned backward move.
 * #22: only from the lobby; refused once play has begun.
 */
export async function reopenSetup(gameId: string): Promise<void> {
  const phase = await readPhase(gameId);
  if (phase === 'setup') return;
  if (phase !== 'lobby') throw new Error('Only a game waiting in the lobby can return to setup.');
  await updateDoc(doc(db, Collections.GAMES, gameId), { phase: 'setup' });
}

/**
 * Start play and stamp the start time (phase: lobby → play). #22: a no-op if already in
 * play (so a double-tap can't re-stamp `startedAt`), and refused from setup/results.
 */
export async function startGame(gameId: string): Promise<void> {
  const phase = await readPhase(gameId);
  if (phase === 'play') return;
  if (phase !== 'lobby') throw new Error('The game can only be started from the lobby.');
  await updateDoc(doc(db, Collections.GAMES, gameId), {
    phase: 'play',
    startedAt: serverTimestamp(),
  });
}

/** Stop play and move to results (phase: play → results). Keeps `status: 'ended'`
 * so existing "is this game over?" checks (and the joinGameByCode active filter)
 * keep working. #22: a no-op if already in results, and refused before play. */
/**
 * Declare the victor and open recovery (phase: play/endgame → cleanup). ROADMAP #84 —
 * mirrors the mobile `gameService.startCleanup`; see it for the full reasoning.
 *
 * `status` stays `'active'`, so tracking, the boundary alert and SOS keep running while
 * people are still in the woods collecting props. No push goes out — anyone who has
 * already gone home is not being summoned back.
 */
export async function startCleanup(gameId: string): Promise<void> {
  const phase = await readPhase(gameId);
  if (phase === 'cleanup') return;
  if (phase !== 'play' && phase !== 'endgame') {
    throw new Error('Recovery can only be opened from a game in play.');
  }
  await updateDoc(doc(db, Collections.GAMES, gameId), {
    phase: 'cleanup',
    cleanupStartedAt: serverTimestamp(),
  });
}

/**
 * Step back from cleanup to play (#84) — for a victory called wrong. Clears the winner
 * stamp so a corrected finish doesn't inherit the wrong crown.
 */
export async function reopenPlay(gameId: string): Promise<void> {
  const phase = await readPhase(gameId);
  if (phase === 'play') return;
  if (phase !== 'cleanup') throw new Error('Only a game in recovery can return to play.');
  // The winner stamp is cleared server-side by `onGameReopen` — `winnerId`/`winnerName`
  // stay server-owned rather than joining the GM's writable key set for this one path.
  await updateDoc(doc(db, Collections.GAMES, gameId), {
    phase: 'play',
    cleanupStartedAt: null,
  });
}

/**
 * Close the game for good (phase: play/endgame/cleanup → results). This transition is what
 * triggers the location/arrival purge (#30) and the unaccounted-player check (#6/#28).
 * Still reachable straight from `play`, so a GM who doesn't want a recovery phase never has
 * to pass through one.
 */
export async function closeGame(gameId: string): Promise<void> {
  const phase = await readPhase(gameId);
  if (phase === 'results') return;
  // #41/#84: closeable from play, the end-game showdown, or recovery.
  if (phase !== 'play' && phase !== 'endgame' && phase !== 'cleanup') {
    throw new Error('Only a game in play can be ended.');
  }
  await updateDoc(doc(db, Collections.GAMES, gameId), {
    status: 'ended',
    phase: 'results',
    endedAt: serverTimestamp(),
  });
}

/** Back-compat alias for `closeGame` — the name every existing caller uses. */
export const endGame = closeGame;

/**
 * Mark a drop recovered during cleanup (#84), or un-mark it. Anyone in the game may do
 * this — the person standing at the site is the one who knows.
 */
export async function setDropCleared(
  gameId: string,
  checkpointId: string,
  by: { userId: string; displayName: string } | null
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MARKERS, checkpointId), {
    clearedBy: by ? by.userId : null,
    clearedByName: by ? by.displayName : null,
    clearedAt: by ? serverTimestamp() : null,
  });
}

/** Deterministic marker id for the #41 end-game convergence point. */
export const ENDGAME_RALLY_ID = 'endgame-rally';

/**
 * Start the end-game "final showdown" (#41): phase `play → endgame`. Auto-disables the
 * ration loop (gated on the resolved phase), drops a GM-placed convergence marker visible to
 * all players (rides the #48 `markers` reveal plumbing), and broadcasts the rally call. Live
 * systems (tracking, boundary, SOS, geofence) keep running. #22: a no-op if already in
 * endgame, refused unless currently in play. Mirrors the mobile gameService.startEndgame.
 */
export async function startEndgame(
  gameId: string,
  rally: { latitude: number; longitude: number }
): Promise<void> {
  const phase = await readPhase(gameId);
  if (phase === 'endgame') return;
  if (phase !== 'play') throw new Error('The end-game can only begin from play.');
  await updateDoc(doc(db, Collections.GAMES, gameId), { phase: 'endgame' });
  await setDoc(doc(db, Collections.GAMES, gameId, Collections.MARKERS, ENDGAME_RALLY_ID), {
    checkpointId: ENDGAME_RALLY_ID,
    name: 'Final Rally',
    latitude: rally.latitude,
    longitude: rally.longitude,
    audiencePlayerIds: null,
    revealedAt: serverTimestamp(),
  });
  await sendBroadcast(gameId, '⚔️ Final showdown — converge on the rally point!');
}

/** Parse a 'YYYY-MM-DD' event-date string into a Firestore Timestamp at that day's local
 * midnight, or null when blank/invalid — for the GM event-date field (#36). */
export function parseEventDate(ymd: string): FsTimestamp | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(ymd.trim());
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(date.getTime())) return null;
  return Timestamp.fromDate(date) as unknown as FsTimestamp;
}

/** Format a stored event-date timestamp back to 'YYYY-MM-DD' for the editor ('' if unset). */
export function formatEventDate(ts: FsTimestamp | null | undefined): string {
  if (!ts?.toDate) return '';
  const d = ts.toDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Update the play-area boundary, rules text, event date, and/or per-GM config during setup.
 *
 * `config` is a **partial merge** — see the mirror of this function in the mobile app
 * (`services/gameService.ts`) for why it must be written as dot-notation field paths.
 * Short version: `updateDoc` replaces a nested map wholesale, so `{ config: {...} }` was
 * deleting every knob the Game-settings form doesn't expose. Fixed 2026-09-06; keep the two
 * copies in step.
 */
export async function updateGameConfig(
  gameId: string,
  updates: {
    boundary?: MapBoundary;
    rules?: string;
    config?: Partial<GameConfig>;
    /** GM-set event date (#36); pass null to clear it. */
    gameDate?: FsTimestamp | null;
  }
): Promise<void> {
  const { config, ...topLevel } = updates;
  // `UpdateData<DocumentData>` is how the web SDK types a dot-notation patch; the mobile
  // SDK is looser and takes a plain object, which is the only difference between the two
  // copies of this function.
  const patch: UpdateData<DocumentData> = { ...topLevel };
  for (const [key, value] of Object.entries(config ?? {})) {
    if (value !== undefined) patch[`config.${key}`] = value;
  }
  await updateDoc(doc(db, Collections.GAMES, gameId), patch);
}

/**
 * Set (or clear) post-game media links (#45) on the game doc. Pass `null` to clear. The
 * `onGameMediaWrite` Cloud Function pushes every member except `updatedBy`. GM-only via
 * firestore.rules. Host-validate the URLs before calling. Mirrors mobile setGameMedia.
 */
export async function setGameMedia(
  gameId: string,
  media: { youtubeUrl?: string; photosAlbumUrl?: string } | null,
  updatedBy: string
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId), {
    media: media
      ? {
          ...(media.youtubeUrl ? { youtubeUrl: media.youtubeUrl } : {}),
          ...(media.photosAlbumUrl ? { photosAlbumUrl: media.photosAlbumUrl } : {}),
          updatedBy,
          updatedAt: serverTimestamp(),
        }
      : deleteField(),
  });
}

// --- Arena map overlay (#42) ---

/**
 * Upload a GM's arena image to Storage and return its download URL.
 *
 * Path is `games/{gameId}/overlay/{uid}/arena` — namespaced by uploader so storage.rules can
 * stop anyone from overwriting a published overlay, and extension-free so "Replace image"
 * always overwrites the same object instead of orphaning the old one when the file type
 * changes. The stored contentType is what browsers/Mapbox read, not the name.
 */
export async function uploadArenaOverlay(gameId: string, uid: string, file: File): Promise<string> {
  const ref = storageRef(storage, `${Collections.GAMES}/${gameId}/overlay/${uid}/arena`);
  await uploadBytes(ref, file, { contentType: file.type || 'image/jpeg' });
  return getDownloadURL(ref);
}

/**
 * Persist (or clear) the custom arena overlay (#42) on the game doc. Pass `null` to remove
 * it. GM-only via firestore.rules (the game-doc `mapOverlay` whitelist key). `corners` are
 * ordered TL, TR, BR, BL.
 */
export async function setMapOverlay(
  gameId: string,
  overlay: { url: string; corners: { latitude: number; longitude: number }[]; opacity?: number } | null,
  updatedBy: string
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId), {
    mapOverlay: overlay
      ? { ...overlay, updatedBy, updatedAt: serverTimestamp() }
      : deleteField(),
  });
}

/** Eliminate a player (sets out/outAt + cause). The death broadcast + winner
 * detection run server-side in onMemberWrite, so they fire regardless of who
 * eliminated whom. Mirrors the mobile app's gameService.eliminatePlayer. */
export async function eliminatePlayer(
  gameId: string,
  userId: string,
  cause: EliminationCause = 'gm-other'
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), {
    out: true,
    outAt: serverTimestamp(),
    cause,
  });
}

/** Back-compat alias. */
export async function markPlayerOut(gameId: string, userId: string): Promise<void> {
  await eliminatePlayer(gameId, userId, 'self');
}

/**
 * Reverse an accidental elimination (#21). Clears out/outAt/cause, posts a correcting
 * broadcast, and — if that death had ended the game via winner detection — reopens
 * `results → play`. GM-only. Mirrors the mobile gameService.revivePlayer.
 *
 * Clearing `out` (true→false) does NOT re-trigger handleDeath (it gates on `out` rising),
 * so reviving never re-fires a death toll. We also drop the deterministic death-toll doc
 * (`${userId}_death`, #26) so a later re-elimination can toll afresh.
 */
export async function revivePlayer(gameId: string, userId: string): Promise<void> {
  const gameRef = doc(db, Collections.GAMES, gameId);
  const memberRef = doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId);
  const [memberSnap, gameSnap] = await Promise.all([getDoc(memberRef), getDoc(gameRef)]);
  const name = (memberSnap.data()?.displayName as string | undefined) ?? 'A tribute';
  const game = gameSnap.data() as Game | undefined;

  await updateDoc(memberRef, { out: false, outAt: null, cause: deleteField() });

  await deleteDoc(doc(db, Collections.GAMES, gameId, Collections.BROADCASTS, `${userId}_death`)).catch(() => {});

  await addDoc(collection(db, Collections.GAMES, gameId, Collections.BROADCASTS), {
    kind: 'gm-message',
    message: `${name} is back in the game.`,
    targetPlayerId: null,
    createdAt: serverTimestamp(),
  });

  // #84: a death can now decide a game in two ways — winner detection advances to
  // `cleanup` with the game still active, a manual close lands in `results` with
  // `status: 'ended'`. Both have to be undoable. The winner stamp is cleared server-side by
  // `onGameReopen` — winnerId/winnerName stay server-owned rather than joining the GM's
  // writable key set for this one path.
  const phase = gamePhase(game);
  if (phase === 'results' && game?.status === 'ended') {
    await updateDoc(gameRef, {
      phase: 'play', status: 'active', endedAt: null, cleanupStartedAt: null,
    });
  } else if (phase === 'cleanup') {
    await updateDoc(gameRef, { phase: 'play', cleanupStartedAt: null });
  }
}

/** GM acknowledges a safety alert (#5): stamps `sosAckAt` so it stops being the live,
 * escalating state but the SOS stays open until cleared. GM-write-only (firestore.rules). */
export async function ackSos(gameId: string, userId: string): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), {
    sosAckAt: serverTimestamp(),
  });
}

/** GM stands down a resolved safety alert (Rules 22, 27, 28); clears the flag and the
 * acknowledgement so the next SOS starts clean (#5). */
export async function clearSos(gameId: string, userId: string): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), {
    sos: false,
    sosAckAt: null,
  });
}

/** GM sends a one-way message to players. Omit `targetPlayerId` to broadcast to
 * everyone, or set it to target a single player (Rule 32). Players have no write
 * access to this collection (Rule 23: no player↔player comms). */
export async function sendBroadcast(
  gameId: string,
  message: string,
  targetPlayerId?: string
): Promise<void> {
  await addDoc(collection(db, Collections.GAMES, gameId, Collections.BROADCASTS), {
    kind: 'gm-message',
    message,
    targetPlayerId: targetPlayerId ?? null,
    createdAt: serverTimestamp(),
  });
}

/**
 * Send a GM↔GM (co-GM) message (#40): a broadcast readable only by GMs, via the
 * `GM_BROADCAST_TARGET` sentinel + `audience: 'gm-only'` (enforced in firestore.rules).
 * GM↔GM only — there is no player↔player channel (Rule 23).
 */
export async function sendGmMessage(
  gameId: string,
  message: string,
  senderName: string
): Promise<void> {
  await addDoc(collection(db, Collections.GAMES, gameId, Collections.BROADCASTS), {
    kind: 'gm-message',
    message,
    targetPlayerId: GM_BROADCAST_TARGET,
    audience: 'gm-only',
    senderName,
    createdAt: serverTimestamp(),
  });
}

/** Subscribe to a game's co-GM messages (#40), newest first. GM-only (firestore.rules). */
export function subscribeGmMessages(
  gameId: string,
  onChange: (messages: Broadcast[]) => void
): () => void {
  const q = query(
    collection(db, Collections.GAMES, gameId, Collections.BROADCASTS),
    where('audience', '==', 'gm-only')
  );
  return onSnapshot(
    q,
    (snap) => {
      const msgs = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as Broadcast)
        .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
      onChange(msgs);
    },
    (err) => console.error('[GmMessages] subscription error', err)
  );
}

export interface MyGameEntry {
  game: Game;
  role: 'player' | 'gm';
  /** Whether this user has archived the game from their own list. */
  archived: boolean;
}

export async function getMyGames(userId: string): Promise<MyGameEntry[]> {
  // Query all member subcollections where the userId field matches (mirrors the
  // mobile collection-group query; relies on the collection-group index on userId).
  const snap = await getDocs(
    query(collectionGroup(db, Collections.MEMBERS), where('userId', '==', userId))
  );

  // Parallel, and individually fault-tolerant (mirrors mobile): one unreadable game
  // (a doc deleted out from under a surviving membership, a transient permission-denied)
  // must never blank the whole list — that would hide every finished game the user was a
  // player or co-GM in along with the broken one.
  const entries = await Promise.all(
    snap.docs.map(async (memberDoc) => {
      // Parent path: games/{gameId}/members/{userId}
      const gameId = memberDoc.ref.parent.parent?.id;
      if (!gameId) return null;
      try {
        const gameSnap = await getDoc(doc(db, Collections.GAMES, gameId));
        if (!gameSnap.exists()) return null;
        // #90: a soft-deleted game is gone from every list, the deleting GM's included.
        // The documents survive for 20 minutes so an undo is trivial, but nothing should
        // still be listing a game somebody deleted.
        if (gameSnap.data()?.deletedAt) return null;
        return {
          game: { id: gameSnap.id, ...gameSnap.data() } as Game,
          role: memberDoc.data().role as 'player' | 'gm',
          archived: memberDoc.data().archived === true,
        };
      } catch (err) {
        console.warn(`[getMyGames] skipping unreadable game ${gameId}`, err);
        return null;
      }
    })
  );
  return entries.filter((e): e is MyGameEntry => e !== null);
}

/**
 * Delete a game (GM-only — any GM of the game, #90). Runs server-side so the game doc and
 * all its subcollections go together.
 *
 * A game that never started is removed for good. A **finished** game is soft-deleted: gone
 * from everyone's list immediately, undoable by any GM for 20 minutes, hard-deleted by a
 * sweep after that. A game in play still can't be deleted at all.
 */
export async function deleteGame(gameId: string): Promise<void> {
  const callable = httpsCallable(functions, 'deleteGame');
  await callable({ gameId });
}

/** Put a soft-deleted game back (#90), inside the 20-minute window. Any GM may. */
export async function undoDeleteGame(gameId: string): Promise<void> {
  const callable = httpsCallable(functions, 'undoDeleteGame');
  await callable({ gameId });
}

/** Archive/unarchive a finished game from this user's own "My Games" list. Sets
 * `archived` on the caller's member doc (the rules allow self-updates that don't
 * change role/userId), so it only affects this user's view. */
export async function setGameArchived(
  gameId: string,
  userId: string,
  archived: boolean
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), { archived });
}

// --- Checkpoints ---

export async function addCheckpoint(
  gameId: string,
  checkpoint: Omit<Checkpoint, 'id'>
): Promise<Checkpoint> {
  const ref = await addDoc(
    collection(db, Collections.GAMES, gameId, Collections.CHECKPOINTS),
    checkpoint
  );
  return { id: ref.id, ...checkpoint };
}

/** Firestore caps a batch at 500 writes; chunk well under it. */
const IMPORT_CHUNK = 400;

/**
 * Bulk-create checkpoints from a GPX import. Points keep their file order via `order`,
 * continuing from `startOrder` so an import appends to any checkpoints already placed.
 * Returns the number written.
 */
export async function importCheckpoints(
  gameId: string,
  points: { name: string; latitude: number; longitude: number }[],
  opts: { radius: number; icon: string; startOrder: number }
): Promise<number> {
  const col = collection(db, Collections.GAMES, gameId, Collections.CHECKPOINTS);
  for (let i = 0; i < points.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    points.slice(i, i + IMPORT_CHUNK).forEach((p, j) => {
      batch.set(doc(col), {
        name: p.name,
        latitude: p.latitude,
        longitude: p.longitude,
        radius: opts.radius,
        icon: opts.icon,
        order: opts.startOrder + i + j,
      });
    });
    await batch.commit();
  }
  return points.length;
}

/**
 * Write imported checkpoints (#103).
 *
 * **Merged by name, never by doc id**, because that is the only handle the sheet carries —
 * see `checkpointCsv.ts` for why names are the contract. A row that matches a placed
 * checkpoint updates it in place, which is what keeps its runbook entries attached: they
 * reference `checkpointId`, so re-creating the doc instead would orphan every trap on that
 * site.
 *
 * `updateDoc`, not `setDoc`: unlike the runbook, a checkpoint carries state the CSV does
 * not express — the `reveal` rule, `revealedAt`/`revealedTo` once it has fired, and the #43
 * practice `test` flag. A full replace would silently roll back a reveal that has already
 * reached twelve players' phones.
 *
 * Already-revealed markers are re-synced afterwards so a renamed or moved site doesn't
 * leave players staring at the old pin (#48). That runs outside the batch and per doc,
 * which is fine: it is a handful of writes at a desk before a game, and each one is a
 * no-op for a checkpoint that was never revealed.
 */
export async function importCheckpointRows(
  gameId: string,
  prepared: { id: string | null; checkpoint: Omit<Checkpoint, 'id'> }[]
): Promise<{ created: number; updated: number }> {
  const col = collection(db, Collections.GAMES, gameId, Collections.CHECKPOINTS);
  let created = 0;
  let updated = 0;
  const resync: { id: string; updates: Partial<Omit<Checkpoint, 'id'>> }[] = [];

  for (let i = 0; i < prepared.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    for (const p of prepared.slice(i, i + IMPORT_CHUNK)) {
      if (p.id) {
        batch.update(doc(col, p.id), p.checkpoint as UpdateData<Checkpoint>);
        resync.push({ id: p.id, updates: p.checkpoint });
        updated++;
      } else {
        batch.set(doc(col), p.checkpoint);
        created++;
      }
    }
    await batch.commit();
  }

  for (const r of resync) await syncRevealedMarker(gameId, r.id, r.updates);
  return { created, updated };
}

export async function updateCheckpoint(
  gameId: string,
  checkpointId: string,
  updates: Partial<Omit<Checkpoint, 'id'>>
): Promise<void> {
  await updateDoc(
    doc(db, Collections.GAMES, gameId, Collections.CHECKPOINTS, checkpointId),
    updates
  );
  await syncRevealedMarker(gameId, checkpointId, updates);
}

/**
 * Keep an already-revealed marker's label/icon/location in step with its checkpoint, so a
 * GM who renames a site or swaps its icon mid-game doesn't leave players staring at the old
 * pin. Deliberately `updateDoc` (not `setDoc`): it fails on a missing doc, which is exactly
 * the guard we want — an unrevealed checkpoint must never be projected into `markers` here.
 * Mirrors the mobile gameService.
 */
async function syncRevealedMarker(
  gameId: string,
  checkpointId: string,
  updates: Partial<Omit<Checkpoint, 'id'>>
): Promise<void> {
  const patch: Record<string, string | number | null> = {};
  if (updates.name !== undefined) patch.name = updates.name;
  if (updates.icon !== undefined) patch.icon = updates.icon ?? null;
  if (updates.latitude !== undefined) patch.latitude = updates.latitude;
  if (updates.longitude !== undefined) patch.longitude = updates.longitude;
  if (Object.keys(patch).length === 0) return;
  await updateDoc(
    doc(db, Collections.GAMES, gameId, Collections.MARKERS, checkpointId),
    patch
  ).catch(() => {}); // not revealed (or already gone) — nothing to keep in sync
}

export async function deleteCheckpoint(gameId: string, checkpointId: string): Promise<void> {
  await deleteDoc(doc(db, Collections.GAMES, gameId, Collections.CHECKPOINTS, checkpointId));
  // Drop any paired timed reveal row (#60) so a deleted checkpoint can't be revealed.
  await deleteDoc(
    doc(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS, `reveal_${checkpointId}`)
  ).catch(() => {});
  // Cascade-delete the checkpoint's runbook entries so none are left dangling (#60).
  const entries = await getDocs(
    query(runbookCol(gameId), where('checkpointId', '==', checkpointId))
  );
  if (!entries.empty) {
    const batch = writeBatch(db);
    entries.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

// --- Storylines (#117) ---

const storylineCol = (gameId: string) =>
  collection(db, Collections.GAMES, gameId, Collections.STORYLINES);

/**
 * Create a storyline. `order` appends; `color` cycles the fixed four so consecutive
 * storylines are visually distinct without the GM having to choose.
 */
export async function addStoryline(
  gameId: string,
  name: string,
  order: number,
  color: StorylineColor
): Promise<string> {
  const ref = await addDoc(storylineCol(gameId), {
    name: name.trim() || 'Untitled storyline',
    color,
    order,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function updateStoryline(
  gameId: string,
  storylineId: string,
  updates: Partial<Pick<Storyline, 'name' | 'color' | 'order'>>
): Promise<void> {
  await updateDoc(
    doc(db, Collections.GAMES, gameId, Collections.STORYLINES, storylineId),
    updates as UpdateData<DocumentData>
  );
}

/**
 * Delete a storyline **and strip its id from every entry that carried it**, in one batch.
 *
 * A bare `deleteDoc` would leave dangling ids on the entries: they would vanish from every
 * group and reappear under "Untagged" with a reference nothing will ever clean up. Membership
 * lives on the entry, so the entry is where the cleanup has to happen.
 *
 * `entries` comes from the caller's already-subscribed context rather than a re-query — the
 * screen has them in hand, and re-reading would only widen the window for a stale write.
 */
export async function deleteStoryline(
  gameId: string,
  storylineId: string,
  entries: readonly RunbookEntry[]
): Promise<void> {
  const affected = entries.filter((e) => (e.storylineIds ?? []).includes(storylineId));
  const col = storylineCol(gameId);
  for (let i = 0; i < affected.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    affected.slice(i, i + IMPORT_CHUNK).forEach((e) => {
      batch.update(doc(db, Collections.GAMES, gameId, Collections.RUNBOOK, e.id), {
        storylineIds: (e.storylineIds ?? []).filter((id) => id !== storylineId),
      });
    });
    await batch.commit();
  }
  await deleteDoc(doc(col, storylineId));
}

/** Persist a new display order — one `order` write per storyline, in the given sequence. */
export async function reorderStorylines(gameId: string, ids: readonly string[]): Promise<void> {
  const batch = writeBatch(db);
  ids.forEach((id, i) => {
    batch.update(doc(db, Collections.GAMES, gameId, Collections.STORYLINES, id), { order: i });
  });
  await batch.commit();
}

/**
 * Re-tag one entry. This is the only write that changes storyline membership, which is why
 * membership lives on the entry: retagging never has to touch the storyline doc.
 */
export async function setEntryStorylines(
  gameId: string,
  entryId: string,
  storylineIds: string[]
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.RUNBOOK, entryId), {
    storylineIds,
  });
}

// --- Runbook entries (#60) ---

const runbookCol = (gameId: string) =>
  collection(db, Collections.GAMES, gameId, Collections.RUNBOOK);

/** Create a runbook entry attached to a checkpoint. */
export async function addRunbookEntry(
  gameId: string,
  entry: Omit<RunbookEntry, 'id' | 'createdAt'>
): Promise<string> {
  const ref = await addDoc(runbookCol(gameId), { ...entry, createdAt: serverTimestamp() });
  return ref.id;
}

/**
 * Write a preset across many checkpoints at once (ROADMAP #107).
 *
 * `addDoc`-shaped ids, not the importer's `imp_` namespace: a preset is *authoring*, and
 * what it produces has to be indistinguishable from an entry typed in the editor — openable,
 * editable, and not silently replaced by the next CSV import.
 *
 * `createdAt` is staggered by index for the same reason the importer staggers it: priority
 * ties break by creation order, and a batch stamps every row in the same millisecond.
 */
export async function addRunbookEntries(
  gameId: string,
  entries: readonly Omit<RunbookEntry, 'id' | 'createdAt'>[]
): Promise<number> {
  const col = runbookCol(gameId);
  const base = Date.now();
  for (let i = 0; i < entries.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    entries.slice(i, i + IMPORT_CHUNK).forEach((entry, j) => {
      batch.set(doc(col), { ...entry, createdAt: Timestamp.fromMillis(base + i + j) });
    });
    await batch.commit();
  }
  return entries.length;
}

/** Update a runbook entry. Pass `deleteField()` to drop trigger-specific fields. */
export async function updateRunbookEntry(
  gameId: string,
  entryId: string,
  updates: Record<string, unknown>
): Promise<void> {
  await updateDoc(
    doc(db, Collections.GAMES, gameId, Collections.RUNBOOK, entryId),
    updates as UpdateData<DocumentData>
  );
}

/**
 * Apply many narrow runbook updates in one batch (#117 phase 4) — a storyline shift moves
 * every member together, and a half-applied shift would change the gaps it exists to keep.
 */
export async function updateRunbookEntries(
  gameId: string,
  updates: readonly { id: string; data: Record<string, unknown> }[]
): Promise<void> {
  for (let i = 0; i < updates.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    updates.slice(i, i + IMPORT_CHUNK).forEach((u) => {
      batch.update(doc(db, Collections.GAMES, gameId, Collections.RUNBOOK, u.id), u.data as UpdateData<DocumentData>);
    });
    await batch.commit();
  }
}

export async function deleteRunbookEntry(gameId: string, entryId: string): Promise<void> {
  await deleteDoc(doc(db, Collections.GAMES, gameId, Collections.RUNBOOK, entryId));
}

/**
 * Fields an import must never write, even when it replaces the rest of the doc (#103).
 *
 * `trapKitCode` is a secret printed on a physical card — regenerating it on every import
 * would invalidate cards already in the field. The arming fields and `playerIds` are set
 * during play, by `armPlayerTrap` and by the GM assigning targets; a re-import of the
 * night-before sheet must not roll any of that back.
 */
const IMPORT_PRESERVED_FIELDS = [
  'trapKitCode', 'playerIds', 'excludePlayerIds',
  'armedBy', 'armedByName', 'armedAt', 'firedAt',
] as const;

/**
 * Write imported runbook entries (#103).
 *
 * **Deterministic ids, not `addDoc`.** Each entry lands at `imp_<slug(key)>`, so re-importing
 * an edited sheet updates the rows it wrote last time instead of duplicating all 33 and
 * leaving the geofence to resolve by priority among identical twins. The `imp_` prefix is
 * also the safety boundary: an import can only ever touch its own namespace, never an entry
 * a GM authored by hand in the editor — including one authored mid-game.
 *
 * `setDoc` fully replaces, which is what clears fields that no longer apply (a `timed`
 * entry edited to `always-on` must lose its `startAt`/`endAt`) — with the play-time fields
 * above carried across explicitly.
 *
 * Returns how many rows were created versus updated, for the confirmation.
 */
export async function importRunbookEntries(
  gameId: string,
  prepared: { docId: string; entry: Omit<RunbookEntry, 'id' | 'createdAt'> }[]
): Promise<{ created: number; updated: number }> {
  const col = runbookCol(gameId);

  // Read the existing docs first: we need their `createdAt` (the priority tiebreaker) and
  // the play-time fields above. One read per row is fine at this scale — a runbook is tens
  // of entries, and this happens once, at a desk, before a game.
  const existing = new Map<string, DocumentData>();
  await Promise.all(
    prepared.map(async (p) => {
      const snap = await getDoc(doc(col, p.docId));
      if (snap.exists()) existing.set(p.docId, snap.data());
    })
  );

  // Stagger `createdAt` by row index. Ties on `priority` break by creation order, and a
  // batch stamps every row within the same millisecond — without the offset, which of two
  // same-priority entries wins would be arbitrary. Client clock rather than
  // `serverTimestamp()` precisely because the values have to be *distinct and ordered*.
  const base = Date.now();
  let created = 0;
  let updated = 0;

  for (let i = 0; i < prepared.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    prepared.slice(i, i + IMPORT_CHUNK).forEach((p, j) => {
      const prior = existing.get(p.docId);
      const carried: Record<string, unknown> = {};
      if (prior) {
        for (const f of IMPORT_PRESERVED_FIELDS) {
          if (prior[f] !== undefined) carried[f] = prior[f];
        }
        updated++;
      } else {
        created++;
      }
      batch.set(doc(col, p.docId), {
        ...p.entry,
        ...carried,
        createdAt: prior?.createdAt ?? Timestamp.fromMillis(base + i + j),
      });
    });
    await batch.commit();
  }

  return { created, updated };
}

/**
 * Fire a `gm-prompted` runbook entry now (#60): the GM picks target player(s). Runs
 * server-side (the fireRunbookEntry callable) so it can push to players. Omit
 * `targetPlayerIds` to deliver to every living player.
 */
export async function fireRunbookEntry(
  gameId: string,
  entryId: string,
  targetPlayerIds?: string[]
): Promise<void> {
  const callable = httpsCallable(functions, 'fireRunbookEntry');
  await callable({ gameId, entryId, targetPlayerIds: targetPlayerIds ?? null });
}

/** Resolve a reveal's player audience into a marker's `audiencePlayerIds` (#48):
 * null = visible to all; an array = only those uids. Mirrors the server helper. */
function revealAudienceIds(cp: Checkpoint): string[] | null {
  const aud = cp.reveal?.audience ?? 'all';
  if (aud === 'specific-players') return cp.reveal?.recipientPlayerIds ?? [];
  return null; // 'triggerer' is meaningless for a manual reveal → treat as all
}

/**
 * GM manually reveals a checkpoint marker to players now (#48 `gm-manual` trigger).
 * Projects the marker (label + location only — never the secret payload) into the
 * player-readable `markers` collection and latches `revealedAt`. GMs may write markers
 * (firestore.rules); the run-sheet/geofence do the timed/crossing reveals server-side.
 */
export async function revealCheckpointNow(gameId: string, cp: Checkpoint): Promise<void> {
  const audience = revealAudienceIds(cp);
  await setDoc(
    doc(db, Collections.GAMES, gameId, Collections.MARKERS, cp.id),
    {
      checkpointId: cp.id,
      name: cp.name,
      icon: cp.icon ?? null,
      latitude: cp.latitude,
      longitude: cp.longitude,
      audiencePlayerIds: audience === null ? null : audience.length === 0 ? [] : arrayUnion(...audience),
      revealedAt: serverTimestamp(),
    },
    { merge: true }
  );
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.CHECKPOINTS, cp.id), {
    revealedAt: serverTimestamp(),
    ...(audience && audience.length > 0 ? { revealedTo: arrayUnion(...audience) } : {}),
  });
}

/**
 * Sync a checkpoint's game-time reveal (#48) into the run-sheet as a deterministic
 * `reveal-checkpoint` row so the per-minute sweep fires it. Pass `offsetMinutes` to
 * schedule, or `null` to clear. Mirrors the mobile setRevealSchedule.
 */
export async function setRevealSchedule(
  gameId: string,
  checkpointId: string,
  offsetMinutes: number | null
): Promise<void> {
  const ref = doc(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS, `reveal_${checkpointId}`);
  if (offsetMinutes == null) {
    await deleteDoc(ref).catch(() => {});
    return;
  }
  await setDoc(ref, {
    type: 'reveal-checkpoint',
    checkpointId,
    offsetMinutes,
    firedAt: null,
    createdAt: serverTimestamp(),
  });
}

// --- Run-sheet / scheduled events (#11) ---

const scheduledEventsCol = (gameId: string) =>
  collection(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS);

export async function addScheduledEvent(
  gameId: string,
  data: {
    type: ScheduledActionType;
    offsetMinutes?: number | null;
    checkpointId?: string;
    message?: string;
    template?: 'player-count' | null;
    storylineIds?: string[];
  }
): Promise<void> {
  await addDoc(scheduledEventsCol(gameId), {
    ...data,
    firedAt: null,
    createdAt: serverTimestamp(),
  });
}

/** Write many run-sheet rows at once (#117 cadence builder); nothing is written until commit. */
export async function addScheduledEvents(
  gameId: string,
  rows: readonly {
    type: ScheduledActionType;
    offsetMinutes: number;
    checkpointId?: string;
    message?: string;
    storylineIds?: string[];
  }[]
): Promise<void> {
  const col = scheduledEventsCol(gameId);
  for (let i = 0; i < rows.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    rows.slice(i, i + IMPORT_CHUNK).forEach((r) => {
      batch.set(doc(col), { ...r, firedAt: null, createdAt: serverTimestamp() });
    });
    await batch.commit();
  }
}

export async function updateScheduledEvent(
  gameId: string,
  eventId: string,
  updates: Partial<Omit<ScheduledEvent, 'id' | 'createdAt'>>
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS, eventId), updates);
}

export async function deleteScheduledEvent(gameId: string, eventId: string): Promise<void> {
  await deleteDoc(doc(db, Collections.GAMES, gameId, Collections.SCHEDULED_EVENTS, eventId));
}

// --- Members ---

export async function updateMemberRole(
  gameId: string,
  userId: string,
  role: 'player' | 'gm'
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), { role });
}

/**
 * #102: grant or revoke a dead player's spectator map **now**, skipping the countdown.
 *
 * The control that promotion-to-GM was standing in for. Nine of Day 1's twelve tributes
 * were promoted minutes after they died, purely so they could watch the map — which also
 * handed them elimination, `fireRunbookEntry`, undelayed positions and the entire runbook.
 * This grants sight and nothing else, and leaves them counted as the player they are.
 *
 * GM-only: `firestore.rules` pins `spectator` on a self-write exactly like `role`.
 */
export async function setSpectator(
  gameId: string,
  userId: string,
  on: boolean
): Promise<void> {
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), {
    spectator: on ? true : deleteField(),
  });
}

export async function removePlayer(gameId: string, userId: string): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId));
  batch.delete(doc(db, Collections.GAMES, gameId, Collections.LOCATIONS, userId));
  await batch.commit();
}

// --- The rulebook (#111) ---

/**
 * Replace the rulebook with an imported set (ROADMAP #111).
 *
 * A **full replace**, unlike every other importer here: rules are read as a numbered set,
 * and a stale rule left behind from a previous import is worse than a missing one — a
 * player reading "rule 14: no fires" that the GM deleted last night will act on it. The
 * sheet is the rulebook, so the import makes the rulebook match the sheet.
 *
 * Ids are derived from the rule's own number, so an edited rule updates in place and keeps
 * its identity across imports.
 */
export async function importRules(
  gameId: string,
  prepared: { docId: string; rule: Omit<GameRule, 'id'> }[]
): Promise<number> {
  const col = collection(db, Collections.GAMES, gameId, Collections.RULES);
  const keep = new Set(prepared.map((p) => p.docId));
  const existing = await getDocs(col);

  for (let i = 0; i < prepared.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    for (const p of prepared.slice(i, i + IMPORT_CHUNK)) batch.set(doc(col, p.docId), p.rule);
    // Piggyback the deletions on the first chunk's batch — a rulebook is tens of rows.
    if (i === 0) {
      for (const d of existing.docs) if (!keep.has(d.id)) batch.delete(d.ref);
    }
    await batch.commit();
  }
  return prepared.length;
}

/** Remove every rule — the GM starting the set over. */
export async function clearRules(gameId: string): Promise<void> {
  const existing = await getDocs(collection(db, Collections.GAMES, gameId, Collections.RULES));
  if (existing.empty) return;
  const batch = writeBatch(db);
  for (const d of existing.docs) batch.delete(d.ref);
  await batch.commit();
}

// --- Numbered-card registry (#105) ---

/**
 * Write imported registry rows (ROADMAP #105).
 *
 * Deterministic `${kind}_${number}` ids, so a re-import of an edited sheet updates rather
 * than duplicating — the same reason the runbook importer uses them, and here it doubles as
 * the uniqueness constraint: two rows claiming ration 33 collide on one document instead of
 * quietly becoming two cards with the same number.
 *
 * `merge: true` rather than a replace, because a card's *state* — `consumedAt`, and who
 * spent it — is stamped during play by the admin SDK, and the sheet is the plan, which
 * doesn't know what happened. A re-import must never un-spend a card.
 */
export async function importItems(
  gameId: string,
  prepared: { docId: string; item: Omit<GameItem, 'id' | 'createdAt'> }[]
): Promise<{ created: number; updated: number }> {
  const col = collection(db, Collections.GAMES, gameId, Collections.ITEMS);

  const existing = new Set<string>();
  await Promise.all(prepared.map(async (p) => {
    if ((await getDoc(doc(col, p.docId))).exists()) existing.add(p.docId);
  }));

  for (let i = 0; i < prepared.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    for (const p of prepared.slice(i, i + IMPORT_CHUNK)) {
      batch.set(
        doc(col, p.docId),
        existing.has(p.docId)
          ? p.item
          : { ...p.item, createdAt: serverTimestamp() },
        { merge: true }
      );
    }
    await batch.commit();
  }
  return { created: prepared.length - existing.size, updated: existing.size };
}

/** Remove a card from the registry — a misprint, or a row that was never put in the field. */
export async function deleteItem(gameId: string, itemId: string): Promise<void> {
  await deleteDoc(doc(db, Collections.GAMES, gameId, Collections.ITEMS, itemId));
}

/** GM sets (or clears, when null/empty) a member's district/tribute pairing (ROADMAP
 * #10). Players can't change their own district (firestore.rules). */
export async function setMemberDistrict(
  gameId: string,
  userId: string,
  district: string | null
): Promise<void> {
  const trimmed = district?.trim() ?? '';
  await updateDoc(doc(db, Collections.GAMES, gameId, Collections.MEMBERS, userId), {
    district: trimmed === '' ? deleteField() : trimmed,
  });
}

/**
 * Assign districts to many players at once (ROADMAP #116).
 *
 * **Not one member doc in Stonedam Day 1 carried a district.** The workbook assigned all
 * twelve with `RAND()`, the Traps tab's "do not give the trap if both tributes from the
 * same district arrive together" depends on it, and #5's same-district suppression is fully
 * built — so a mechanic the game was designed around never ran, because assigning it meant
 * twelve individual edits through a per-player prompt at 9pm the night before.
 *
 * One batch, so the roster never renders half-paired. An empty string clears.
 */
export async function setMemberDistricts(
  gameId: string,
  assignments: { userId: string; district: string | null }[]
): Promise<number> {
  const col = collection(db, Collections.GAMES, gameId, Collections.MEMBERS);
  for (let i = 0; i < assignments.length; i += IMPORT_CHUNK) {
    const batch = writeBatch(db);
    for (const a of assignments.slice(i, i + IMPORT_CHUNK)) {
      const trimmed = a.district?.trim() ?? '';
      batch.update(doc(col, a.userId), {
        district: trimmed === '' ? deleteField() : trimmed,
      });
    }
    await batch.commit();
  }
  return assignments.length;
}
