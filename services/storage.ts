import { ref as storageRef, putFile, getDownloadURL } from '@react-native-firebase/storage';
import { storage } from './firebase';

/**
 * Upload a ration-card photo to Firebase Storage and return its download URL
 * (Rules 6–9). The path is deterministic per player + eat window
 * (games/{gameId}/rations/{playerId}/{intervalIndex}.jpg) so re-submitting within
 * the same window overwrites the previous file rather than piling up orphans.
 *
 * Storage access is governed by storage.rules: a player may write only their own
 * path while an active member; GMs and the owning player may read it.
 */
export async function uploadRationPhoto(
  gameId: string,
  playerId: string,
  intervalIndex: number,
  localUri: string,
  /**
   * #104: which meal of the window this is. 0 is the ordinary single ration and keeps the
   * original path exactly, so nothing about an existing game changes; a `rations`
   * obligation asking for two puts the second at `{interval}_1.jpg`. Storage rules match
   * on `{fileName}`, so the extra suffix needs no rules change.
   */
  sequence = 0
): Promise<string> {
  const name = sequence === 0 ? `${intervalIndex}` : `${intervalIndex}_${sequence}`;
  const ref = storageRef(storage, `games/${gameId}/rations/${playerId}/${name}.jpg`);
  // Set contentType explicitly: putFile doesn't always infer it from the camera's
  // cache file, and an unset contentType trips the Storage rules' image check.
  await putFile(ref, localUri, { contentType: 'image/jpeg' });
  return getDownloadURL(ref);
}

/**
 * Upload a card-redemption photo (ROADMAP #106) and return its download URL.
 *
 * Same shape and same rules as `uploadRationPhoto` above — this loop *is* the ration loop,
 * generalized from one item kind to four. The path is deterministic per card, so a player
 * retaking a blurred photo of the same medkit overwrites it rather than orphaning the first.
 */
export async function uploadRedemptionPhoto(
  gameId: string,
  playerId: string,
  kind: string,
  number: string,
  localUri: string
): Promise<string> {
  const ref = storageRef(
    storage,
    `games/${gameId}/redemptions/${playerId}/${kind}_${number}.jpg`
  );
  await putFile(ref, localUri, { contentType: 'image/jpeg' });
  return getDownloadURL(ref);
}
