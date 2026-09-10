import type { Checkpoint, EntryTrip, RunbookEntry, TimedBound } from '../types';
import { isInertEntry } from './runbook';

/**
 * ROADMAP #117 — the chronology checks a GM runs over a storyline before game day.
 *
 * **All three primary checks are defects from the 2026-09-06 Stonedam game**, not invented
 * failure modes. That is why they live here rather than in the web app: the mobile GM and the
 * Start preflight (#23) want the same answers, and #109 is the standing argument for making
 * this shape of thing a shared predicate instead of a habit repeated per surface.
 *
 * **Every result is advisory.** Three of the six are heuristics over free text and
 * coordinates; a false positive that refused a write would be worse than the defect it
 * guards. Nothing here may ever block a save.
 */

export type IssueKind =
  | 'announce-only'
  | 'reveal-before-open'
  | 'effect-text-mismatch'
  | 'fires-for-nobody'
  | 'overlapping-radii'
  | 'never-fired';

export type IssueSeverity = 'warn' | 'info';

export interface Issue {
  kind: IssueKind;
  severity: IssueSeverity;
  /** Entries this is about — the row(s) that light up. */
  entryIds: string[];
  /** Checkpoints this is about, when the issue is about a place rather than a row. */
  checkpointIds?: string[];
  /** One sentence, GM-facing, naming the actual sites. */
  message: string;
  /** A short badge for an inline slot, e.g. "HAZARD, NOTIFY TEXT". */
  badge?: string;
  /** An offered one-click repair, when there is an unambiguous one. */
  fix?: { label: string; entryId: string; startAtMinute: number };
}

/**
 * Thresholds, deliberately **constants and not config**.
 *
 * They come from one game. A named constant a later game can move is honest about that; a
 * settings screen would imply someone has a reason to tune them, and nobody would ever open it.
 */
/** A reveal further than this ahead of the window that makes a site live is flagged. */
export const REVEAL_LEAD_WARN_MIN = 30;
/** What the offered fix moves the reveal to: this many minutes before the window opens. */
export const REVEAL_LEAD_OFFER_MIN = 6;

/**
 * Word stems, matched with a **leading** word boundary only.
 *
 * The trailing `\b` is deliberately absent. These are stems, and `poison\b` does not match
 * "poisoned" — which is the exact word the 6 Sept poison trap used, so the check flagged a
 * genuine hazard as a mis-authored announcement. A stem list with trailing boundaries is a
 * plain word list with extra steps. The fixtures caught this because they are the real
 * messages; invented examples would have used the base form and passed.
 */
/** Reads as an announcement rather than as damage. */
const ANNOUNCEMENT_WORDS = /\b(will be|is open|open at|opens|announc|location|station|next|head to|meet|gather|remember|reminder|find us|available)/i;
/** Reads as harm. */
const HAZARD_WORDS = /\b(lose|lost|losing|damage|poison|wound|injur|dead|die|dying|died|infect|bleed|starv|penalt|forfeit|attack|trapped|eliminat|foul air)/i;

function boundMin(b: TimedBound | undefined, duration: number): number | null {
  if (!b) return null;
  if (b.kind === 'game-start') return 0;
  if (b.kind === 'game-end') return duration;
  return Math.max(0, Math.round(b.atMinute ?? 0));
}

/** Does this entry *do* something to a player at its site, as opposed to talking about it? */
function isActing(e: RunbookEntry): boolean {
  const k = e.effect?.kind;
  return k === 'hazard' || k === 'boon';
}

/** Does this entry only announce or reveal? */
function isAnnouncing(e: RunbookEntry): boolean {
  const k = e.effect?.kind;
  return k === 'notify' || (e.revealOnFire != null && e.revealOnFire !== 'none');
}

export interface CheckContext {
  entries: readonly RunbookEntry[];
  checkpoints: readonly Checkpoint[];
  trips?: readonly EntryTrip[];
  durationMinutes: number;
  /** `never-fired` is meaningless before the game ends, so it is gated on this. */
  isFinished?: boolean;
}

/**
 * Run every check over one storyline's entries.
 *
 * `entries` is the storyline's members; `ctx.entries` is the whole runbook, because two of the
 * checks are about what is *missing* from a storyline relative to the rest of the game.
 */
