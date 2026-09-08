# Outdoor GM — Enhancement Roadmap

Outstanding work only. **Built functionality lives in the [README](README.md#features)**;
implementation-ready schema/enforcement detail for the items below is in
[ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md) (keyed by the same item numbers); see
[COMPETITIVE_ANALYSIS.md](COMPETITIVE_ANALYSIS.md) for prioritization rationale.

**Current focus: a beautifully functional APK for a limited, trusted user base** — not a public
store launch. Items are grouped by tier, roughly in build order. Numbers are **stable and never
reused**; a shipped item moves to the **Built & removed** callout below (one-line summary; full
detail in git + the README) rather than being renumbered.

> ## ⚠️ Where this stands (2026-09-08)
>
> **Everything through Tier 12 except #86 is written; none of it has been deployed or run.** Treat every
> "Built" note in this file as *written and reviewed*, never as *seen working* — the deploy order
> and the first-run list are in **[Not yet deployed, not yet verified](#not-yet-deployed-not-yet-verified)**
> immediately below. **The `functions` deploy and the app build must go out together**: deploying
> the functions first strands every existing install the moment a game ends.
>
> **Tier 13 has started.** #103's runbook CSV export/import is written (web-only), and #101's
> authoring guard rode with it. The rest of the tier — including #103's checkpoint half — is not
> started.

Open work, in one place: the **deploy + first-run verification** below; the field measurements
under **#82** and **#100**; the two Day 1 findings **#101** (its fire-once latch half) and **#102**;
the rest of **Tier 13** (#103's checkpoint half, #104–#116); the **#86** research spike; and the
deferred public-launch gating (#46/#47). Tier 11 is closed and **#57** per-GM teams is dropped.

> **Built & removed** (retired numbers, never reused — one-line summaries; full detail in git
> history + the [README](README.md#features)):
> - **1–10** — Tier 1–3 deploy/safety/correctness: Twilio secrets, run-sheet index, SOS→SMS, offline
>   write queue, persistent SOS + GM ack, End-Game unaccounted block, boundary-exit alert, GM-excluded
>   winner detection, shared-device push dedup, transactional arrival dedup.
> - **13–15, 17–19, 30–34, 36–40** — ration review/submit UX; location/arrival purge on end;
>   parallelized `getMyGames`; shared broadcast sub; single tracking controller; login-loading reset;
>   coordinate-range rule validation; SMS rebrand; index trims; Tier 9 UX (list sort + `gameDate`,
>   join prefill, navigate-after-join); Tier 10 (web polygon authoring, per-player checkpoints,
>   GM↔GM messaging).
> - **48–56** — **2026-06-07 checkpoint/field-test batch**: authoring redesign (place vs. behavior
>   editor, `Checkpoint.icon`); early-reveal markers + `visibleFrom`; server pass-through detection;
>   GPS fix-quality gate + N-fix debounce; web polygon commit-on-teardown; `useRationReminders`;
>   `checkpointTrips` re-notify/cooldown latch; `autoEndThreshold`.
> - **59** — player no longer bounced to "My Games" on a cache-sourced `exists:false` (gated on a
>   server-confirmed snapshot).
> - **60** — **checkpoint & runbook overhaul**: checkpoint = identity + visibility; all behavior in a
>   top-level GM-only `runbook` of priority-ranked entries (`fixed-order`/`always-on`/`timed`/
>   `gm-prompted`; `hazard`/`boon`/`notify`/`gm-notify`). Geofence delivers the highest-priority match;
>   `fireRunbookEntry` callable; web Runbook editor. Schema lives in `types/index.ts`.
> - **65–70, 73, 76** — `cloneGame` + Clone UI; ration "not eaten" gated on `isOpen`; per-entry
>   `entryTrips` latch (one entry per `tripIntervalMinutes`); closed-phone GM-broadcast push
>   (`Broadcast.pushed`); `AlertOverlay` re-pop; GM `NotificationFeed` from `entryTrips`.
> - **63, 64, 68, 72, 74** — shared `common/` helpers (`pointInBoundary`, `validateGameConfig`);
>   numeric config validation + ordering; out-of-boundary placement guard; `submitRation` callable +
>   unique-card enforcement (`rations` `create` now locked to `if false`); `rationPings` + idempotent
>   latch; gm-notify fire warning.
> - **62, 75, 71, 11, 61** — `/demo` refresh for the runbook model; capped Play-view feed + "See all"
>   modal; `Broadcast.dismissedBy` player dismiss; `starvationSweep` auto-elimination (opt-in
>   `starvationMode:'auto'`, idempotent latch, purged on end); web "Scheduled announcements" pane.
> - **20–28** — **Tier 7 integrity invariants** (no new schema): late-join lock; member delete-lock in
>   `play` + `deleteAccount` scrub-and-eliminate; deterministic `broadcasts/{userId}_death` toll;
>   shared `startPreflight`; interval-config freeze (client + rules); `revivePlayer` (+ `results→play`
>   reopen); guarded monotonic phase helpers; dangling-reveal warning; End-Game confirm + audit log.
> - **Mobile client halves** of #20–25, #63/#64/#66/#70/#71/#74, #11, and mobile Clone ship in the
>   **2026-06-17 APK** — the server/web/rules sides of all of these are already deployed.
> - **12, 16, 29, 35, 58** — **"harden for the first real event" batch**: auto per-interval
>   "N remain" broadcast (seeded at Start when `playerCountBroadcast` is on); geofence game-doc +
>   member-doc short-TTL caches (cuts per-write reads); sole-GM `deleteAccount` rescue
>   (`transferGmOrEndGame` promotes the longest-tenured player or ends the game); low-battery beacon
>   (`PlayerLocation.battery`, GM roster/map flag); single-game test checklist (`TESTING_CHECKLIST.md`).
> - **41–45** — **Tier 11 P3 polish batch**: `endgame` phase (GM-placed convergence rally in
>   `markers`, rations auto-off, geofence/tracking stay live, broadcast + banners); custom arena
>   `mapOverlay` (web upload + 4-corner georeference, web true-quad raster render, mobile bbox
>   `Overlay`, `storage.rules` overlay path); night-before practice game (`Game.practice`/
>   `Checkpoint.test`, `createGame` flag, PRACTICE badges, relaxed #20/#22/#28 guards + rules
>   carve-out, drop-test-checkpoint, `resetPracticeGame`, auto-delete on end, GM readiness view);
>   voucher-site run-sheet preset (scaffolds open/close/announce rows); post-game `media` (GM
>   attaches host-validated YouTube + Google Photos links on results, `onGameMediaWrite` pushes
>   all-but-setter, results screens link out). Schema in `types/index.ts`; `common/mediaLinks.ts`.
> - **81** — **last-tribute winner on results**: the sole survivor is stamped on the game doc
>   (`winnerId`/`winnerName`, denormalized because players can't read other members) on the
>   `status → ended` transition — winner detection (`members.ts`) stamps it in its transaction on the
>   auto (last-death) path, and the game-end chokepoint (`cleanupRationPhotosOnGameEnd`) fills it in for
>   the manual GM **End Game** path when exactly one player is left. The mobile player results screen
>   reads it: "YOU WON 🏆" for the winner, who-won for everyone else.
> - **80** — **per-entry player targeting + reveal-on-fire**: a runbook entry can name the players
>   who may trip it (`RunbookEntry.playerIds`; anyone else crossing falls through to the next entry,
>   and a `gm-prompted` entry defaults its recipients to that list), and can reveal its checkpoint on
>   the player map when it fires (`revealOnFire: 'triggerer'|'targeted'|'all'` → the existing
>   `markers` projection, so the site stays visible for the rest of the game). Geofence +
>   `fireRunbookEntry` honor both; authored in the web Runbook editor, read-only on mobile.
> - **77, 78, 79** — **2026-06-18 field fixes**: #77 closed-phone tracking traced to Android battery
>   optimization/Doze (reproduced on a stock Pixel 8) — added a battery-optimization exemption flow
>   (`services/batteryOptimization.ts`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, lobby "Background
>   activity — Unrestricted" row, play-screen warn banner, `batteryOptimized` diagnostic); #78 ration
>   panel un-stuck after submit (Firestore `rations` read allowed when `resource == null`, so the
>   player's pre-create listener isn't denied); #79 joining a `setup`-phase game now says "not open
>   yet" vs "already started". Rules + functions deployed; the mobile battery flow rides the 2026-06-18 APK.
> - **83** — **push is trip-gated** (2026-09-05/06b): a confirmed crossing still writes its `arrivals`
>   doc but only enters the push/SMS path when a runbook entry actually fires — or when a district
>   co-arrival withholds a trap (#5), which stays notified because it is an exception, not routine
>   traffic — and the function short-circuits before reading GM member docs, so it costs fewer reads
>   too. Both GM feeds split to match: alerts in the web sidebar and mobile `AlertFeed`, plain
>   "reached &lt;checkpoint&gt;" crossings one tap away behind the arrival count. The unseen badge and
>   haptic count fired entries rather than `arrivals.length`. Retired **#55**
>   `reNotifyAwayCooldownMinutes` with it (kept `@deprecated` so legacy game docs still typecheck).
>   *Still unverified in the field — see the first-run list.*
> - **84–85, 87–99** — **Tier 12, the 2026-09-06 post-game review**: every item except **#86**, which
>   is still open below. The `cleanup` phase between victory and close — winner announced at victory,
>   ration photos purged there, every checkpoint projected as a marker, mutual visibility, and any
>   member able to tick a drop cleared, with `reopenPlay()` for a victory called wrong (#84); the
>   mobile per-player ⋯ action sheet, extracted to one component so the list and detail screens share
>   one set of guards (#85); per-user `mutedNotifications` filtered server-side in the push path, with
>   SOS unmutable four ways and boundary-exit deliberately mutable (#87); the server-written `roster`
>   projection — living players during play, survival-ordered standings after (#88); a blocking
>   full-screen "You died" that suppresses the player's own toll (#89); soft delete of a finished game
>   with a 20-minute `undoDeleteGame` and a `sweepDeletedGames` hard-delete that also clears Storage
>   (#90); `everPlayer`/`playerRun` so a promotion no longer erases a run (#91); join by QR — a
>   pure-TypeScript matrix encoder (`common/qr.ts`, no new dependency, verified against `qrcode`
>   across 227 payloads) on the GM phone and dashboard, `?code=` prefill, and a stash-the-code hop
>   through login for the signed-out case (#92); no autofocus on the Profile name field (#93); the
>   safety alert surviving death — one `renderSosButton()` in every live state, the `!out` tracking
>   gate lifted so the alert carries a live fix, fan-out widened to GMs and the already-dead but never
>   a living player, and a geofence `member.out` guard (#94); new map drops badged until seen, with
>   "seen" gated on the map actually being on screen (#95); `RunbookEntry.targeted` so an unassigned
>   targeted entry is inert rather than firing for everyone (#96); player-armed traps via the
>   `armPlayerTrap` callable — code-redeemed, site resolved server-side from the caller's own last
>   fix, exclusions only, single-use, co-arrival victim window (#97); runbook filtering on web plus a
>   new read-only mobile runbook screen (#98); and the dead-player spectator map, gated in the
>   *rules* rather than the client, which made `outAt` load-bearing enough to pin to the server clock
>   (#99).

---

## Not yet deployed, not yet verified

Nothing from Tier 12 — or the outstanding halves of #83, #92, #94 and #100 — has been deployed or
run on a device. Everything typechecks across all three surfaces (mobile, `functions/`, `web/`) and
the Firestore rules validate. That is all.

**Three things must happen together, in this order.**

1. **`firebase deploy --only firestore`** — the rules gained the #99 spectator predicate, the
   `outAt` server-clock pin, the #88 `roster` collection, the #84 cleanup carve-outs and the #90
   soft-delete read guard. Several clients depend on them.
2. **`firebase deploy --only functions`** — six new functions (roster ×2, cleanup-phase ×2, traps,
   prefs, delete-sweep, undo-delete) plus changes to the geofence, members and cleanup triggers.
   This also finally deploys the **#94 dead-player geofence guard**, written and undeployed since
   2026-09-06 — and the client half of #94 *depends* on it.
3. **A new build, rolled out to everyone.** ⚠️ **Not optional and not independent.** Winner
   detection now advances a game to `phase: 'cleanup'`, a value no binary in the field recognizes.
   `gamePhase()` clamps unknown phases from here on, but that fix cannot reach a build that already
   shipped: an installed APK will land on no phase branch at all. **Deploying the functions before
   the build is out strands every existing install the moment a game ends.**

**Then a first run.** [TESTING_CHECKLIST.md](TESTING_CHECKLIST.md) (#58) covers the single-game
surface pass; the things that most want eyes on a device or in a browser:

- **a bare crossing going silent while a hazard still pushes** (#83) — the item's only open thread,
  and it needs a device inside a checkpoint radius;
- **a death** → #89's screen, #99's countdown, #88's roster losing the row;
- **a `cleanup` transition** → everyone visible, every checkpoint a marker, a drop ticked off by a
  *player*;
- **arming a trap kit** (#97) and **the join QR** on a GM phone, scanned from another phone (#92);
- **the web runbook filters** (#98a) — built 2026-09-06, **still never exercised in a browser**.
  The dev server serves the screen with no console errors, but reaching the Runbook needs a GM
  login and signing in is done by hand.
- **Get everyone onto one build first.** Stonedam Day 2 ran `buildVersion` 11, 15 and 16
  simultaneously, which confounds every measurement taken during it.

---

## Field-test findings

**82. Location jitter — players "all over the map" when the phone locks.** Reported after the
2026-09-04 game: with a phone pocketed and screen-locked, players teleport around the GM map.

*Cause.* Android's fused provider falls back to Wi-Fi/cell trilateration once the screen locks —
field-measured ~52 m accuracy while walking, and one stationary Pixel 8 reporting 22 m accuracy
while sitting ~64 m off. Every such fix moves the dot, because the client writes each fix
unconditionally and `minFixAccuracyMeters` gates only *checkpoint evaluation*, not the write.

> **RESOLVED 2026-09-05e — asking Android for `GPS_PROVIDER` instead of the fused provider is the
> whole fix.** Three field trails, 126 → 300 fixes, got there. The final one put two players
> through five crossings with their phones closed and **all 60 in-radius fixes taken while
> backgrounded**:
>
> | provider | Shannon median / p90 | Per median / p90 |
> |---|---|---|
> | `gps` | 10.2 m / **32.2 m** | 16.8 m / **26.5 m** |
> | `fused` | 16.6 m / **100 m** | 29.8 m / **147.3 m** |
>
> Medians improve ~40%, but the **tail** is the result: p90 100 m → 32 m and 147 m → 27 m. The bad
> tail that caused the missed crossing is simply absent on GPS_PROVIDER, and it is visible
> fix-by-fix at the crossings — same phone, same second, two providers: `fused acc 357 m` against
> `gps acc 18 m` (19 m out, INSIDE); `fused acc 291 m` against `gps acc 19 m` (15 m, INSIDE).
>
> **Also built along the way:** diagnostic capture on every fix (`speed`, `mocked`, `steps`,
> `appState`, `msSinceForeground`, `batteryOptimized`, `wakeLock`) plus `locationTrail` with
> `stepsSincePrev`/`metersSincePrev`; a **display-side accuracy gate** (`tooInaccurate`,
> `maxDisplayAccuracyMeters`, default 80 m) and speed gate in `common/locationStabilizer.ts`,
> deliberately in the **read** path so suppressing a fix can never alter checkpoint firing or blind
> the trail; a **partial CPU wake lock** (`modules/outdoor-native`, `wakeLockEnabled`) since a
> foreground service does *not* keep the CPU awake and `expo-location` holds no lock; a **polled**
> hardware step counter (`watchStepCount` does not deliver in the background); **exit hysteresis**
> (`EXIT_HYSTERESIS_FACTOR` 1.5) and a **20 s GPS request rate limit**.

**Three negative results, kept because each one closes a door:**

- **The motion gate was deleted before it ever shipped.** Replayed against the first trail it held
  **556 m** of one player's real movement and **980 m** of the other's (69% of their total): Android
  batches step delivery, so `stepsSincePrev` reads 0 on ~70% of fixes mid-walk, and its fail-open
  guard cannot distinguish "sensor reporting a stale 0" from "stood still". **Deleted, not tuned.**
  (#100's step corroboration is a different mechanism — 45 s lookback, polled counter, and it may
  only veto an *inferred* crossing. See that item for why the distinction is load-bearing.)
- **The jump is the correction, not the error.** Of 13 fixes implying >7 m/s, **11 arrived with
  accuracy improving** (one 133 m away with accuracy going 102 m → 6 m). The dot leaps because GPS
  reacquires and snaps back to truth, so holding the *incoming* fix keeps the player wrong for
  longer. This is why the gate rejects the bad fix rather than the correction after it.
- **Adaptive sampling cannot be adaptive in this arena.** `samplingMode` read `'near-checkpoint'`
  on 100% of fixes, because the furthest any player got from a checkpoint all walk was **123 m**.
  Any threshold above ~125 m selects everything here. (`NEAR_CHECKPOINT_M` was still cut 250 → 150
  as a better default for a larger arena — **a no-op for this one**.)
- **The confound was screen state, not the handset.** One tester checked their phone repeatedly and
  the other never unlocked theirs: median accuracy **12.9 m vs 38.4 m**, same walk, same woods. Doze
  depth tracks how long a device sits untouched. It was invisible in the data and surfaced only in
  conversation, which is why `appState` / `msSinceForeground` are now recorded per fix.

**Outstanding under #82:**

- **Checkpoint radius stays at 20 m — decided from data, do not widen.** The replay says a 20 m
  radius catches all five crossings on GPS-quality fixes. The earlier "widen to 40–50 m" suggestion
  was based on fused-provider error and is **withdrawn**: widening now would only add false
  triggers, which in a hidden-trap game punish a player who was never there and cannot dispute it.
- **Battery cost of continuous GPS — ANSWERED (2026-09-06, Stonedam Day 2). Not a problem.**
  Continuous GPS ran ~3 h with 10 players in an arena small enough that the receiver was effectively
  always on, and **exactly one player finished low**. The rate limit appears to bound the cost as
  intended, and the #35 low-battery beacon surfaced the one case on the GM roster rather than it
  being discovered when the player dropped off the map. **This is a fleet-level pass/fail, not a
  battery curve** — nobody isolated handset, starting charge, screen time or `wakeLockEnabled` arm,
  so cost per hour is still unquantified. Cite it as "battery was not a problem at Stonedam Day 2",
  never as "battery is measured". `PlayerLocation.battery` rides every fix, so a captured game
  yields the curve with no extra instrumentation.
- **The display-gate constants are still guesses.** 7 m/s, 60 s and the 80 m accuracy ceiling were
  chosen from p90s of 89 m and 116 m on one trail. Re-derive from the next `locationTrail` capture
  (a known route walked pocketed + locked, a control recording on the same handset, and a stationary
  segment where all movement is error).
- **Rendering the confidence data is dropped (2026-09-06).** `confidenceM` / `stale` / `held` reach
  both maps and nothing draws them; after the GPS_PROVIDER fix the map is good enough that accuracy
  circles and stale dimming are not worth the time. The fields stay — they cost nothing and still
  help when reading a trail back. **The clock-skew bug is parked with it**: `ageMs` subtracts a
  Firestore *server* timestamp from the GM device's `Date.now()`, so a skewed GM clock marks
  everyone permanently stale or never stale. Harmless while nothing renders staleness; fix it only
  if that UI is ever revived.
- **Fix cadence is unchanged at 17–23 s (p90)** and is the binding constraint — at walking pace
  that is a sample every 20–25 m, and you cannot reconstruct a path you never sampled. The 1–2 s
  medians in the third trail are an artifact of paired fused+gps writes; the wake lock showed no
  effect on cadence.
- **Capture-layer suspects, if a trail ever shows gaps rather than scatter.** `expo-location` has a
  known issue where updates batch to minutes after 5–10 min of sleep; `foregroundServiceType="location"`
  on Android 14+; and OEM battery allowlists (which Strava benefits from and we never will).
  **Verifying the #77 exemption grant on every player's phone is worth more than any of this code.**
- **Two data caveats for anyone reading a capture.** `satellites` is device-dependent — one handset
  reports 0 alongside good 18 m fixes because the OEM doesn't populate the legacy extra, so treat 0
  as *unknown*, never as "no satellites". And trail rows can **duplicate** from at-least-once
  function delivery: de-duplicate on `(playerId, clientUpdatedAt)` before computing counts.
- **`locationTrail` retention is four collections, not one.** `config.locationTrail` also spares
  `arrivals`, `checkpointTrips` and `entryTrips` from the end-of-game purge (see #100), because a
  trail is uninterpretable without them. **Delete all four once the run has been read.** No new
  privacy exposure — the trail already holds every fix, of which the arrival positions are a subset.

---

**100. Geofence quality — Stonedam Day 2 (2026-09-06).** The first run with enough arrivals to
measure the crossing logic statistically: 198 arrivals, 98 `checkpointTrips`, 10 players, 25
checkpoints all at a 20 m radius, over 3 h of play. Pulled live from Firestore near the end of the
game; `locationTrail` was **off**, so gap lengths are still unmeasured.

*What the data said.*

- **22% of arrivals (44/198) were recorded from outside the checkpoint radius**, nine of them
  >100 m out, worst 295 m. Cause: #49 pass-through with `MAX_SEGMENT_METERS = 400`. A 400 m line
  drawn between two consecutive fixes sweeps a corridor across most of an arena this size and clips
  a 20 m circle almost by construction.
- **The median arrival landed 17 m from centre at a 20 m radius** — crossings confirmed by fixes on
  the rim, not in the circle. The flat 100 m `minFixAccuracyMeters` gate let a 99 m fix vote on a
  20 m question.
- **29% of arrival docs (58/198) were repeats within five minutes** at the same checkpoint. One
  player recorded The Crossroads **six times in 2 m 41 s** at 9 → 72 → 55 → 113 → 109 → 16 m;
  another recorded Stone Bench Beach twice **2.4 s apart**. #82's exit hysteresis cannot reach this:
  it only guards a trip already latched `inside: true`, and a pass-through deliberately latches
  `inside: false`, so it is exempt from both the hysteresis and the `geofenceConfirmFixes` streak.
- **Two checkpoint pairs overlapped**, both **32 m apart with 20 m radii**. A player sitting between
  the first pair generated **15 arrival docs in 13 minutes**. Nothing in the editor warned.
- **`batterySaver: true` was the whole game's accuracy story.** It selected
  `Location.Accuracy.Balanced` — explicitly the ~100 m tier, which lets the fused provider serve
  trilateration instead of waking the receiver. `provider: 'fused'` throughout, with live fixes
  still being rejected at 156 m / 792 m in the closing minutes.
- **App Check has never worked in the field.** Every `submitRation` logged *"Decoding App Check
  token failed"* with `{"app":"INVALID"}` — `__DEV__` is false in a `preview` EAS build, so
  sideloaded APKs selected `playIntegrity`, which cannot return a verdict for an app the Play Store
  didn't install. Harmless only because enforcement is off; turning it on would have been a total
  mid-game outage.

> **Built (2026-09-06) — the crossing logic, the capture layer, and the accelerometer retry:**
> - **Per-checkpoint accuracy gate.** `accuracyRadiusFactor` (default 2) requires a fix's accuracy
>   to beat `radius × factor`, clamped between `MIN_ACCURACY_FLOOR_M` (25 m, so a small checkpoint
>   can't demand the impossible and fall silent) and the flat `minFixAccuracyMeters` ceiling. A
>   too-coarse fix `continue`s **without touching the trip** — an unreadable fix is not evidence of
>   leaving, so it must not reset a streak or trip the exit path.
> - **Tiered pass-through cap.** `passThroughMaxSegmentMeters` (default 150) is what the geometry is
>   believed on alone; between that and `CORROBORATED_MAX_SEGMENT_METERS` (400) a crossing is
>   admitted **only on positive step evidence**. A flat cap was tried and rejected on the replay: it
>   withdrew two crossings that were each a player's only arrival at that checkpoint, one of which
>   delivered a real runbook hint. Whether that walk happened is a question for the pedometer, not a
>   length threshold.
> - **Step corroboration** (`stepCorroboration`, default on) — the accelerometer retry. Three things
>   separate it from the motion gate deleted under #82: it compares readings at least
>   **`STEP_LOOKBACK_MS` (45 s)** apart rather than adjacent fixes; it runs against the **polled
>   hardware counter**, not the `watchStepCount` listener; and it may only veto an **inferred**
>   crossing no fix witnessed, never a real fix or a player's map position. That last one is
>   load-bearing — the counter under-reports and never over-reports, so only its positive direction
>   is trustworthy.
> - **Re-arrival cooldown.** `reArrivalCooldownMinutes` (default 5) is the backstop hysteresis
>   structurally can't be. A normal entry inside the window still latches presence and only withholds
>   the duplicate arrival doc; `lastArrivalAt` advances **only when an arrival is actually written**,
>   so a suppressed burst can't keep pushing the window forward.
> - **OS geofence promoted out of shadow mode** (`trustOsGeofence`, default on) — after shadow mode
>   showed **zero** `geofenceEnter` rows across 300 fixes and five crossings, it is now trusted as a
>   *second witness*: an Enter event satisfies `geofenceConfirmFixes` on its own and relaxes that
>   checkpoint's accuracy gate. It deliberately does **not** create an arrival by itself — the OS
>   watches an inflated circle (`radius × 1.5`, min +25 m), so believing the event alone would move
>   every checkpoint's effective radius outward. The position still has to be in-radius.
> - **Arrival provenance.** `Arrival.via` (`'fix'|'pass-through'|'os-geofence'`) and `.fixDistanceM`.
>   `latitude`/`longitude` stay the *actual* fix, never fabricated at the checkpoint — these two
>   fields separate "stood in the circle" from "a line was drawn through it", which this post-mortem
>   had to reconstruct by hand.
> - **Capture layer.** `wakeLockEnabled` and `locationTrail` both default **on**; `batterySaver`
>   moved `Balanced → High` (still GNSS, ~10 m tier) and 15 s → 20 s, so the saving comes from asking
>   less often rather than from accepting fixes too coarse to answer the question.
> - **Too-close checkpoints.** `findCloseCheckpoints()` in `common/geo.ts` flags pairs whose rims come
>   within `CHECKPOINT_MIN_GAP_M` (20 m), as a named Start-Game preflight **warning**, not a blocker —
>   stacking two objectives on one landmark is legitimate, it just shouldn't happen by accident.
> - **App Check provider by channel.** `production` attests for real; anything else uses `debug`
>   (register the device token under App Check → Manage debug tokens). Override with
>   `EXPO_PUBLIC_APP_CHECK_PROVIDER=attest|debug|off`.
> - **The evidence no longer deletes itself.** `cleanupOnGameEnd` deleted `arrivals`,
>   `checkpointTrips` and `entryTrips` the moment `status → ended` — Stonedam ended at 18:25:31Z and
>   every collection this analysis rests on was gone minutes later, which is why the 198-arrival
>   figures are a lower bound. All three are now spared whenever `config.locationTrail` is on: one
>   flag, one intent — *this game is being recorded*. `locations` is still purged unconditionally;
>   the trail supersedes it.

**Outstanding under #100 — all of it is measurement, and all of it needs one captured game:**

- **None of it is field-verified.** Typechecked and replayed against the Stonedam arrivals, not run
  on a device. Replaying the tiered cap + cooldown over that game's 198 arrivals gives 143 arrivals
  with **zero** player/checkpoint pairs losing their only crossing when steps confirm the long walks,
  and 139 with two such losses when steps deny them — the intended behaviour in both directions, but
  the pedometer's actual verdict on those two is unknown.
- **`STEP_LENGTH_M` (0.75) and `MIN_STEP_FRACTION` (0.5) are conventions, not measurements.**
- **Fix-gap length is still unmeasured.** The original question — how long does a player actually go
  without a usable fix — needs a trail, and Stonedam ran without one.
- **No capture exists yet for either.** The trail defaulting on, `fixGapMs`/`trustedStepsSincePrev`,
  and the retention fix all landed **after** the 2026-09-06 game. **The next captured game is the
  first one that can answer them** — do not go looking in `field-data/2026-09-06-stonedam-day-2/`,
  which predates all of it and had `locationTrail` off.
- **Members from before 2026-09-06b still need the role caveat.** Two players were promoted to GM
  mid-game after crossing checkpoints, which made member role an unsafe filter for post-game
  analysis. #91's `everPlayer`/`playerRun` fixed that going forward; older member docs did not get
  the history. (#102 is the reason the promotions happened at all.)

**101. Global announcements fire on a crossing, not on the clock.** Found 2026-09-08 in the
Stonedam **Day 1** record (`games/6kX2agUKJeLkQeu78Zoh`, 2026-09-05 13:12:29Z → 14:39:54Z) — a
different game from #100's Day 2, and one whose `broadcasts` are still intact.

The five voucher stations and both gear drops were authored as `timed` runbook entries with
`effect.audience: 'all-players'`. A runbook entry fires on a **crossing**; the window only gates
whether that crossing counts. So every player who walked into the site while the window was open
re-broadcast the same announcement to the entire field — and nobody walking in meant no
announcement at all:

- *"The Voucher Station at The Cliff Wall…"* — 14:29:03, 14:31:14, 14:34:03. Three identical pushes.
- *"The First Gear Drop can be found at The Cairn"* — `startAt` minute 60 (= 14:12:29), actually sent
  **14:32:21, 14:32:27, 14:34:43**. Twenty minutes late, then three times, two of them six seconds
  apart (two players arriving together).
- *"The Voucher Station at The Isolated Beach…"* — 13:54:39 and 13:59:12.

Eight pushes where three were meant. The cost is in the record too: at **14:16:16** the GM
hand-typed a `gm-message` — *"Drop one at rhe cairn is still unclaimed"* — because the announcement
naming that drop had not fired and would not for another sixteen minutes.
`config.tripIntervalMinutes: 2` is what let the repeats through, but the cooldown is not the bug.

> **Built (2026-09-08), the authoring half — the second of the two fixes below.** `EntryEditor` now
> warns when `trigger: 'timed'` and `audience: 'all-players'` are set together, pointing at the run
> sheet and the #44 voucher preset, and **#103's importer refuses the combination outright** rather
> than reproducing the defect five times from one paste.

**Outstanding: the fire-once latch (fix 1).** An `all-players` effect needs a game-scoped latch,
independent of the per-player trip cooldown — `entryTrips` is keyed per player per entry, which is
correct for a hazard aimed at the crosser and wrong for a broadcast aimed at everyone. The query it
needs already exists (#97's `trapAdmitsVictim` reads `entryTrips` by `entryId`); the ordering
detail is in [ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md#101-fire-once-latch-for-all-players-effects).
**This is a defect and should ride the Tier 12 deploy, not wait for the rest of Tier 13.**

**102. Dead players get promoted to GM, and that hands them the whole console.** Extends #100's
role-change bullet, which recorded the *symptom* on Day 2 and fixed the data-durability half with
#91's `everPlayer`/`playerRun`. Day 1 shows it is not incidental: **nine of the twelve tributes**
carry `role: 'gm'`, and every one of those member docs was written minutes *after* that player died
— Kurt out 14:06:25 / doc 14:21:53, James out 14:08:45 / doc 14:12:03, Big DAWG out 14:00:23 / doc
14:11:57, and six more on the same pattern.

So it is a deliberate, repeated workaround: promote the dead so they can watch the map. **#99 is
the feature they were reaching for**, and it is written but undeployed — this is the field evidence
that it belongs *in* the first deploy rather than behind it. Two residuals #99 does not close:

- **Promotion grants far more than sight.** Elimination, `fireRunbookEntry`, undelayed live
  positions, and the entire runbook — the secrets a spectator must never see. A GM who wants to be
  generous has exactly one control and it is much too coarse.
- **The roster silently changes meaning.** A promoted player reads as a GM, so the "who is actually
  playing" glance a GM takes during play stops being true. #88's roster needs a distinct
  **spectator** state, and the #85 action menu should offer "let them spectate" so role promotion
  stops being the nearest available thing.

---

## Tier 12 — closed except #86

Sixteen items from the 2026-09-06 post-game review and the player/GM emails of the same day.
**#84–#85 and #87–#99 are written** (see the Built & removed callout, and the deploy/verify section
above — none of it has run). One item was deliberately left:

**86. [Research] Move game logic out of the app shells.** *A real spike with a prototype, not a
paper exercise.* Two drivers, and both were named: the cost of authoring every rule twice
([services/gameService.ts](services/gameService.ts) at 987 lines against
[web/src/services/gameService.ts](web/src/services/gameService.ts) at 771, with `common/` holding
only a handful of genuinely shared modules), **and** having to ship an app update — and chase
everyone onto it — for what was only ever a messaging change.

> **Evaluate re-enabling OTA updates first.** The second driver is the sharper one and it may not
> need an architecture at all: `updates.enabled` was turned **off** deliberately (2026-06-19) after
> the install-over crash loop, and turning it back on addresses "I just wanted a quick messaging
> update" far more cheaply than server-driven UI. If OTA covers it, this item shrinks to the
> code-duplication half. Answer that question before prototyping anything.

The remaining question is whether the server can deliver a **generic, event-shaped state** — a
phase, things to show, actions the caller may take, typed notifications — that the shells render
without knowing what a hazard, a ration window or a district *is*. Weigh against what stays
client-side regardless (location capture, permissions, camera, background tasks, maps) and against
its real cost: the schema becomes an API contract with old binaries in the field.

---

## Tier 13 — 2026-09-08 planning & authoring

Fourteen items from two sources read together: the **event planning workbook** ("Hunger Games
Materials 2026", 14 tabs) and the **Stonedam Day 1 game record** in Firestore. The workbook is the
spec for what the app does not do — every column of numbers in it is a data model that lives in a
spreadsheet, and every rule written to compensate for the app is a feature request. The game record
says which of those actually cost something on the day.

**The through-line: the app runs the game well and plans it badly.** Tier 12 aimed at the live
surface and hit it. What is still on paper is everything that happens *before* Start and *after*
Close — authoring 33 runbook entries by hand the night before, reconciling numbered cards against a
sheet during play, and having no record afterwards of how far the plan actually got.

Three facts from the record shape the tier:

- **`game.rules` is the empty string.** All 38 rules — seven sections, briefed twice, closed with
  *"PLEASE RE-READ THE ENTIRE RULE SET"* — stayed in the workbook. The app has a rules field and it
  went unused.
- **The ration card numbers in Firestore match the workbook exactly** (Aaron 33, Payne 35, Tappan
  24, Kurt 23, Chris 27, Joe 31 then his second card 32, James 26 then 25). Twenty submissions,
  every one marked `valid` — a GM approving photos by eye against a spreadsheet. The mapping is
  deterministic, which is what makes #105 an import rather than a new authoring burden.
- **The game ran 87 minutes of a planned 210.** No deaths for 46 minutes, then eleven in 41.
  Voucher sites 3–5, the second gear drop and the entire end-game never happened. The workbook's
  pacing model (1–2 deaths per 30-minute window, evenly spread) was wrong in a specific, learnable
  way — and the app holds the only measurement of it.

**Build order — the importer first, because most of the rest is authored through it:**

1. ✅ **#103** the runbook CSV — export, import, dry-run diff, contract tests. **Done 2026-09-08**;
   the checkpoint CSV half is not.
2. **#107** presets + bulk authoring and **#116** bulk districts — the same authoring problem at a
   smaller scale, and #107 reuses #103's validation.
3. **#105 → #106** the card registry, then redemption. #105 gates #106.
4. **#104** player obligations — the largest item, and the only genuinely new game mechanic.
5. **#111** rulebook, **#114** stealth notifications, **#113** toll cadence — cheap and independent.
6. **#112** after-action report and **#115** kill attribution — both want a captured game first.
7. **#108** sponsor distribution, **#109** crew role, **#110** placement verification — the
   remaining paper.

**103. Import a runbook (and checkpoints) from CSV.** The night before Day 1, 33 runbook entries
were hand-authored between 19:46 and 20:13, and one more (`trap 5`, carrying an eight-player target
list) at **14:02 during live play**. Twelve of the 33 are near-identical "Found: *place*" entries.
That is the workbook's Traps and Drop Plan tabs being retyped into a web form.

> **Built (2026-09-08) — the runbook half, web-only as designed.** No callable, no rules change, no
> build: `firestore.rules` already grants the GM read/write on `runbook`.
> - `web/src/services/csv.ts` — RFC 4180 parse/serialize. Splitting on `,` was never an option; the
>   payload is prose a GM wrote, and Day 1's voucher-itinerary boon is a five-line string. BOM on
>   write (Excel mis-decodes the em-dashes without it), stripped on read.
> - `runbookCsv.ts` — the column contract. **One row per queue slot, merged on `key`**, which is the
>   only encoding that expresses a sparse `queueSlots` without a mini-syntax inside a cell, and it
>   lands directly on the Traps tab whose "Give to person number" column *is* the ordinal. The CSV is
>   **1-based**, `queueSlots` is 0-based; the import subtracts, because the sheet is already written
>   the way a GM thinks.
> - **Validation is all-or-nothing**, and ambiguous checkpoint names are fatal (Day 1 had `red 4` /
>   `red 8` / `yellow 5` / `blue 3`). A partially applied runbook is worse than none: the missing
>   half is invisible until a player walks into a site mid-game and nothing happens.
> - **Idempotent by construction.** Entries are written at `imp_<slug(key)>` via `setDoc`, so a
>   re-import updates rather than duplicating — and the prefix is a safety boundary: an import can
>   only touch its own namespace, never an entry authored by hand in the editor. `createdAt` is
>   preserved on update and staggered by row index on create, since priority ties break by creation
>   order and a batch stamps every row in the same millisecond.
> - **Refuses `timed` + `all-players`** until #101's latch lands, per that item.
> - **Never imports `trapKitCode`** — a GM typing codes into a shared sheet picks weak ones and the
>   sheet becomes the leak. Import the entries, let the app generate the codes, then *export* them
>   for printing.
> - **Player targeting rides on #96.** The CSV carries `targeted: true` and the entry stays inert
>   until people are assigned; it expresses intent, never identity.
> - Export CSV / Import CSV in the Runbook header; `RunbookImportModal` parses on open and writes
>   nothing until the GM has seen the diff, marking each row NEW or UPD. Errors block; warnings
>   (priority ties, inert targeted entries, `max_victims` without a kit) show and don't.
> - Contract tests in `runbookCsv.test.ts`: a round trip of all six real Day 1 entry shapes is
>   field-for-field identical, and thirteen failure paths each abort with a readable message and
>   write nothing.

**Outstanding: the checkpoints CSV.** Their coordinates come from the map, not a sheet, so the loop
is **place pins on the web map → export checkpoints CSV → fill in behaviour columns in Sheets →
import runbook CSV → dry-run diff → `startGamePreflight`**. The checkpoint *export* is what makes
the workbook's location column trustworthy rather than hand-copied, and it is the piece that is not
written. Column contract in
[ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md#103-csv-export--import-for-checkpoints-and-runbook).

**104. Player obligations — orders with a deadline the app actually tracks.** Four hazards in Day 1
issued a real-world deadline the app has no concept of:

> *"Go to the bathrooms within 10 minutes or die."*
> *"Go get them at the docks from your sponsor within 10 minutes or you are dead."*
> *"Make your way to the top of stonedam within the next 10 minutes or be eliminated."* (the mass version)
> *"You will have to eat two rations during this time interval or die from dehydration."*

Today a GM has to remember that a named player was told at 13:49 to reach a named place by 13:59,
and then check. The server already runs every crossing against every checkpoint and already knows
each player's position; this is mostly wiring, not new machinery.

**Two kinds, one model.** An obligation is a row on a player with a deadline and a satisfaction
condition: *reach checkpoint Y* (satisfied by a crossing) and *submit N rations this window*
(satisfied by the ration loop, and a direct modifier on the #11 starvation sweep). Both are created
by a runbook effect firing, both surface as a live countdown on the player's screen and a column on
the GM roster, and both resolve to satisfied or expired. **Expiry does not auto-eliminate** — it
raises the case to the GM, the way `starvationMode: 'gm-confirmed'` already does, which is the
setting Day 1 actually ran. Schema in
[ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md#104-player-obligations).

Every one of those four hazards also ends *"can be cancelled by a medkit"* — the app is currently
advertising a mechanic it does not implement. #106 is the other half of this item.

**105. The numbered-item registry.** Four tabs of the workbook carry the same four columns —
`ration number`, `voucher number`, `medkit number`, `trapkit number` — across starting gear, midgame
gear, prepositioned drops and stores; and Drop Plan rows 33–46 then do supply arithmetic by hand
(*"maximum theoretically needed 72 / estimated need 44 / total available 53"*).

The app has exactly one card field — an optional number on a ration submission — and
`enforceUniqueRationCards` catches a *repeat*. Nothing checks that a number is real, that it was
ever put in the field, or that it belongs to the player holding it. The registry is a collection of
numbered items with a kind, an optional assigned holder, an optional placement, and a consumed
stamp.

**The primitive already exists**: `RunbookEntry.trapKitCode` is a numbered physical card redeemed by
code, single-use, never enumerable by a client. #105 generalizes it to the other three kinds, and
the live supply forecast the Drop Plan tab was estimating falls out of it for free.

**106. The redemption loop — medkits, vouchers, and the end of the WhatsApp channel.** Rules 37–38
and the morning-of sheet route two mechanics entirely outside the app: *"send Shannon a photo of the
trap card via whatsapp or text, wait for confirmation…"* and *"send a photo of the medkit and rip up
the medkit, or we will trigger the trap consequences."*

**#97 already closed the arming half** — `armPlayerTrap` takes the code, resolves the site from the
player's own last fix, and honours an exclusion list, which is exactly what rule 37 asks for. What
is left is *consumption*: photograph a numbered card, have a GM approve it, and have that approval
do something. It is the ration pipeline — live camera capture, Storage upload, GM valid/reject —
generalized from one item kind to four, and the thing it does is cancel an obligation from #104.

This removes the last out-of-app channel, and with it a single human who was simultaneously running
medical, traps and medkits.

**107. Entry presets and bulk authoring.** Twelve of Day 1's 33 entries are the same entry twelve
times: `fixed-order`, `defaultNone: true`, `revealOnFire: 'triggerer'`, priority 2, one flavour line
each. The hand-authoring shows in the result — some fall back to `effect.kind: 'gm-notify'`, some to
`'notify'`, and one to `'notify'` with **no message at all**, which is a silent no-op nobody
intended.

A **cache-site preset** applied across a multi-select of checkpoints collapses the hour and removes
the inconsistency at the same time. Reuses #103's validation, and the `trap 5` entry authored at
14:02 *during play* is the case a preset most obviously serves.

**108. Sponsor gear distribution, in bulk.** The workbook's starting and midgame tabs are 12 players
× specific gear, and rule 34 requires drops *"clearly marked with the name of the person intended to
receive it."* The app can already do the delivery — `revealOnFire: 'targeted'` plus a targeted push
is exactly the shape — but a GM would hand-author roughly 24 entries the night before. So instead
Day 1 shipped four entries reading *"An anonymous sponsor has gifted you a weapon. **Message the GM
to arrange delivery.**"* and a human handoff.

Tellingly, the workbook's own "Sponsor Distributor" and "Where" columns are **blank**: that step did
not happen on the day. Paste the per-player gear table, generate the targeted entries and the
pushes. This falls out of #103 plus #107 more than it is its own build.

**109. A crew role, and check-off on the run sheet.** The workbook has a whole tab — "Gus-only
Cadence" — that is nothing but the run sheet filtered to one person, and the main cadence tab splits
rows between two names in a "Responsible Party" column.

The crew *were* in the app on Day 1 — as GMs. That is the gap: "helper" and "game master" are one
role, so running a voucher site requires the full console (see #102 for the other cost of that).

**This is not the role #99 superseded.** #99 dropped *“helper but not quite GM”* for the
**dead-player** case — someone eliminated mid-game who can now be sent to deploy a drop — and that
case stays closed: a dead player keeps `role: 'player'` and gains a read-only arena view. #109 is
the **never-playing** crew, who exist from `setup` onward, were on the island before anyone joined,
and need the run sheet rather than the map. The two do not overlap and the spectator view does not
serve this one.

Two parts: a **limited crew role** with the run sheet and neither map nor runbook, and **check-off
on run-sheet rows** so a GM can see "Voucher Site 3 live ✅ 11:29 by Aaron". Today the run sheet
fires automatically and nobody confirms the physical action happened.

**110. Placement verification for the pre-set.** Two P0 rows in the workbook's to-do tab were still
unchecked at game time: **"prep drops"** and **"Re-check all sponsorship drops."** The Drop Plan tab
names 15 physical sites with contents manifests, pre-set by three people the day before.

A placement mode — walk to each checkpoint, tap "placed", record the **actual** GPS at placement
along with the contents — replaces that checklist and quietly serves #100: a surveyed coordinate
beats one guessed on a map, and some geofence error starts there rather than in the fix.

**111. A structured rulebook, and an acknowledgement.** 38 numbered rules across seven sections
(GENERAL / FOOD / COMBAT / COMMUNICATION / SAFETY / SPONSORSHIP / ARENA), delivered at an evening
briefing, repeated in a morning-of tab, and closed with *"PLEASE RE-READ THE ENTIRE RULE SET before
we play tomorrow."* **`game.rules` in the Day 1 record is `""`.** The app stores free text and shows
it once in the tutorial; nothing is reachable mid-game.

Sectioned, numbered and searchable during play, plus a **read-and-acknowledged flag visible in the
#88 roster**, turns a recurring briefing problem into a screen. `cloneGame` (#65) already carries a
game forward, which is what makes "update the rules with lessons learned" — an actual row in the
workbook's to-do tab — a diff rather than a retype.

Worth recording while writing them: several rules exist *only* because the app cannot enforce
something (rule 29's "keep all other apps closed" is #77/#82; rule 21's duplicate death report is
#115). Those are the backlog in disguise.

**112. The after-action report.** Day 1 planned 210 minutes and ran 87. No deaths for the first 46
minutes, then eleven in 41. Four of six ration windows never happened; voucher sites 3, 4 and 5
never opened; the second drop and the whole end-game never ran. Two of six auto player-count
broadcasts fired.

A report written at Close — deaths per window, arrivals per site, ration compliance, which runbook
entries never fired, planned versus actual on every run-sheet row — is the calibration the Drop Plan
tab was guessing at, and the difference between planning next year from data and planning it from
memory.

**Retention is already solved**: #100's 2026-09-06b fix spares `arrivals`, `checkpointTrips` and
`entryTrips` whenever `config.locationTrail` is on. This item is the *rollup and the view*, not the
retention — though a small summary doc written before the purge would survive a game that ran with
the trail off, which is exactly what Day 1 was.

**113. Make the death toll follow the deaths, not the clock.** `playerCountBroadcast` seeds six
30-minute rows at Start. In Day 1 two fired (30 and 60 min) across an 87-minute game, and the one at
30 minutes said *"12 tributes remain"* — true, and stale within the hour. At **14:15:28** the GM
hand-typed *"4 tributes remain."* as a `gm-message`, 76 seconds after the automatic one had said 5.

A fixed cadence does not fit a death curve that is flat and then vertical. Options are a
death-triggered toll, a floor/ceiling on interval, or simply letting the existing per-death
broadcast carry the count — which it already does (*"Aaron has fallen — 11 tributes remain."*),
making the scheduled one largely redundant once deaths start. Cheap, and rule 26 promises players
an update every 30 minutes, so the promise needs to match whatever is chosen.

**114. Stealth notifications.** Rule 27, in full: *"DO NOT KEEP YOUR PHONE ON SILENT. You may miss
out on important updates. Importantly, though, loud phone notifications may also give away your
position to nearby tributes."*

The app forces players to choose between missing information and being found, and the rules then
try to arbitrate it. A vibrate-only critical channel plus a quiet channel for the "N remain" chatter
resolves it in the app instead — an Android notification channel split and the iOS equivalent, with
a per-player toggle. This is a stealth-game mechanic, not a settings screen.

**115. Kill attribution and the death manifest.** Rule 21 says tap "I've been killed" in the app;
the morning-of sheet *also* says message the GMs before you move. The duplication exists because the
GM needs two things the button does not capture — **who** and **what was left there**: *"leave your
bag where you died… that is how we know where your stuff is in case no one else picks it up."*

A "who killed you?" picker on the #89 death screen feeds kill counts into #88's standings, and the
death pin (built, GM map) already knows the location — adding the loot manifest to it serves rule
21's stated purpose and gives cleanup crews a retrieval list. Wants #105 for the manifest to be
anything better than free text.

**116. Bulk and random district assignment.** **Not one member doc in Day 1 carries a `district`.**
The workbook assigned all 12 with `RAND()`, the Traps tab's "DO NOT give trap if both tributes from
the same district show up together" depends on it, and the #5 same-district suppression is fully
built — so the rule never ran, in a game that was designed around it.

The feature is not missing; it is unusable at 9pm the night before, because it is 12 individual
edits through a per-player modal. Randomly assign N per district across the roster, or paste a
name→district column. Small, and it unblocks a mechanic that already exists.


---

## Tier 11 — P3 polish *(closed)*

**Built 2026-06-17** — #41 end-game phase, #42 arena overlay, #43 practice game, #44 voucher preset,
#45 post-game media; all in the Built & removed callout. **#57 per-GM teams is dropped**
(2026-09-06): each GM owning a filtered subset of players was recorded after the 2026-06-07 field
test and is no longer wanted, because the GM team runs 1–2 phones plus a web dashboard over a
*shared* view and partitioning it would work against how they actually operate. Number retired,
never reused. Nothing outstanding in this tier.

---

## Deferred — public launch / app-store gating

Only matter when going **wide** (public store listing / large distribution); they do **not** block
the functional APK. Confirmed 2026-09-06 that no public launch is planned, so both stay parked.

**46. App Check enforcement.** The per-UID `joinGameByCode` throttle (`enforceJoinRateLimit`) is
already in place; the remaining gap is App Check: `functions/src/games.ts` has
`ENFORCE_APP_CHECK = false`. Before a public launch, register App Check on both platforms, verify
real builds get tokens, then flip the flag. (#100 found that App Check has never returned a valid
token in the field — a `preview` APK selects `playIntegrity`, which cannot attest an app the Play
Store didn't install. That is now fixed by channel, but it is the reason this flag must not be
flipped without verifying real builds first.)

**47. Restrict the Google Maps API keys.** `app.json` ships Maps keys in the binary — lock each to
its bundle ID / SHA-1 and the Maps SDK in Cloud Console before wide release. Console/ops task, no code.

---

## Suggested order

1. **Deploy and verify Tier 12** — rules → functions → **a build rolled out to everyone**, in that
   order, then a first run. This is the whole of
   [Not yet deployed, not yet verified](#not-yet-deployed-not-yet-verified) and it blocks everything
   that follows, because nothing written since 2026-09-06 has been seen working.
2. **Take #101's fire-once latch and #99 with that deploy.** #101 is a defect, not a Tier 13
   feature; #102 is the field argument for shipping #99 *in* the first deploy rather than behind it.
3. **Capture one game.** `locationTrail` defaults on and now keeps the arrivals and trip latches you
   need to read it against, so #82's gate constants and #100's step-length and fix-gap questions all
   come out of a single recorded run for free. **Get everyone onto one build first.**
4. **Continue Tier 13** — #103's checkpoint CSV, then #107/#116, then #105 → #106, then #104. The
   tier's own entry carries the ordering and the reasoning.
5. **#86**, the one Tier 12 item not built. Answer the OTA question first: `updates.enabled` was
   turned off deliberately after the 2026-06-19 install-over crash loop, and re-enabling it may
   retire half the motivation outright.
6. **Deferred (#46–#47)** waits for a real public-store launch.
