# PLAN — #117, the GM edit interface

Implementation plan for [ROADMAP.md](ROADMAP.md) **#117**; schema in
[ROADMAP_DATA_MODEL.md](ROADMAP_DATA_MODEL.md) **#117**. Design source:
`context/GM redesign/design_handoff_gm_edit_view/` — `README.md` (the handoff),
`design-reference.html` (the 5a/7a mock), `GM Edit View.dc.html` (eight turns of options).

**Scope: `web/` only.** No `functions/` change except `cloneGame`. No mobile change. One new
subcollection, one new optional field, and nothing server-side reads either.

> **Sequenced after the deploy and one captured game.** Do not start Phase 1 before the Tier 13
> deploy has gone out and a real game has run — the chronology checks in Phase 3 are written from
> the 6 Sept defects and the next game is what says whether they catch the right things.

---

## The shape of the work

Five phases. **Phases 0–3 are the shippable product**; Phase 4 is the drag layer and the two
creation flows, deliberately held back until a game has actually been authored in the new UI.

| Phase | What lands | Depends on |
|---|---|---|
| 0 | ✅ **Built.** Storyline record, rules, service functions, clone, design tokens + mono font. **CSV column deferred** — see 0.6 | — |
| 0.5 | ✅ **Built.** `?ui=` version switch (`uiVersion.ts`, `UiVersionBadge`, `RunbookRoute`) | — |
| 1 | ✅ **Built.** The screen shell, the tab group, and 7a: the table with inline edit | 0 |
| 2 | ✅ **Built.** 5a: the timeline, read-only, sharing state with the table | 1 |
| 3 | ✅ **Built.** Chronology checks in `common/`, surfaced in both views + 11 tests | 1, 2 |
| 4 | ✅ **Built 2026-09-13.** The drag layer, **6a** draw-on-row, **6b** the cadence builder — see "Phase 4 as built" below | 2, 3 |

> ### ✅ Deployed 2026-09-13 — rules and hosting
>
> `firestore.rules` (with the `storylines` block) and the web dashboard are live at
> `outdoor-gm.web.app`; the new view is `?ui=next` on any game's runbook, default still `legacy`.
> The rules push carried all of Tier 13's rules too — audited against installed clients before
> release, not emulator-tested; see ROADMAP "Not yet deployed" step 1. **Verified live the same day, as a signed-in GM:**
> storyline create; tagging through the editor and multi-tagging through the picker (the save left
> every other field intact); per-storyline grouping, spans and check attribution; collapse,
> including across the Table → Timeline switch; and delete, whose batch stripped only its own id
> from two member entries and removed the doc. Two defects found and fixed: a multi-tagged selected
> entry rendered **two editors**, so Ctrl+S saved twice (`d8f02f9` — now one, in the group
> clicked); and every SPA route was served `max-age=3600`, so a GM kept the previous build for up
> to an hour after any deploy (`f9af53d`, `firebase.json`).

Everything the views read is already subscribed in `web/src/context/GameContext.tsx` —
`runbookEntries`, `checkpoints`, `members`, `entryTrips`, `arrivals`, `scheduledEvents`. Phase 0
adds `storylines` to that list and nothing else.

---

## Phase 0 — foundations

### 0.1 Types (`types/index.ts`)

Add `Storyline` / `StorylineColor` exactly as specified in ROADMAP_DATA_MODEL #117, and the single
new field on `RunbookEntry`:

```ts
  /** ROADMAP #117: storyline tags. Purely organisational — grouping and collapse in the
   *  GM edit views. Absent/empty renders under "Untagged". Nothing server-side reads this. */
  storylineIds?: string[];
```

Shared via the `@shared` alias, so `web/` picks it up with no second declaration.

### 0.2 Collection + rules

`web/src/services/firebase.ts` — add `STORYLINES: 'storylines'` to `Collections`. Mirror it in
`services/firebase.ts` (mobile) for symmetry even though mobile does not read it yet.

`firestore.rules`, immediately after the `runbook` block so the two read together:

```
      // Storylines (#117) — GM authoring metadata: names and colors for grouping runbook
      // entries in the edit views. Narrower than `runbook`: crew never see it either.
      match /games/{gameId}/storylines/{storylineId} {
        allow read, write: if isGameGM(gameId);
      }
```

