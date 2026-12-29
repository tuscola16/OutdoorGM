import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import * as Battery from 'expo-battery';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { updatePlayerLocation } from './gameService';
import { isBatteryOptimized } from './batteryOptimization';
import { getSteps, startStepCounting, stopStepCounting } from './stepCounter';
import * as Application from 'expo-application';
import { getNativeGpsFix } from '@/modules/outdoor-native';
import { startWakeLock, stopWakeLock, wakeLockHeld } from './wakeLock';
import { auth } from './firebase';

/**
 * #82 instrumentation: how long the app has been out of the foreground.
 *
 * The 2026-09-05 walk was confounded by something invisible in the data — one player
 * checked their phone repeatedly while the other never unlocked theirs, and *that*, not
 * the handset, explained a 13m vs 38m accuracy split. Screen state alone wouldn't have
 * caught it either: the checked phone's "background" fixes were still good, because it
 * never settled into deep idle. Doze depth is a function of how long the device has been
 * left alone, so record the duration, not just the state.
 */
let lastForegroundAt: number = Date.now();
AppState.addEventListener('change', (s) => {
  if (s === 'active') lastForegroundAt = Date.now();
});

/**
 * Checkpoint regions the OS geofence is currently watching, cached here so the upload
 * path can compute proximity (#82 adaptive sampling). Populated by
 * `startCheckpointGeofencing`, which already receives the full set.
 */
let watchedRegions: { id: string; latitude: number; longitude: number; radius: number }[] = [];

/**
 * Persisted copy of the above.
 *
 * `startCheckpointGeofencing` runs only from the player screen's React effects, so the
 * in-memory copy is empty in a headless task — and the headless task is exactly where
 * adaptive sampling has to work. Without this the whole GPS_PROVIDER path would silently
 * no-op on a locked, recycled process: the same failure that left the step counter unread
 * for two field tests.
 */
const WATCHED_REGIONS_KEY = 'hgl_watched_regions';

/** Load the cached regions into memory if this JS context hasn't got them yet. */
async function hydrateRegions(): Promise<void> {
  if (watchedRegions.length > 0) return;
  try {
    const raw = await AsyncStorage.getItem(WATCHED_REGIONS_KEY);
    if (raw) watchedRegions = JSON.parse(raw);
  } catch {
    /* best effort — proximity just stays off */
  }
}

/**
 * Distance (m) from a checkpoint within which a player is "approaching" and we spend the
 * battery on a satellite-only fix.
 *
 * The trigger has to fire on fixes that are themselves badly wrong — a player's
 * backgrounded fixes sat 65–119 m from a checkpoint she walked through — so it must stay
 * far looser than the checkpoint radius. Being wrong about *where* someone is doesn't
 * stop you knowing they're *near something*.
 *
 * Lowered 250 → 150 after the second trail, though **be honest about what that buys**:
 * across 300 fixes the furthest any player got from a checkpoint was **123 m**, so in an
 * arena this size *any* threshold above ~125 m selects every fix, and `samplingMode` read
 * `'near-checkpoint'` 100% of the time. 150 m is a better default for a larger arena; it
 * changes nothing for a small one. The lever that actually bounds battery here is
 * `GPS_FIX_MIN_INTERVAL_MS`, not this.
 */
const NEAR_CHECKPOINT_M = 150;

/** How long to wait for a satellite fix before giving up and using the fused one. */
const GPS_FIX_TIMEOUT_MS = 8000;

/**
 * Minimum gap between satellite-fix requests (#82).
 *
 * The 2026-09-05 trail showed `samplingMode: 'near-checkpoint'` on **100% of fixes** for
 * both players — not because the threshold was wrong, but because the arena is smaller
 * than it: the furthest any player got from a checkpoint all walk was 123 m. In a play
 * area like that, proximity gating cannot be selective, so the only real lever on battery
 * is how often we're willing to spin up the receiver.
 *
 * 20 s is comfortably below the observed inter-fix cadence (17–23 s at p90), so in
 * practice almost every genuine fix still gets its satellite follow-up; what this stops is
 * the burst case — the queued writes that flushed a dozen fixes in a second — from firing
 * a dozen GPS requests.
 */
const GPS_FIX_MIN_INTERVAL_MS = 20_000;

/** When the last satellite fix was requested, for the rate limit above. */
let lastGpsFixAt = 0;

