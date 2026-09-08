import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { isPlayerRole } from './roles';
import { satisfyRationObligations, requiredRationCount } from './obligations';

// Server-authoritative ration submission (ROADMAP #68). Moving the submission behind a
// callable lets us enforce **unique ration card numbers** at write time — a rule the
// Firestore security rules can't express (they can't scan the collection for a duplicate).
// With `config.enforceUniqueRationCards` on, a card number already in use by *another*
// player (in a non-rejected submission) is rejected with `already-exists` so the dupe never
// lands; the GM "reused" flag stays as a backstop. The same player re-submitting the same
// card for the same window is idempotent (deterministic `${uid}_${interval}` doc id).

/** Resolve a game's phase, defaulting legacy games (no `phase`) to play/results by status. */
function resolvePhase(game: admin.firestore.DocumentData | undefined): string {
  if (!game) return 'setup';
  if (game.phase) return game.phase as string;
  return game.status === 'ended' ? 'results' : 'play';
}

export const submitRation = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be signed in.');
  }
  const uid = context.auth.uid;
  const gameId = String(data?.gameId ?? '').trim();
  const intervalIndex = Number(data?.intervalIndex);
  const photoUrl = String(data?.photoUrl ?? '').trim();
  const cardNumber = data?.cardNumber != null ? String(data.cardNumber).trim() : '';
  const displayName = String(data?.displayName ?? '').trim();

  if (!gameId || !Number.isInteger(intervalIndex) || intervalIndex < 0 || !photoUrl) {
    throw new functions.https.HttpsError('invalid-argument', 'A game id, interval, and photo are required.');
  }

  const db = admin.firestore();
  const gameRef = db.collection('games').doc(gameId);

  // The caller must be a non-GM member of a game that's in play.
  const memberSnap = await gameRef.collection('members').doc(uid).get();
  // #109: crew do not eat. They are not in the game, so a ration from one is nonsense
  // the GM would have to review — and it would count toward the supply forecast.
  if (!memberSnap.exists || !isPlayerRole(memberSnap.data()?.role)) {
    throw new functions.https.HttpsError('permission-denied', 'Only a player in this game can submit a ration.');
  }
  const member = memberSnap.data() as admin.firestore.DocumentData;

  const gameSnap = await gameRef.get();
  if (!gameSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'That game no longer exists.');
  }
  const game = gameSnap.data() as admin.firestore.DocumentData;
  if (resolvePhase(game) !== 'play') {
    throw new functions.https.HttpsError('failed-precondition', 'The game is not in play.');
  }

  // Default true (matches BASE_GAME_CONFIG.enforceUniqueRationCards).
  const enforceUnique = game.config?.enforceUniqueRationCards ?? true;
  const playerName = (member.displayName as string) || displayName || 'Player';
  const rationsCol = gameRef.collection('rations');

  /**
   * #104: which slot this submission takes for the window.
   *
   * Ordinarily a player eats once per window, and the id is `${uid}_${interval}` — the
   * deterministic id that makes a re-submit idempotent, which is why slot 0 keeps exactly
   * that shape and legacy games are untouched.
   *
   * An obligation can ask for more (*"you will have to eat two rations during this time
   * interval"*), and a second meal needs a second document. `sequence` is client-supplied
   * because the client also owns the Storage path the photo went to — the two must agree,
   * and having the server pick a slot the client couldn't predict would put the photo and
   * the record in different places. It is bounded by what is actually owed, so a client
   * cannot invent extra submissions to dodge the uniqueness check.
   */
  const requestedSeq = Number.isInteger(Number(data?.sequence)) ? Number(data.sequence) : 0;
  const rationRef = rationsCol.doc(
    requestedSeq === 0 ? `${uid}_${intervalIndex}` : `${uid}_${intervalIndex}_${requestedSeq}`
  );

  if (requestedSeq < 0) {
    throw new functions.https.HttpsError('invalid-argument', 'That is not a valid ration slot.');
  }
  if (requestedSeq > 0) {
    // Re-submitting a slot that already exists is always allowed — that is the whole point
    // of a deterministic id, and a player retaking a blurred photo must not be refused
    // because the obligation it belonged to has since been satisfied or has expired.
    // A *new* slot is bounded by what is currently owed.
    const [alreadyThere, owed] = await Promise.all([
      rationRef.get(),
      requiredRationCount(db, gameId, uid, intervalIndex),
    ]);
    if (!alreadyThere.exists && requestedSeq >= owed) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        owed > 1
          ? `You owe ${owed} rations this window, and that is not one of them.`
          : 'You only owe one ration this window.'
      );
    }
  }

  await db.runTransaction(async (tx) => {
    // All reads before writes. Uniqueness check: any non-rejected submission for this game
    // with the same card number, by a *different* player, blocks the write (#68/Rule 6).
    if (enforceUnique && cardNumber) {
      const dupSnap = await tx.get(rationsCol.where('cardNumber', '==', cardNumber));
      const conflict = dupSnap.docs.some(
        (d) => d.data().playerId !== uid && d.data().status !== 'rejected'
      );
      if (conflict) {
        throw new functions.https.HttpsError(
          'already-exists',
          'That ration card number is already in use by another player. Use a different card.'
        );
      }
    }
    tx.set(rationRef, {
      playerId: uid,
      playerName,
      intervalIndex,
      photoUrl,
      cardNumber: cardNumber || null,
      status: 'pending',
      submittedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  /**
   * #104: close any `rations` obligation this window's submissions now satisfy.
   *
   * Counted here rather than inside the transaction: the write has already landed, and an
   * obligation is an *addition* to the ration loop — a failure closing one must never fail
   * the submission the player just made in the field.
   *
   * A pending submission counts. The obligation is "eat, and show me", and the GM's review
   * is a separate judgement — holding a player on a clock while their photo sits in a
   * queue would punish them for the GM's response time.
   */
  try {
    const mine = await rationsCol.where('playerId', '==', uid).get();
    const validCount = mine.docs.filter(
      (d) => d.data().intervalIndex === intervalIndex && d.data().status !== 'rejected'
    ).length;
    await satisfyRationObligations(db, gameId, uid, intervalIndex, validCount);
  } catch (err) {
    functions.logger.error('[rations] obligation check failed', { gameId, uid, err });
  }

  return { ok: true };
});
