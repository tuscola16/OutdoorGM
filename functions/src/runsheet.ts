import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { isPlayerRole } from './roles';
import { sendClassPush, type PushRecipient } from './notifications';
import { projectMarker, resolveRevealAudience, CheckpointDoc } from './markers';

// The run-sheet (ROADMAP #11): a GM authors timed actions on
// games/{gameId}/scheduledEvents; this function sweeps every minute for due,
// unfired actions and executes them, stamping `firedAt` so each fires exactly once.

type ScheduledActionType =
  | 'broadcast'
  | 'reveal-checkpoint'
  | 'gear-drop'
  | 'gm-reminder';

interface ScheduledEventData {
  type: ScheduledActionType;
  offsetMinutes?: number | null;
  fireAt?: admin.firestore.Timestamp | null;
  checkpointId?: string;
  message?: string;
  template?: 'player-count' | null;
  firedAt?: admin.firestore.Timestamp | null;
}

export const runScheduledEvents = functions.pubsub
  .schedule('every 1 minutes')
  .onRun(async () => {
    const db = admin.firestore();
    const nowMs = Date.now();

    // All unfired run-sheet rows across every game (a single collection-group read).
    const pending = await db
      .collectionGroup('scheduledEvents')
      .where('firedAt', '==', null)
      .get();
    if (pending.empty) return null;

    // Cache parent game docs so we resolve each game's startedAt/status once.
    const gameCache = new Map<string, admin.firestore.DocumentData | null>();
    const getGame = async (gameId: string) => {
      if (!gameCache.has(gameId)) {
        const snap = await db.collection('games').doc(gameId).get();
        gameCache.set(gameId, snap.exists ? (snap.data() as admin.firestore.DocumentData) : null);
      }
      return gameCache.get(gameId) ?? null;
    };

    await Promise.all(
      pending.docs.map(async (evDoc) => {
        const gameRef = evDoc.ref.parent.parent;
        if (!gameRef) return;
        const gameId = gameRef.id;
        const game = await getGame(gameId);
        // Only fire for a running game (an ended/abandoned game's run-sheet is inert).
        if (!game || game.status !== 'active') return;

        const ev = evDoc.data() as ScheduledEventData;

        // Resolve the absolute fire time: explicit fireAt, else startedAt + offset.
        let fireMs: number | null = null;
        if (ev.fireAt && typeof ev.fireAt.toMillis === 'function') {
          fireMs = ev.fireAt.toMillis();
        } else if (typeof ev.offsetMinutes === 'number') {
          const startedMs = game.startedAt?.toMillis?.() ?? null;
          if (startedMs == null) return; // an offset can't resolve before the game starts
          fireMs = startedMs + ev.offsetMinutes * 60_000;
        }
        if (fireMs == null || nowMs < fireMs) return; // not due yet

        // Claim atomically so overlapping sweeps can't double-execute: only the run
        // that flips firedAt from null proceeds to the side effects.
        const claimed = await db.runTransaction(async (tx) => {
          const fresh = await tx.get(evDoc.ref);
          if (!fresh.exists || fresh.data()?.firedAt != null) return false;
          tx.update(evDoc.ref, { firedAt: admin.firestore.FieldValue.serverTimestamp() });
          return true;
        });
        if (!claimed) return;

        try {
          await executeAction(db, gameId, ev);
        } catch (err) {
          console.error(`[runsheet] action failed (game ${gameId}, type ${ev.type})`, err);
        }
      })
    );

    return null;
  });