The helper is **`isGameGM(gameId)`**, not `isGm` — check `firestore.rules:17`. Deploy with
`firebase deploy --only firestore`. **No index is needed**: the collection is read whole, unordered,
and sorted client-side by `order`.

### 0.3 Service functions (`web/src/services/gameService.ts`)

Four, all shaped like the existing runbook helpers directly above them (`gameService.ts:794`):

```ts
addStoryline(gameId, { name, color, order })       // addDoc + serverTimestamp createdAt
updateStoryline(gameId, id, updates)               // updateDoc
deleteStoryline(gameId, id, entries)               // see below — not a bare deleteDoc
reorderStorylines(gameId, ids)                     // writeBatch of `order` writes
```

**`deleteStoryline` must strip the id from every member entry** in the same batch, or the runbook
silently collapses into "Untagged" with dangling references nothing will ever clean up. Take the
entries from context rather than re-querying — the caller already has them. Chunk at `IMPORT_CHUNK`
the way `addRunbookEntries` does.

Colors are assigned round-robin from `['amber', 'moss', 'sky', 'rust']` by `order % 4` at creation;
the GM can change one afterwards. Four is deliberate — more would stop being distinguishable at 9 px.

### 0.4 GameContext

Add a `storylines` listener beside the `runbook` one in `web/src/context/GameContext.tsx`, sorted by
`order` then `createdAt`. **GM-only**, like the runbook listener — do not attach it for a player or
crew role, or the listener will error against the rules above.

### 0.5 Clone (`functions/src/games.ts`)

`cloneGame` (`functions/src/games.ts:231`) already builds an `idMap` for checkpoints. Do the same for
storylines and remap:

```ts
  // Storylines (#117) → new ids; entries' storylineIds are re-keyed through this map.
  const slMap = new Map<string, string>();
  for (const d of storylineSnap.docs) {
    const ref = newRef.collection('storylines').doc();
    slMap.set(d.id, ref.id);
    batch.set(ref, d.data());
  }
```

and inside the existing runbook loop, next to the `playerIds` strip:

```ts
    if (Array.isArray(data.storylineIds)) {
      data.storylineIds = data.storylineIds
        .map((id: string) => slMap.get(id))
        .filter(Boolean);
    }
```

**This is the path that matters most, not an edge case** — the mock's own header reads *"cloned from
6 Sept"*, and cloning is how a game actually gets authored. Add `srcRef.collection('storylines').get()`
to the existing `Promise.all` at line ~263.

### 0.6 CSV (#103)

`web/src/services/runbookCsv.ts` gains a `storylines` column — **names, semicolon-separated, never
ids**, or an exported sheet is unusable in the other direction, which is the whole reason #103
exists. Import resolves a name case-insensitively against existing storylines and creates one (next
free color, appended `order`) on no match. Extend `web/src/services/runbookCsv.test.ts` alongside;
the round-trip test is the one that catches a name/id slip.

### 0.7 Design tokens and the mono font

**The handoff is wrong that every hex already exists.** Verified against `web/src/index.css`:

| Design says | Reality |
|---|---|
| `--accent` `#d4893f` | does not exist — it is `--primary` |
| `--moss` `#5a7e4e` | does not exist — `--secondary` is `#5a7e4e` |
| `--danger-dim` `#c0392b` | does not exist — `--danger` **is** `#c0392b` |
| `--danger` `#e8402a` | `--danger` is `#c0392b`; `#e8402a` is unnamed |
| `--text-muted` `#999` | `--text-muted` is `#555`; `#999` is `--text-secondary` |

**Add the design's names as new tokens; do not re-point the existing four.** `index.css` says it
mirrors `constants/colors.ts`, and silently moving `--danger` would restyle every existing web
screen. Add to `:root`:

