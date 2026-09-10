# Handoff: Game Master edit view — storyline timeline (5a) + event table (7a)

## Overview

Two new views for the Outdoor GM web dashboard (`web/`, the desktop Game Master app), replacing today's split between the setup screen's checkpoint modal and the separate `/runbook` page.

The organising idea is the **storyline**: a GM-created, user-named tag that groups events which belong to one piece of game design ("Voucher station cadence", "Cornucopia arrival order", "Gear drop locations"). A storyline is orthogonal to trigger type — an announcement, a map reveal and a timed window can all carry the same tag. Storylines can be collapsed once a GM is done designing them, which is what makes a 38-entry runbook navigable.

Two views over the same data, switched by a tab group in the header:

- **5a — Timeline.** Rows are storylines; the x-axis is elapsed game time. A collapsed storyline is a single roll-up bar; expanded, its events indent underneath as their own rows. Used for checking that a design's chronology holds together.
- **7a — Table.** No time axis. Rows grouped under collapsible storyline headers. Clicking a row expands the **complete edit flow inline, inside the table** — no modal, no navigation. Used for authoring and for auditing all events at once.

Both replace modal-based editing. There should be no modals in either view.

## About the design files

`design-reference.html` in this bundle is a **design reference created in HTML** — a static prototype showing intended layout, styling and content. It is not production code to copy.

The task is to **recreate these designs inside the existing `web/` React + TypeScript app**, using its established patterns: `web/src/screens/` for the views, `web/src/components/` for shared pieces, the CSS custom properties in `web/src/index.css`, the shared types in `types/` (`@shared/types`), and the existing `GameMap` component for anything map-related. Do not introduce a new styling system or component library.

Both cards in the reference are laid out at a fixed 1400 px because that is the mock's frame. **In production both views must be fluid** — the grid is `flex: 1` around a fixed-width left gutter, and the timeline body is percentage-positioned, so both already scale. The GM works on anything from a 13" laptop to an external monitor.

## Fidelity

**High-fidelity.** Colors, type sizes, weights, spacing and copy are final and should be matched. Every hex value below already exists in `web/src/index.css`; use the custom properties rather than literals.

The one deliberate exception: **map areas in the reference are placeholders** (flat SVG shapes labelled `MAP PLACEHOLDER`). Production uses the real Mapbox `GameMap`. 5a as shipped in this bundle has no map pane at all; if the map inset is wanted, take it from option 3a in the main design document (`GM Edit View.dc.html`) — a ~190 px inset in the right rail that re-frames to the selected event's site.

## Data model additions

Only one new concept is needed. Everything else already exists in `RunbookEntry`.

```ts
// types/ — new
export interface Storyline {
  id: string;
  gameId: string;
  name: string;          // GM-authored, e.g. "Voucher station cadence"
  color: StorylineColor; // one of a fixed palette, see Design tokens
  order: number;         // display order in both views
  collapsed: boolean;    // persisted per GM, per game
}

export type StorylineColor = 'amber' | 'moss' | 'sky' | 'rust';

// RunbookEntry — new field
storylineIds?: string[]; // an entry may carry several tags; empty/absent = "Untagged"
```

Notes:

- Tagging is purely organisational. It must never change what an entry does, when it fires, or its priority.
- An entry in two storylines appears under both, as the same underlying record. Editing it in one place updates both.
- Firestore: a `storylines` subcollection under `games/{gameId}`, mirroring how runbook entries are already stored. `storylineIds` on the entry is the source of truth for membership (not a members array on the storyline), so a single entry write is enough to re-tag.

### Derived values the UI needs

Computed client-side from the entries in a storyline; none of these are stored.

| Value | Definition |
|---|---|
| `span` | earliest start → latest end across member events. Members with no time (always-on) are excluded from the span but counted in `count`. |
| `count` | number of member entries |
| `firedCount` | number of member entries with at least one recorded fire, for the "actually fired" marks |
| `issues` | results of the chronology checks below |

