import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { isPlayerRole } from './roles';
import { sendClassPush, type PushRecipient } from './notifications';
import { cancelObligation } from './obligations';

/**
 * Card redemption (ROADMAP #106) — the end of the WhatsApp channel.
 *
 * Rules 37–38 and the morning-of sheet routed two mechanics entirely outside the app:
 * *"send Shannon a photo of the trap card via whatsapp or text, wait for confirmation"*
 * and *"send a photo of the medkit and rip up the medkit, or we will trigger the trap
 * consequences"*. That put one human in charge of medical, traps and medkits at once.
 *
 * #97 already closed the arming half. This is consumption: photograph a numbered card, a
 * GM approves it, and the approval **does something** — cancelling a #104 obligation,
 * which is what every one of those four hazard texts already promises the player.
 *
 * Two callables, mirroring `submitRation` (#74): client-side creates stay closed in
 * firestore.rules, so the item lookup and the single-use check happen server-side where a
 * player can't reach them.
 *
 * **Trap kits are deliberately absent.** They redeem through `armPlayerTrap` — a code, not
 * a photo, because the player also has to choose a site — and that path already stamps the
 * registry. Accepting one here would give a spent kit a second life.
 */

type ItemKind = 'ration' | 'voucher' | 'medkit' | 'trapkit';
const PHOTO_KINDS: ItemKind[] = ['voucher', 'medkit'];

/** Resolve a game's phase, defaulting legacy games (no `phase`) to play/results by status. */
function resolvePhase(game: admin.firestore.DocumentData | undefined): string {
  if (!game) return 'setup';
  if (game.phase) return game.phase as string;
  return game.status === 'ended' ? 'results' : 'play';
}

export const submitRedemption = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  const uid = context.auth.uid;
  const gameId = String(data?.gameId ?? '').trim();
  const kind = String(data?.kind ?? '').trim() as ItemKind;
  const number = String(data?.number ?? '').trim();
  const photoUrl = String(data?.photoUrl ?? '').trim();
  const targetObligationId = data?.targetObligationId != null
    ? String(data.targetObligationId).trim()
    : null;

  if (!gameId || !number || !photoUrl) {
    throw new functions.https.HttpsError(
      'invalid-argument', 'A game, a card number and a photo are required.'
    );
  }
  if (!PHOTO_KINDS.includes(kind)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      kind === 'trapkit'
        ? 'Trap kits are armed with their code, not redeemed with a photo.'
        : 'That is not a kind of card you can redeem.'
    );
  }

  const db = admin.firestore();
  const gameRef = db.collection('games').doc(gameId);

  const [memberSnap, gameSnap] = await Promise.all([
    gameRef.collection('members').doc(uid).get(),
    gameRef.get(),
  ]);
  // #109: crew hold cards to hand out, not to spend. Redemption is a player action.
  if (!memberSnap.exists || !isPlayerRole(memberSnap.data()?.role)) {
    throw new functions.https.HttpsError(
      'permission-denied', 'Only a player in this game can redeem a card.'
    );
  }
  if (!gameSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'That game no longer exists.');
  }
  const game = gameSnap.data() as admin.firestore.DocumentData;
  const phase = resolvePhase(game);
  // `endgame` counts as play, for the same reason #97 accepts it: it is a labelled stretch
  // of the same live game, and refusing would strand a card found in the last twenty minutes.
  if (phase !== 'play' && phase !== 'endgame') {
    throw new functions.https.HttpsError('failed-precondition', 'The game is not running.');
  }

  const playerName = (memberSnap.data()?.displayName as string) || 'Player';
  const itemRef = gameRef.collection('items').doc(`${kind}_${number}`);
  const redemptionRef = gameRef.collection('redemptions').doc(`${uid}_${kind}_${number}`);

  /**
   * The registry check, when there is a registry (#105).
   *
   * A game that never imported one still works: the card is taken on trust and the GM
   * judges the photo, exactly as they did on Day 1. What the registry adds is refusing a
   * number that was never printed, and refusing one that is already spent — the second is
   * the load-bearing one, since a photo of a card can be sent twice.
   */
  const itemSnap = await itemRef.get();
  const registryExists = !(await gameRef.collection('items')
    .where('kind', '==', kind).limit(1).get()).empty;

  if (registryExists && !itemSnap.exists) {
    throw new functions.https.HttpsError(
      'not-found', `No ${kind} card numbered ${number} exists in this game.`
    );
  }
  if (itemSnap.exists && itemSnap.data()?.consumedAt) {
    throw new functions.https.HttpsError(
      'failed-precondition', `That ${kind} card has already been used.`
    );
  }

  // A medkit is only worth spending against something. Checked here rather than at review
  // so the player finds out while they are still holding the card, not afterwards.
  if (targetObligationId) {
    const ob = await gameRef.collection('obligations').doc(targetObligationId).get();
    if (!ob.exists || ob.data()?.playerId !== uid) {
      throw new functions.https.HttpsError('not-found', 'That is not one of your deadlines.');
    }
    if (ob.data()?.status !== 'open') {
      throw new functions.https.HttpsError(
        'failed-precondition', 'That deadline is no longer open.'
      );
    }
  }

  await redemptionRef.set({
    playerId: uid,
    playerName,
    kind,
    number,
    photoUrl,
    targetObligationId: targetObligationId || null,
    status: 'pending',
    submittedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Tell the GM there is something to look at — a redemption is a *request*, and unlike a
  // ration it is blocking something the player is waiting on.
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
    await sendClassPush(
      recipients, 'gm-message',
      '🎟️ Card to review',
      `${playerName} redeemed ${kind} ${number}`,
      'arrivals'
    );
  } catch (err) {
    functions.logger.error('[redemptions] submit notify failed', { gameId, uid, err });
  }

  return { ok: true };
});

