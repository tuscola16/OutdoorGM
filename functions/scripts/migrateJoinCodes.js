/* eslint-disable */
/**
 * ONE-TIME migration: move `gmCode`/`crewCode` off every game doc (readable by all members)
 * into the GM-only `gameSecrets/{gameId}`. The codes themselves don't change.
 *
 * Run AFTER deploying the rules, functions and web dashboard: older versions of those only
 * look on the game doc. Safe to re-run; a game that has already moved is skipped.
 *
 *   GOOGLE_APPLICATION_CREDENTIALS=./sa.json node functions/scripts/migrateJoinCodes.js --dry
 *   ...then again without --dry to write.
 */
const admin = require('firebase-admin');

admin.initializeApp();
const db = admin.firestore();
const DRY = process.argv.includes('--dry');

(async () => {
  const games = await db.collection('games').get();
  let moved = 0;
  for (const { ref, id } of games.docs) {
    const didMove = await db.runTransaction(async (tx) => {
      const { gmCode, crewCode } = (await tx.get(ref)).data() || {};
      if (!gmCode && !crewCode) return false;
      if (DRY) return true;
      tx.set(
        db.collection('gameSecrets').doc(id),
        { ...(gmCode ? { gmCode } : {}), ...(crewCode ? { crewCode } : {}) },
        { merge: true }
      );
      const gone = admin.firestore.FieldValue.delete();
      tx.update(ref, { gmCode: gone, crewCode: gone });
      return true;
    });
    if (didMove) { moved++; console.log(`${DRY ? '[DRY] would move' : 'moved'} ${id}`); }
  }
  console.log(`${DRY ? '[DRY] ' : ''}Done. ${moved} of ${games.size} game(s).`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