export function storylineIssues(
  entries: readonly RunbookEntry[],
  ctx: CheckContext
): Issue[] {
  const out: Issue[] = [];
  const cpById = new Map(ctx.checkpoints.map((c) => [c.id, c]));
  const cpName = (id: string | undefined) =>
    (id && cpById.get(id)?.name) || 'an unplaced site';

  // --- 1. Announce-only ----------------------------------------------------
  // A site the storyline talks about but never opens. Stations 3, 4 and 5 were announced on
  // 6 Sept and never opened in the woods, because no row existed to open them.
  const announcedSites = new Set<string>();
  const actedSites = new Set<string>();
  for (const e of entries) {
    if (!e.checkpointId) continue;
    if (isAnnouncing(e)) announcedSites.add(e.checkpointId);
    if (isActing(e)) actedSites.add(e.checkpointId);
  }
  // An entry anywhere in the runbook that acts on the site counts — the opening row may
  // legitimately live in another storyline.
  for (const e of ctx.entries) {
    if (e.checkpointId && isActing(e)) actedSites.add(e.checkpointId);
  }
  const orphanSites = [...announcedSites].filter((id) => !actedSites.has(id));
  if (orphanSites.length > 0) {
    const names = orphanSites.map(cpName);
    out.push({
      kind: 'announce-only',
      severity: 'warn',
      entryIds: entries
        .filter((e) => e.checkpointId && orphanSites.includes(e.checkpointId))
        .map((e) => e.id),
      checkpointIds: orphanSites,
      message:
        `${listNames(names)} ${orphanSites.length === 1 ? 'was' : 'were'} announced but ` +
        `${orphanSites.length === 1 ? 'has' : 'have'} no opening row — nothing happens there when a player arrives.`,
      badge: 'NEVER OPENS',
    });
  }

  // --- 2. Reveal long before open -----------------------------------------
  // A site put on the map long before the window that makes it live is a player walking to
  // somewhere dead. Offers to move the reveal to just before the open.
  for (const ann of entries) {
    if (!ann.checkpointId || !isAnnouncing(ann)) continue;
    const annAt = firesAt(ann, ctx.durationMinutes);
    if (annAt === null) continue;
    // How long the announcement stays available. A standing notify is ambient signage, not
    // an announcement with a lead time.
    const annUntil = ann.trigger === 'timed'
      ? boundMin(ann.endAt ?? { kind: 'game-end' }, ctx.durationMinutes) ?? ctx.durationMinutes
      : ctx.durationMinutes;
    const opening = ctx.entries
      .filter((e) => e.checkpointId === ann.checkpointId && isActing(e) && e.trigger === 'timed')
      .map((e) => boundMin(e.startAt ?? { kind: 'game-start' }, ctx.durationMinutes))
      .filter((m): m is number => m !== null)
      .sort((a, b) => a - b)[0];
    if (opening === undefined) continue;
    // **Only a gap the player actually experiences counts.** If the announcement is still
    // live when the site opens, anyone who hears it can act on it, and there is nothing to
    // fix. The 6 Sept defect was a one-shot announcement at 0:17 for a window at 1:30 — an
    // hour of walking to a site that did nothing yet. A whole-game notify over the same
    // window is the opposite, and flagging it would be the false positive that teaches a GM
    // to stop reading these.
    if (annUntil >= opening) continue;
    const lead = opening - annAt;
    if (lead > REVEAL_LEAD_WARN_MIN) {
      out.push({
        kind: 'reveal-before-open',
        severity: 'warn',
        entryIds: [ann.id],
        checkpointIds: [ann.checkpointId],
        message:
          `${cpName(ann.checkpointId)} is announced at ${fmt(annAt)} — ` +
          `${Math.round(lead)} min before it opens at ${fmt(opening)}.`,
        badge: 'EARLY REVEAL',
        fix: {
          label: `Move to ${fmt(Math.max(0, opening - REVEAL_LEAD_OFFER_MIN))}`,
          entryId: ann.id,
          startAtMinute: Math.max(0, opening - REVEAL_LEAD_OFFER_MIN),
        },
      });
    }
  }

  // --- 3. Effect / text mismatch ------------------------------------------
  // This shipped. "South Beach Start – Fifth Arrival" was authored as a hazard, read as an
  // announcement, and landed on a real player as damage.
  for (const e of entries) {
    const msg = e.effect?.message ?? '';
    if (!msg.trim()) continue;
    const kind = e.effect?.kind;
    const reads = ANNOUNCEMENT_WORDS.test(msg);
    const harms = HAZARD_WORDS.test(msg);
    if (kind === 'hazard' && reads && !harms) {
      out.push({
        kind: 'effect-text-mismatch',
        severity: 'warn',
        entryIds: [e.id],
        message: `“${e.name}” is a hazard, but its message reads as an announcement — a player will be told they were harmed.`,
        badge: 'HAZARD, NOTIFY TEXT',
      });
    } else if (kind === 'notify' && harms && !reads) {
      out.push({
        kind: 'effect-text-mismatch',
        severity: 'warn',
        entryIds: [e.id],
        message: `“${e.name}” is a notify, but its message describes harm — nothing will actually happen to them.`,
        badge: 'NOTIFY, HAZARD TEXT',
      });
    }
  }

  // --- 4. Fires for nobody (#96) ------------------------------------------
  const inert = entries.filter((e) => isInertEntry(e));
  if (inert.length > 0) {
    out.push({
      kind: 'fires-for-nobody',
      severity: 'info',
      entryIds: inert.map((e) => e.id),
      message:
        inert.length === 1
          ? `“${inert[0].name}” is targeted but has no players assigned — it fires for nobody.`
          : `${inert.length} entries are targeted with no players assigned — they fire for nobody.`,
      badge: 'NO PLAYERS',
    });
  }

  // --- 5. Overlapping radii -----------------------------------------------
  // Two live sites whose detection circles intersect: a player standing in both trips
  // whichever entry wins on priority, which is rarely what was drawn on the map.
  const sites = [...new Set(entries.map((e) => e.checkpointId).filter(Boolean) as string[])]
    .map((id) => cpById.get(id))
    .filter((c): c is Checkpoint => !!c);
  for (let i = 0; i < sites.length; i++) {
    for (let j = i + 1; j < sites.length; j++) {
      const a = sites[i];
      const b = sites[j];
      const d = haversine(a.latitude, a.longitude, b.latitude, b.longitude);
      if (d < (a.radius ?? 0) + (b.radius ?? 0)) {
        out.push({
          kind: 'overlapping-radii',
          severity: 'warn',
          entryIds: entries
            .filter((e) => e.checkpointId === a.id || e.checkpointId === b.id)
            .map((e) => e.id),
          checkpointIds: [a.id, b.id],
          message:
            `${a.name} and ${b.name} overlap — ${Math.round(d)} m apart with ` +
            `${a.radius ?? 0} m and ${b.radius ?? 0} m radii, so standing in one can trip the other.`,
          badge: 'OVERLAP',
        });
      }
    }
  }

  // --- 6. Never fired (post-game only) ------------------------------------
  if (ctx.isFinished && ctx.trips) {
    const fired = new Set(ctx.trips.map((t) => t.entryId));
    const cold = entries.filter((e) => !fired.has(e.id));
    if (cold.length > 0) {
      out.push({
        kind: 'never-fired',
        severity: 'info',
        entryIds: cold.map((e) => e.id),
        message:
          cold.length === 1
            ? `“${cold[0].name}” never fired — nobody met its conditions.`
            : `${cold.length} of ${entries.length} entries never fired.`,
        badge: 'NEVER FIRED',
      });
    }
  }

  return out;
}

/**
 * When does an announcing entry reach the player, in minutes after start?
 *
 * A `timed` entry announces when its window opens; an `always-on` one at game start. A
 * `fixed-order` or `gm-prompted` entry has no plan-time, so there is nothing to compare a
 * reveal against and the check skips it rather than guessing.
 */
function firesAt(e: RunbookEntry, duration: number): number | null {
  if (e.trigger === 'timed') return boundMin(e.startAt ?? { kind: 'game-start' }, duration);
  if (e.trigger === 'always-on') return 0;
  return null;
}

function fmt(min: number): string {
  const m = Math.max(0, Math.round(min));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

function listNames(names: string[]): string {
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Metres between two coordinates. Mirrors the geofence's own formula. */
function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const p = Math.PI / 180;
  const dLat = (lat2 - lat1) * p;
  const dLng = (lng2 - lng1) * p;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