/** Straight-line metres between two coordinates (local equirectangular; fine at this scale). */
function roughDistanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const mPerDegLat = 111_320;
  const dLat = (lat2 - lat1) * mPerDegLat;
  const dLng = (lng2 - lng1) * mPerDegLat * Math.cos((lat1 * Math.PI) / 180);
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

/** Is this position within `NEAR_CHECKPOINT_M` of any watched checkpoint? */
function nearAnyCheckpoint(lat: number, lng: number): boolean {
  return watchedRegions.some(
    (r) => roughDistanceM(lat, lng, r.latitude, r.longitude) <= NEAR_CHECKPOINT_M + r.radius
  );
}

/** Per-fix capture context (#82) — recorded, never acted on. */
async function captureContext(): Promise<{
  appState: string;
  msSinceForeground: number;
  batteryOptimized?: boolean;
  wakeLock: boolean;
  buildVersion?: string;
  geofenceArmed: boolean;
}> {
  const state = AppState.currentState ?? 'unknown';
  return {
    appState: String(state),
    // When the app is active *right now*, age is zero by definition — the listener above
    // only fires on transitions, so a long-foregrounded session would otherwise report a
    // stale age.
    msSinceForeground: state === 'active' ? 0 : Date.now() - lastForegroundAt,
    batteryOptimized: await isBatteryOptimized().catch(() => undefined),
    wakeLock: wakeLockHeld(),
    // Ask the OS, not our own module state: `_diag.geofencedRegions` is reset to 0 in a
    // freshly restarted headless task even while the system still has our regions armed,
    // which would report "never armed" precisely when we most need the truth.
    geofenceArmed: await Location.hasStartedGeofencingAsync(GEOFENCE_TASK_NAME).catch(
      () => false
    ),
    // #82: which build produced this fix. The 2026-09-05 A/B was wasted because one
    // phone ran an older JS bundle and nothing in the data said so — both builds carry
    // versionName "1.0.0", so the device screen couldn't tell them apart either.
    buildVersion: Application.nativeBuildVersion ?? undefined,
  };
}

/**
 * The position to upload, preferring a satellite-only fix when the player is near a
 * checkpoint (#82 adaptive sampling).
 *
 * Returns the fused coordinates unchanged everywhere else — a full game at 1 Hz on
 * GPS_PROVIDER would flatten the battery, and away from checkpoints the extra precision
 * buys nothing that matters. Near a checkpoint it buys the only thing that matters.
 *
 * `samplingMode` and `provider` are recorded on every fix so the two arms are separable
 * within a single walk, rather than needing another night to attribute.
 */
async function uploadFix(
  gameId: string,
  userId: string,
  displayName: string,
  fused: {
    latitude: number;
    longitude: number;
    accuracy?: number;
    heading?: number;
    speed?: number;
  },
  extra: { mocked?: boolean; geofenceEnter?: string } = {}
): Promise<void> {
  await hydrateRegions();
  const near = nearAnyCheckpoint(fused.latitude, fused.longitude);

  const common = {
    battery: await readBattery(),
    steps: await getSteps(),
    ...(await captureContext()),
    ...extra,
  };

  // 1. ALWAYS write the fused fix first, before any satellite wait.
  //
  // The obvious shape — wait for GPS, then upload the better of the two — risks losing
  // the fix entirely: a cold satellite lock under canopy can take longer than a Doze
  // background task's execution window, so the task can be killed before the write ever
  // lands. That would make adaptive sampling *reduce* the number of fixes near
  // checkpoints, the exact opposite of its purpose, and it would show up in the trail as
  // an unexplained gap rather than as a failed GPS attempt.
  await updatePlayerLocation(gameId, userId, displayName, {
    ...fused,
    ...common,
    provider: 'fused',
    samplingMode: near ? 'near-checkpoint' : 'normal',
    gpsFixAttempted: false,
  });

  if (!near) return;

  // Rate-limit the receiver. A burst of queued writes flushing at once would otherwise
  // fire a satellite request per write, for no extra information.
  const now = Date.now();
  if (now - lastGpsFixAt < GPS_FIX_MIN_INTERVAL_MS) return;
  lastGpsFixAt = now;

  // 2. Near a checkpoint, follow up with a satellite-only fix. A second write is cheap
  //    (the doc is overwritten, the latches are idempotent) and it gives the trail a
  //    *paired* fused/GPS observation seconds apart at the same spot — the cleanest
  //    possible comparison of the two providers, from a single walk.
  const gps = await getNativeGpsFix(GPS_FIX_TIMEOUT_MS);
  // No fix, or one that can't state its own accuracy: keep the fused write above. A null
  // accuracy would sail through the server's quality gate (`accuracyRejected` treats null
  // as passing), leaving the fix we know least about as the only one exempt from checking
  // — while still being able to trigger a checkpoint.
  if (!gps || gps.accuracy == null) return;

  await updatePlayerLocation(gameId, userId, displayName, {
    latitude: gps.latitude,
    longitude: gps.longitude,
    accuracy: gps.accuracy,
    heading: gps.heading ?? undefined,
    speed: gps.speed ?? undefined,
    ...common,
    provider: gps.provider || 'gps',
    samplingMode: 'near-checkpoint',
    satellites: gps.satellites ?? undefined,
    gpsFixAttempted: true,
  });
}

