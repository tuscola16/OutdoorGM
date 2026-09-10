import type {
  Checkpoint, EntryTrip, RunbookEntry, Storyline, StorylineColor, TimedBound,
} from '@shared/types';

/**
 * Client-side derivations over storylines (ROADMAP #117).
 *
 * Everything here is computed from the entries in a storyline; **none of it is stored**. The
 * storyline doc carries a name, a color and an order, and nothing else — a stored span or
 * count would be one more thing to keep true across every entry write.
 */

/** The fixed four. More would stop being distinguishable at the sizes these render. */
export const STORYLINE_HEX: Record<StorylineColor, string> = {
  amber: '#d4893f',
  moss: '#5a7e4e',
  sky: '#4fc3f7',
  rust: '#c0392b',
};

/** Entries with no tag group under this pseudo-storyline. It is never persisted. */
export const UNTAGGED_ID = '__untagged__';

export function storylineHex(s: Pick<Storyline, 'color'> | null | undefined): string {
  return s ? STORYLINE_HEX[s.color] ?? STORYLINE_HEX.amber : '#666666';
}

/** rgba() of a storyline color at `a` alpha — row tints, bar fills, borders. */
export function tint(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// --- Time ---

/** A `TimedBound` in minutes after game start. `game-end` resolves to the game's length. */
export function boundMinutes(b: TimedBound | undefined, durationMinutes: number): number | null {
  if (!b) return null;
  if (b.kind === 'game-start') return 0;
  if (b.kind === 'game-end') return durationMinutes;
  return Math.max(0, Math.round(b.atMinute ?? 0));
}

export interface Span { start: number; end: number }

/**
 * An entry's span on the clock, or `null` when it has none.
 *
 * **Only `timed` entries have a plan-time span.** The other three are laid out by
 * `timelineShape` below, which is where the 3a `MAKE IT` reading lives: `always-on` is a bar
 * across the whole clock, `gm-prompted` is parked until fired, and `fixed-order` has no
 * plan-time at all — it is legible only through the fires it actually produced.
 */
export function entrySpan(e: RunbookEntry, durationMinutes: number): Span | null {
  if (e.trigger !== 'timed') return null;
  const start = boundMinutes(e.startAt ?? { kind: 'game-start' }, durationMinutes) ?? 0;
  const end = boundMinutes(e.endAt ?? { kind: 'game-end' }, durationMinutes) ?? durationMinutes;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

export type TimelineShape =
  /** A real window; drawn at its true width. */
  | { kind: 'window'; start: number; end: number }
  /** Live for the whole game; a bar end to end, so both kinds read the same way. */
  | { kind: 'all-game' }
  /** No clock — parked until the GM fires it. */
  | { kind: 'held' }
  /** No plan-time at all; visible only as the rings of what actually fired. */
  | { kind: 'fires-only' };

export function timelineShape(e: RunbookEntry, durationMinutes: number): TimelineShape {
  if (e.trigger === 'timed') {
    const s = entrySpan(e, durationMinutes);
    return s ? { kind: 'window', ...s } : { kind: 'all-game' };
  }
  if (e.trigger === 'always-on') return { kind: 'all-game' };
  if (e.trigger === 'gm-prompted') return { kind: 'held' };
  return { kind: 'fires-only' };
}

/** `0:15`, `1:53` — elapsed game time, the only clock either view shows. */
export function fmtElapsed(min: number): string {
  const m = Math.max(0, Math.round(min));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** Parse `1:53` or `113` back to minutes; `null` when it isn't either. */
export function parseElapsed(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const colon = t.match(/^(\d+):([0-5]?\d)$/);
  if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
  return /^\d+$/.test(t) ? Number(t) : null;
}

/**
 * When a trip happened, in minutes after game start.
 *
 * `entryTrips` is written by the geofence with an atomic `create` at
 * `{userId}_{entryId}` and **never updated**, so this is a true first-fire time rather than a
 * rolling latch — which is what makes the timeline's hollow rings mean "this happened, then".
 */
export function tripMinutes(
  t: EntryTrip,
  startedAtMs: number | null
): number | null {
  if (!startedAtMs) return null;
  const ms = toMillis(t.trippedAt);
  return ms === null ? null : (ms - startedAtMs) / 60000;
}

export function toMillis(ts: unknown): number | null {
  if (!ts) return null;
  const t = ts as { toMillis?: () => number; seconds?: number };
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  return null;
}

// --- Grouping ---

export interface StorylineGroup {
  /** The storyline, or `null` for the Untagged group. */
  storyline: Storyline | null;
  id: string;
  name: string;
  hex: string;
  entries: RunbookEntry[];
  /** Earliest start → latest end across members that have plan-time. */
  span: Span | null;
  /** Member entries, including the ones excluded from `span`. */
  count: number;
  /** Members with at least one recorded fire. */
  firedCount: number;
}

/**
 * Group entries under their storylines.
 *
 * An entry tagged twice appears under **both** groups — the same record, shown twice, which
 * is the whole point of the tag being a set rather than a field. Untagged entries fall into a
 * trailing pseudo-group, and that group is omitted when it would be empty.
 */
export function groupByStoryline(
  entries: readonly RunbookEntry[],
  storylines: readonly Storyline[],
  trips: readonly EntryTrip[],
  durationMinutes: number
): StorylineGroup[] {
  const firedIds = new Set(trips.map((t) => t.entryId));
  const build = (
    storyline: Storyline | null,
    id: string,
    name: string,
    members: RunbookEntry[]
  ): StorylineGroup => {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const e of members) {
      const s = entrySpan(e, durationMinutes);
      if (!s) continue; // no plan-time: counted, not spanned
      lo = Math.min(lo, s.start);
      hi = Math.max(hi, s.end);
    }
    return {
      storyline,
      id,
      name,
      hex: storylineHex(storyline),
      entries: members,
      span: lo <= hi ? { start: lo, end: hi } : null,
      count: members.length,
      firedCount: members.filter((e) => firedIds.has(e.id)).length,
    };
  };

  const groups = storylines.map((s) =>
    build(s, s.id, s.name, entries.filter((e) => (e.storylineIds ?? []).includes(s.id)))
  );

  const known = new Set(storylines.map((s) => s.id));
  const untagged = entries.filter(
    (e) => !(e.storylineIds ?? []).some((id) => known.has(id))
  );
  if (untagged.length > 0) {
    groups.push(build(null, UNTAGGED_ID, 'Untagged', untagged));
  }
  return groups;
}

/**
 * Group entries by **site** instead of by storyline (the handoff's GROUP ROWS BY control).
 *
 * Same shape as `groupByStoryline` so both views can render either without branching. The
 * colour comes from the storyline the site's entries mostly belong to, so a cadence stays
 * visually itself when you flip the axis; sites whose entries are untagged read grey.
 *
 * This is the "which of my sites is over-subscribed" reading — the one that shows two traps
 * stacked on one checkpoint, which grouping by storyline hides by construction.
 */
export function groupBySite(
  entries: readonly RunbookEntry[],
  storylines: readonly Storyline[],
  checkpoints: readonly Checkpoint[],
  trips: readonly EntryTrip[],
  durationMinutes: number
): StorylineGroup[] {
  const firedIds = new Set(trips.map((t) => t.entryId));
  const byId = new Map(checkpoints.map((c) => [c.id, c]));
  const slById = new Map(storylines.map((s) => [s.id, s]));

  const buckets = new Map<string, RunbookEntry[]>();
  for (const e of entries) {
    // #97: an unarmed kit has no site yet; it gets its own bucket rather than vanishing.
    const key = e.checkpointId ?? UNPLACED_ID;
    const list = buckets.get(key) ?? [];
    list.push(e);
    buckets.set(key, list);
  }

  const groups: StorylineGroup[] = [];
  for (const [key, members] of buckets) {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const e of members) {
      const sp = entrySpan(e, durationMinutes);
      if (!sp) continue;
      lo = Math.min(lo, sp.start);
      hi = Math.max(hi, sp.end);
    }
    const firstTag = members.flatMap((e) => e.storylineIds ?? [])[0];
    const storyline = firstTag ? slById.get(firstTag) ?? null : null;
    groups.push({
      storyline,
      id: key,
      name: key === UNPLACED_ID ? 'Not placed yet' : byId.get(key)?.name ?? 'Unknown site',
      hex: storylineHex(storyline),
      entries: members,
      span: lo <= hi ? { start: lo, end: hi } : null,
      count: members.length,
      firedCount: members.filter((e) => firedIds.has(e.id)).length,
    });
  }
  return groups.sort((a, b) => a.name.localeCompare(b.name));
}

/** Bucket for entries with no checkpoint yet (#97 unarmed kits). */
export const UNPLACED_ID = '__unplaced__';

/**
 * Checkpoints with no runbook entry at all — placed for navigation, doing nothing.
 *
 * Rolled up into a single row in both views. At Stonedam density (31 sites, 38 entries) 19 of
 * the sites were silent, and one row per silent site is what makes the lane stack unreadable.
 */
export function silentCheckpoints(
  checkpoints: readonly Checkpoint[],
  entries: readonly RunbookEntry[]
): Checkpoint[] {
  const busy = new Set(entries.map((e) => e.checkpointId).filter(Boolean) as string[]);
  return checkpoints.filter((c) => !busy.has(c.id));
}

/** Next color in the cycle, so consecutive storylines are distinct without a picker. */
export function nextColor(existing: readonly Storyline[]): StorylineColor {
  const order: StorylineColor[] = ['amber', 'moss', 'sky', 'rust'];
  return order[existing.length % order.length];
}

// --- Collapse state (per tab, see uiVersion.ts for why session storage) ---

const collapseKey = (gameId: string) => `og.storylines.collapsed.${gameId}`;

export function readCollapsed(gameId: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(collapseKey(gameId));
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function writeCollapsed(gameId: string, ids: Set<string>): void {
  try {
    sessionStorage.setItem(collapseKey(gameId), JSON.stringify([...ids]));
  } catch {
    /* private window or blocked site data — collapse just won't persist */
  }
}