## Chronology checks

These run per storyline and surface in both views. They are the reason a GM opens a storyline before game day. All three are drawn from real defects in the 6 Sept game.

1. **Announce-only storyline.** A storyline contains reveal/announcement events for a site but no event that makes the site *do* anything. Copy: "Stations 3, 4 and 5 were announced but have no opening row and never opened in the woods."
2. **Reveal long before open.** A site is revealed to players more than ~30 min before the window that makes it live. Copy: "revealed 2:12 — 78 min before it opens". Offer a one-click "Move reveal to <open − 6 min>".
3. **Effect/text mismatch.** An entry's `effect` is `hazard` but its message text reads as an announcement (or vice versa). This shipped in the real game — "South Beach Start – Fifth Arrival" was authored as a hazard and landed on a player as damage. Heuristic only; render as a warning badge, never block saving.

Also flag, from existing data: **fires for nobody** (targeted entry with no players assigned), **overlapping radii** (two sites whose detection circles intersect and are live at the same time), and **never fired** (only meaningful post-game).

## View 1 — 5a Timeline

### Purpose

Lay out the whole game against the clock; confirm a storyline's events are in a sensible order; spot gaps.

### Layout

Vertical flex, `height: 100%`, `background: var(--bg)` `#0d0d0d`.

1. **Header** — `padding: 10px 16px`, `border-bottom: 1px solid #333`, `flex-shrink: 0`. Back button, game name (17 px/800), a mono sub-line, then right-aligned: view tabs, primary action.
2. **Storyline bar** — `padding: 7px 12px`, `background: #131313`, `border-bottom: 1px solid #2a2a2a`, `flex-wrap: wrap`. Contains the group-by segmented control (Storyline / Site), a divider, one pill per storyline, "+ New storyline", and a right-aligned legend.
3. **Time ruler** — a row with a fixed-width label gutter (`236px`, `border-right: 1px solid #2a2a2a`) and a `flex: 1` track split into equal `flex: 1` cells, one per tick, each `border-right: 1px solid #232323` with the label at `padding: 5px 0 0 6px`, `font: 500 10px 'JetBrains Mono'`, `#666`. Ticks every 30 min for a 3 h game.
4. **NOW gutter** — an 18 px row directly under the ruler holding only the NOW badge. **This row exists so the badge does not overlap the first lane.** The playhead line itself is absolutely positioned across the whole lane stack.
5. **Lane stack** — `flex: 1; min-height: 0`. One row per storyline or event.
6. **Bottom check strip** — `border-top: 1px solid #333`, `background: #141414`, `flex-shrink: 0`. Three issue cards plus a 250 px actions column.

Every lane row is: fixed label gutter (`236px`) + `flex: 1; position: relative; overflow: hidden` track. All bars and chips inside the track are absolutely positioned with `left`/`width` as **percentages of game duration**.

### Row types

| Type | Height | Label gutter | Track |
|---|---|---|---|
| Auto/system (tribute count) | 34 px | icon + name + count | repeating-gradient strip showing the interval |
| Storyline header, collapsed | 38 px | disclosure ▸ + name (11.5 px/800) + count | one roll-up bar: `border: 1px solid <color>`, gradient fill, label "N events · start → end", plus tick marks under it for member positions |
| Storyline header, expanded | 38 px | disclosure ▾ + name + count | dashed roll-up bar (`border: 1px dashed`) spanning the same range, with a summary line |
| Member event | 30 px | 26 px extra left indent, ordinal + effect icon + name | the event's own bar or chip |
| Navigation-only | 36 px | ▸ + "Navigation only" + site count | hatched strip listing site names |

Row backgrounds tint to the storyline color at 7–9 % alpha; the label gutter carries a 3 px `border-left` in the full color.

### Bars, chips and fire marks

