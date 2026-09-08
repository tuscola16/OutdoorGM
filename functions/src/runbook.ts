import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { isPlayerRole } from './roles';
import { sendClassPush, type NotificationClass, type PushRecipient } from './notifications';
import { projectMarker } from './markers';
import type { CheckpointDoc } from './markers';

// Fire a `gm-prompted` runbook entry on demand (ROADMAP #60). The GM taps an entry in the
// dashboard and (optionally) picks target players; this resolves the entry server-side,
// writes the player-facing broadcast(s), pushes the recipients + a GM confirmation, and
// latches `firedAt` for the results view. Runs as a callable so the client can't push FCM
// directly and the GM role is verified server-side.

type CheckpointKind = 'hazard' | 'boon' | 'gm-notify' | 'notify';
type NotifyAudience = 'crossing-player' | 'all-players';
interface RunbookEffect {
  kind: CheckpointKind;
  message?: string;
  audience?: NotifyAudience;
}

const KIND_TITLES: Record<CheckpointKind, string> = {
  hazard: '⚠️ Hazard!',
  boon: '✨ A boon',
  notify: '📢 Message',
  'gm-notify': '📍 Update',
};

/** #87: all GMs as push recipients, carrying their mute lists. */
async function getGmRecipients(db: admin.firestore.Firestore, gameId: string): Promise<PushRecipient[]> {
  const snap = await db
    .collection('games').doc(gameId).collection('members')
    .where('role', '==', 'gm').get();
  return snap.docs
    .map((d) => d.data())
    .filter((m) => !!m.fcmToken)
    .map((m) => ({
      fcmToken: m.fcmToken as string,
      mutedNotifications: (m.mutedNotifications as string[] | undefined) ?? null,
      stealthNotifications: (m.stealthNotifications as boolean | undefined) ?? null,
    }));
}