export const LOCATION_TASK_NAME = 'hgl-background-location';
export const GEOFENCE_TASK_NAME = 'hgl-checkpoint-geofence';
export const ACTIVE_GAME_KEY = 'hgl_active_game';
export const DISPLAY_NAME_KEY = 'hgl_display_name';

// --- Tracking diagnostics ----------------------------------------------------
// A debugging aid surfaced on the player screen. Because startLocationTracking
// can hang on a wedged native call (before its promise resolves), the UI can't
// tell *where* it stalled from the resolved/rejected state alone. So we stamp a
// module-level record at each milestone; the player screen polls it. The last
// field that advanced tells us which native call wedged.
export type TrackingPath = 'none' | 'background-service' | 'foreground-watch';
export interface TrackingDiagnostics {
  /** Foreground permission status from the last start attempt. */
  foreground: string;
  /** Background ("Always") permission status, or 'error'/'timeout'. */
  background: string;
  /** Which source actually engaged. 'none' while still starting (or wedged). */
  path: TrackingPath;
  /** ms when a source successfully engaged (setup resolved). */
  startedAt: number | null;
  /** ms of the most recent successful location upload. */
  lastUploadAt: number | null;
  /** Android only: true when battery optimization is still on (Doze will stop background
   * location when the screen locks even though the service is running). null = unknown/iOS. */
  batteryOptimized: boolean | null;
  /** Most recent error (start or upload), or null. */
  lastError: string | null;
  /** ms of the most recent OS-geofence wake-up upload, or null if none yet. */
  lastGeofenceWakeAt: number | null;
  /** How many checkpoint regions the OS is currently watching (0 = geofencing off). */
  geofencedRegions: number;
  /**
   * Why geofencing isn't armed, or null when it is (or was never attempted).
   *
   * Separate from `lastError` on purpose: the upload path clears `lastError` on every
   * successful write, which happens every few seconds. A geofence failure written there
   * was reliably erased before anyone could read it — field-observed 2026-08-15, where
   * the card showed "none armed" alongside "Last error: none" and the actual cause
   * (permission not yet granted on a fresh install) was invisible.
   */
  geofenceError: string | null;
  /**
   * #82: is the partial CPU wake lock currently held? Android only (always false
   * elsewhere). Surfaced so a field test can confirm the A/B arm a player is actually in,
   * rather than assuming the config flag took effect.
   */
  wakeLock: boolean;
  updatedAt: number;
}

let _diag: TrackingDiagnostics = {
  foreground: 'unknown',
  background: 'unknown',
  path: 'none',
  startedAt: null,
  lastUploadAt: null,
  batteryOptimized: null,
  lastError: null,
  lastGeofenceWakeAt: null,
  geofencedRegions: 0,
  geofenceError: null,
  wakeLock: false,
  updatedAt: Date.now(),
};

export function getTrackingDiagnostics(): TrackingDiagnostics {
  return { ..._diag };
}

