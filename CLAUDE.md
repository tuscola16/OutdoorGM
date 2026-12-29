# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Outdoor GM** is a real-time GPS location-sharing game app for iOS and Android built with React Native + Expo. Game Masters watch all players on a live map and receive instant alerts when players reach checkpoints. Players share their location but see only themselves on a mini-map.

- **Platform**: React Native (Expo managed workflow with custom dev client)
- **Language**: TypeScript (strict mode)
- **Backend**: Firebase (Auth, Firestore, Cloud Functions, Cloud Messaging)
- **Maps**: Google Maps (via react-native-maps)
- **Location**: Background GPS tracking (expo-location + expo-task-manager)
- **Notifications**: Push (FCM) and SMS (Twilio, optional)

## Roadmap

When the user refers to **"the roadmap,"** they mean this pair of files at the repo root —
always consult both:

- **[ROADMAP.md](ROADMAP.md)** — the enhancement roadmap: outstanding work only, organized
  by criticality tier (P0–P3) plus a "Safety nets & invariants" section and a dated
  **"Field-test findings"** section for playtest defects. Items carry **stable numbers**
  (`#1`–`#N`); landed items are removed but their numbers are never reused. When an item is
  built, mark it (a `> **Built:**` note or move it to the "built and removed" callouts) rather
  than deleting the context.
- **[ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md)** — the **roadmap schema**: implementation-ready
  data-model/Firestore-schema detail for each roadmap item, keyed by the same stable `#`/`§`
  numbers. It extends `types/index.ts` and the `Collections` map in `services/firebase.ts`; new
  fields are optional so legacy games keep working.

Companion context: [COMPETITIVE_ANALYSIS.md](COMPETITIVE_ANALYSIS.md) explains the prioritization.
Keep the two roadmap files in sync — a roadmap item and its schema share one number.
[GAME_IDEAS.md](GAME_IDEAS.md) is a separate idea log for **future games** (formats, traps,
locations, physical staging) — a design scratchpad, not a build queue.

## Quick Commands

> **Starting the app:** see [RUNNING.md](RUNNING.md) for the full local-dev guide
> (env vars, the prebuilt dev client, prebuild + native run, and the Firebase
> emulators). The app uses native modules and **cannot run in Expo Go**.

```bash
# Install dependencies (includes functions/)
npm install
cd functions && npm install && cd ..

# Development (requires a custom dev client — see RUNNING.md)
npx expo start --dev-client   # Start Metro against an installed dev client (loads .env)
npm run android               # Build & run the native Android app locally
npm run ios                   # Build & run on the iOS simulator (macOS only)
npm run lint                  # Run ESLint

# Firebase & Cloud Functions
firebase deploy --only firestore        # Deploy Firestore rules & indexes
firebase deploy --only functions        # Deploy Cloud Functions

# EAS Build (build a custom dev client / release artifact in the cloud)
eas login
eas build --profile development --platform android   # or ios
```

## Architecture

### Routing & Navigation

Uses **Expo Router** (file-based) with group-based layout structure:

```
app/
├── _layout.tsx                # Root layout: AuthProvider + GameProvider + notifications setup
├── index.tsx                  # Auth routing: redirects to /(auth) or /(app)
├── (auth)/
│   ├── _layout.tsx           # Auth Stack layout
│   └── login.tsx             # Email/password auth
└── (app)/
    ├── _layout.tsx           # App Stack layout: FCM token setup
    ├── games.tsx             # List user's games (player or GM)
    ├── join.tsx              # Join game by code
    ├── profile.tsx           # User profile & settings
    ├── player/
    │   └── game.tsx          # Player view: mini-map of own location
    └── gm/
        ├── create.tsx        # Create game
        └── [gameId]/
            ├── index.tsx     # GM main map view
            ├── players.tsx   # List game members
            └── checkpoints.tsx # Manage checkpoints
```

**Key routing pattern**: On successful sign-in or account creation, `login.tsx` navigates directly to `/(app)/games` via `router.replace`. The root `index.tsx` serves as an initial gate on cold launch — it redirects based on `user` and `loading` state from `AuthContext`. The `(app)/_layout.tsx` guards against unauthenticated access by redirecting to `/(auth)/login` if the user is null.

