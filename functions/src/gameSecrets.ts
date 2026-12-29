import * as admin from 'firebase-admin';

/**
 * The GM and crew join codes, held at `gameSecrets/{gameId}` rather than on the game doc.
 *
 * Every member reads the game doc, and Firestore rules can't hide a single field, so a code
 * stored there is a code every player holds — and the GM code turns any second account into a
 * Game Master. `playerCode` stays on the game doc: a player who can read it already used it.
 *
 * Top-level rather than a subcollection so `joinGameByCode` can look a code up with an
 * ordinary query instead of a collection-group index. The price is that a recursive delete of
 * the game doesn't reach it, which is what `hardDeleteGame` is for.
 */
export const GAME_SECRETS = 'gameSecrets';

/** Delete a game, everything under it, and its codes. The only way a game should be hard-deleted. */
export async function hardDeleteGame(
  db: admin.firestore.Firestore,
  gameRef: admin.firestore.DocumentReference
): Promise<void> {
  // Codes last: if the recursive delete throws, a retry still finds a complete game.
  await db.recursiveDelete(gameRef);
  await db.collection(GAME_SECRETS).doc(gameRef.id).delete();
}