function setDiag(patch: Partial<TrackingDiagnostics>): void {
  _diag = { ..._diag, ...patch, updatedAt: Date.now() };
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Current battery level 0–1 (#35), or `undefined` if it can't be read (emulator, denied,
 * or transient error) — callers omit the field in that case rather than reporting a fake 0. */
async function readBattery(): Promise<number | undefined> {
  try {
    const level = await Battery.getBatteryLevelAsync();
    // expo-battery returns -1 when the level is unavailable.
    return typeof level === 'number' && level >= 0 ? level : undefined;
  } catch {
    return undefined;
  }
}

// Define the background task — must be at module top level
TaskManager.defineTask(LOCATION_TASK_NAME, async ({ data, error }) => {
  if (error) {
    console.error('[LocationTask] Error:', error.message);
    return;
  }
  if (!data) return;

  const { locations } = data as { locations: Location.LocationObject[] };
  const location = locations[0];
  if (!location) return;

  const user = auth.currentUser;
  if (!user) return;

  const gameId = await AsyncStorage.getItem(ACTIVE_GAME_KEY);
  const displayName = await AsyncStorage.getItem(DISPLAY_NAME_KEY);
  if (!gameId) return;

  // #82: this task can run in a FRESH JS context — when Android reclaims the app process
  // and restarts it headlessly to deliver a location, module state is re-initialised and
  // the startStepCounting() call in startLocationTracking() never happened here. Without
  // this, getSteps() would return undefined for every fix from a recycled process, i.e.
  // the step instrument would silently no-op in exactly the pocketed/locked case it exists
  // to measure. Idempotent (early-returns once subscribed), so the cost after the first
  // fix is nil, and it never prompts: permission was already granted in the foreground.
  await startStepCounting(false).catch(() => {}); // headless: nothing to prompt on

  try {
    // #82: writes the fused fix immediately, then follows up with a satellite fix when
    // the player is near a checkpoint.
    await uploadFix(
      gameId,
      user.uid,
      displayName ?? user.email ?? 'Player',
      {
        latitude: location.coords.latitude,
        longitude: location.coords.longitude,
        accuracy: location.coords.accuracy ?? undefined,
        heading: location.coords.heading ?? undefined,
        speed: location.coords.speed ?? undefined,
      },
      { mocked: location.mocked ?? undefined }
    );
    setDiag({ lastUploadAt: Date.now(), lastError: null });
  } catch (err) {
    // A single failed upload (transient network/permission) shouldn't crash the
    // background task — the next location update will retry.
    console.error('[LocationTask] location upload failed:', err);
    setDiag({ lastError: `bg upload: ${errMsg(err)}` });
  }
});

/**
 * Checkpoint geofence task — a WAKE-UP TRIGGER, not an arrival detector.
 *
 * Android throttles background location hard once the device is stationary with the screen
 * off (Doze). Field-measured: upload cadence collapses from ~15s to ~90s, so a checkpoint
 * crossing could take over two minutes to register even when everything else was working.
 * The OS geofence fires on region entry *even in Doze*, so this task exists solely to force
 * an immediate location upload the moment the player crosses into a checkpoint.
 *
 * It deliberately does NOT write an arrival. The Cloud Function still receives the location
 * write and decides whether the player arrived, so arrivals stay server-authoritative and a
 * client can't forge one. All this buys is latency — which is the whole problem.
 *
 * On Exit we do nothing: departures aren't interesting, and firing an upload on exit was
 * exactly the pattern that produced spurious "arrivals" server-side (#49).
 */
TaskManager.defineTask(GEOFENCE_TASK_NAME, async ({ data, error }) => {
  if (error) {
    console.error('[Geofence] task error:', error.message);
    return;
  }
  const { eventType, region } = (data ?? {}) as {
    eventType?: Location.LocationGeofencingEventType;
    region?: { identifier?: string };
  };
  if (eventType !== Location.LocationGeofencingEventType.Enter) return;
  // #82 shadow mode: which checkpoint the OS thinks was entered. Recorded on the upload
  // below; nothing acts on it yet.
  const enteredRegionId = region?.identifier ?? null;

  const user = auth.currentUser;
  if (!user) return;
  const gameId = await AsyncStorage.getItem(ACTIVE_GAME_KEY);
  const displayName = await AsyncStorage.getItem(DISPLAY_NAME_KEY);
  if (!gameId) return;

  try {
    // A fresh high-accuracy fix, not the last-known one — the point is to hand the server a
    // position good enough to clear its accuracy gate and land inside the radius.
    const pos = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.BestForNavigation,
    });
    // #82: the fix a crossing hinges on. `uploadFix` writes the fused position first so
    // it can never be lost to a satellite wait, then follows up with a GPS fix. Note the
    // proximity test inside runs on the *fused* coordinates, which were 65–119 m off in
    // the field — the 250 m window is what lets that test survive its own input being
    // badly wrong.
    //
    // SHADOW MODE: `geofenceEnter` records which region the OS believes was entered.
    // Recorded only — the server still decides arrivals from the position, exactly as
    // before — so we can compare what Android's own geofencing would have caught against
    // what the fused-fix path actually caught, at zero gameplay risk.
    await uploadFix(
      gameId,
      user.uid,
      displayName ?? user.email ?? 'Player',
      {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy ?? undefined,
        heading: pos.coords.heading ?? undefined,
        speed: pos.coords.speed ?? undefined,
      },
      { mocked: pos.mocked ?? undefined, geofenceEnter: enteredRegionId ?? undefined }
    );
    setDiag({ lastUploadAt: Date.now(), lastGeofenceWakeAt: Date.now(), lastError: null });
  } catch (err) {
    console.error('[Geofence] wake-up upload failed:', err);
    setDiag({ lastError: `geofence wake: ${errMsg(err)}` });
  }
});