export const fireRunbookEntry = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  const uid = context.auth.uid;
  const gameId = String(data?.gameId ?? '').trim();
  const entryId = String(data?.entryId ?? '').trim();
  const rawTargets = Array.isArray(data?.targetPlayerIds) ? data.targetPlayerIds : null;
  const targetPlayerIds: string[] | null = rawTargets
    ? rawTargets.map((t: unknown) => String(t)).filter(Boolean)
    : null;

  if (!gameId || !entryId) {
    throw new functions.https.HttpsError('invalid-argument', 'A game id and entry id are required.');
  }

  const db = admin.firestore();
  const gameRef = db.collection('games').doc(gameId);

  // Verify the caller is a GM of this game.
  const memberSnap = await gameRef.collection('members').doc(uid).get();
  if (!memberSnap.exists || memberSnap.data()?.role !== 'gm') {
    throw new functions.https.HttpsError('permission-denied', 'Only a Game Master can fire a runbook entry.');
  }

  const entryRef = gameRef.collection('runbook').doc(entryId);
  const entrySnap = await entryRef.get();
  if (!entrySnap.exists) {
    throw new functions.https.HttpsError('not-found', 'That runbook entry no longer exists.');
  }
  const entry = entrySnap.data() as {
    trigger?: string;
    effect?: RunbookEffect;
    checkpointId?: string;
    playerIds?: string[] | null;
    /** #96: meant to be targeted; with an empty `playerIds` the entry is inert. */
    targeted?: boolean;
    revealOnFire?: 'none' | 'triggerer' | 'targeted' | 'all';
  };
  if (entry.trigger !== 'gm-prompted') {
    throw new functions.https.HttpsError('failed-precondition', 'Only GM-prompted entries can be fired manually.');
  }
  const effect = entry.effect;
  if (!effect || !effect.kind) {
    throw new functions.https.HttpsError('failed-precondition', 'That entry has no effect to deliver.');
  }

  const title = KIND_TITLES[effect.kind] ?? '📍 Update';
  const body = effect.message || title;
  // #87: classed by the effect kind, so a GM who muted boons still hears about hazards.
  const pushClass: NotificationClass =
    effect.kind === 'hazard' ? 'hazard'
      : effect.kind === 'boon' ? 'boon'
        : effect.kind === 'notify' ? 'gm-message'
          : 'arrival';
  const asRecipient = (m: { data: admin.firestore.DocumentData }): PushRecipient => ({
    fcmToken: m.data.fcmToken as string | undefined,
    mutedNotifications: (m.data.mutedNotifications as string[] | undefined) ?? null,
    stealthNotifications: (m.data.stealthNotifications as boolean | undefined) ?? null,
  });

  // Resolve recipients: explicit targets, else every living player.
  const membersSnap = await gameRef.collection('members').get();
  const livingPlayers = membersSnap.docs
    .map((d) => ({ id: d.id, data: d.data() as admin.firestore.DocumentData }))
    .filter((m) => isPlayerRole(m.data.role) && !m.data.out);

  // #80: an entry targeted at specific players is the default recipient set — the GM only
  // has to pick targets when they want to narrow it further for this one firing.
  //
  // #96: an *inert* entry (`targeted` with an empty `playerIds`) has NO default recipients.
  // The GM must pick, exactly as crossing resolution refuses to fire it for anyone. Without
  // this the callable would quietly do the opposite of the geofence and blast the field.
  const inert = entry.targeted === true && !(Array.isArray(entry.playerIds) && entry.playerIds.length > 0);
  const entryTargets = Array.isArray(entry.playerIds) && entry.playerIds.length > 0
    ? entry.playerIds
    : null;
  const defaults = inert
    ? []
    : entryTargets
      ? livingPlayers.filter((m) => entryTargets.includes(m.id))
      : livingPlayers;

  if (inert && !(targetPlayerIds && targetPlayerIds.length > 0)) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'This entry is targeted but has no players assigned yet — pick who it fires for.'
    );
  }

  const recipients =
    targetPlayerIds && targetPlayerIds.length > 0
      ? defaults.filter((m) => targetPlayerIds.includes(m.id))
      : defaults;

  const work: Promise<unknown>[] = [];

  if (effect.kind === 'gm-notify') {
    // GM-only: no player-facing broadcast; just confirm to the GMs.
    work.push(sendClassPush(await getGmRecipients(db, gameId), pushClass, title, body, 'arrivals'));
  } else if (targetPlayerIds == null && effect.kind === 'notify' && effect.audience === 'all-players') {
    // A true all-players announcement → one global broadcast.
    work.push(
      gameRef.collection('broadcasts').add({
        kind: 'checkpoint-event',
        eventKind: effect.kind,
        message: body,
        targetPlayerId: null,
        pushed: true, // #69: pushed below, so onBroadcastCreate skips it
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      })
    );
    work.push(sendClassPush(recipients.map(asRecipient), pushClass, title, body, 'broadcasts'));
  } else {
    // Targeted delivery: one broadcast + push per recipient.
    for (const m of recipients) {
      work.push(
        gameRef.collection('broadcasts').add({
          kind: 'checkpoint-event',
          eventKind: effect.kind,
          message: body,
          targetPlayerId: m.id,
          pushed: true, // #69: pushed below, so onBroadcastCreate skips it
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        })
      );
      if (m.data.fcmToken) work.push(sendClassPush([asRecipient(m)], pushClass, title, body, 'broadcasts'));
    }
  }

  // #80: reveal the entry's checkpoint on the player map. There's no crossing player here,
  // so `triggerer` means "the players this firing reached"; `targeted` uses the entry's own
  // player list (falling back to the recipients when it isn't targeted).
  if (entry.revealOnFire && entry.revealOnFire !== 'none' && entry.checkpointId) {
    const cpSnap = await gameRef.collection('checkpoints').doc(entry.checkpointId).get();
    const cp = cpSnap.data() as CheckpointDoc | undefined;
    if (cp) {
      const audience: string[] | null =
        entry.revealOnFire === 'all'
          ? null
          : entry.revealOnFire === 'targeted' && entryTargets
            ? entryTargets
            : recipients.map((m) => m.id);
      work.push(projectMarker(db, gameId, entry.checkpointId, cp, audience));
    }
  }

  // Latch firedAt for the results view / idempotency context (#60).
  work.push(entryRef.update({ firedAt: admin.firestore.FieldValue.serverTimestamp() }));

  await Promise.allSettled(work);
  return { fired: true, recipients: recipients.length };
});