- **Instant event** (announcement, reveal): a chip, not a bar. `padding: 2px 7px`, `border-radius: 4px`, `border-left: 2px solid <effect color>`, background at 16 % alpha, `font-size: 9.5px/600`, `white-space: nowrap`. Positioned by `left` only.
- **Windowed event**: a bar at its true duration — `box-sizing: border-box` and a `min-width` are **required**, or short windows (a 5-minute trap is 2.8 % of a 3 h game ≈ 33 px) collapse and clip their border.
- **Short-window labels go outside the bar.** A 5-min bar cannot hold text. Render the bar empty and put the duration + message as a chip immediately after its right edge. This is the single most common way this layout breaks.
- **Actual fires** are 9 px hollow rings (`border: 2px solid #999; box-sizing: border-box`) on a sub-row under the event, at the fire time. Hollow = happened in the field; this is what lets a GM compare plan against reality post-game.
- Multiple bars in one row stack on sub-rows 16–17 px apart. If a row needs three sub-rows, grow the row rather than overlapping.

### 5a interactions

- Click a storyline header row → toggle collapse. Persist `collapsed` per GM.
- Click a bar or chip → select; opens the editor (in production, the same inline editor as 7a, or a right rail).
- Drag a bar body → move in time. Drag either edge → resize. Snap to 1 min; show the live time in the bar's badge.
- Drag on an empty stretch of a row → draw a new event with that span (see option 6a in the main document for the full creation flow).
- Drag an event row onto a different storyline header → re-tag.
- Shift the whole storyline: ±5 / ±15 min buttons that move every member and preserve the gaps between them.

## View 2 — 7a Table with inline edit

### Purpose

Author and audit events without a time axis. The complete edit flow happens inside the table.

### Layout

1. **Header** — identical to 5a, with Table active in the tab group.
2. **Toolbar** — `padding: 7px 14px`, `background: #131313`. "+ New event" (moss, `#5a7e4e`, white text, 700), "⧉ Duplicate" (outline), divider, SORT segmented control (Storyline / Time / Site / Kind), an attention pill, right-aligned filter field.
3. **Column header** — `padding: 6px 14px`, `border-bottom: 1px solid #2a2a2a`, `font: 700 9.5px 'JetBrains Mono'`, `letter-spacing: .7px`, `color: #666`.
4. **Body** — `flex: 1; min-height: 0`.
5. **Footer row** — `flex: 1` filler carrying "+ New event" and a hint. Takes up the slack so the table never scrolls in the mock.

### Columns

Flex row per record, `gap: 10px`, `padding: 0 14px`, `height: 30px`, `border-bottom: 1px solid #161616`.

| Column | Width | Content |
|---|---|---|
| disclosure | 16 px | ▾ on the expanded row only |
| icon | 22 px | effect emoji, 13 px |
| EVENT | `flex: 1; min-width: 0` | name, 12 px, `#ddd`; inline warning badge if any |
| SITE | 150 px | checkpoint name, 11.5 px, `#999` |
| WHEN | 118 px | mono 10.5 px — "on arrival" (`#999`) or "1:15 → 1:20" (`#d4893f` when timed) |
| WHO | 104 px | 11 px, `#999` — "1st arriver", "whoever arrives", "5th arriver" |
| EFFECT | 78 px | 11 px, color-coded: hazard `#e8402a`, boon `#5a7e4e`, notify `#4fc3f7`, GM-only `#999` |
| P | 34 px | mono 10.5 px priority |
| LAST RUN | 72 px | mono 10.5 px — "2 fires" (moss), "hit Big DAWG" / "◇ 0" (rust) |

**Storyline header rows**: `padding: 5px 14px`, `height: auto`, `background: #121212`, `border-bottom: 1px solid #1e1e1e`. Disclosure, a 7 px color dot, name (11 px/800), a mono summary, and a right-aligned "+ add to this storyline".

**Warning badge** (inline in EVENT): `font: 700 9px 'JetBrains Mono'`, `color: #e8402a`, `border: 1px solid rgba(232,64,42,.6)`, `border-radius: 4px`, `padding: 1px 5px`, `margin-left: 5px`. Row gets `background: rgba(232,64,42,.06)`.

