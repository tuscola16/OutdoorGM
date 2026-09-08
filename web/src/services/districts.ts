/**
 * Bulk district assignment (ROADMAP #116).
 *
 * Districts are the pairing #5's trap suppression runs on: a trap is withheld when both
 * tributes of a district arrive together. Stonedam Day 1 was *designed* around that rule
 * and not one member doc carried a district — the workbook assigned all twelve with
 * `RAND()` and nobody transcribed it, because transcribing meant twelve trips through a
 * per-player prompt the night before.
 *
 * Two ways in, and they are the two ways a GM actually has the data:
 *
 * - **Random, N to a district** — when the pairing is meant to be arbitrary, which is what
 *   `RAND()` in the sheet was doing.
 * - **Paste a name → district column** — when it isn't, or when it was already decided in
 *   the workbook and just needs to arrive.
 *
 * The logic lives here, apart from the modal, because the failure it has to avoid is
 * arithmetic: a shuffle that quietly leaves one player unpaired in a game whose whole trap
 * table assumes pairs.
 */

export interface RosterMember {
  userId: string;
  displayName: string;
  district?: string | number;
}

export interface Assignment {
  userId: string;
  displayName: string;
  /** `null` clears the member's district. */
  district: string | null;
}

/** Has this member got a district worth preserving? */
export function hasDistrict(m: RosterMember): boolean {
  return m.district != null && String(m.district).trim() !== '';
}

/**
 * Deal `members` into districts of `size`, numbered from 1.
 *
 * The remainder is deliberately **left in the last district rather than spread**: with 13
 * players and pairs, one district of three is a fact the GM can see and work with, whereas
 * quietly making seven districts of "about two" changes the odds on every trap in the
 * table. `warning` names it so the count is never a surprise.
 *
 * `shuffle` is injectable so the tests are deterministic; it defaults to Fisher–Yates over
 * `Math.random`. Cryptographic randomness would be theatre — the codes that must be
 * unguessable are generated server-side, and this is a seating chart.
 */
export function assignRandomDistricts(
  members: readonly RosterMember[],
  size: number,
  shuffle: (a: string[]) => string[] = fisherYates
): { assignments: Assignment[]; warning: string | null } {
  const byId = new Map(members.map((m) => [m.userId, m]));
  const order = shuffle(members.map((m) => m.userId));
  const assignments: Assignment[] = [];

  if (size < 1) return { assignments: [], warning: 'A district needs at least one player.' };

  // Whole districts first, then whatever is left joins the final one.
  const full = Math.max(1, Math.floor(order.length / size));
  for (let i = 0; i < order.length; i++) {
    const district = Math.min(Math.floor(i / size) + 1, full);
    const m = byId.get(order[i])!;
    assignments.push({ userId: m.userId, displayName: m.displayName, district: String(district) });
  }

  const remainder = order.length % size;
  const warning = order.length < size
    ? `Only ${order.length} player${order.length === 1 ? '' : 's'} — they all land in district 1.`
    : remainder > 0
      ? `${order.length} players don't divide into ${size}s — district ${full} gets ${size + remainder}.`
      : null;

  return { assignments, warning };
}

export interface PasteResult {
  assignments: Assignment[];
  /** Fatal — nothing is written while any of these stand. */
  errors: string[];
  warnings: string[];
}

/**
 * Read a pasted `name → district` list.
 *
 * Accepts what a spreadsheet column actually produces when it lands on a clipboard: tabs
 * (Sheets and Excel), commas (a CSV cell copied whole), or a colon. One pair per line,
 * blank lines ignored.
 *
 * Names are matched **case-insensitively against the roster**, and a name that matches
 * nothing is fatal rather than skipped — a silently dropped row is a tribute with no
 * district in a game whose trap table assumes they have one, which is exactly the Day 1
 * failure in miniature.
 */
export function parseDistrictPaste(
  text: string,
  members: readonly RosterMember[]
): PasteResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const assignments: Assignment[] = [];

  const byName = new Map<string, RosterMember[]>();
  for (const m of members) {
    const k = m.displayName.trim().toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), m]);
  }

  const seen = new Map<string, number>();
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const lineNo = i + 1;

    // Split the **untrimmed** line. Trimming first would eat a leading or trailing tab and
    // turn `Aaron<tab>` into a line with no separator at all, which reports "no district"
    // for a row that has one and is empty — a less useful message than the truth.
    // Split on the first tab, comma or colon only: a display name may well contain the
    // others, and the district is always the tail.
    const m = /^(.*?)[\t,:](.*)$/.exec(line);
    if (!m) {
      errors.push(`Line ${lineNo}: "${line}" has no district — write \`Name<tab>District\`.`);
      continue;
    }
    const name = m[1].trim();
    const district = m[2].trim();

    if (name === '') {
      errors.push(`Line ${lineNo}: missing a name.`);
      continue;
    }
    if (district === '') {
      errors.push(`Line ${lineNo} ("${name}"): missing a district. Leave the row out to skip them.`);
      continue;
    }

    const key = name.toLowerCase();
    const dupe = seen.get(key);
    if (dupe != null) {
      errors.push(`Line ${lineNo}: "${name}" also appears on line ${dupe}.`);
      continue;
    }
    seen.set(key, lineNo);

    const matches = byName.get(key) ?? [];
    if (matches.length === 0) {
      errors.push(`Line ${lineNo}: nobody in this game is called "${name}".`);
      continue;
    }
    if (matches.length > 1) {
      errors.push(`Line ${lineNo}: ${matches.length} players are called "${name}" — assign them individually.`);
      continue;
    }
    assignments.push({ userId: matches[0].userId, displayName: matches[0].displayName, district });
  }

  if (assignments.length === 0 && errors.length === 0) {
    errors.push('Nothing to assign — paste one `Name<tab>District` per line.');
  }

  // A player left out of the paste keeps whatever they had, which is usually right on a
  // partial update and wrong when the paste was meant to be the whole roster. Say which.
  const covered = new Set(assignments.map((a) => a.userId));
  const missed = members.filter((m) => !covered.has(m.userId));
  if (errors.length === 0 && missed.length > 0) {
    warnings.push(
      `${missed.length} player(s) are not in this list and keep their current district ` +
      `(${missed.slice(0, 4).map((m) => m.displayName).join(', ')}${missed.length > 4 ? '…' : ''}).`
    );
  }

  // All-or-nothing, like the CSV importers: half a district table is worse than none,
  // because #5 reads it as fact.
  if (errors.length > 0) return { assignments: [], errors, warnings };
  return { assignments, errors, warnings };
}

/** Report the resulting pairing so the GM sees the shape before it is written. */
export function summarizeDistricts(assignments: readonly Assignment[]): string {
  const counts = new Map<string, number>();
  for (const a of assignments) {
    if (a.district == null) continue;
    counts.set(a.district, (counts.get(a.district) ?? 0) + 1);
  }
  if (counts.size === 0) return 'No districts.';
  const sizes = [...counts.values()];
  const min = Math.min(...sizes);
  const max = Math.max(...sizes);
  const shape = min === max ? `${min} each` : `${min}–${max} each`;
  return `${counts.size} district${counts.size === 1 ? '' : 's'}, ${shape}.`;
}

function fisherYates(input: string[]): string[] {
  const a = [...input];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