**Important**: `getMyGames()` uses a `collectionGroup` query on the `userId` **field** (not `FieldPath.documentId()`) in the `members` subcollection. The `userId` field must be written to every member document and a collection-group-scoped index must exist for it (see `firestore.indexes.json`).

### State Management

Two React Context providers in root layout:

1. **AuthContext** (`context/AuthContext.tsx`)
   - Manages: `user` (Firebase Auth), `profile` (Firestore UserProfile doc), `loading`, `signOut`, `updateProfile`
   - Subscribes to `auth().onAuthStateChanged()` and ensures user profile document exists in Firestore
   - Used by: `useAuth()` hook (required in all authenticated screens)

2. **GameContext** (`context/GameContext.tsx`)
   - Manages: `game`, `myRole` ('player'|'gm'), `checkpoints`, `members`, `playerLocations`, `arrivals`, `loadGame()`, `clearGame()`
   - Subscribes to multiple Firestore collections when a game is loaded
   - Used by: `useGame()` hook (call `loadGame(gameId, role)` to switch games)
   - **Note**: GMs see `members` and `playerLocations`; players see neither

### Firebase Integration

**Collections** (defined in `services/firebase.ts`):

```
users/{userId}
  email, displayName, fcmToken, createdAt

games/{gameId}
  name, playerCode, creatorId, status ('active'|'ended'),
  phase ('setup'|'lobby'|'play'|'results'), rules?, boundary? ({minLat,maxLat,minLng,maxLng}),
  startedAt?, endedAt?, createdAt

gameSecrets/{gameId}
  // The join codes players must not see: every member reads the game doc, so never put these
  // there. GM-readable, server-written; hard-delete games via `hardDeleteGame` so it goes too.
  gmCode, crewCode

games/{gameId}/checkpoints/{checkpointId}
  // #60: identity + visibility only — all behavior lives in `runbook` (below).
  name, icon, latitude, longitude, radius (meters), order (optional),
  visibility ('hidden'|'shown'|'shown-on-trigger'), reveal?, revealedAt?, revealedTo?

games/{gameId}/runbook/{entryId}
  // #60: the behavior attached to a checkpoint. GM-only; a checkpoint owns 0..N entries.
  // On a crossing the geofence delivers the single highest-`priority` matching entry.
  checkpointId, name, priority, trigger ('fixed-order'|'always-on'|'timed'|'gm-prompted'),
  effect ({ kind: 'hazard'|'boon'|'notify'|'gm-notify', message?, audience? }),
  queueSlots? (fixed-order), startAt?/endAt? (timed), firedAt? (gm-prompted),
  playerIds? (#80: only these players trip it), revealOnFire? (#80: 'none'|'triggerer'|
  'targeted'|'all' — reveal the checkpoint's marker when the entry fires), createdAt

games/{gameId}/members/{userId}
  userId, role ('player'|'gm'), displayName, email, fcmToken, out?, outAt?, archived?, joinedAt
  // `archived` is a per-member flag the user sets to hide a *finished* game from
  // their own "My Games" list; it does not affect other members' views.

games/{gameId}/locations/{userId}
  userId, displayName, latitude, longitude, accuracy, heading, updatedAt

games/{gameId}/arrivals/{arrivalId}
  playerId, playerName, checkpointId, checkpointName, timestamp, latitude, longitude
```

**Real-time subscriptions**: GameContext sets up Firestore listeners that auto-update state. To avoid stale data, call `loadGame(gameId, role)` when entering a game and `clearGame()` when leaving.

### Background Location & Geofencing

**Location tracking** (`services/locationTask.ts`):
- Uses Expo's `expo-task-manager` to define a background task (`hgl-background-location`) that runs even when app is backgrounded
- Task fires every 10 seconds or 20 meters of movement, uploads to `games/{gameId}/locations/{userId}`
- Started by player when they join a game; stopped when they leave
- Requires foreground + background location permissions (iOS: "Always"; Android: handled by app.json plugin)