```css
  /* #117 — GM edit view. Additive: the four above keep mirroring the mobile palette. */
  --accent: var(--primary);
  --hazard: #e8402a;          /* the design's `--danger` */
  --moss: var(--secondary);
  --sky: #4fc3f7;             /* already here as --player-dot */
  --rust: var(--danger);      /* the design's `--danger-dim` */
  --mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --surface-toolbar: #131313;
  --surface-row: #121212;
  --surface-expanded: #141414;
  --rule-row: #161616;
  --rule-lane: #1e1e1e;
  --rule-tick: #232323;
```

**JetBrains Mono is not loaded at all** — `web/index.html` has no font link. Add the Google Fonts
link the mock uses (weights 400/500/700) with `preconnect`, and always render mono through
`var(--mono)` so the fallback stack is real. The mono face is load-bearing: *"scanning times down a
column is most of the job."*

**Already correct, do not re-derive:** `web/src/services/checkpointKinds.ts` `KIND_META` already
carries hazard `#e8402a`, notify `#4fc3f7` and gm-notify `#999999` — the design's effect colors. Only
`boon` differs (`#6b8f5e` here, `#5a7e4e` in the design); leave it, the mobile palette owns it.

### Phase 0 exit

Rules deployed; a storyline can be created, renamed, reordered and deleted from the console or a
scratch call; a cloned game carries its storylines with entries correctly re-tagged; `npm run
typecheck` and `npm test` pass in `web/`.

---

## Phase 1 — the shell and the table (7a)

### 1.1 Route and shell

**Both builds serve the same URL, chosen by `?ui=` — built ahead of Phase 1, already working.**

`/games/:gameId/runbook` renders `GmEditScreen` when the active version is `next` and
`RunbookScreen` otherwise (`web/src/App.tsx`, `RunbookRoute`). A separate `/edit` route was the
first instinct and is worse: comparing two builds means holding one variable steady, and a second
URL changes the address, the history entry and the link you paste to someone else all at once.

- **`?ui=next`** opts in, **`?ui=legacy`** (also `old` / `new` / `1` / `2`) opts out; anything
  unrecognised falls back to the shipped screen rather than a blank one.
- The choice is remembered in **`sessionStorage`, not `localStorage`** — deliberately. The
  intended use is two windows side by side on the same game, one of each; local storage is shared
  across tabs and would snap both to whichever was set last, destroying the comparison. Verified:
  two tabs held `legacy` and `next` simultaneously on the same origin.
- **Default is `legacy`**, so a GM running a real game never meets a half-built screen. This is what
  makes it safe to deploy the redesign to hosting mid-build instead of only ever seeing it on
  localhost.
- A corner badge (`web/src/components/UiVersionBadge.tsx`) names the build on screen and flips to
  the other in one click, rewriting `?ui=` in place. It renders **only once a version has been
  chosen**, so it stays invisible in normal use.
- Every read and write of session storage is wrapped in `try/catch` — a private window or blocked
  site data must fall back to the default, not break the screen.

Implementation: `web/src/services/uiVersion.ts` (`useUiVersion`, `useUiVersionState`,
`otherVersion`), `UiVersionBadge.tsx`, and `GmEditScreen.tsx` — currently a placeholder that is
Phase 1's landing site.

> **Phase 1 chore: hoist the game load into `RunbookRoute`.** `RunbookScreen` currently owns the
> `loadGame(gameId, 'gm')` / `clearGame()` effect, so flipping version unmounts it and the context
> reloads — a visible empty-state flash on every flip. Harmless today (the placeholder reads no
> data), but the moment `GmEditScreen` reads the same collections, both screens would each mount
> their own load. Move the effect up into `RunbookRoute` and have both consume the context, so
> flipping is instant and the comparison is of rendering, not of loading.

**Keep `RunbookScreen` mounted through Phases 1–3.** The flag is what makes that cheap: there is no
cutover moment, only a default flip in Phase 3.1.

State lifted to the screen and shared by both tabs:

```ts
storylines: Storyline[]                  // from context
entries: RunbookEntry[]                  // from context
collapsedIds: Set<string>                // localStorage, see below
selectedEntryId: string | null
draft: Partial<RunbookEntry> | null
sortKey: 'storyline' | 'time' | 'site' | 'kind'
groupBy: 'storyline' | 'site'            // 5a only
view: 'timeline' | 'table' | 'map' | 'sites'
```

