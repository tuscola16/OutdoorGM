import type { Checkpoint, RunbookEntry, ScheduledEvent } from '@shared/types';
import { REVEAL_LEAD_WARN_MIN } from '@shared/common/storylineChecks';
import { boundMinutes, entrySpan } from './storylines';

/**
 * Pure planning logic for the GM edit view's authoring gestures (ROADMAP #117, phase 4):
 * dragging bars, shifting a storyline, drawing an event (6a) and the cadence builder (6b).
 *
 * Kept free of React and Firestore so every number a GM will see — a shifted window, a
 * sibling station's slot, a walk-time gap — is unit-tested rather than eyeballed.
 */

// --- Time snapping -----------------------------------------------------------

/** Snap to whole minutes inside the game. */
export function snap(min: number, durationMinutes: number): number {
  return Math.min(durationMinutes, Math.max(0, Math.round(min)));
}

/** A pointer x-coordinate as minutes along a track whose rect is known. */
export function pxToMinutes(clientX: number, trackLeft: number, trackWidth: number, durationMinutes: number): number {
  if (trackWidth <= 0) return 0;
  return ((clientX - trackLeft) / trackWidth) * durationMinutes;
}

/** The two-field write that moves or resizes a timed window. */
export function retimeData(start: number, end: number): Record<string, unknown> {
  const s = Math.round(Math.min(start, end));
  const e = Math.round(Math.max(start, end));
  return {
    startAt: { kind: 'time', atMinute: s },
    endAt: { kind: 'time', atMinute: e },
  };
}

// --- Shifting a whole storyline ----------------------------------------------

/**
 * How far a storyline can move, in minutes, without any member leaving the game.
 *
 * Only `timed` members move; everything else has no clock to shift. The range is computed
 * over **all** of them at once, because the point of the shift is that the gaps between
 * members survive it — clamping each member separately would quietly change those gaps.
 */
export function shiftRange(entries: readonly RunbookEntry[], durationMinutes: number): { min: number; max: number } | null {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const e of entries) {
    const s = entrySpan(e, durationMinutes);
    if (!s) continue;
    lo = Math.min(lo, s.start);
    hi = Math.max(hi, s.end);
  }
  if (lo > hi) return null;
  return { min: -lo, max: durationMinutes - hi };
}

/** The batch of writes a shift makes, or `[]` when the delta would push a member out. */
export function shiftUpdates(
  entries: readonly RunbookEntry[],
  delta: number,
  durationMinutes: number
): { id: string; data: Record<string, unknown> }[] {
  const range = shiftRange(entries, durationMinutes);
  if (!range || delta < range.min || delta > range.max || delta === 0) return [];
  return entries.flatMap((e) => {
    const s = entrySpan(e, durationMinutes);
    return s ? [{ id: e.id, data: retimeData(s.start + delta, s.end + delta) }] : [];
  });
}

// --- 6a: does a drawn window fit the cadence? --------------------------------

export interface CadenceGap {
  announcedBy: string;
  announcedAt: number;
  opensAt: number;
  lead: number;
  /** Where the window would open to sit inside the warning threshold. */
  tightenTo: number;
}

function isAnnouncing(e: RunbookEntry): boolean {
  return e.effect?.kind === 'notify' || (e.revealOnFire != null && e.revealOnFire !== 'none');
}

/**
 * The walk-up gap a newly drawn window would leave at its site.
 *
 * Station 3 on 6 Sept was announced at 0:17 and would have opened at 1:30: a 73-minute walk
 * to a site doing nothing. This finds the latest announcement of the drawn site before the
 * window — a runbook notify/reveal there, or a run-sheet reveal of that checkpoint — and
 * reports the gap when it exceeds the same threshold the chronology check uses.
 */
export function announcementGap(
  site: string,
  start: number,
  entries: readonly RunbookEntry[],
  scheduled: readonly ScheduledEvent[],
  durationMinutes: number
): CadenceGap | null {
  let best: { name: string; at: number } | null = null;
  for (const e of entries) {
    if (e.checkpointId !== site || !isAnnouncing(e)) continue;
    const at = e.trigger === 'timed' ? boundMinutes(e.startAt ?? { kind: 'game-start' }, durationMinutes) : e.trigger === 'always-on' ? 0 : null;
    if (at === null || at > start) continue;
    if (!best || at > best.at) best = { name: e.name, at };
  }
  for (const ev of scheduled) {
    if (ev.type !== 'reveal-checkpoint' || ev.checkpointId !== site || ev.offsetMinutes == null) continue;
    if (ev.offsetMinutes > start) continue;
    if (!best || ev.offsetMinutes > best.at) best = { name: 'the run-sheet reveal', at: ev.offsetMinutes };
  }
  if (!best) return null;
  const lead = start - best.at;
  if (lead <= REVEAL_LEAD_WARN_MIN) return null;
  return {
    announcedBy: best.name,
    announcedAt: best.at,
    opensAt: start,
    lead,
    tightenTo: best.at + REVEAL_LEAD_WARN_MIN,
  };
}