### The expanded row — the complete edit flow

The selected row becomes a container with `border-top`/`border-bottom: 2px solid #d4893f` and `background: #141414`. It has two parts:

**Title bar** — 34 px, `background: rgba(212,137,63,.13)`: disclosure ▾, icon, name at 12.5 px/800, an unsaved-state note in mono `#a8804f`, right-aligned "collapse ▴".

**Body** — `display: flex; gap: 14px; padding: 13px 14px 13px 40px` (the 40 px left aligns the form with the EVENT column). Two columns:

*Left, `flex: 1`:*

1. **WHAT THIS DOES** — the sentence builder. A `#0d0d0d` panel, `border: 1px solid #333`, `border-radius: 9px`, `padding: 11px 12px`, `font-size: 13.5px`, `line-height: 1.8`. Plain English with each variable rendered as a dropdown trigger: `border-bottom: 2px solid` in the token color, `background` at 14 % alpha, `border-radius: 3px`, `padding: 1px 3px`, `font-weight: 700`. Sentence shape:

   > When **[audience]** reaches **[site]** between **[start]** and **[end]**, give them a **[effect]** and **[reveal clause]**.

   The sentence *is* the trigger — there is no separate trigger-type control. Changing a phrase changes the underlying `triggerType`/`effect`/`window` fields. This is the fix for "it's not clear which type to choose."

2. **MESSAGE TO THE PLAYER** — textarea styled `background: #1f1f1f`, `border: 1px solid #d4893f` when focused, 12.5 px, `line-height: 1.5`.
3. **STORYLINE** (`flex: 1`) — removable pills plus "+ tag"; and **PRIORITY** (110 px) — select, mono 11.5 px.

*Right, 296 px fixed:*

4. **WINDOW** — two mono time fields with a `→` between them.
5. **ALSO** — three toggles: reveal the site when it opens / only specific players / needs a trap-kit code. Track 29×16 px, knob 12 px, on = `#5a7e4e`, off = `#333` with a `#777` knob.
6. **CLASH panel** (conditional) — `border: 1px solid rgba(232,64,42,.45)`, states which other event overlaps and which priority wins.
7. **Actions**, `margin-top: auto` — Delete (outline, `#c0392b` text) / Cancel (outline, `#999`) / Save (`#d4893f` fill, `#0d0d0d` text, 700, `flex: 1.4`).

Section labels throughout: `font: 700 9.5px 'JetBrains Mono'`, `letter-spacing: .8px`, `color: #999`, uppercase.

### 7a interactions

- Click a collapsed row → expand it; collapse any other expanded row. Only one open at a time.
- Esc → cancel edits and collapse. Cmd/Ctrl+S → save. Save is also autosave-safe: persist on blur of the message field.
- "+ New event" → append a row to the currently open storyline, already expanded, with the sentence pre-filled from that storyline's most recent member as a starting point.
- Click a storyline header → collapse/expand the group; shares `collapsed` state with 5a.
- Sort control re-orders; when sorting by anything other than Storyline, drop the group headers and show the storyline as a chip per row (that variant is 7b in the main design document).
- Keep the expanded row in place when the sort changes — do not let the row jump out from under the cursor.

## State

```ts
// shared between both views, lifted to the screen
storylines: Storyline[]
entries: RunbookEntry[]              // existing
collapsedStorylineIds: Set<string>   // persisted
selectedEntryId: string | null       // the expanded row / selected bar
draft: Partial<RunbookEntry> | null  // unsaved edits for selectedEntryId
sortKey: 'storyline' | 'time' | 'site' | 'kind'
groupBy: 'storyline' | 'site'        // 5a
view: 'timeline' | 'table' | 'map' | 'sites'
```

`selectedEntryId` and `collapsedStorylineIds` **must survive the view switch** — switching from Table to Timeline with a row open should land on that event selected in the timeline.

