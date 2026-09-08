import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { sendClassPush, type PushRecipient } from './notifications';

/**
 * Player obligations (ROADMAP #104) — orders with a deadline the app actually tracks.
 *
 * Four Day 1 hazards issued a real-world deadline the app had no concept of:
 *
 *   "Go to the bathrooms within 10 minutes or die."
 *   "Make your way to the top of stonedam within the next 10 minutes or be eliminated."
 *   "You will have to eat two rations during this time interval or die from dehydration."
 *
 * Today a GM has to remember that a named player was told at 13:49 to reach a named place
 * by 13:59, and then check. The server already runs every crossing against every checkpoint
 * and already knows each player's position, so this is mostly wiring rather than new
 * machinery.
 *
 * **Expiry never eliminates.** It raises the case to the GM, the way
 * `starvationMode: 'gm-confirmed'` already does — which is the setting Day 1 actually ran.
 * An obligation that killed automatically would be a stricter rule than the one the game's
 * own ration loop uses, imposed by a mechanic the players have less visibility into.
 */

/** Mirror of `ObligationSpec` in types/index.ts (functions/ can't import the shared types). */
export interface ObligationSpec {
  kind: 'reach' | 'rations';
  withinMinutes: number;
  checkpointId?: string;
  requiredCount?: number;
}

/**
 * Deterministic obligation id.
 *
 * Keyed by player + entry, so a runbook entry that somehow fires twice for one player
 * updates one row rather than putting them on two clocks for the same order. `entryTrips`
 * already latches an entry per player, so the second fire should be impossible — this is
 * the belt to that pair of braces, and it costs nothing.
 */
export function obligationId(playerId: string, entryId: string): string {
  return `${playerId}_${entryId}`;
}

/**
 * Open an obligation because an effect fired on a player.
 *
 * Called from the geofence's delivery path and from `fireRunbookEntry`, both of which
 * already know who was hit and with what. Returns the id when one was created.
 *
 * Fails soft: an obligation is an *addition* to an effect that has already been delivered,
 * so a write that fails here must never take the hazard down with it.
 */
export async function openObligation(args: {
  db: admin.firestore.Firestore;
  gameId: string;
  playerId: string;
  playerName: string;
  entryId: string;
  spec: ObligationSpec;
  message?: string | null;
  /** Resolved by the caller, which already holds the checkpoints. */
  checkpointName?: string | null;
  /** For `rations`: the interval the player is in right now. */
  intervalIndex?: number | null;
}): Promise<string | null> {
  const { db, gameId, playerId, playerName, entryId, spec } = args;

  const minutes = Number(spec.withinMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    functions.logger.warn('[obligations] ignoring a spec with no usable window', {
      gameId, entryId, withinMinutes: spec.withinMinutes,
    });
    return null;
  }
  if (spec.kind !== 'reach' && spec.kind !== 'rations') return null;
  // A `reach` obligation with nowhere to reach can never be satisfied, only expire. That is
  // an authoring mistake, and opening it would put a player on a clock they cannot beat.
  if (spec.kind === 'reach' && !spec.checkpointId) {
    functions.logger.warn('[obligations] reach spec with no checkpoint', { gameId, entryId });
    return null;
  }

  const id = obligationId(playerId, entryId);
  const now = Date.now();

  try {
    await db.collection('games').doc(gameId).collection('obligations').doc(id).set({
      playerId,
      playerName,
      kind: spec.kind,
      sourceEntryId: entryId,
      message: args.message ?? null,
      // A client clock, deliberately: `dueAt` has to be a fixed instant the player's
      // countdown can render, and `serverTimestamp()` is a sentinel that resolves *after*
      // the write — there would be nothing to add the window to.
      createdAt: admin.firestore.Timestamp.fromMillis(now),
      dueAt: admin.firestore.Timestamp.fromMillis(now + minutes * 60_000),
      checkpointId: spec.kind === 'reach' ? spec.checkpointId ?? null : null,
      checkpointName: spec.kind === 'reach' ? args.checkpointName ?? null : null,
      intervalIndex: spec.kind === 'rations' ? args.intervalIndex ?? null : null,
      requiredCount: spec.kind === 'rations' ? Math.max(1, Number(spec.requiredCount) || 1) : null,
      status: 'open',
    });
    return id;
  } catch (err) {
    functions.logger.error('[obligations] failed to open', { gameId, playerId, entryId, err });
    return null;
  }
}