`selectedEntryId` and `collapsedIds` **must survive the tab switch** — they live on the screen, not
inside either view. Switching Table → Timeline with a row open lands on that event selected.

`view` is the handoff's four-value union and is the authority; the design turns drift
(`Plan/Map/Sites` in turn 6, `Timeline/Table/Map` in turn 7, a `Rules` tab in turn 3). **Render
`map` and `sites` as disabled tabs** until they are designed — visible so the shell is honest about
what is coming, inert so nobody lands on a blank pane.

### 1.2 Collapse persistence

`localStorage`, key `og.storylines.collapsed.{gameId}` → `string[]`. Wrap every read and write in
`try/catch` and render correctly with no stored value — a private window or blocked site data must
not break the screen.

**Not on the doc**, despite the handoff putting `collapsed` on `Storyline`: the doc is shared, and
the GM team runs a dashboard alongside 1–2 phones over one view (the reason #57 was dropped). One GM
collapsing a storyline would fold it under the other's cursor mid-game.

### 1.3 The table

`web/src/components/gm-edit/EventTable.tsx` plus `StorylineHeaderRow`, `EventRow`, `ExpandedRow`.
Columns and metrics are final in the handoff (§ *Columns*) — 30 px rows, `gap: 10px`,
`padding: 0 14px`, `border-bottom: 1px solid var(--rule-row)`. Widths: SITE 150, WHEN 118, WHO 104,
EFFECT 78, P 34, LAST RUN 72; EVENT is `flex: 1; min-width: 0`.

Derived per storyline, **computed, never stored**:

| Value | Definition |
|---|---|
| `span` | earliest start → latest end. `always-on` / `fixed-order` / `gm-prompted` members have no plan-time and are **excluded from the span but counted in `count`** |
| `count` | member entries |
| `firedCount` | member entries with ≥1 `EntryTrip` |

> **`entryTrips` is exact, and better than it looks.** The geofence writes
> `entryTrips/{userId}_{entryId}` with an **atomic `create`** (`functions/src/geofence.ts:911`), so
> there is exactly one doc per player per entry and it is **never updated**. `trippedAt` is
> therefore the true first-fire time, not a rolling latch: LAST RUN's "2 fires" is a doc count, and
> Phase 2's rings are one per player at a real timestamp. No `arrivals` join is needed.

### 1.4 The expanded row — the sentence builder

This is the part that earns the rewrite, so build it before the polish. Layout per the handoff
(§ *The expanded row*): title bar 34 px, body `display: flex; gap: 14px; padding: 13px 14px 13px 40px`
— the 40 px left aligns the form with the EVENT column.

> When **[audience]** reaches **[site]** between **[start]** and **[end]**, give them a
> **[effect]** and **[reveal clause]**.

**The sentence *is* the trigger — there is no trigger-type control.** Each bold phrase is a dropdown
whose change writes the underlying fields:

| Phrase | Writes |
|---|---|
| audience | `targeted` + `playerIds` (#96: `targeted: true` with an empty list is the explicit INERT state, not an error) |
| site | `checkpointId` |
| start / end | `trigger: 'timed'` + `startAt` / `endAt` as `TimedBound` |
| "the 1st arriver…" | `trigger: 'fixed-order'` + `queueSlots` |
| "whenever you fire it" | `trigger: 'gm-prompted'` |
| no window at all | `trigger: 'always-on'` |
| effect | `effect.kind` + `effect.message` |
| reveal clause | `revealOnFire` |

**Reuse `EntryEditor`'s save logic, do not rewrite it.** `web/src/components/EntryEditor.tsx:306`
already encodes hard-won correctness: `deleteField()` for trigger-specific fields on update versus
`undefined` on create; `cleanEffect` dropping an obligation that cannot land on one player (#104);
the #97 trap-kit unarmed/inert shape. Extract that function to
`web/src/services/runbookWrite.ts` as a pure `(form) => Record<string, unknown>` and have **both**
the old editor and the new inline row call it, so the two cannot drift while they coexist.

`ObligationEditor`, `KindChips` and the player-target picker come across as-is under the ALSO
toggles and the effect dropdown.

### 1.5 Port the toolbar, lose nothing

`RunbookScreen` carries four pieces of shipped work that must move, not evaporate:

| From | To |
|---|---|
| #103 CSV export / import (`RunbookImportModal`) | toolbar, unchanged |
| #107 presets (`PresetModal`) | toolbar, unchanged |
| #108 sponsor gear (`SponsorModal`) | toolbar, unchanged |
| #61 scheduled announcements (`ScheduledAnnouncementsModal`) | toolbar, unchanged |
| #98a filters incl. #96 "needs players" | the right-aligned filter field + an attention pill |

These four are modals and the handoff says "no modals in either view". **That rule is about
*editing*, not about import wizards** — the sentence builder replacing a modal editor is the point;
a CSV importer is a different gesture. Leave them as modals.

Checkpoint *placement* (map, radius, icon, visibility) is the undesigned `sites` tab. Until it is
designed, `GameScreen`'s `NewCheckpointModal` (`web/src/screens/GameScreen.tsx:992`) keeps owning it
untouched.

### Phase 1 exit

A GM can create a storyline, tag entries into it, collapse the group, expand a row, edit an entry
end-to-end through the sentence builder, and save — with CSV, presets, sponsor and scheduled all
reachable. `/runbook` still works.

---

## Phase 2 — the timeline (5a)

`web/src/components/gm-edit/Timeline.tsx`. Read-only selection and collapse; **no dragging yet**.

### 2.1 The x-axis

Extent is `gameConfig(game).durationMinutes` — `config.durationMinutes` already exists and is
already validated (`common/gameConfigValidation.ts`). Ticks every 30 min.

- **`setup` / `lobby`** — no `startedAt`. Plan-time only; no NOW playhead, no fire rings.
- **`play`** — NOW is `(Date.now() - startedAt) / duration`, driven by the existing
  `web/src/hooks/useNow.ts`.
- **`results` / `cleanup`** — extent runs `startedAt → endedAt` if that is longer than
  `durationMinutes`, so a game that overran does not clip its own fire rings off the right edge.

All bars and chips are absolutely positioned with `left`/`width` as **percentages of duration**,
inside a `flex: 1; position: relative; overflow: hidden` track beside a fixed **236 px** label gutter.

### 2.2 Untimed entries — take this from 3a, do not invent it

Only `timed` entries have a plan-time span. Turn 3's right rail settles the rest with a `MAKE IT`
control — *"same row either way; **all game** just stretches the bar end to end"*:

| Trigger | On the timeline |
|---|---|
| `timed` | a bar at its true duration |
| `always-on` | a bar spanning the whole clock |
| `gm-prompted` | a chip in a no-clock band — *"held by you · parked until you tap"* — plus a ring at `firedAt` if fired |
| `fixed-order` | no plan-time at all; **fire rings only**, so it is invisible pre-game and fully legible post-game |

That last row is why a fixed-order storyline ("Cornucopia arrival order") shows as a collapsed
roll-up with rings and no bars. It is correct, not a gap.

### 2.3 Row types and the three layout traps

Row heights and label-gutter contents are tabulated in the handoff (§ *Row types*). The three traps
below all come from building the mock and **all three will bite**:

1. **Never put text inside a short bar.** A 5-minute window in a 3-hour game is ~2.8% ≈ 33 px.
   Render the bar empty; put duration + message as a chip immediately past its right edge.
2. **`box-sizing: border-box` plus a `min-width` on every absolutely-positioned bar**, or narrow
   bars render their border outside the box and clip.
3. **Give the NOW badge its own 18 px row** under the ruler. Positioned over the first lane it
   overlaps that lane's content.

Add a fourth from turn 3, needed at Stonedam density (31 sites, 38 entries): **roll up the silent
sites.** Placed checkpoints with no runbook entry collapse to one row — *"Navigation only · 13
sites"* — with a `show all ▾`. Without it the lane stack is unreadable at real scale.

### 2.4 Fire rings

9 px hollow rings, `border: 2px solid #999; box-sizing: border-box`, on a sub-row under the event,
positioned at `(trippedAt − startedAt) / duration`. **Hollow means it happened in the field** — this
is the whole plan-versus-reality read, and the reason a GM opens this screen after a game rather
than only before one. One ring per `EntryTrip`; see the note in 1.3.

Multiple bars in one row stack on sub-rows 16–17 px apart. **If a row needs three sub-rows, grow the
row rather than overlapping.**

### 2.5 The map inset (3a's right rail) — optional, build last in this phase

A `FOLLOWS SELECTION · 250 m` inset (~190 px) in the right rail that re-frames to the selected
event's site, using the real `web/src/components/GameMap.tsx` — the mock's `MAP PLACEHOLDER` is the
one deliberate infidelity in the whole bundle. Under it: the entry badge, **WHAT WILL ACTUALLY
HAPPEN** (the sentence as prose), the `MAKE IT` control from 2.2, MESSAGE, a `✓ Saved` state, and
`◂ prev row · next ▸`.

Cut this if Phase 2 runs long — 5a as bundled has no map pane at all and is complete without it.

### Phase 2 exit

The 6 Sept game renders correctly on the timeline: the 5-minute trap does not clip, its label sits
outside the bar, fire rings land at real times, collapse/expand works, and selection round-trips to
the table.

---

## Phase 3 — chronology checks

**`common/storylineChecks.ts`**, beside `pointInBoundary` and `validateGameConfig` — not `web/`. Pure
functions over `RunbookEntry[]` + `Checkpoint[]` (+ `EntryTrip[]` for the post-game two). The mobile
GM and any future preflight want the same answers, and #109 is the standing argument for making this
shape of thing a shared predicate rather than a per-surface habit.

```ts
export function storylineIssues(
  entries: RunbookEntry[],
  checkpoints: Checkpoint[],
  trips: EntryTrip[],
  opts?: { phase?: GamePhase }
): Issue[];
```

| Check | Signal | Offer |
|---|---|---|
| announce-only | `notify`/reveal members for a checkpoint, no member delivering `hazard`/`boon` there | — |
| reveal-before-open | reveal > `REVEAL_LEAD_WARN_MIN` (30) before the `timed` window making the site live | move reveal to `open − REVEAL_LEAD_OFFER_MIN` (6) |
| effect/text mismatch | `effect.kind === 'hazard'` on announcement-shaped text, and the inverse | — |
| fires for nobody | #96's inert entries — reuse `isInertEntry` from `common/runbook.ts`, don't re-derive | — |
| overlapping radii | two checkpoints whose circles intersect while both are live | — |
| never fired | no `EntryTrip` — **post-game only**, gate on `opts.phase` | — |

**Every check is advisory. Never block a save.** Three are heuristics over free text and
coordinates; a false positive that refuses a write would be worse than the defect it guards.

Thresholds are **named constants in that module, not config**. They came from one game — make them
constants a later game can move, not a settings screen nobody will open.

Surfaces: the timeline's bottom check strip (three issue cards + a 250 px actions column), the
table's inline warning badge (`font: 700 9px var(--mono)`, `color: var(--hazard)`, row background
`rgba(232,64,42,.06)`), and the toolbar attention pill.

Unit tests in `common/storylineChecks.test.ts` fixtured from
`field-data/2026-09-06-stonedam-day-2/`. **All three primary checks must fire on that data** — they
were written from its defects, so a check that stays silent there is wrong:

- stations 3/4/5 announced, never opened → announce-only;
- a reveal 78 minutes before its window → reveal-before-open;
- "South Beach Start – Fifth Arrival" authored as a hazard → effect/text mismatch.

### 3.1 Retire `/runbook`

Once Phase 3 lands and one game has been authored through the new screen: **flip
`useUiVersion`'s default from `legacy` to `next`** and leave the flag in place for a game or two —
`?ui=legacy` is then the escape hatch if the redesign turns out to be wrong in the field, which is
worth more than a tidy diff. Retire it after that: delete `RunbookScreen.tsx`, `uiVersion.ts`,
`UiVersionBadge.tsx` and `RunbookRoute`, and reduce `EntryEditor.tsx` to whatever `GameScreen`'s
checkpoint modal still mounts (`GameScreen.tsx:1490`). `runbookWrite.ts` from 1.4 stays — it is now
the single writer.

---

## Phase 4 — the drag layer, 6a and 6b

> ### Phase 4 as built (2026-09-13)
>
> Built ahead of the "after a real game" gate on request. Verified in the browser against the seeded
> test game (`Rpm7lna2SicTgqxpiFXe`) with real pointer events, and every write read back from
> Firestore; each test write was put back except the cadence, kept as coverage (below).
>
> - **4.1 drag substrate** — `web/src/components/gm-edit/useLaneDrag.ts`: one press/travel/release
>   state machine for move, resize-either-edge, draw and re-tag; <4 px of travel is a click; 1-min
>   snap; Esc abandons. **Added beyond the plan: edge auto-scroll while re-tagging** — without it a
>   lane could only be dropped on a storyline header already on screen. Storyline shift is ±5/±15 on
>   the expanded header, one batch, range computed over all members and *disabled* when out of range.
> - **6a** — a drawn span opens a timed event in the docked editor. "Fits the cadence" and "Do the
>   same for the others" (`DrawExtras.tsx`) are driven by `services/cadence.ts`, which is pure and
>   unit-tested (22 tests).
> - **6b** — `CadenceBuilder.tsx`, a body mode (not a modal), nothing written until Create.
>
> **Three departures from the design, all deliberate:**
>
> 1. **Only the open window is a runbook entry.** The 6b preview implies all four rows per station
>    are runbook events, but a runbook entry fires only when a player *crosses* its site. The
>    announcement, reveal and last call must fire on the clock, so they are written as **run-sheet
>    rows** (`scheduledEvents`). Writing them as runbook entries would reproduce the 6 Sept defect
>    where "timed" was read as "fires at this time". To keep them in the storyline,
>    `ScheduledEvent` gained the same optional `storylineIds` field (nothing server-side reads it).
> 2. **Reveal rows follow the existing voucher-preset convention**: written only for a site set to
>    "reveal later"; any other site shows the row as skipped rather than dropping it silently.
> 3. **"By walk time" is straight-line distance at a chosen pace**, not a routing call — the plan's
>    own recommendation (#82: nobody got further than 123 m from a checkpoint all game). The per-bar
>    drag override in the 6b preview became a per-station time field.
>
> **Also closed in this phase:** the #61 Scheduled announcements pane was never ported to the new
> screen in Phase 1 (plan 1.5 required it) — a `?ui=next` GM had no way to author a run-sheet row.
> It is now a toolbar button.
>
> **Still open:**
>
> - **A storyline's run-sheet rows are not drawn on the timeline.** They are tagged and they fire,
>   but the lanes still show only runbook entries, so a cadence's announcements are invisible where
>   the GM looks. The handoff's "instant event" chip is the obvious shape for them.
> - **The chronology checks do not read run-sheet rows** — a cadence's clock announcements and
>   reveals are not considered by announce-only or reveal-before-open.
> - **Test coverage kept in the test game:** the cadence storyline "Clock cadence (run-sheet
>   broadcasts)" — three timed boons plus three clock broadcasts — fills the one trigger family
>   the seeded matrix lacked.

Held back deliberately. Move/resize/snap-to-1-min, drag-a-row-onto-a-header to re-tag, and 6a's
draw-on-row all sit on **one interaction substrate**; build it once. Through Phases 1–3 "+ New event"
appends a row pre-filled from the storyline's most recent member, which is the one creation behaviour
the handoff specifies outright.

**Do this phase only after a real game has been authored in the new UI** — that is what says whether
drawing (6a) or the builder (6b) is the gesture GMs actually reach for, and it is cheap to build one
and skip the other.

### 4.1 Drag substrate

Snap to 1 min; live time in the bar's badge; drag a body to move, an edge to resize, a row onto a
storyline header to re-tag. Plus the storyline shift: ±5 / ±15 min buttons that move **every member
and preserve the gaps between them**.

### 4.2 6a — draw it on the row

Drag a span on a lane to draw an event there; drag on a *storyline header* row and it joins that
set. A right panel (`NEW EVENT · 1:30 → 2:00 · Top of Stonedam · esc to discard`) carries the same
sentence builder as 7a, with the STORYLINE pill **inherited from the row drawn on**. Two panels
under it are the reason to build this rather than a form:

- **`FITS THE CADENCE`** — Phase 3's check #2 running *at authoring time*: *"Station 3 was announced
  at 0:17 and now opens at 1:30 — a 73 minute walk-up gap"*, with `Tighten to 0:45` / `Keep 1:30`.
  Same `storylineIssues` call, different surface.
- **`DO THE SAME FOR THE OTHERS`** — a checklist of the storyline's sibling sites with the drawn
  shape pre-applied, so the button reads **"Create 3 events"**. Drawing one and replicating across
  the set is the actual gesture; the single-event case is the degenerate one.

### 4.3 6b — the cadence builder

Full-screen, **nothing saved until commit**. Left: name; SITES IN ORDER (drag-reorderable, radii
shown, "pick sites on the map"); **EACH STATION GETS** — four independent toggles (announcement at
−15 min, reveal at announce, a 30-minute open window, last call at −5 min) with a live *"3 of 4 on →
15 events across 5 sites"*; SPACING; a MESSAGE TEMPLATE with `{nth}` / `{site}` filled per site.

Right: **WHAT WILL BE WRITTEN** — the real rows grouped by site, before anything is written, each
bar draggable to override just that one. It **clash-checks against existing entries** as it previews
(*"3 new · 1 existing kept"*, *"existing trap 1:53 — overlaps the last 7 min"*) and surfaces a
`ONE CLASH TO SETTLE` panel. Commit writes through `addRunbookEntries` — which already staggers
`createdAt` by index, and that matters here because priority ties break by creation order.

> **`By walk time` spacing needs routing.** `Every 30 min` and `Spread evenly` are arithmetic; walk
> time needs a Mapbox Directions/Matrix call on the walking profile at authoring time. It is the
> only part of #117 that adds a network dependency and a per-request cost. **Build the two
> arithmetic modes first.** #82 measured the furthest any player got from a checkpoint all game at
> **123 m** — straight-line distance over an assumed pace may be close enough to skip the API
> entirely, and that is worth testing before paying for it.

---

## Deferred — the `map` and `sites` tabs

Not designed. `sites` is where checkpoint placement belongs and is currently `GameScreen`'s
`NewCheckpointModal`; `map` overlaps the existing game map. Both stay disabled tabs until there is a
design. **Do not improvise them** — the tab group having two live tabs and two greyed ones is honest;
two invented tabs would be the split this item exists to remove, rebuilt.

---

## Verification

Per phase, before moving on:

```bash
cd web && npm run typecheck && npm test
```

Firestore rules must go through the **emulator** before deploy — Tier 13's rules have never been
emulator-tested and #109 rewrote predicates around them, so a new `match` block lands on untested
ground:

```bash
firebase emulators:start --config firebase.emulator.json
```

Then, against the emulator: a GM reads and writes `storylines`; **a crew member and a player are both
denied**. That second assertion is the one worth writing down — #109's audit found six predicates
that read as "not a player" and would have admitted crew.

Browser-verify each phase against a cloned copy of the 6 Sept game rather than invented data. It
contains a 5-minute window, an entry that never fired, an effect/text mismatch that hit a real
player, and a storyline whose events all land in the first 38 minutes — the awkward cases invented
data will not produce.

## Risks

| Risk | Mitigation |
|---|---|
| `storylineIds` leaks into behavior | Nothing in `functions/` reads it; the type comment says so. If a build finds itself adding a second field to `RunbookEntry`, it has slipped from authoring into behavior — stop. |
| Two writers drift while `/runbook` coexists | `runbookWrite.ts` extracted in 1.4 is the single writer for both. |
| Clone drops tags | 0.5 remaps through `slMap`; test a clone before Phase 1. |
| Timeline unreadable at Stonedam density | Silent-site roll-up (2.3) and storyline collapse are both load-bearing, not polish. |
| Checks fire falsely and get ignored | Advisory only, never blocking; thresholds as named constants; all three must fire on 6 Sept fixtures. |
| Phase 4 built for a gesture nobody wants | Gated on a real game authored in the new UI first. |