## Design tokens

All already defined in `web/src/index.css`; use the custom properties.

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0d0d0d` | app background, table body |
| `--surface` | `#1a1a1a` | cards, form fields |
| `--surface-elevated` | `#242424` | inputs, segmented-control active |
| `--border` | `#333` | panel borders, header rules |
| `--text` | `#f0f0f0` | primary text |
| `--text-muted` | `#999` | labels, secondary values |
| `--accent` | `#d4893f` | amber — primary action, selection, timed windows |
| `--moss` | `#5a7e4e` | boons, create actions, "all good" |
| `--danger` | `#e8402a` | hazards, warnings, NOW playhead |
| `--danger-dim` | `#c0392b` | destructive text |
| — | `#4fc3f7` | sky — announcements, notify effect |
| — | `#131313` | toolbar / storyline-bar background |
| — | `#141414` | expanded-row and check-strip background |
| — | `#121212` | storyline header row |
| — | `#161616` | table row divider |
| — | `#1e1e1e` / `#232323` | lane divider / ruler tick |
| — | `#e8a99f` | dimmed hazard text on tinted bars |
| — | `#a8804f` | dimmed amber text (annotations) |
| — | `#b9c4b2` | hatched-strip text |

**Storyline colors** — a fixed four, so tags stay distinguishable: amber `#d4893f`, moss `#5a7e4e`, sky `#4fc3f7`, rust `#c0392b`. Tints: row background 7–9 %, bar fill 14–30 %, border 45–70 %.

**Type.** UI is system sans (`system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`). All times, counts, codes, coordinates and section labels are **JetBrains Mono** — this is load-bearing, since scanning times down a column is most of the job. Scale in use: 17/800 game name; 12.5–14/700–800 titles; 11.5–12/600 row text; 10.5–11 secondary; 9.5–10 mono labels and chip text; section labels 9.5–10/700 with `letter-spacing: .7–.8px`.

**Spacing.** 4 / 5 / 6 / 7 / 9 / 10 / 12 / 14 / 16 px. Row gaps `gap: 9–10px`. Panel padding `10–13px`. Radii: 3–4 px chips, 5–6 px bars and small buttons, 7–8 px inputs and buttons, 9 px panels, 999 px pills.

**Shadow.** Only on floating map markers: `0 2px 8px rgba(0,0,0,.4)`. Panels use borders, not shadows.

## Known layout traps

Learned from building these mocks; all three will bite in production.

1. **Never put text inside a short bar.** Bars are percentage-width; a 5-minute window in a 3-hour game is ~33 px. Put the label outside the bar as a chip.
2. **`box-sizing: border-box` on every absolutely-positioned bar**, plus a `min-width`. Without it, narrow bars render their border outside their box and clip.
3. **Give the NOW badge its own row.** Absolutely positioning it over the first lane overlaps that lane's content.

## Content

Every site name, message, time and fire count in the reference is real data from `field-data/2026-09-06-stonedam-day-2/` (game `ONF7WbsoKyXH8y3lS5l6`, 25 checkpoints, 19 entries, 12 players, 14:55–17:55Z). Use it as your fixture data — it exercises the awkward cases that invented data won't: a 5-minute window, an entry that never fired, an effect/text mismatch that hit a real player, and a storyline whose events all land in the first 38 minutes.

## Assets

None. Icons are emoji, matching the existing app (`checkpointKinds.ts` already stores emoji per kind). Map areas are placeholders — production uses the existing Mapbox integration and its style/token config.

## Files

- `design-reference.html` — the two views to build, 5a then 7a. Open in a browser at 1440 px or wider; the cards are authored at 1400 px.
- `GM Edit View.dc.html` — the full design document: every option explored, newest turn first. Worth reading before building "+ New event" (turn 6: 6a draw-on-row, 6b cadence builder) or the map inset (turn 3: option 3a). Needs a browser; it loads its runtime from a CDN, so open it online.