async function executeAction(
  db: admin.firestore.Firestore,
  gameId: string,
  ev: ScheduledEventData
): Promise<void> {
  const gameRef = db.collection('games').doc(gameId);

  // Reveal a checkpoint marker to players at a scheduled game-time (#60 timed reveal). Project
  // the marker (label + location only) for the configured audience and latch revealedAt.
  if (ev.type === 'reveal-checkpoint') {
    if (!ev.checkpointId) return;
    const cpRef = gameRef.collection('checkpoints').doc(ev.checkpointId);
    const cpSnap = await cpRef.get();
    if (!cpSnap.exists) return;
    const cp = cpSnap.data() as CheckpointDoc;
    const audience = resolveRevealAudience(cp.reveal); // no triggerer for a timed reveal
    await projectMarker(db, gameId, ev.checkpointId, cp, audience);
    await cpRef.update({
      revealedAt: admin.firestore.FieldValue.serverTimestamp(),
      ...(audience && audience.length > 0
        ? { revealedTo: admin.firestore.FieldValue.arrayUnion(...audience) }
        : {}),
    });
    await sendClassPush(
      await getGmRecipients(db, gameId),
      'runsheet',
      '👁️ Marker revealed',
      `${cp.name ?? 'A site'} is now visible to players.`
    );
    return;
  }

  // GM-only nudge — push to GMs, no player-facing broadcast.
  if (ev.type === 'gm-reminder') {
    await sendClassPush(
      await getGmRecipients(db, gameId), 'runsheet', '⏰ Reminder', ev.message || 'Run-sheet reminder'
    );
    return;
  }

  // broadcast / gear-drop → write a player-facing Broadcast and push living players.
  let message = ev.message || '';
  let kind = 'gm-message';
  if (ev.template === 'player-count') {
    const count = await countLivingPlayers(db, gameId);

    /**
     * ROADMAP #113: skip a toll that would repeat the last one.
     *
     * A fixed cadence does not fit a death curve that is flat and then vertical. Day 1
     * seeded six 30-minute rows; two fired across an 87-minute game, and the one at 30
     * minutes said *"12 tributes remain"* — true, and stale within the hour. Meanwhile the
     * GM hand-typed *"4 tributes remain."* at 14:15:28, **76 seconds** after the automatic
     * one had said 5.
     *
     * The per-death broadcast already carries the count (*"Aaron has fallen — 11 tributes
     * remain."*), so once deaths start the scheduled toll is largely redundant; before
     * they start it is the same number over and over. Suppressing an unchanged count
     * leaves exactly the tolls that say something new.
     *
     * **Rule 26 promises an update every 30 minutes**, and that promise is kept: the row
     * still fires — and the count still reaches players through the death broadcasts —
     * whenever anything has actually changed. What is dropped is only the repeat, and the
     * row is still marked fired either way, so a suppressed toll never re-fires later.
     */
    const lastCount = await lastBroadcastCount(db, gameId);
    if (lastCount === count) {
      functions.logger.info('[runsheet] player-count unchanged — toll suppressed', {
        gameId, count,
      });
      return;
    }
    message = `${count} tribute${count === 1 ? '' : 's'} remain`;
    kind = 'player-count';
  }
  if (!message) return;

  await gameRef.collection('broadcasts').add({
    kind,
    message,
    targetPlayerId: null,
    pushed: true, // #69: pushed below, so onBroadcastCreate skips it
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await sendClassPush(
    await getLivingPlayerRecipients(db, gameId),
    'gm-message',
    ev.type === 'gear-drop' ? '🎁 Gear drop' : '📢 Announcement',
    message,
    'broadcasts'
  );
}

/** All GM FCM tokens for a game. */
async function getGmRecipients(db: admin.firestore.Firestore, gameId: string): Promise<PushRecipient[]> {
  const snap = await db
    .collection('games')
    .doc(gameId)
    .collection('members')
    .where('role', '==', 'gm')
    .get();
  return snap.docs
    .map((d) => d.data())
    .filter((m) => !!m.fcmToken)
    .map((m) => ({
      fcmToken: m.fcmToken as string,
      mutedNotifications: (m.mutedNotifications as string[] | undefined) ?? null,
      stealthNotifications: (m.stealthNotifications as boolean | undefined) ?? null,
    }));
}

/** #87: all living (non-out) players as push recipients, carrying their mute lists. */
async function getLivingPlayerRecipients(
  db: admin.firestore.Firestore,
  gameId: string
): Promise<PushRecipient[]> {
  const snap = await db.collection('games').doc(gameId).collection('members').get();
  return snap.docs
    .map((d) => d.data())
    .filter((m) => isPlayerRole(m.role) && !m.out && !!m.fcmToken)
    .map((m) => ({
      fcmToken: m.fcmToken as string,
      mutedNotifications: (m.mutedNotifications as string[] | undefined) ?? null,
      stealthNotifications: (m.stealthNotifications as boolean | undefined) ?? null,
    }));
}

/**
 * #113: the count players were last told, or null if they have never been told one.
 *
 * Read out of the broadcast history rather than tracked in a new field, because **the
 * per-death toll and the scheduled toll are the same announcement** as far as a player is
 * concerned — *"Aaron has fallen — 11 tributes remain."* is what makes a scheduled
 * "11 tributes remain" a minute later redundant. A separate counter would only know about
 * its own kind and would happily repeat what a death had just said.
 *
 * Both messages end in `N tributes remain` / `remains`, so one regex covers both. A
 * message that doesn't match (a plain GM message) is skipped rather than treated as zero.
 */
async function lastBroadcastCount(
  db: admin.firestore.Firestore,
  gameId: string
): Promise<number | null> {
  const snap = await db
    .collection('games').doc(gameId).collection('broadcasts')
    .orderBy('createdAt', 'desc')
    .limit(25)
    .get();
  for (const d of snap.docs) {
    const m = /(\d+)\s+tributes?\s+remains?/i.exec(String(d.data().message ?? ''));
    if (m) return Number(m[1]);
  }
  return null;
}

/** Count of living (non-out) players. */
async function countLivingPlayers(
  db: admin.firestore.Firestore,
  gameId: string
): Promise<number> {
  const snap = await db.collection('games').doc(gameId).collection('members').get();
  // #109: tributes, not "everyone who isn't a GM" — crew would inflate the toll.
  return snap.docs.map((d) => d.data()).filter((m) => isPlayerRole(m.role) && !m.out).length;
}
