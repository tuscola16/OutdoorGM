import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { getStorage, connectStorageEmulator } from 'firebase/storage';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);

// `ignoreUndefinedProperties` mirrors the mobile app (services/firebase.ts): it
// drops undefined fields instead of throwing on writes, so an absent optional
// field (e.g. fcmToken) never aborts a whole document write.
export const db = initializeFirestore(app, { ignoreUndefinedProperties: true });

export const functions = getFunctions(app);

// #42: arena-overlay image uploads (the only Storage use on web — GMs only).
export const storage = getStorage(app);

if (import.meta.env.VITE_USE_EMULATOR === 'true') {
  // Web runs in the browser on the dev machine, so 'localhost' reaches the
  // emulators directly (no Android 10.0.2.2 indirection needed).
  connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, 'localhost', 8080);
  connectFunctionsEmulator(functions, 'localhost', 5001);
  connectStorageEmulator(storage, 'localhost', 9199);
}

export const Collections = {
  USERS: 'users',
  GAMES: 'games',
  /** GM and crew join codes, keyed by game id. GM-readable, server-written. */
  GAME_SECRETS: 'gameSecrets',
  CHECKPOINTS: 'checkpoints',
  RUNBOOK: 'runbook',
  /** #117: GM authoring metadata — named tag sets over the runbook. GM-only. */
  STORYLINES: 'storylines',
  MEMBERS: 'members',
  LOCATIONS: 'locations',
  ARRIVALS: 'arrivals',
  BROADCASTS: 'broadcasts',
  RATIONS: 'rations',
  SCHEDULED_EVENTS: 'scheduledEvents',
  MARKERS: 'markers',
  /** #105: the numbered-card registry. GM-only. */
  OBLIGATIONS: 'obligations',
  REDEMPTIONS: 'redemptions',
  /** #111: the numbered rulebook. All members read; GM writes. */
  RULES: 'rules',
  /** #112: the after-action report — one doc, `summary/report`. GM-readable. */
  SUMMARY: 'summary',
  ITEMS: 'items',
  ENTRY_TRIPS: 'entryTrips',
} as const;