// --- 6a: do the same for the others ------------------------------------------

export type SiblingStatus = 'ok' | 'already-open' | 'no-fit';

export interface SiblingRow {
  checkpointId: string;
  name: string;
  start: number;
  end: number;
  status: SiblingStatus;
}

function acts(e: RunbookEntry): boolean {
  return e.effect?.kind === 'hazard' || e.effect?.kind === 'boon';
}

/** Order a storyline's sites by when they first appear in it. */
export function storylineSiteOrder(entries: readonly RunbookEntry[], durationMinutes: number): string[] {
  const first = new Map<string, number>();
  for (const e of entries) {
    if (!e.checkpointId) continue;
    const at = entrySpan(e, durationMinutes)?.start ?? (e.trigger === 'always-on' ? 0 : Number.POSITIVE_INFINITY);
    const prev = first.get(e.checkpointId);
    if (prev === undefined || at < prev) first.set(e.checkpointId, at);
  }
  return [...first.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/**
 * The drawn window, replicated across the storyline's other sites.
 *
 * Sites keep the storyline's own order, and each sits one window-length further along — the
 * design's "station 4 2:00 → 2:30, station 5 2:30 → 3:00" after a 1:30 → 2:00 draw. A site that
 * already has a timed hazard or boon is marked "already open" rather than doubled, and a slot
 * that would fall outside the game is marked instead of silently clamped.
 */
export function siblingPlan(
  drawn: { checkpointId: string; start: number; end: number },
  storylineEntries: readonly RunbookEntry[],
  allEntries: readonly RunbookEntry[],
  checkpoints: readonly Checkpoint[],
  durationMinutes: number
): SiblingRow[] {
  const order = storylineSiteOrder(storylineEntries, durationMinutes);
  if (!order.includes(drawn.checkpointId)) {
    // Place the drawn site where its window falls among the others.
    const at = order.findIndex((id) => {
      const s = storylineEntries.filter((e) => e.checkpointId === id).map((e) => entrySpan(e, durationMinutes)?.start ?? Infinity);
      return Math.min(...s) > drawn.start;
    });
    order.splice(at < 0 ? order.length : at, 0, drawn.checkpointId);
  }
  const k = order.indexOf(drawn.checkpointId);
  const len = drawn.end - drawn.start;
  const name = (id: string) => checkpoints.find((c) => c.id === id)?.name ?? 'Unknown site';

  return order
    .map((id, j) => ({ id, j }))
    .filter(({ id }) => id !== drawn.checkpointId)
    .map(({ id, j }) => {
      const start = drawn.start + (j - k) * len;
      const end = start + len;
      const open = allEntries.some((e) => e.checkpointId === id && e.trigger === 'timed' && acts(e));
      const status: SiblingStatus = open ? 'already-open' : start < 0 || end > durationMinutes ? 'no-fit' : 'ok';
      return { checkpointId: id, name: name(id), start, end, status };
    });
}

/** Swap every occurrence of one site's name for another's, so replicated text stays true. */
export function renameSite(text: string, from: string, to: string): string {
  if (!text || !from) return text;
  return text.split(from).join(to);
}

// --- 6b: the cadence builder -------------------------------------------------

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

export function ordinalWord(n: number): string {
  return ORDINALS[n - 1] ?? `${n}th`;
}

export function fillTemplate(template: string, vars: { nth: number; site: string; lead?: number }): string {
  return template
    .split('{nth}').join(ordinalWord(vars.nth))
    .split('{site}').join(vars.site)
    .split('{lead}').join(String(vars.lead ?? ''));
}

/** Straight-line walking minutes between two sites, at an assumed pace, rounded up. */
export function walkMinutes(a: Pick<Checkpoint, 'latitude' | 'longitude'>, b: Pick<Checkpoint, 'latitude' | 'longitude'>, paceKmh: number): number {
  const R = 6371000;
  const p = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * p;
  const dLng = (b.longitude - a.longitude) * p;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * p) * Math.cos(b.latitude * p) * Math.sin(dLng / 2) ** 2;
  const meters = 2 * R * Math.asin(Math.sqrt(h));
  return Math.max(1, Math.ceil((meters / 1000 / Math.max(0.5, paceKmh)) * 60));
}

export type Spacing =
  | { mode: 'every'; everyMin: number }
  | { mode: 'spread' }
  | { mode: 'walk'; paceKmh: number };

export interface CadenceInput {
  sites: readonly Checkpoint[];
  announce: { on: boolean; leadMin: number; template: string };
  reveal: { on: boolean };
  open: { on: boolean; lengthMin: number; template: string };
  lastCall: { on: boolean; leadMin: number; template: string };
  spacing: Spacing;
  fromMin: number;
  toMin: number;
  /** Per-site start overrides, set from the preview. */
  overrides?: Record<string, number>;
}

export type PlannedKind = 'announce' | 'reveal' | 'open' | 'last-call';

export interface PlannedRow {
  key: string;
  checkpointId: string;
  siteName: string;
  nth: number;
  kind: PlannedKind;
  at: number;
  /** `open` rows only. */
  end?: number;
  message?: string;
}

/** When each site's window opens, before overrides. */
export function cadenceStarts(input: CadenceInput): number[] {
  const n = input.sites.length;
  const len = input.open.lengthMin;
  const { spacing, fromMin, toMin } = input;
  if (spacing.mode === 'every') return input.sites.map((_, i) => fromMin + i * spacing.everyMin);
  if (spacing.mode === 'spread') {
    const room = Math.max(0, toMin - fromMin - len);
    const step = n > 1 ? room / (n - 1) : 0;
    return input.sites.map((_, i) => Math.round(fromMin + i * step));
  }
  const out: number[] = [];
  input.sites.forEach((site, i) => {
    out.push(i === 0 ? fromMin : out[i - 1] + walkMinutes(input.sites[i - 1], site, spacing.paceKmh));
  });
  return out;
}

/**
 * Every row the builder would write, in time order.
 *
 * **Only the open window is a runbook entry.** An announcement ahead of opening, a map
 * reveal and a last call all have to reach players *by the clock*, and a runbook entry fires
 * only when someone crosses its site. Writing them as runbook entries would repeat the
 * 6 Sept defect where "timed" was read as "fires at this time" and nothing happened; they
 * are run-sheet rows, which is what actually fires on a clock.
 */
export function planCadence(input: CadenceInput, durationMinutes: number): PlannedRow[] {
  const starts = cadenceStarts(input);
  const rows: PlannedRow[] = [];
  input.sites.forEach((site, i) => {
    const nth = i + 1;
    const start = snap(input.overrides?.[site.id] ?? starts[i], durationMinutes);
    const end = snap(start + input.open.lengthMin, durationMinutes);
    const announceAt = snap(start - input.announce.leadMin, durationMinutes);
    const vars = { nth, site: site.name };
    if (input.announce.on) {
      rows.push({ key: `${site.id}:announce`, checkpointId: site.id, siteName: site.name, nth, kind: 'announce', at: announceAt, message: fillTemplate(input.announce.template, { ...vars, lead: start - announceAt }) });
    }
    if (input.reveal.on) {
      rows.push({ key: `${site.id}:reveal`, checkpointId: site.id, siteName: site.name, nth, kind: 'reveal', at: input.announce.on ? announceAt : start });
    }
    if (input.open.on) {
      rows.push({ key: `${site.id}:open`, checkpointId: site.id, siteName: site.name, nth, kind: 'open', at: start, end, message: fillTemplate(input.open.template, vars) });
    }
    if (input.lastCall.on && input.open.on) {
      const at = snap(Math.max(start, end - input.lastCall.leadMin), durationMinutes);
      rows.push({ key: `${site.id}:last-call`, checkpointId: site.id, siteName: site.name, nth, kind: 'last-call', at, message: fillTemplate(input.lastCall.template, { ...vars, lead: end - at }) });
    }
  });
  return rows.sort((a, b) => a.at - b.at);
}

// --- Clashes -----------------------------------------------------------------

export interface Clash {
  entry: RunbookEntry;
  start: number;
  end: number;
  overlapMin: number;
}

/**
 * Existing entries at a site whose live time overlaps a proposed window.
 *
 * The geofence delivers one effect per crossing, so an overlap is a precedence decision the
 * GM should make on purpose. `always-on` entries overlap everything at their site.
 */
export function clashesFor(
  checkpointId: string,
  start: number,
  end: number,
  entries: readonly RunbookEntry[],
  durationMinutes: number,
  excludeIds: readonly string[] = []
): Clash[] {
  const out: Clash[] = [];
  for (const e of entries) {
    if (e.checkpointId !== checkpointId || excludeIds.includes(e.id)) continue;
    const span = e.trigger === 'always-on' ? { start: 0, end: durationMinutes } : entrySpan(e, durationMinutes);
    if (!span) continue;
    const overlap = Math.min(end, span.end) - Math.max(start, span.start);
    if (overlap > 0) out.push({ entry: e, start: span.start, end: span.end, overlapMin: overlap });
  }
  return out;
}
