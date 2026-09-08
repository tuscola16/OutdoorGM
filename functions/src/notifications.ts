import * as admin from 'firebase-admin';

/**
 * ROADMAP #87: the kinds of push this app sends. Mirrors `NotificationClass` in
 * types/index.ts (functions/ can't import the shared types).
 */
export type NotificationClass =
  | 'arrival' | 'hazard' | 'boon' | 'gm-message' | 'death' | 'winner'
  | 'ration' | 'sos' | 'boundary' | 'runsheet' | 'media';

/** A push target and the classes they've muted. Read off the member doc (#87). */
export interface PushRecipient {
  fcmToken?: string | null;
  mutedNotifications?: string[] | null;
  /** #114: deliver quietly — vibrate for critical classes, silent for the rest. */
  stealthNotifications?: boolean | null;
}

/**
 * ROADMAP #114: classes that still buzz through a stealthed phone. Mirrors
 * `STEALTH_CRITICAL_NOTIFICATIONS` in types/index.ts (functions/ can't import them).
 *
 * The test is "would you want to be interrupted mid-hide for this?" — a safety alert, a
 * hazard that just hit you, a death, leaving the play area. The chatter that gave players
 * away is what goes silent.
 */
const STEALTH_CRITICAL = new Set<NotificationClass>(['sos', 'hazard', 'death', 'boundary']);

/**
 * Send a class of push to a set of recipients, **honoring each one's mute preferences**
 * (ROADMAP #87).
 *
 * The filter is server-side because muting has to work while the app is closed — a
 * client-side filter would only ever hide a banner that had already buzzed the phone.
 *
 * **`'sos'` is never filtered.** A safety alert is not mutable, and this is the enforcement
 * that makes that true regardless of what any client wrote: even a member doc that somehow
 * carries `'sos'` in its muted list still gets the alert.
 */
export async function sendClassPush(
  recipients: PushRecipient[],
  cls: NotificationClass,
  title: string,
  body: string,
  channelId = 'arrivals'
): Promise<void> {
  const allowed = recipients
    .filter((r) => cls === 'sos' || !(r.mutedNotifications ?? []).includes(cls));

  /**
   * #114: stealth recipients are sent separately, because the channel and the sound are
   * per-*recipient* while one multicast carries one payload.
   *
   * Two sends rather than one is the honest cost of a per-player setting on a per-message
   * transport. In practice one of the two groups is almost always empty, and `sendPushToTokens`
   * returns immediately on an empty token list.
   */
  const loud: string[] = [];
  const quiet: string[] = [];
  for (const r of allowed) {
    if (!r.fcmToken) continue;
    (r.stealthNotifications === true ? quiet : loud).push(r.fcmToken);
  }

  await Promise.all([
    sendPushToTokens(loud, title, body, channelId),
    sendPushToTokens(
      quiet, title, body,
      // A critical class still buzzes; anything else lands silently in the shade.
      STEALTH_CRITICAL.has(cls) ? 'critical-silent' : 'quiet',
      STEALTH_CRITICAL.has(cls) ? 'vibrate' : 'silent'
    ),
  ]);
}

/** Send a high-priority push to a set of FCM tokens. Logs (does not throw) on
 * failure so callers can fire-and-forget. `channelId` selects the Android channel. */
export async function sendPushToTokens(
  tokens: string[],
  title: string,
  body: string,
  channelId = 'arrivals',
  /**
   * #114: how loud. `loud` is the default and the pre-#114 behaviour exactly. `vibrate`
   * buzzes with no sound (the critical classes on a stealthed phone); `silent` does
   * neither, landing in the shade to be found when the player next looks.
   */
  loudness: 'loud' | 'vibrate' | 'silent' = 'loud'
): Promise<void> {
  if (tokens.length === 0) return;

  const audible = loudness === 'loud';
  const message: admin.messaging.MulticastMessage = {
    notification: { title, body },
    android: {
      // `priority: high` wakes a Dozing/backgrounded device to deliver now rather
      // than batching to the next maintenance window — checkpoint/GM alerts are
      // time-critical. TTL caps how stale a queued alert may get (1h) so a brief
      // dead zone doesn't drop it, but an hours-late alert is never shown.
      priority: 'high',
      ttl: 60 * 60 * 1000,
      notification: {
        // #114: omitted entirely when not audible. On O+ the channel decides anyway (the
        // stealth channels are created without sound), but pre-O devices read this field,
        // and a `sound` on a "quiet" push is exactly the thing rule 27 warned about.
        ...(audible ? { sound: 'default' } : {}),
        channelId,
        // Heads-up banner + full content on the lock screen (pre-O devices read
        // `priority`; O+ devices read the channel importance, set MAX in _layout).
        // A silent push drops to `default` so it doesn't shove a banner over the map of
        // someone who is hiding — the whole point is that it waits to be found.
        priority: loudness === 'silent' ? 'default' : 'max',
        visibility: 'public',
        defaultVibrateTimings: loudness !== 'silent',
      },
    },
    apns: {
      headers: {
        // priority 10 = deliver immediately (not throttled like a background push);
        // push-type `alert` so iOS shows it on the lock screen without opening the app.
        'apns-priority': '10',
        'apns-push-type': 'alert',
      },
      payload: {
        aps: {
          // #114, the iOS half. There are no channels here, so loudness is per-message:
          // dropping `sound` is what makes it silent, and `interruption-level` is what
          // decides whether it breaks through a Focus mode. `time-sensitive` for the
          // critical classes (they are), `passive` for the chatter (it can wait for the
          // player to look).
          ...(audible ? { sound: 'default' } : {}),
          'interruption-level':
            loudness === 'silent' ? 'passive'
              : loudness === 'vibrate' ? 'time-sensitive'
                : 'active',
          badge: 1,
        },
      },
    },
    tokens,
  };

  try {
    const response = await admin.messaging().sendEachForMulticast(message);
    if (response.failureCount > 0) {
      const failed = response.responses
        .map((r, i) => (r.success ? null : tokens[i]))
        .filter(Boolean);
      console.warn('Failed FCM tokens:', failed);
    }
  } catch (err) {
    console.error('FCM send error:', err);
  }
}

/** Back-compat wrapper used by the geofence arrival path. */
export async function sendArrivalPushNotifications(
  tokens: string[],
  title: string,
  body: string
): Promise<void> {
  await sendPushToTokens(tokens, title, body, 'arrivals');
}
