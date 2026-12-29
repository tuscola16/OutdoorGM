import { Platform } from 'react-native';
import { getApp } from '@react-native-firebase/app';
import { getAuth, connectAuthEmulator } from '@react-native-firebase/auth';
import { initializeFirestore, connectFirestoreEmulator } from '@react-native-firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from '@react-native-firebase/functions';
import { getMessaging } from '@react-native-firebase/messaging';
import { getStorage, connectStorageEmulator } from '@react-native-firebase/storage';
import { initAppCheck } from './appCheck';

// Attest this app to the Firebase backend as early as possible (fire-and-forget;
// initAppCheck never throws). Must happen before callable functions / Firestore
// requests so a token is attached once App Check enforcement is enabled.
initAppCheck();

const app = getApp();

// `ignoreUndefinedProperties` drops `undefined` fields instead of throwing on writes.
// Without it, calling setDoc/updateDoc with any undefined value (e.g. an absent fcmToken
// when FCM is unavailable) throws and aborts the whole write — which silently dropped
// member docs and made games disappear from "My Games".
//
// `persistence: true` is the RN-Firebase default, set explicitly for #4 (offline /
// poor-signal resilience): location, ration-doc, and SOS writes are applied to the
// on-device cache immediately and the SDK flushes them to the server when connectivity
// returns — so a dead zone never silently drops a fix or a safety alert. The one write
// the SDK can't queue is the ration *photo* upload (Firebase Storage), which has its own
// durable retry in services/rationQueue.ts.
//
// Must be `initializeFirestore` rather than `getFirestore` — settings can only be applied
// at initialization, so this module has to be the first to touch Firestore.
export const db = initializeFirestore(app, {
  ignoreUndefinedProperties: true,
  persistence: true,
});

export const auth = getAuth(app);
export const functions = getFunctions(app);
export const messaging = getMessaging(app);
export const storage = getStorage(app);

if (__DEV__ && process.env.EXPO_PUBLIC_USE_EMULATOR === 'true') {
  // The emulators run on the dev machine. How the app reaches that machine depends
  // on where the app runs:
  //   - iOS simulator  → shares the host network, so 'localhost' works
  //   - Android emulator → host loopback is exposed as 10.0.2.2 (NOT localhost,
  //     which would point at the emulated device itself)
  //   - Physical device → must use the dev machine's LAN IP; set
  //     EXPO_PUBLIC_EMULATOR_HOST=192.168.x.x when starting Metro
  const host =
    process.env.EXPO_PUBLIC_EMULATOR_HOST ||
    (Platform.OS === 'android' ? '10.0.2.2' : 'localhost');
  connectAuthEmulator(auth, `http://${host}:9099`);
  connectFirestoreEmulator(db, host, 8080);
  connectFunctionsEmulator(functions, host, 5001);
  connectStorageEmulator(storage, host, 9199);
}

export const Collections = {
  USERS: 'users',
  GAMES: 'games',
  /** GM and crew join codes, keyed by game id. GM-readable, server-written. */
  GAME_SECRETS: 'gameSecrets',
  CHECKPOINTS: 'checkpoints',
  RUNBOOK: 'runbook',
  /** #117: GM authoring metadata — named tag sets over the runbook. Web GM edit views
   *  only; the mobile app does not read it yet. */
  STORYLINES: 'storylines',
  MEMBERS: 'members',
  LOCATIONS: 'locations',
  ARRIVALS: 'arrivals',
  BROADCASTS: 'broadcasts',
  RATIONS: 'rations',
  SCHEDULED_EVENTS: 'scheduledEvents',
  MARKERS: 'markers',
  /** #88: the player-readable roster projection. Server-written; never client-writable. */
  ROSTER: 'roster',
  /** #105: the numbered-card registry — every printed card. GM-only, never player-readable. */
  ITEMS: 'items',
  /** #67/#73: per-player/per-entry trip latches. GM-readable; the alerts feed (#83). */
  /** #104: player obligations — server-written, player reads their own. */
  OBLIGATIONS: 'obligations',
  /** #106: card redemptions — created only by the submitRedemption callable. */
  REDEMPTIONS: 'redemptions',
  /** #111: the numbered rulebook. All members read; GM writes. */
  RULES: 'rules',
  /** #112: the after-action report — one doc, `summary/report`. GM-readable. */
  SUMMARY: 'summary',
  ENTRY_TRIPS: 'entryTrips',
} as const;
