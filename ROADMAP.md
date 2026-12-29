# Outdoor GM — Enhancement Roadmap

Outstanding work only. **Built functionality lives in the [README](README.md#features)**;
implementation-ready schema/enforcement detail for the items below is in
[ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md) (keyed by the same item numbers); see
[COMPETITIVE_ANALYSIS.md](COMPETITIVE_ANALYSIS.md) for prioritization rationale.

**Current focus: a beautifully functional APK for a limited, trusted user base** — not a public
store launch. Items are grouped by tier, roughly in build order. Numbers are **stable and never
reused**; a shipped item moves to the **Built & removed** callout below (one-line summary; full
detail in git + the README) rather than being renumbered.

> ## ⚠️ Where this stands (2026-09-08, end of the Tier 13 build)
>
> **Everything through Tier 13 is written except #86; none of it has run.** The Firestore rules, the web dashboard and all Cloud
> Functions went out 2026-09-13; **the app build has not** — read step 3 below before running a real
> game.
> Treat every "Built" note in this file as *written and reviewed*, never as *seen working* —
> the deploy order and the first-run list are in
> **[Not yet deployed, not yet verified](#not-yet-deployed-not-yet-verified)** immediately below.
> **The `functions` deploy and the app build must go out together**: deploying the functions
> first strands every existing install the moment a game ends.
>
> Tier 13 added five collections (`obligations`, `items`, `redemptions`, `rules`, `summary`),
> three callables (`submitRedemption`, `reviewRedemption`, plus the `obligationSweep`
> scheduler), a third join code, and **a new `crew` role that touched every `role !== 'gm'`
> check in the codebase**. The rules file grew accordingly and has *not* been through the
> emulator — see #109's note, which is the one item in the tier that genuinely wants it.

**Open work, in one place.** Everything below is either a **field measurement** (which needs a
game, not a keyboard), the **deploy + first-run verification**, the **#86 spike**, or **#117**, the
first new build queued behind all of that:

- the deploy and first-run pass below — the only thing standing between all of this and a game;
- the field measurements under **#82** (gate constants) and **#100** (step length, fix-gap length),
  both of which come out of one captured game for free;
- **#86**, whose OTA question is now answered (see the item) and which is therefore smaller than
  it was;
- **#117**, the GM edit interface redesign — design received 2026-09-09, `web/` only, queued
  deliberately behind the deploy and one real game;
- the deferred public-launch gating (**#46**/**#47**), parked.

Tier 11 is closed and **#57** per-GM teams is dropped.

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
> - **101–116** — **Tier 13, the 2026-09-08 planning & authoring build** (every item except
>   **#86**, still open below). Read against the event planning workbook and the Stonedam Day 1
>   record, the tier's through-line was that *the app runs the game well and plans it badly*.
>   - **#101** the fire-once latch — an `all-players` announcement fires once for the game, not
>     once per crossing; Day 1 sent eight pushes where three were meant. Plus the authoring guard
>     and the importer's refusal of `timed` + `all-players`.
>   - **#102** `GameMember.spectator` — sight without the console, because nine of twelve tributes
>     were promoted to GM minutes after dying just to watch the map.
>   - **#103** CSV export/import for the runbook *and* checkpoints, all-or-nothing, deterministic
>     ids, dry-run diff. The checkpoint half closes the loop: pins → export → author in Sheets →
>     import → preflight.
>   - **#104** player obligations — orders with a deadline the server tracks (`reach` closed by a
>     confirmed crossing, `rations` by the ration loop), a ticking card for the player, a countdown
>     column for the GM. **Expiry never eliminates.** The one place it changes an existing rule is
>     the #11 starvation sweep, which now asks for what is owed rather than assuming one.
>   - **#105** the numbered-card registry (`items`) — the workbook's four card columns as one
>     inventory, plus `checkCard` flags on the ration review and the Drop Plan tab's supply
>     forecast as a query.
>   - **#106** redemption (`redemptions`) — photograph a voucher or medkit, GM approves, the card
>     is spent and a #104 deadline is cancelled. Removes the WhatsApp channel rules 37–38 ran on.
>   - **#107** entry presets — four templates drawn from shapes Day 1 typed by hand, applied across
>     a multi-select; **#116** bulk/random districts, because not one Day 1 member doc had one.
>   - **#108** sponsor gear in bulk — the gear table as targeted drops that name the item, instead
>     of "message the GM to arrange delivery".
>   - **#109** the `crew` role + a third join code + run-sheet check-off. The `role !== 'gm'`
>     audit found real bugs — crew would have been auto-starved and could have been crowned winner.
>     `isPlayerRole` now has one definition (`common/roles.ts`, mirrored in `functions/`).
>   - **#110** placement verification — walk the sites, record where you actually stood; the pin
>     moves and `placedFrom` keeps the difference computable, which feeds #100.
>   - **#111** the numbered rulebook (`rules`), searchable mid-game, with a scroll-to-end
>     acknowledgement. `game.rules` was the empty string for the whole of Day 1.
>   - **#112** the after-action report (`summary`), written before the purge. **The rows that earn
>     it are the zeros.**
>   - **#113** the death toll fires only when the count has changed; **#114** stealth
>     notifications, which is rule 27 as a switch; **#115** kill attribution + the death manifest,
>     which is rule 21's second half.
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

**Nothing from Tier 12 or Tier 13 has run on a device.** Rules, hosting and functions were
deployed 2026-09-13 (steps 1–2 below); the app build was not. Everything typechecks
across all three surfaces (mobile, `functions/`, `web/`) and 158 unit tests pass. That is all
that is true.

✅ **The Firestore rules went through the emulator 2026-12-28** (`npm run test:rules` from `web/`;
Storage rules still untested). Six holes found and fixed in the repo — **none of it deployed yet**,
so the live rules still have them:

- any member could read the GM and crew join codes (now in GM-only `gameSecrets/{gameId}`);
- crew could mark themselves out and wait their way onto the spectator map;
- a dead player could un-kill themselves;
- listing `markers` returned other players' targeted ones;
- signed-in non-members could read global broadcasts and markers;
- a player could change a pending ration's card number, past the unique-card check.

**Deploy order:** `firestore:rules` → `functions` → `hosting` →
`functions/scripts/migrateJoinCodes.js` (`--dry` first). The first hole stays open on existing games
until that script runs. After it, a GM on an app build older than this change sees `…` for the GM
code and must read it from the web dashboard.

**Three things must happen together, in this order.**

1. ✅ **Rules deployed 2026-09-13** — `firestore:rules` only; storage rules and indexes were
   not pushed. Diffed against the live rules first (last released at `fc0bdbc`, 2026-08-15):
   every change is additive for clients already in the field **except** `locations` writes now
   requiring `isGamePlayer`. No installed build uploads a GM's position — tracking starts only
   from `app/(app)/player/game.tsx` — so it affects nobody; and `markPlayerOut` has written
   `outAt: serverTimestamp()` since the June APK, which satisfies #99's pin. **Still not run
   through the emulator.** Hosting went out in the same deploy (from `56bd075`; redeployed through `f9af53d`), and it can
   invoke two callables that are not deployed — `reviewRedemption` (#106) and `undoDeleteGame`
   (#90). Neither fires on load; both fail on use until functions ship. `f9af53d` also
   fixed hosting's cache headers: every SPA route had been served `max-age=3600`, so a GM kept
   the previous build for up to an hour after any deploy.

   Originally: `firebase deploy --only firestore` (and `--only storage`). The rules gained: #99's
   spectator predicate and the `outAt` server-clock pin; the #88 `roster`; #84's cleanup
   carve-outs; #90's soft-delete guard; and from Tier 13 — `obligations`, `items`,
   `redemptions`, `rules` and `summary`; #102's `spectator` pin; #115's write-once death
   report; and **#109's re-decided member grants** (`checkpoints`, `locations` and `roster`
   narrowed from any member to players; `scheduledEvents` opened to crew for reading and for the
   three `done*` fields). `storage.rules` gained the #106 redemption path.
2. ✅ **Functions deployed 2026-09-13** — all 30 in one release: 11 created, 19 updated, none failed.
   Checked first that no game was in `play`/`lobby`/`endgame` (all six active games were in
   `setup`) and that the release deleted nothing. **One defect on first run:** `obligationSweep`
   (#104) failed every minute with `FAILED_PRECONDITION` — its collection-group query
   (`status == 'open'`, `dueAt <= now`) had no composite index, so the first real deadline would
   never have expired. The index is now in `firestore.indexes.json` and deployed; live indexes
   were diffed first (the file matched the project exactly, so nothing was removed), and the sweep
   has reported `status: 'ok'` since. The other scheduled functions (`runScheduledEvents`,
   `starvationSweep`, `rationPings`, `sweepDeletedGames`) came up clean.

   Originally: **`firebase deploy --only functions`** — the Tier 12 six (roster ×2, cleanup-phase ×2, traps,
   prefs, delete-sweep, undo-delete), plus Tier 13's `obligationSweep`, `submitRedemption` and
   `reviewRedemption`, plus changes to the geofence, members, rations, starvation, run-sheet,
   cleanup and prefs triggers. This also finally deploys the **#94 dead-player geofence guard**,
   written and undeployed since 2026-09-06 — and the client half of #94 *depends* on it.
3. **A new build, rolled out to everyone.** ⚠️ **Now urgent: the functions it depends on are live.**
   Until the build is on every phone, **a game that ends by winner detection strands its players**:
   `onMemberWrite` writes `phase: 'cleanup'` ([members.ts:170](functions/src/members.ts)), and the June
   APK's player screen renders the play view only for `play`/`endgame` and results only for
   `results` — so on `cleanup` it renders neither, and tracking stops. Recoverable (a GM on the web
   dashboard can advance `cleanup → results`), but not graceful. **Until the build ships, run real
   games with `winnerDetection` off, or end them with End Game** — the June APK's own End Game writes
   `results`, not `cleanup`. **Not optional and not independent.** Winner
   detection advances a game to `phase: 'cleanup'`, a value no binary in the field recognizes.
   `gamePhase()` clamps unknown phases from here on, but that fix cannot reach a build that has
   already shipped: an installed APK will land on no phase branch at all. **Deploying the functions
   before the build is out strands every existing install the moment a game ends.**

**Then a first run.** [TESTING_CHECKLIST.md](TESTING_CHECKLIST.md) (#58) covers the single-game
surface pass. What most wants eyes on a device or in a browser:

- **a crew login** (#109) — the largest rules change here, and the one whose failure mode is
  silent. Confirm a crew member sees the run sheet, can tick their own row, and is *denied* the
  map, the roster and the runbook.
- **a bare crossing going silent while a hazard still pushes** (#83) — still the oldest open
  thread, and it needs a device inside a checkpoint radius.
- **an obligation** (#104): fire a hazard carrying one, watch the player's countdown, satisfy it by
  walking to the site, then let another expire and confirm **nobody is eliminated**.
- **a death** → #89's screen with #115's picker, #99's countdown, #88's roster losing the row.
- **a `cleanup` transition** → everyone visible, every checkpoint a marker, a drop ticked off by a
  *player*, and the #112 report written before anything is purged.
- **arming a trap kit** (#97), **redeeming a medkit against a deadline** (#106), and **the join QR**
  on a GM phone scanned from another phone (#92).
- **the web GM surfaces** — the Tier 13 modals (rulebook, registry, redemptions, presets, sponsor
  gear, districts, after-action) have never been opened in a browser, and neither has #98a's
  runbook filter bar. The dev server serves them with no console errors, but reaching them needs a
  GM login and signing in is done by hand.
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

---

## Still open — #86, the platform spike

Tiers 12 and 13 are otherwise written (see the Built & removed callout). One item remains, and
its own entry said to answer a question before prototyping anything. **That question now has an
answer**, which is most of what this section is.

**86. [Research] Move game logic out of the app shells.** *A real spike with a prototype, not a
paper exercise.* Two drivers were named: the cost of authoring every rule twice, **and** having to
ship an app update — and chase everyone onto it — for what was only ever a messaging change.

> ### The OTA question, answered (2026-09-08)
>
> **The crash loop that disabled OTA was a development hazard, not an OTA-in-production hazard —
> and the config already carries the guard against it.**
>
> `updates.enabled` was turned off in `deabebc` (2026-06-19). Its own commit message states the
> root cause precisely: *"Android keeps app data across an install-over, and expo-updates loads the
> previous build's cached JS bundle, which is incompatible with the new native binary
> (globalThis.expo missing → 'main' not registered → error-recovery reload loop)."*
>
> That is a **stale-cache-meets-new-native-binary** mismatch. It is not what an OTA update does:
> an OTA ships JS to a binary that has not changed. The mismatch arises when the *binary* changes
> underneath a cached bundle — which is exactly the install-over-a-dev-build loop, repeated at the
> same version, many times a day.
>
> And `app.json` still sets `runtimeVersion.policy: "appVersion"`. That policy is the mechanism
> that prevents the production case: an update only reaches binaries whose `version` matches the
> one it was published from, so a native change that bumps the version is unreachable by the old
> channel's bundles. The crash loop happened *because development rebuilds keep the same
> `version`*, which is the one situation the policy cannot separate.
>
> **Recommendation: re-enable OTA, with one discipline.** Bump `expo.version` on any build that
> changes native code — which the iOS notes already require for TestFlight anyway. Keep it off in
> dev, or accept that a dev install-over may need the `pm clear` recovery that is already
> documented.
>
> **Not flipped here.** This changes runtime behaviour for every installed copy of the app and
> needs a build to take effect; that is the user's call, not a side effect of a roadmap item. The
> flag is one line in `app.json`.

**What that leaves.** The messaging-change driver is answered by OTA and does not need an
architecture. **This item therefore shrinks to the code-duplication half** — and that half has
grown since the item was written: `services/gameService.ts` is now 1331 lines against `web/`'s
1194, though `common/` has also grown to ten shared modules (`roles.ts` was #109's).

The remaining question is whether the server can deliver a **generic, event-shaped state** — a
phase, things to show, actions the caller may take, typed notifications — that the shells render
without knowing what a hazard, a ration window or a district *is*. Weigh against what stays
client-side regardless (location capture, permissions, camera, background tasks, maps) and against
its real cost: the schema becomes an API contract with old binaries in the field.

> **A caution the Tier 13 build earned.** #109 is the closest thing yet to a preview of that cost.
> Adding one role value meant auditing fifteen server-side predicates, five rules blocks and two
> client routing paths, and the audit found bugs in six of them. A shared server-driven state
> would put *every* game concept through that shape of change. That is an argument for the
> `common/` + predicate approach the tier has been converging on, and against the API contract —
> or at least an argument that the spike must cost the migration, not just the design.

---

## Next after the deploy — #117, the GM edit interface

**117. The GM edit view — storylines, a timeline and an inline-edit table.** *Design received
2026-09-09; `web/` only; nothing built.* Replaces the current split between the **setup screen's
checkpoint modal** and the **separate `/runbook` page** with one GM edit view: a header tab group
over the same data, no modals in either tab.

**Build plan: [PLAN_117.md](PLAN_117.md)** — five phases, file-level, with the exit criteria for
each. Phases 0–3 are the shippable product; Phase 4 (the drag layer and the two creation flows) is
gated on a real game having been authored in the new UI first.

**Design source.** `context/GM redesign/design_handoff_gm_edit_view/` — the `README.md` handoff
(layout, tokens, interactions, copy, known layout traps), `design-reference.html` (a static 1400 px
mock of the two views), and **`GM Edit View.dc.html`**, the full design document: eight turns of
options, newest first, ending at turn 0 = today's two screens recreated. The canvas references a
`support.js` that is not in the bundle, so its pan/zoom chrome is dead — **it still renders
correctly as a static page**, every card inline, which is all a builder needs. *(An earlier bundle
without the design document was delivered first and has been deleted — `GM redesign` is the only
copy.)*

**High fidelity**: colors, type sizes, weights, spacing and copy in the mock are final. The mock's fixed 1400 px is the frame only — in production both views are
fluid (a `flex: 1` track beside a fixed 236 px label gutter; timeline bars positioned as
percentages of game duration), because the GM works on anything from a 13" laptop to an external
monitor.

### The organising idea: a storyline

A **storyline** is a GM-authored, user-named tag that groups the entries belonging to one piece of
game design — "Voucher station cadence", "Cornucopia arrival order", "Gear drop locations". It is
**orthogonal to trigger type**: an announcement, a map reveal and a timed window can carry the same
tag, and one entry can carry several. Collapsing a finished storyline is what makes a 38-entry
runbook navigable — which is the actual complaint the redesign answers.

**Tagging is purely organisational and must never change what an entry does, when it fires, or its
priority.** Nothing in `functions/` reads it. An entry in two storylines is one record shown twice;
editing it in either place writes the same doc.

### Two views over the same data

- **Timeline (5a).** Rows are storylines; the x-axis is elapsed game time, ticked every 30 min.
  Collapsed, a storyline is one roll-up bar ("N events · start → end"); expanded, its members
  indent underneath as their own rows. **Actual fires are 9 px hollow rings on a sub-row under
  each event** — hollow means it happened in the field, which is what makes plan-versus-reality
  legible after the game. The bottom strip carries the chronology checks and the ±5/±15 min
  "shift the whole cadence" controls.
- **Table (7a).** No time axis; rows grouped under collapsible storyline headers. Clicking a row
  **expands the complete edit flow inline, inside the table** — no modal, no navigation, one open
  row at a time. Columns: EVENT / SITE / WHEN / WHO / EFFECT / P / LAST RUN.

`selectedEntryId` and the collapsed-storyline set **must survive the tab switch** — switching from
Table to Timeline with a row open lands on that event selected in the timeline.

The tab set drifted across the design turns (`Plan / Map / Sites` in turn 6, `Timeline / Table /
Map` in turn 7, plus a `Rules` tab in turn 3). **The handoff's state block is the authority**:
`view: 'timeline' | 'table' | 'map' | 'sites'`. Only `timeline` and `table` are designed.

### The sentence builder — the part that earns the rewrite

Inside the expanded row, "WHAT THIS DOES" is a plain-English sentence with each variable rendered
as a dropdown trigger:

> When **[audience]** reaches **[site]** between **[start]** and **[end]**, give them a
> **[effect]** and **[reveal clause]**.

**The sentence *is* the trigger — there is no separate trigger-type control.** Changing a phrase
changes `trigger` / `effect` / `startAt` / `endAt` underneath. This is the direct fix for "it's not
clear which type to choose", which is the standing complaint about today's editor and the reason
`fixed-order` / `always-on` / `timed` / `gm-prompted` keeps needing explaining.

### Chronology checks — all three are 6 Sept defects

These run per storyline and surface in both views. They are the reason a GM opens a storyline
before game day, and each one is a defect that actually happened:

1. **Announce-only storyline** — reveal/announcement entries for a site with nothing that makes the
   site *do* anything. *"Stations 3, 4 and 5 were announced but have no opening row and never
   opened in the woods."*
2. **Reveal long before open** — a site revealed more than ~30 min before the window that makes it
   live. *"revealed 2:12 — 78 min before it opens"*, with a one-click "Move reveal to open − 6 min".
3. **Effect/text mismatch** — `effect.kind === 'hazard'` on a message that reads as an
   announcement. This shipped: "South Beach Start – Fifth Arrival" was authored as a hazard and
   **landed on a real player as damage**. Heuristic only — render a warning badge, never block the
   save.

Plus three drawn from data that already exists: **fires for nobody** (#96's inert entries),
**overlapping radii** (two live sites whose detection circles intersect), and **never fired**
(post-game only).

### What it replaces, and what has to survive

`web/src/screens/RunbookScreen.tsx` (741 lines) and `web/src/components/EntryEditor.tsx` (783) go
away, but they carry work that must be ported into the new toolbar rather than lost: **#103's CSV
import/export**, **#107's presets**, **#108's sponsor scaffold**, the scheduled-announcements pane
(#61), and the **#98a filters including #96's "needs players" axis**. Checkpoint *placement* — map,
radius, icon, visibility — is the undesigned `sites` tab; until that is designed, the setup screen's
existing modal keeps owning it.

### Decided by default (push back if wrong)

- **`collapsed` is per-device, not on the doc.** The handoff puts `collapsed` on the shared
  `Storyline` record while calling it "persisted per GM". Two GMs in one game would fight over it,
  the way #95's seen-set would have. It goes to `localStorage`, keyed by game — see the schema.
- **The chronology checks live in `common/`, not `web/`.** They are pure functions over entries and
  checkpoints; the mobile GM and a future preflight both want them, and #109 is the standing
  argument for expressing this shape of thing as a shared predicate rather than as care.
- **The drag layer is the second half.** Move/resize/snap-to-1-min, drag-a-row-onto-a-header to
  re-tag, and 6a's draw-on-row creation all sit on one interaction substrate; 6b's cadence builder
  is a separate screen that does not need it. Build 7a's table with inline edit and the 5a timeline
  read-only first, keep "+ New event" as an appended pre-filled row, then add the drag layer and
  6a/6b once a game has actually been authored in the new UI — which is also when it becomes clear
  whether drawing or the builder is the gesture GMs reach for.

### Creating events — two flows, both from the design document

`GM Edit View.dc.html` is eight turns of iteration, newest first (turn 0 is today's screens,
recreated). Turn 6 is the creation flow and is the part "+ New event" needs:

**6a — draw it on the row.** Drag a span on any lane and the event is drawn there; drag a span on a
*storyline header* row and it joins that set. No modal — the timeline stays live behind a right
panel headed `NEW EVENT · 1:30 → 2:00 · Top of Stonedam · esc to discard`, carrying the same
sentence builder as 7a, the message field, and a STORYLINE pill **inherited from the row you drew
on**. Two things below that are the reason to build this flow rather than a form:

- **`FITS THE CADENCE`** — the chronology check running *at authoring time*, not just in the check
  strip: *"Station 3 was announced at 0:17 and now opens at 1:30 — a 73 minute walk-up gap"*, with
  `Tighten to 0:45` / `Keep 1:30`. Check #2 turned into an offer at the moment the mistake is made.
- **`DO THE SAME FOR THE OTHERS`** — a checklist of the storyline's sibling sites with the same
  shape pre-applied (`✓ The Docks — station 4  2:00 → 2:30`, `✓ South Beach — station 5
  2:30 → 3:00`, `The Isolated Beach — station 1 already open`), so the button reads **"Create 3
  events"**. Drawing one event and replicating it across the set is the actual gesture; the
  single-event case is the degenerate one.

**6b — the cadence builder.** Full-screen, **nothing saved until commit**, for authoring a whole
set at once. Left, THE PATTERN: a name; SITES, IN ORDER (drag-reorderable, each showing its radius,
plus "pick sites on the map"); **EACH STATION GETS** — four independent toggles (`📢 announcement
ahead of opening −15 min`, `👁 reveal on the player map at announce`, `✨ an open window — the boon,
30 min long`, `📢 a last call before it shuts −5 min`) with a live count *"3 of 4 on → 15 events
across 5 sites"*; SPACING (`Every 30 min` / `Spread evenly` / **`By walk time`**) over a
`from 0:30 → 3:00` range; and a MESSAGE TEMPLATE with `{nth}` and `{site}` placeholders, filled per
site and editable afterwards without breaking the set.

Right, **WHAT WILL BE WRITTEN** — the actual rows, grouped by site, before anything is written, with
per-bar drag to override just one. It **clash-checks against existing entries** as it previews
(*"3 new · 1 existing kept"*, *"existing trap 1:53 — overlaps the last 7 min"*) and surfaces a
`ONE CLASH TO SETTLE` panel: keep both, or push the window. Commit writes the rows into the
storyline; collapse it and the whole cadence is one bar again.

> **`By walk time` needs routing.** The other two spacings are arithmetic; this one needs
> site-to-site travel time, i.e. a Mapbox Directions or Matrix call (walking profile) at authoring
> time. It is the only part of #117 that adds a network dependency and a per-request cost. Build
> the two arithmetic modes first and treat walk-time as optional — the arena is small enough
> (#82 found the furthest any player got from a checkpoint all game was **123 m**) that straight-line
> distance over an assumed pace may be close enough to skip the API entirely.

**Also in 6a, worth taking:** a `⌘K Jump to anything` affordance in the header, and the
**silent-sites roll-up** — placed checkpoints with no runbook entry collapse to one row
(*"Navigation only · 13 sites"*, or in 3a at Stonedam density, *"19 silent sites hidden — they have
no behavior, so no row · show all 31 ▾"*). At 31 sites and 38 entries that roll-up is what keeps
the lane stack readable.

### The map inset — 3a's right rail

3a itself is a *sites-as-rows* spine and is **not** what to build; what the handoff points at is its
right rail, to be lifted into the timeline. A `FOLLOWS SELECTION · 250 m` map inset with `−` / `+` /
`⤢`, re-framing to the selected event's site — the real `GameMap`, not the mock's placeholder —
over a stack of: the selected entry's badge line, **WHAT WILL ACTUALLY HAPPEN** (the sentence
rendered as prose: *"Between 1:48 and 3:12, a player who walks into this site loses their next
ration. Outside the bar, the site is dead."*), a **MAKE IT** segmented control
(`Timed bar` / `All game` / `Held by me` — "same row either way; *all game* just stretches the bar
end to end", which is how the timeline absorbs `always-on` and `gm-prompted`), MESSAGE, a `✓ Saved`
state, and `◂ prev row · next ▸`.

That last control answers the question the two designed views leave open: **where untimed entries
live on a time axis.** `always-on` is a bar spanning the whole clock; `gm-prompted` is "held by
you", parked in a no-clock band until fired; `fixed-order` has no plan-time at all and shows only
its hollow fire rings post-game. Take this from 3a rather than inventing it.

### The ungrouped table — 7b

The variant shown when sorting by anything other than Storyline: group headers drop, **STORYLINE
becomes a per-row column**, and the column order changes to `WHEN / EVENT / SITE / STORYLINE /
EFFECT / LAST RUN`. Header summary reads *"19 events · sorted by time · 3 need attention"*. 7b's
own card is a *docked* editor (all 19 rows stay visible while one is edited) rather than 7a's
inline expansion — **7a is the chosen one**; take only the ungrouped column layout from 7b.

### Three corrections to the handoff

The handoff states that "every hex value below already exists in `web/src/index.css`". Three claims
do not hold, and building to the letter without checking would produce the wrong colors:

- **`--accent`, `--moss` and `--danger-dim` do not exist.** Today's names are `--primary`,
  `--secondary` and `--danger`.
- **`--danger` is `#c0392b`, not the `#e8402a` the design uses for hazards** — the design uses both,
  as `--danger` and `--danger-dim` respectively. And **`--text-muted` is `#555` here**, not the
  `#999` the design means by it (that is `--text-secondary`).
- **JetBrains Mono is not loaded in the web app at all.** The mock pulls it from Google Fonts;
  `web/index.html` has no font link. The mono face is load-bearing — "scanning times down a column
  is most of the job" — so it needs the link plus a `--mono` stack with a real fallback.

Resolution: **add the design's names as new tokens alongside the mobile-mirroring ones**; do not
re-point the existing four. `web/src/index.css` says it mirrors `constants/colors.ts`, and silently
moving `--danger` would restyle every existing web screen.

### Fixtures

Every site name, message, time and fire count in the mock is real data from
`field-data/2026-09-06-stonedam-day-2/` (game `ONF7WbsoKyXH8y3lS5l6` — 25 checkpoints, 19 entries,
12 players, 14:55–17:55Z). Use it as the dev fixture: it contains a 5-minute window, an entry that
never fired, an effect/text mismatch that hit a player, and a storyline whose events all land in
the first 38 minutes — the awkward cases invented data will not produce.

### Known layout traps, from building the mock

1. **Never put text inside a short bar.** A 5-minute window in a 3-hour game is ~2.8% ≈ 33 px.
   Render the bar empty and put the duration + message as a chip immediately past its right edge.
2. **`box-sizing: border-box` plus a `min-width` on every absolutely-positioned bar**, or narrow
   bars render their border outside the box and clip.
3. **Give the NOW badge its own 18 px row** under the ruler; positioned over the first lane it
   overlaps that lane's content.

> **Sequencing: after the deploy and after one real game.** This is GM authoring UX, not a game-day
> blocker, and it touches only `web/` plus one optional field and one new subcollection. Building it
> first would mean building on top of two undeployed tiers. Waiting also means the first real game
> tells us whether the three chronology checks catch the defects they were written from — cheaper to
> learn before the checks are wired into two views than after.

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

1. **Deploy and verify.** Rules (✅ 2026-09-13) → functions → **a build rolled out to everyone**, in that order,
   then a first run. This is the whole of
   [Not yet deployed, not yet verified](#not-yet-deployed-not-yet-verified), and it blocks
   everything: two tiers of work have been written since anything was last seen running.
   **Run the Firestore rules through the emulator first** — Tier 13 added five collections and a
   third role, and #109 rewrote predicates that were load-bearing before it.
2. **Capture one game.** `locationTrail` defaults on and keeps the arrivals and trip latches you
   need to read it against, so #82's gate constants and #100's step-length and fix-gap questions
   all come out of a single recorded run for free. **Get everyone onto one build first.** The
   #112 report is written at victory whether or not the trail was on, so even an uncaptured game
   now leaves something.
3. **Decide on OTA.** #86's question is answered — the flag is one line and the discipline is
   "bump the version on any native change". Flipping it is a build-and-release call.
4. **#117, the GM edit interface.** The first new build after the backlog clears — `web/` only,
   design in hand. Authoring the *next* game in it is the point, so it wants the game in step 2 to
   have happened first: that run is what says whether the three chronology checks catch the
   defects they were written from.
5. **#86's remaining half**, if it still looks worth it after that: the code duplication, not the
   messaging problem. Read its caution about what #109 cost first.
6. **Deferred (#46–#47)** waits for a real public-store launch.