**Geofence detection** (`functions/src/geofence.ts`):
- **Server-authoritative**: Cloud Function triggers on every location update and runs Haversine formula against all checkpoints
- On entry (distance < radius), creates an arrival record and triggers notifications
- **Runbook resolution (#60)**: on a confirmed crossing, the function gathers the checkpoint's
  matching `runbook` entries (always-on; timed in-window; fixed-order slot for the arrival ordinal —
  `gm-prompted` never fires on a crossing) and delivers the single **highest-`priority`** effect
  (ties → earliest `createdAt`).
- **Push is trip-gated (#83)**: a crossing that fires nothing still writes its `arrivals` doc,
  but sends **no** push/SMS. Only a crossing that actually trips a runbook entry (`hazard` /
  `boon` / `notify` / `gm-notify`) — or a district trap-withheld note — notifies the GM. The
  GM reads plain "reached <checkpoint>" crossings in the notification feed instead: the web
  sidebar lists alerts only, and the **"See all" modal** (labeled with the arrival count) is
  where checkpoint arrivals live.
- **Per-entry player targeting + reveal (#80)**: an entry with `playerIds` only fires for those
  members — anyone else crossing falls through to the next-highest entry. An entry with
  `revealOnFire` also projects its checkpoint into the player-readable `markers` collection when it
  fires (`triggerer` / `targeted` / `all`), so those players keep seeing the site for the rest of the
  game. Same plumbing as the checkpoint-level reveal — the marker carries name, the GM-chosen
  `icon` key, and location only (never the runbook behavior), so a revealed site shows the player
  the same glyph the GM sees on their map.
- Deduplication: prevents duplicate arrivals for the same player-checkpoint pair within a time window
- GMs only: non-players (GMs) don't trigger checkpoint arrivals even if their location is updated
- **GM-prompted entries** are fired on demand via the `fireRunbookEntry` callable (GM picks targets)

### Game Phases

A game's lifecycle is driven by the `phase` field on the game doc, advanced by the GM:

1. **`setup`** — GM defines the play boundary (`gm/[gameId]/boundary.tsx`, a rectangle
   captured from the current map view), checkpoints, and free-text rules. The game is
   not yet open to players. GM action: **Open to Players** → `lobby`.
2. **`lobby`** — Players join with the player code, name themselves, and see a one-time
   swipeable tutorial (`components/Tutorial.tsx`, which also shows the GM's rules). Players
   wait on a "waiting for the GM" screen; location tracking does **not** start yet.
   GM action: **Start Game** (`startGame()` stamps `startedAt`) → `play`.
3. **`play`** — Tracking starts; players see a live timer (`hooks/useElapsed.ts`) of how
   long they've been playing and an **I'm Out** button (`markPlayerOut()` sets
   `member.out`/`outAt` and stops their tracking). GM sees the live map, alerts, and an
   elapsed timer. GM action: **End Game** (`endGame()` stamps `endedAt`, sets
   `status: 'ended'`) → `results`.
4. **`results`** — Players see how long they played (start → their `outAt` or the game's
   `endedAt`). GM sees per-player times.

Phase transition helpers live in `services/gameService.ts`
(`openLobby`, `reopenSetup`, `startGame`, `endGame`, `updateGameConfig`, `markPlayerOut`).
`gamePhase(game)` resolves the phase, defaulting legacy games (no `phase` field) to
`play` while active and `results` once ended, so older games keep working. `endGame()`
still sets `status: 'ended'`; the `joinGameByCode` Cloud Function only matches active
games, so a finished game can't be joined.

### Game Codes & Joining

- **Player Code** & **GM Code**: 6-character codes (no 0/O/1/I/L to avoid confusion),
  generated **server-side with a CSPRNG** by the `createGame` Cloud Function and checked
  for uniqueness against active games.
- **Codes are secret**: the player code is on the game doc, readable only by members; the GM
  and crew codes are in `gameSecrets/{gameId}`, readable only by GMs. Clients can't query by code.
- **Create flow**: `createGame(name, displayName, fcmToken?)` in `services/gameService.ts`
  calls the `createGame` callable, which writes the game doc + the creator's GM member doc
  atomically (the GM role is never self-assigned by a client).
- **Join flow**: `joinGameByCode(code, displayName, fcmToken?)` calls the `joinGameByCode`
  callable, which resolves the code → game + role server-side, takes `email` from the
  verified auth token, and writes the member doc. Players then wait in the lobby; location
  tracking starts only once the GM moves the game to the `play` phase (see Game Phases).
- **App Check**: `services/appCheck.ts` attests the app to the Firebase backend. Enforcement
  is off until registered in the console (see the `ENFORCE_APP_CHECK` flag in
  `functions/src/games.ts` and the SECURITY notes).

### Notifications

**Push (FCM)**:
- Android: Uses Firebase Cloud Messaging directly
- iOS: Requests permission via `messaging().requestPermission()`, then FCM
- FCM tokens saved to user profile and member records when joining a game
- Cloud Function sends push to all GM FCM tokens in `members` on checkpoint arrival

**SMS (Twilio, optional)**:
- Configured via Firebase Functions config: `twilio.sid`, `twilio.token`, `twilio.from`
- Triggered by same Cloud Function as push notifications
- If Twilio config is missing, app works without SMS (push only)

**Notification handlers**: Set up in `app/_layout.tsx` (Android channel) and `services/notificationService.ts` (foreground handling)

### Rations / meal-photo loop (Rules 6–9)

The survival "heartbeat": every `config.rationIntervalMinutes` window each player
photographs a numbered ration card so the GM can verify they ate, or they risk
starvation.

- **Player** (`components/RationPanel.tsx`, in the play screen): the capture UI is **gated to
  the eat-window** — only the last `config.rationWindowMinutes` of each interval (#21). Before
  then it shows a muted "opens in …" countdown; the player gets a **scheduled local
  notification** the moment the window opens (fires even backgrounded/locked). When open: a
  **live camera-only** capture (`expo-image-picker` → no library picks, anti-cheat; a
  re-entry-guarded permission→launch flow), an optional/required card-number field, and the
  submission status. The photo uploads to **Firebase Storage** (`services/storage.ts`,
  `@react-native-firebase/storage`) at `games/{gameId}/rations/{playerId}/{intervalIndex}.jpg`;
  `submitRation()` then writes the `rations/{playerId}_{intervalIndex}` doc (deterministic id →
  idempotent re-submit).
- **GM review feed**: mobile `app/(app)/gm/[gameId]/rations.tsx` (header button + pending
  badge) and the web `RationsModal`. Photo thumbnails + lightbox, valid/reject
  (`reviewRation()`), a "who hasn't eaten this window" glance, and a reused-card-number
  flag when `enforceUniqueRationCards` is on (**manual** Rule 6 enforcement — the GM
  rejects dupes; there is no automatic uniqueness reject).
- **Enforcement is manual**: there is no scheduled auto-starvation function yet. The GM
  eliminates missed players by hand from the Players list. `rationInterval(game, now)`
  (`services/gameService.ts`) does the window math; `gameConfig()` resolves the ration knobs.
- **Storage access** is governed by `storage.rules` (registered in `firebase.json`): a
  player writes only their own path while an active member; the owning player and GMs read.
  Requires Firebase Storage to be enabled in the console.
- **Auto-cleanup**: the `cleanupRationPhotosOnGameEnd` Cloud Function
  (`functions/src/cleanup.ts`) deletes a game's ration photos when it ends (the game-doc
  `status → 'ended'` transition), so Storage doesn't accumulate a season of meal photos.
  No scheduler needed — the photos only matter during play.

## File Organization

- `app/` — Expo Router screens and layouts
- `context/` — React Context providers (Auth, Game)
- `services/` — Firebase, location, notifications, game logic, error utilities
- `components/ui/` — Reusable UI (Button, Input)
- `types/` — TypeScript type definitions
- `constants/` — Colors, URLs
- `functions/src/` — Firebase Cloud Functions (geofence detection, notifications, SMS)
- `assets/` — Icons, splash images
- `plugins/` — Custom Expo plugins (e.g., Gradle version override for Android)
- `scripts/` — Build-time scripts (e.g., postinstall)
- `web/` — **Desktop web GM dashboard** (Vite + React + Firebase JS SDK + Mapbox GL).
  A standalone app for Game Masters that uses the *same* Firebase backend (project,
  Firestore schema, rules, Cloud Functions) as the mobile app. The data layer mirrors
  `services/` + `context/` but uses the Firebase JS SDK (the RN native modules don't
  run on web). Shares root `types/` via the `@shared` alias. GM-only — no GPS/push.
  See [web/README.md](web/README.md).

## Development Notes

### Testing Firebase Locally

Use Firebase Emulators (enabled via `EXPO_PUBLIC_USE_EMULATOR=true`):
```bash
firebase emulators:start --config firebase.emulator.json
npm start
```

The app connects to all four emulators: auth (9099), Firestore (8080), functions (5001) and
storage (9199). Three traps:
- Put **non-blank** dummies in `functions/.secret.local` (gitignored) — `TWILIO_SID=unset`,
  `TWILIO_TOKEN=unset`, `TWILIO_FROM=unset`. Missing or blank, the emulator fetches the **live** ones.
- Scheduled functions don't run (no pubsub emulator); call `functions/lib/index.js` exports' `.run()`.
- `admin.firestore.FieldValue` is undefined inside the functions emulator (it re-binds
  `admin.firestore` and drops the statics), so callables fail there but work once deployed.

### Testing the Firestore rules

After any change to `firestore.rules`, run this from `web/` (needs Java; boots the emulator itself):
```bash
npm run test:rules
```
The emulators above load the same rules files, so a denied write there is a real denial.

### Custom Dev Client Required

Because of native modules (`@react-native-firebase`), the app **cannot run in Expo Go**. You must:
1. Build once with EAS: `eas build --profile development --platform ios` (or android)
2. Install the resulting `.ipa` or `.apk` on your device
3. Run `npm start` to connect to the dev server

### TypeScript Path Aliases

Configured in `tsconfig.json` and `babel.config.js`:
- `@/*` → root directory
- Use `import { X } from '@/services/firebase'` instead of relative paths

### Key Type Definitions

See `types/index.ts` for:
- `UserProfile`, `Game`, `Checkpoint`, `GameMember`, `PlayerLocation`, `Arrival`
- `UserRole` = 'player' | 'gm'
- `GameStatus` = 'active' | 'ended'

### Color Palette

Defined in `constants/colors.ts`. Use `Colors.primary` (#D4893F), `Colors.background` (#0D0D0D), etc. for consistency.

### Error Handling

Use `friendlyError()` from `services/errorUtils.ts` to convert Firebase error codes into user-facing messages.

## Deployment

### Prerequisites

1. Firebase project with Blaze plan (required for Cloud Functions)
2. Google Maps API keys (Android & iOS)
3. `.firebaserc` pointing to your Firebase project ID
4. Twilio credentials (optional, for SMS)

### Deployment Steps

```bash
# 1. Deploy Firestore + Storage rules & indexes
firebase deploy --only firestore
firebase deploy --only storage          # ration-photo access (enable Storage first)

# 2. Deploy Cloud Functions
cd functions && npm run build && cd ..
firebase deploy --only functions

# 3. Build app (creates EAS-hosted artifact)
eas build --profile production --platform ios     # or android

# 4. Submit to app stores (optional)
eas submit --platform ios     # or android
```

See [RUNNING.md](RUNNING.md) for local-dev startup and [SETUP_ANDROID.md](SETUP_ANDROID.md) for one-time Android SDK/environment setup.

### iOS config gotchas (don't undo these)

These `app.json` choices exist for App Review or build reasons. Verify any change with
`npx expo config --type introspect --json`, which runs the config plugins and shows the
Info.plist that will actually be generated (a full `expo prebuild --platform ios` needs macOS).

- **`@react-native-firebase/auth` is deliberately absent from `plugins`.** Its *only* job is
  adding a phone-auth reCAPTCHA URL scheme, and it hard-throws when `GoogleService-Info.plist`
  has no `REVERSED_CLIENT_ID`. This project has no iOS OAuth client (email/password auth only),
  so Firebase doesn't emit that key — re-adding the plugin fails `expo prebuild`, and therefore
  every iOS EAS build, with "Failed to parse your GoogleService-Info.plist". The auth *module*
  is still autolinked and works fine; only the plugin is dropped.
- **`plugins/withoutBackgroundFetch.js` must stay last.** `expo-task-manager`'s autolinked
  plugin unconditionally adds the `fetch` background mode; we only use background *location*,
  and guideline 2.5.4 rejects unused background modes.
- **`photosPermission: false` / `microphonePermission: false`** on `expo-image-picker`: ration
  capture goes through `expo-camera` (`components/CameraCapture.tsx`), and image-picker is only
  read for camera *permission state*. The library and mic are never touched, so declaring them
  would be an unused-permission rejection vector (and RECORD_AUDIO on Android).
- **`ios.privacyManifests`** feeds the generated `PrivacyInfo.xcprivacy`. Missing required-reason
  API declarations get the automated ITMS-91053 bounce on upload.
- **iOS Firebase needs BOTH `useFrameworks: "static"` AND `disableSPM: true`.** These are a
  pair, not alternatives — each one alone produces a different `Install pods` failure:
  - `expo-build-properties` → `ios.useFrameworks: "static"` builds pods as *frameworks*, which
    always carry module maps. Without it, Firebase's Swift pods can't import their module-less
    transitive deps (`GoogleUtilities`, `nanopb`, `GoogleDataTransport`,
    `FirebaseFirestoreInternal`) and the install fails with *"cannot yet be integrated as
    static libraries"*. Expo enables modular headers only for its **own** pods
    (ExpoModulesCore, React-*, Yoga) — never Firebase's.
  - `@react-native-firebase/app` → `ios.disableSPM: true` forces CocoaPods instead of Swift
    Package Manager. RNFirebase 26 defaults to SPM, whose Firebase products are *automatic*
    libraries; under static linkage each pod embeds its own copy and they collide as duplicate
    symbols — *"SPM + static linkage is not supported"*.

  Upstream states the rule outright in `node_modules/@react-native-firebase/app/firebase_spm.rb`:
  *"You must disable SPM when using `use_frameworks! :linkage => :static`"*. This is the same
  shape that built successfully on SDK 51, where RNFirebase 20 had no SPM to disable.
- **`ios.config.googleMapsApiKey` must stay absent.** `@expo/config-plugins` injects
  `pod 'react-native-google-maps'` whenever that key is set, but `react-native-maps` 1.27
  no longer ships that podspec (iOS Google Maps support was dropped upstream), so the pod
  install fails. iOS therefore renders Apple Maps: `provider` is gated to `PROVIDER_GOOGLE`
  on Android only. Android keeps its own `android.config.googleMaps.apiKey`.

## Common Patterns

### Adding a New Screen

1. Create file in `app/(app)/newscreen.tsx` or `app/(auth)/newscreen.tsx`
2. Use `useAuth()` to access user/profile; use `useGame()` for game data
3. Import `Colors` for consistent styling
4. For navigation, use `useRouter()` from `expo-router`

### Adding a New Game Feature

1. Add data to Firestore schema (update `services/firebase.ts` Collections if needed)
2. Add Firestore listener in `GameContext` if GMs need to see it
3. Create service function in `services/gameService.ts`
4. Call from screens; state updates automatically via context

### Triggering Notifications

- Push: Cloud Function triggers on arrival (automatic)
- Custom push: Call `messaging().sendToTopic()` or similar in a Cloud Function
- Local (foreground): Use `Notifications.scheduleNotificationAsync()`

## Debugging

- **Firestore**: Check Firebase Console → Firestore → Data for real-time updates
- **Cloud Functions**: Check Firebase Console → Functions → Logs
- **Location**: Turn on GPS and open app; check `games/{gameId}/locations/{userId}` doc
- **Emulator**: Run `firebase emulators:start --config firebase.emulator.json` and set `EXPO_PUBLIC_USE_EMULATOR=true`
- **Crashlytics**: Disabled in dev (`__DEV__`), enabled in production (auto-reports uncaught errors)

## Key Dependencies

- `expo-router@~3.5`: File-based routing
- `@react-native-firebase/*@^20.3`: Firebase integration
- `react-native-maps@1.14`: Google Maps
- `expo-location@~17.0`: GPS
- `expo-task-manager@~11.8`: Background tasks
- `expo-notifications@~0.28`: Local & push notifications
- `expo-image-picker@~15.0`: Live camera capture for ration photos
- `@react-native-firebase/storage@^20.3`: Ration-photo uploads (Firebase Storage)
- `react-native-safe-area-context@4.10`: Safe area handling