/**
 * Register OS geofences for a game's checkpoints. Best-effort: geofencing needs background
 * location permission, and a failure here only costs latency — the normal cadence still
 * detects crossings server-side. Re-registering replaces the previous region set.
 *
 * Android caps geofences at 100 per app; games are far below that, but slice defensively.
 */
export async function startCheckpointGeofencing(
  regions: { id: string; latitude: number; longitude: number; radius: number }[]
): Promise<boolean> {
  try {
    watchedRegions = regions;
    // Persist for the headless task, which never runs startCheckpointGeofencing itself.
    AsyncStorage.setItem(WATCHED_REGIONS_KEY, JSON.stringify(regions)).catch(() => {});
    if (regions.length === 0) {
      await stopCheckpointGeofencing();
      setDiag({ geofenceError: 'no checkpoints to watch' });
      return false;
    }
    const { status } = await Location.getBackgroundPermissionsAsync();
    if (status !== 'granted') {
      // Previously a bare `return false`: geofencing silently never armed, `geofencedRegions`
      // stayed 0, and the caller discards the return value — so there was no way, on the
      // device or in Firestore, to tell "armed and didn't fire" from "never armed".
      //
      // This is the single most likely failure in practice, and it is transient: on a fresh
      // install the player screen mounts before "Always" location has been granted. The
      // caller retries, so this is a status, not a dead end.
      setDiag({
        geofenceError: `background permission is '${status}' — waiting for the grant`,
        geofencedRegions: 0,
      });
      return false;
    }
    await Location.startGeofencingAsync(
      GEOFENCE_TASK_NAME,
      regions.slice(0, 100).map((r) => ({
        identifier: r.id,
        latitude: r.latitude,
        longitude: r.longitude,
        // Give the OS a slightly larger circle than the game's: it should wake us as the
        // player approaches so the resulting fix lands INSIDE the real radius. The server
        // still enforces the true radius, so a wide wake-up can't create a false arrival.
        radius: Math.max(r.radius * 1.5, r.radius + 25),
        notifyOnEnter: true,
        notifyOnExit: false,
      }))
    );
    // Confirm with the OS rather than assuming the call above took effect — `geofencedRegions`
    // is a diagnostic, and a diagnostic that reports what we *asked for* instead of what is
    // actually armed is worse than none at all.
    const armed = await Location.hasStartedGeofencingAsync(GEOFENCE_TASK_NAME).catch(() => false);
    if (!armed) {
      setDiag({
        geofenceError: 'startGeofencingAsync resolved but nothing is armed',
        geofencedRegions: 0,
      });
      return false;
    }
    setDiag({ geofencedRegions: regions.length, geofenceError: null });
    return true;
  } catch (err) {
    console.error('[Geofence] could not start geofencing:', err);
    setDiag({ geofenceError: `start failed: ${errMsg(err)}`, geofencedRegions: 0 });
    return false;
  }
}

/**
 * Is the OS currently watching our checkpoint regions? Asks the OS rather than reporting a
 * cached flag, so the retry loop notices if the system drops the regions out from under us
 * (and so a stale in-memory `true` can't suppress a re-registration that is actually needed).
 */