/**
 * Close every open `reach` obligation this player has for this checkpoint.
 *
 * Called from the geofence on a **confirmed** arrival, so there is no second evaluation and
 * no second definition of "got there" — an obligation is satisfied by exactly the crossing
 * the rest of the game already believes in, including its accuracy gate and its
 * pass-through rules.
 *
 * A query rather than a keyed read because the obligation is keyed by the entry that
 * *imposed* it, which is not the checkpoint being reached — the swamp tells you to go to
 * the dam.
 */
export async function satisfyReachObligations(
  db: admin.firestore.Firestore,
  gameId: string,
  playerId: string,
  checkpointId: string
): Promise<number> {
  try {
    const open = await db
      .collection('games').doc(gameId).collection('obligations')
      .where('playerId', '==', playerId)
      .where('status', '==', 'open')
      .get();

    const hits = open.docs.filter(
      (d) => d.data().kind === 'reach' && d.data().checkpointId === checkpointId
    );
    if (hits.length === 0) return 0;

    const batch = db.batch();
    for (const d of hits) {
      batch.update(d.ref, {
        status: 'satisfied',
        satisfiedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
    return hits.length;
  } catch (err) {
    functions.logger.error('[obligations] reach-satisfy failed', { gameId, playerId, err });
    return 0;
  }
}

/**
 * Close a `rations` obligation once the player has submitted enough this window.
 *
 * Called from `submitRation` after the submission lands. `validCount` is how many
 * non-rejected rations that player now has for the interval — counted by the caller, which
 * has just written one and already holds the query.
 */
export async function satisfyRationObligations(
  db: admin.firestore.Firestore,
  gameId: string,
  playerId: string,
  intervalIndex: number,
  validCount: number
): Promise<number> {
  try {
    const open = await db
      .collection('games').doc(gameId).collection('obligations')
      .where('playerId', '==', playerId)
      .where('status', '==', 'open')
      .get();

    const hits = open.docs.filter((d) => {
      const o = d.data();
      return o.kind === 'rations'
        && o.intervalIndex === intervalIndex
        && validCount >= Math.max(1, Number(o.requiredCount) || 1);
    });
    if (hits.length === 0) return 0;

    const batch = db.batch();
    for (const d of hits) {
      batch.update(d.ref, {
        status: 'satisfied',
        satisfiedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
    return hits.length;
  } catch (err) {
    functions.logger.error('[obligations] ration-satisfy failed', { gameId, playerId, err });
    return 0;
  }
}

/**
 * How many rations this player must submit for this interval.
 *
 * **The one place an obligation changes an existing server rule rather than adding one**:
 * the #11 starvation sweep assumes one ration per window, and the swamp hazard asks for
 * two. Returns 1 when nothing is outstanding, so a game with no obligations behaves exactly
 * as it did.
 */
export async function requiredRationCount(
  db: admin.firestore.Firestore,
  gameId: string,
  playerId: string,
  intervalIndex: number
): Promise<number> {
  try {
    const open = await db
      .collection('games').doc(gameId).collection('obligations')
      .where('playerId', '==', playerId)
      .where('status', '==', 'open')
      .get();

    let required = 1;
    for (const d of open.docs) {
      const o = d.data();
      if (o.kind !== 'rations' || o.intervalIndex !== intervalIndex) continue;
      required = Math.max(required, Math.max(1, Number(o.requiredCount) || 1));
    }
    return required;
  } catch (err) {
    functions.logger.error('[obligations] requiredRationCount failed', { gameId, playerId, err });
    return 1; // fail soft toward the existing rule, never toward starving someone
  }
}

/**
 * Flip past-due obligations to `expired` and tell the GM.
 *
 * Rides the same per-minute cadence as the run-sheet sweeper rather than adding a second
 * scheduler. A collection-group query over `status == 'open'` is one read for the whole
 * fleet; games almost never have any, so the usual outcome is a single empty query.
 *
 * **It never eliminates anyone.** The GM gets a push and a row; what happens next is
 * theirs.
 */
export const obligationSweep = functions.pubsub
  .schedule('every 1 minutes')
  .onRun(async () => {
    const db = admin.firestore();
    const now = admin.firestore.Timestamp.now();

    const due = await db
      .collectionGroup('obligations')
      .where('status', '==', 'open')
      .where('dueAt', '<=', now)
      .get();
    if (due.empty) return null;

    // Group by game so each game's GMs are read and pushed once, however many players
    // ran out of time in the same minute.
    const byGame = new Map<string, { ref: admin.firestore.DocumentReference; data: admin.firestore.DocumentData }[]>();
    for (const d of due.docs) {
      const gameRef = d.ref.parent.parent;
      if (!gameRef) continue;
      byGame.set(gameRef.id, [...(byGame.get(gameRef.id) ?? []), { ref: d.ref, data: d.data() }]);
    }

    await Promise.all([...byGame.entries()].map(async ([gameId, rows]) => {
      const gameRef = db.collection('games').doc(gameId);
      const gameSnap = await gameRef.get();
      // An ended or abandoned game's obligations are inert — expiring them would push a
      // GM about a deadline in a game nobody is playing.
      if (!gameSnap.exists || gameSnap.data()?.status !== 'active') return;

      const batch = db.batch();
      for (const r of rows) {
        batch.update(r.ref, {
          status: 'expired',
          expiredAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      await batch.commit();

      const names = [...new Set(rows.map((r) => (r.data.playerName as string) ?? 'A player'))];
      const body = names.length === 1
        ? `${names[0]} missed their deadline.`
        : `${names.length} players missed their deadline: ${names.join(', ')}.`;

      try {
        const gms = await gameRef.collection('members').where('role', '==', 'gm').get();
        const recipients: PushRecipient[] = gms.docs
          .map((d) => d.data())
          .filter((m) => !!m.fcmToken)
          .map((m) => ({
            fcmToken: m.fcmToken as string,
            mutedNotifications: (m.mutedNotifications as string[] | undefined) ?? null,
            stealthNotifications: (m.stealthNotifications as boolean | undefined) ?? null,
          }));

        await Promise.allSettled([
          // #87: classed as a GM message — it is information for the GM to act on, not an
          // alert about a player's safety.
          sendClassPush(recipients, 'gm-message', '⏳ Deadline missed', body, 'arrivals'),
          gameRef.collection('broadcasts').add({
            kind: 'gm-message',
            audience: 'gm-only',
            message: body,
            targetPlayerId: '__gm__',
            pushed: true, // pushed above, so onBroadcastCreate skips it
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          }),
        ]);
      } catch (err) {
        // The expiry itself already committed — the notification is best-effort.
        functions.logger.error('[obligations] expiry notify failed', { gameId, err });
      }

      functions.logger.info(`[obligations] expired ${rows.length} in ${gameId}`, {
        gameId, count: rows.length,
      });
    }));

    return null;
  });

/**
 * Cancel an obligation — what every one of those four hazard texts promises when it says
 * *"can be cancelled by a medkit"*. Called by #106's redemption review.
 */
export async function cancelObligation(
  db: admin.firestore.Firestore,
  gameId: string,
  obligationIdToCancel: string,
  by: { userId: string; name: string }
): Promise<boolean> {
  const ref = db.collection('games').doc(gameId).collection('obligations').doc(obligationIdToCancel);
  const snap = await ref.get();
  // Only an open obligation can be cancelled: a medkit approved after the deadline has
  // already passed does not un-expire it, and one approved twice does not reopen anything.
  if (!snap.exists || snap.data()?.status !== 'open') return false;
  await ref.update({
    status: 'cancelled',
    cancelledBy: by.userId,
    cancelledByName: by.name,
    cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return true;
}