/**
 * A GM approves or rejects a redemption.
 *
 * Approval is the only thing that spends the card and the only thing that cancels an
 * obligation — both in one transaction with the status flip, so a card cannot be marked
 * spent by a review that then fails, and an obligation cannot be cancelled twice by a
 * double-tap.
 */
export const reviewRedemption = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  const uid = context.auth.uid;
  const gameId = String(data?.gameId ?? '').trim();
  const redemptionId = String(data?.redemptionId ?? '').trim();
  const status = String(data?.status ?? '').trim();
  const rejectReason = data?.rejectReason != null ? String(data.rejectReason).trim() : '';

  if (!gameId || !redemptionId || (status !== 'valid' && status !== 'rejected')) {
    throw new functions.https.HttpsError('invalid-argument', 'A game, a card and a verdict are required.');
  }

  const db = admin.firestore();
  const gameRef = db.collection('games').doc(gameId);

  const gm = await gameRef.collection('members').doc(uid).get();
  if (!gm.exists || gm.data()?.role !== 'gm') {
    throw new functions.https.HttpsError('permission-denied', 'Only a GM can review a card.');
  }
  const gmName = (gm.data()?.displayName as string) || 'A GM';

  const redemptionRef = gameRef.collection('redemptions').doc(redemptionId);

  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(redemptionRef);
    if (!snap.exists) {
      throw new functions.https.HttpsError('not-found', 'That card is no longer here.');
    }
    const r = snap.data() as admin.firestore.DocumentData;
    // A verdict already given is not re-given: a second approval would spend a second card
    // and could cancel a second obligation.
    if (r.status !== 'pending') {
      throw new functions.https.HttpsError(
        'failed-precondition', 'That card has already been reviewed.'
      );
    }

    tx.update(redemptionRef, {
      status,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
      reviewedBy: uid,
      rejectReason: status === 'rejected' ? (rejectReason || null) : null,
    });

    if (status === 'valid') {
      // Spend the card. `set(merge)` because the registry is optional — a game without one
      // still redeems, and this row simply starts existing.
      tx.set(
        gameRef.collection('items').doc(`${r.kind}_${r.number}`),
        {
          kind: r.kind,
          number: r.number,
          consumedAt: admin.firestore.FieldValue.serverTimestamp(),
          consumedBy: r.playerId,
          consumedByName: r.playerName ?? null,
          redemptionId,
        },
        { merge: true }
      );
    }

    return {
      playerId: r.playerId as string,
      playerName: (r.playerName as string) ?? 'A player',
      kind: r.kind as string,
      number: r.number as string,
      targetObligationId: (r.targetObligationId as string | null) ?? null,
    };
  });

  /**
   * Cancel the obligation the card was spent on — *"can be cancelled by a medkit"*, which
   * every one of those four Day 1 hazard texts promised and the app never delivered.
   *
   * Outside the transaction because `cancelObligation` re-reads and refuses anything that
   * is no longer open, which is its own guard; and because a redemption that was correctly
   * approved must not be rolled back if the deadline expired a second earlier. The player
   * is told either way.
   */
  let cancelled = false;
  if (status === 'valid' && outcome.targetObligationId) {
    cancelled = await cancelObligation(db, gameId, outcome.targetObligationId, {
      userId: uid, name: gmName,
    });
    if (cancelled) await redemptionRef.update({ cancelledObligation: true });
  }

  // Tell the player, since they are standing there waiting on a verdict.
  try {
    const member = await gameRef.collection('members').doc(outcome.playerId).get();
    const token = member.data()?.fcmToken as string | undefined;
    const body = status === 'valid'
      ? cancelled
        ? `Your ${outcome.kind} was accepted — your deadline is cancelled.`
        : `Your ${outcome.kind} was accepted.`
      : `Your ${outcome.kind} was rejected${rejectReason ? `: ${rejectReason}` : '.'}`;

    await Promise.allSettled([
      gameRef.collection('broadcasts').add({
        kind: 'gm-message',
        message: body,
        targetPlayerId: outcome.playerId,
        pushed: true, // pushed below, so onBroadcastCreate skips it
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      }),
      token
        ? sendClassPush(
            [{
              fcmToken: token,
              mutedNotifications: (member.data()?.mutedNotifications as string[] | undefined) ?? null,
              stealthNotifications: (member.data()?.stealthNotifications as boolean | undefined) ?? null,
            }],
            'gm-message',
            status === 'valid' ? '✅ Card accepted' : '❌ Card rejected',
            body,
            'broadcasts'
          )
        : Promise.resolve(),
    ]);
  } catch (err) {
    functions.logger.error('[redemptions] review notify failed', { gameId, redemptionId, err });
  }

  return { ok: true, cancelledObligation: cancelled };
});