export async function isCheckpointGeofencingArmed(): Promise<boolean> {
  try {
    return await Location.hasStartedGeofencingAsync(GEOFENCE_TASK_NAME);
  } catch {
    return false;
  }
}

/** Tear down checkpoint geofences (leaving a game / tracking stopped). */
export async function stopCheckpointGeofencing(): Promise<void> {
  try {
    if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK_NAME).catch(() => false)) {
      await Location.stopGeofencingAsync(GEOFENCE_TASK_NAME);
    }
  } catch { /* best effort */ }
  setDiag({ geofencedRegions: 0 });
}

// Foreground location watcher. Uploads while the app is open and works with only
// "While Using" permission, so a player who declines background location still
// shows up on the GM's map during active play. Held at module scope so we can
// stop it when tracking ends.
let foregroundSub: Location.LocationSubscription | null = null;

export interface TrackingOptions {
  /** Coarser cadence + balanced accuracy to conserve battery over a long game
   * (Rule 21). Falls back to high-accuracy 5s/10m when false. */
  batterySaver?: boolean;
  /**
   * #82: hold a partial CPU wake lock for the duration of tracking (Android only).
   * Gated by `GameConfig.wakeLockEnabled`, which defaults **on** as of 2026-09-06.
   *
   * It was the isolated A/B variable through the 2026-09-05 build. Stonedam Day 2 then
   * ran with it off for all eleven players and spent the game fighting deep-idle fixes,
   * which settled the question: the battery cost is the cheaper side of the trade.
   */
  wakeLock?: boolean;
  /** May show permission prompts (default). False when re-asserting on a foreground return. */
  prompt?: boolean;
}

/** Reject if `p` hasn't settled within `ms` — so a wedged native call (e.g. a
 * foreground service that won't start on Android 14) can't hang tracking forever. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

export async function startLocationTracking(
  gameId: string,
  displayName: string,
  options: TrackingOptions = {}
): Promise<void> {
  // Reset the per-attempt diagnostics (keep lastUploadAt — it's useful history).
  setDiag({ path: 'none', startedAt: null, lastError: null });

  // Foreground permission is the only hard requirement — it's enough to share
  // location while the app is open, which is when the GM is watching live.
  // Time-box the request: a *concurrent* permission request elsewhere (e.g. the
  // lobby primer) can leave requestForegroundPermissionsAsync pending forever, which
  // would wedge tracking on "Starting tracking…". On timeout, fall back to the
  // current status instead of hanging.
  //
  // Check before asking, and never ask on a foreground return (`prompt: false`). On Android a
  // request opens a permission activity even when already granted; closing it fires AppState
  // 'active', which re-asserts tracking, which asked again — a loop of ~3 launches a second.
  const prompt = options.prompt ?? true;
  let fgStatus: string;
  try {
    const current = await Location.getForegroundPermissionsAsync();
    fgStatus = current.granted || !prompt
      ? current.status
      : (await withTimeout(
          Location.requestForegroundPermissionsAsync(),
          12000,
          'requestForegroundPermissions'
        )).status;
  } catch {
    fgStatus = (await Location.getForegroundPermissionsAsync().catch(() => ({ status: 'undetermined' }))).status;
  }
  setDiag({ foreground: fgStatus });
  if (fgStatus !== 'granted') {
    setDiag({ lastError: 'foreground permission denied' });
    throw new Error('PERMISSION_DENIED:Location access is required to play. Please enable it in Settings.');
  }

  // Record whether Doze is still allowed to throttle us. Best-effort + non-blocking — this
  // only drives diagnostics/warnings, never whether tracking starts.
  isBatteryOptimized().then((opt) => setDiag({ batteryOptimized: opt })).catch(() => {});

  // #82: start the step counter — a recording instrument only (see services/stepCounter.ts).
  // Deliberately fire-and-forget and deliberately AFTER the foreground-location grant above:
  // it prompts for ACTIVITY_RECOGNITION on Android 10+, and stacking an optional prompt in
  // front of the critical one is how a player ends up declining both. Tracking must never
  // wait on it, and a decline must never be an error.
  startStepCounting(prompt).catch(() => {});

  // #82: hold the CPU awake for the duration of tracking when the game opts in. Must come
  // before the location request below so the very first fixes are already covered.
  if (options.wakeLock) {
    const held = startWakeLock();
    setDiag({ wakeLock: held });
  } else {
    stopWakeLock();
    setDiag({ wakeLock: false });
  }

  // Tracking cadence: tighter when accuracy matters, looser to save battery.
  //
  // BestForNavigation (not High) in normal mode: field-measured 2026-08-14, a pocketed
  // phone reported ~52m accuracy while walking and 40.1m while standing AT a 40m-radius
  // checkpoint — i.e. fixes were landing just outside the circle and the crossing only
  // registered via #49 segment detection. BestForNavigation keeps the GPS hot instead of
  // letting the fused provider fall back to network positioning, which is what produces
  // those 40-50m fixes. It costs battery, so batterySaver settles for High.
  //
  // **Battery saver moved Balanced → High on 2026-09-06.** Balanced is explicitly the
  // ~100 m tier: it lets the fused provider serve Wi-Fi/cell trilateration instead of
  // waking the receiver. Stonedam Day 2 ran the whole game on `batterySaver: true` and the
  // signature is unmistakable — `provider: 'fused'` throughout, live fixes rejected at
  // 156 m, 792 m, 107 m and 124 m, and a median arrival landing 17 m from centre at a 20 m
  // radius. A fix that coarse cannot answer the only question the game asks of it, so
  // saving battery to produce it saves nothing. High still uses GNSS (~10 m tier); the
  // saving now comes from asking less often, below, which is the honest lever.
  const accuracy = options.batterySaver
    ? Location.Accuracy.High
    : Location.Accuracy.BestForNavigation;
  // 3s requested (was 5s). Observed cadence has been ~15s with ~90s gaps once the device
  // idles, so the request is NOT currently the binding constraint — Android is coalescing.
  // Asking for less can only help, but the real fix for the gaps is elsewhere; measure
  // before assuming this changed anything.
  //
  // Battery saver widened 15s → 20s to pay for the accuracy tier above: fewer, better
  // fixes rather than more, useless ones. Still well inside the server's #49 segment
  // window, so a crossing between two fixes is still caught.
  const timeInterval = options.batterySaver ? 20000 : 3000;
  // Never let the OS batch/defer updates: deferred delivery is exactly the "player stands
  // still and stops reporting" failure we keep hitting. Explicit rather than relying on
  // the library default staying 0.
  const deferredUpdatesInterval = 0;
  const deferredUpdatesDistance = 0;
  // distanceInterval MUST be 0 (purely time-based updates). A non-zero displacement
  // filter means the OS delivers nothing while the player stands still — so a player
  // waiting at a checkpoint (or just standing) stops uploading: the geofence never gets
  // a write inside the radius (no event), and the GM sees them go stale within ~2 min.
  // Time-based updates keep them reporting and fire checkpoints even when stationary/locked.
  const distanceInterval = 0;

  await AsyncStorage.setItem(ACTIVE_GAME_KEY, gameId);
  await AsyncStorage.setItem(DISPLAY_NAME_KEY, displayName);

  // Use exactly ONE location source — never both at once (running the foreground
  // watcher and the background task together produces redundant updates and
  // instability). Prefer the background task when "Always" is granted, since it
  // also fires while the app is foregrounded; otherwise fall back to a foreground
  // watcher that works with just "While Using" (uploads while the app is open).
  let bgGranted = false;
  try {
    // Check the *current* background ("Allow all the time") grant first — this is instant and
    // never prompts. If the player already granted it, trust it and skip
    // requestBackgroundPermissionsAsync(): that request can wedge for ~seconds (on Android it
    // sits behind the Settings redirect on 11+; on iOS it can hang even when already granted),
    // and the old code's 8s timeout was wrongly flipping a fully-permissioned player to the
    // foreground-only watcher ("you'll vanish when locked" despite "Allow all the time").
    let bg = await Location.getBackgroundPermissionsAsync();
    if (prompt && !bg.granted && bg.canAskAgain) {
      // Not granted yet but we may ask — time-box the prompt (on Android it can wedge behind
      // the settings redirect and would otherwise block the foreground fallback).
      try {
        bg = await withTimeout(
          Location.requestBackgroundPermissionsAsync(),
          8000,
          'requestBackgroundPermissions'
        );
      } catch (err) {
        // The prompt hung/threw — fall back to the current grant so an already-"Always"
        // player (whose request hangs) still ends up on the background service.
        setDiag({ lastError: `bg permission request: ${errMsg(err)}` });
        bg = await Location.getBackgroundPermissionsAsync().catch(() => bg);
      }
    }
    bgGranted = bg.status === 'granted';
    setDiag({ background: bg.status });
  } catch (err) {
    bgGranted = false;
    setDiag({ background: 'error', lastError: `bg permission: ${errMsg(err)}` });
  }

  // Try the background task when "Always" is granted (it also fires while
  // foregrounded). If it can't start — e.g. the Android 14 location foreground
  // service is unavailable or wedged — don't leave the player invisible: fall back
  // to a foreground watcher, which needs no foreground-service permission and
  // uploads while the app is open (when the GM is most likely watching live).
  let backgroundActive = false;
  if (bgGranted) {
    try {
      // Stop any foreground watcher from a previous "While Using" session.
      if (foregroundSub) { foregroundSub.remove(); foregroundSub = null; }
      const isRunning = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME).catch(() => false);
      if (!isRunning) {
        await withTimeout(
          Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, {
            accuracy,
            timeInterval,             // 3s normally, 15s in battery saver
            distanceInterval,         // always 0 — see the note above
            deferredUpdatesInterval,  // 0 — no OS batching
            deferredUpdatesDistance,  // 0 — no OS batching
            // Fitness activity + never auto-pause: iOS otherwise suspends updates
            // when it thinks the player is stationary, dropping them off the map.
            activityType: Location.ActivityType.Fitness,
            pausesUpdatesAutomatically: false,
            showsBackgroundLocationIndicator: true,
            foregroundService: {
              notificationTitle: 'Outdoor GM',
              notificationBody: 'Your location is being shared with your Game Master.',
              notificationColor: '#D4893F',
              // Keep the location service (and uploads) alive even if the player
              // swipes the app away — they must stay on the GM's map until they
              // actually leave the game, not just while the app is foregrounded.
              killServiceOnDestroy: false,
            },
          }),
          10000,
          'startLocationUpdatesAsync'
        );
      }
      backgroundActive = true;
      setDiag({ path: 'background-service', startedAt: Date.now(), lastError: null });
    } catch (err) {
      console.error('[Location] background updates unavailable, falling back to foreground watcher:', err);
      setDiag({ lastError: `bg start: ${errMsg(err)}` });
      // Tear down any half-started background task so we don't run two sources.
      try {
        if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME).catch(() => false)) {
          await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
        }
      } catch { /* best effort */ }
    }
  }

  if (!backgroundActive) {
    // Foreground watcher — used when only "While Using" is granted, or as a
    // fallback when the background service couldn't start. Restart it so it
    // captures the current gameId/displayName.
    if (foregroundSub) { foregroundSub.remove(); foregroundSub = null; }
    foregroundSub = await withTimeout(
      Location.watchPositionAsync(
        // distanceInterval 0 → time-based updates even while stationary (see above).
        { accuracy, timeInterval, distanceInterval: 0 },
        async (pos) => {
          const user = auth.currentUser;
          if (!user) return;
          try {
            await uploadFix(   // #82
              gameId,
              user.uid,
              displayName,
              {
                latitude: pos.coords.latitude,
                longitude: pos.coords.longitude,
                accuracy: pos.coords.accuracy ?? undefined,
                heading: pos.coords.heading ?? undefined,
                speed: pos.coords.speed ?? undefined,
              },
              { mocked: pos.mocked ?? undefined }
            );
            setDiag({ lastUploadAt: Date.now(), lastError: null });
          } catch (err) {
            console.error('[Location] foreground upload failed:', err);
            setDiag({ lastError: `fg upload: ${errMsg(err)}` });
          }
        }
      ),
      10000,
      'watchPositionAsync'
    );
    setDiag({ path: 'foreground-watch', startedAt: Date.now() });
  }
}

export async function stopLocationTracking(): Promise<void> {
  if (foregroundSub) { foregroundSub.remove(); foregroundSub = null; }
  await stopStepCounting().catch(() => {}); // #82 — best effort, never blocks teardown
  stopWakeLock();                           // #82 — never leave the CPU pinned after a game
  await AsyncStorage.multiRemove([ACTIVE_GAME_KEY, DISPLAY_NAME_KEY]);
  const isRunning = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME).catch(() => false);
  if (isRunning) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
  }
}
