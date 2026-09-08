import type {
  RunbookEntry, RunbookEffect, RunbookTriggerType, RunbookRevealScope,
  CheckpointKind, NotifyAudience, TimedBound, Checkpoint,
} from '@shared/types';
import { parseCsvTable, cell, unknownColumns, toCsv, type CsvTable } from './csv';
import { firesSilently } from '@shared/common/runbook';

/**
 * The runbook CSV contract (ROADMAP #103) — the night-before authoring surface.
 *
 * Day 1 was 33 entries typed into a web form between 19:46 and 20:13, twelve of them the
 * same entry twelve times; the copy-drift shows in the result, where the near-identical
 * "Found: <place>" entries ended up with three different fallback effects and one with no
 * message at all. This module is the other direction: the workbook's Traps and Drop Plan
 * tabs, imported.
 *
 * **One row per queue slot.** `queueSlots` is a sparse `(RunbookEffect | null)[]` — Day 1's
 * swamp crossing is `[null,null,null,hazard,null,null,hazard]`, meaning the 4th and 7th
 * arrivers. The alternative encoding is a mini-syntax inside one cell, which means writing
 * a parser for text that is *already* full of commas and quotes. Row-per-slot needs no
 * parser and lands directly on the Traps tab, whose "Give to person number" column is the
 * ordinal.
 *
 * **The CSV is 1-based; `queueSlots` is 0-based.** The sheet is already written the way a
 * GM counts arrivals ("the 3rd person"), and an importer should not make anyone renumber.
 */

export const RUNBOOK_COLUMNS = [
  'key', 'checkpoint', 'entry', 'priority', 'trigger', 'slot', 'kind', 'message',
  'audience', 'reveal', 'default_none', 'start_min', 'end_min', 'targeted', 'max_victims',
] as const;

const TRIGGERS: readonly RunbookTriggerType[] = ['fixed-order', 'always-on', 'timed', 'gm-prompted'];
const KINDS: readonly CheckpointKind[] = ['hazard', 'boon', 'gm-notify', 'notify'];
const AUDIENCES: readonly NotifyAudience[] = ['crossing-player', 'all-players'];
const REVEALS: readonly RunbookRevealScope[] = ['none', 'triggerer', 'targeted', 'all'];

/** An entry ready to write, plus where it came from so errors can name a row. */
export interface PreparedEntry {
  /** Deterministic doc id — see `importDocId`. */
  docId: string;
  key: string;
  entry: Omit<RunbookEntry, 'id' | 'createdAt'>;
  /** 1-based line numbers in the source file, for the diff table. */
  lines: number[];
}

export interface RunbookImportResult {
  entries: PreparedEntry[];
  /** Fatal — the import must not write while any of these stand. */
  errors: string[];
  /** Worth showing, but not fatal. */
  warnings: string[];
}

/**
 * Doc id for an imported entry.
 *
 * **The importer owns the `imp_` namespace and nothing else.** A second import of an edited
 * sheet must update the rows it wrote last time rather than duplicating all 33 — otherwise
 * the geofence ends up resolving by priority among identical twins. Confining it to a
 * prefix is what makes that safe: an import can never overwrite an entry a GM authored by
 * hand in the editor, including one authored mid-game.
 */
export function importDocId(key: string): string {
  return `imp_${slug(key)}`;
}

/** Firestore-safe, stable, and readable in the console. */
function slug(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return s === '' ? 'row' : s;
}

// --- Export ---------------------------------------------------------------------------

/**
 * Serialize a game's runbook to CSV.
 *
 * Export ships before import and is how the encoding gets validated: a clean round trip of
 * a real game (Day 1 exercises every trigger, sparse slots, multi-line quoted messages and
 * all three `TimedBound` variants) is a better fixture than anything hand-written.
 *
 * `trapKitCode` is exported but never imported — the GM needs the generated codes to print
 * the physical cards, and a code typed *into* a sheet would be both weak and leaked.
 */
export function runbookToCsv(entries: readonly RunbookEntry[], checkpoints: readonly Checkpoint[]): string {
  const nameById = new Map(checkpoints.map((c) => [c.id, c.name]));
  const rows: string[][] = [];

  for (const e of entries) {
    const key = e.id.startsWith('imp_') ? e.id.slice(4) : e.id;
    const checkpointName = e.checkpointId ? nameById.get(e.checkpointId) ?? '' : '';

    // The base row carries the entry-level fields; slot rows carry only their effect.
    rows.push([
      key,
      checkpointName,
      e.name ?? '',
      String(e.priority ?? 0),
      e.trigger,
      '', // slot: blank = the entry-level effect
      e.effect?.kind ?? '',
      e.effect?.message ?? '',
      // Only emit the fields the importer will accept back for this trigger/kind.
      // Legacy entries can carry a stale `audience` on a hazard or bounds on an
      // always-on entry; exporting those would make a round trip fail validation on
      // data the GM never touched.
      e.effect?.kind === 'notify' ? e.effect.audience ?? '' : '',
      e.revealOnFire ?? '',
      e.trigger === 'fixed-order' && e.defaultNone ? 'true' : '',
      e.trigger === 'timed' ? boundToCell(e.startAt) : '',
      e.trigger === 'timed' ? boundToCell(e.endAt) : '',
      e.targeted ? 'true' : '',
      e.maxVictims != null ? String(e.maxVictims) : '',
    ]);

    // Slot rows are meaningless on any other trigger and the importer rejects them.
    (e.trigger === 'fixed-order' ? e.queueSlots ?? [] : []).forEach((slot, i) => {
      if (!slot) return; // a null slot is expressed by the row simply not existing
      rows.push([
        key, checkpointName, e.name ?? '', '', '',
        String(i + 1), // back to 1-based for the sheet
        slot.kind ?? '', slot.message ?? '', slot.audience ?? '',
        '', '', '', '', '', '',
      ]);
    });
  }

  return toCsv(RUNBOOK_COLUMNS, rows);
}

function boundToCell(b: TimedBound | undefined): string {
  if (!b) return '';
  if (b.kind === 'game-start') return 'game-start';
  if (b.kind === 'game-end') return 'game-end';
  return b.atMinute != null ? String(b.atMinute) : '';
}

// --- Import ---------------------------------------------------------------------------

interface RawRow {
  line: number;
  key: string;
  checkpoint: string;
  entry: string;
  priority: string;
  trigger: string;
  slot: string;
  kind: string;
  message: string;
  audience: string;
  reveal: string;
  defaultNone: string;
  startMin: string;
  endMin: string;
  targeted: string;
  maxVictims: string;
}

/**
 * Parse and validate a runbook CSV against a game's checkpoints.
 *
 * Validation is **all-or-nothing**: any fatal error and nothing is written. A partially
 * applied runbook is worse than none, because the missing half is invisible until a player
 * walks into a site during the game and nothing happens.
 */
export function parseRunbookCsv(
  text: string,
  checkpoints: readonly Checkpoint[]
): RunbookImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let table: CsvTable;
  try {
    table = parseCsvTable(text);
  } catch (err) {
    return { entries: [], errors: [(err as Error).message], warnings };
  }

  const unknown = unknownColumns(table, RUNBOOK_COLUMNS);
  if (unknown.length > 0) {
    // Hard error, not a silent ignore: a misspelled header drops that column's behavior,
    // and "the traps didn't fire" is a much worse thing to debug than a rejected file.
    errors.push(`Unknown column(s): ${unknown.join(', ')}. Expected: ${RUNBOOK_COLUMNS.join(', ')}.`);
  }
  for (const required of ['key', 'checkpoint', 'trigger'] as const) {
    if (!table.header.includes(required)) errors.push(`Missing required column \`${required}\`.`);
  }
  if (errors.length > 0) return { entries: [], errors, warnings };

  // Checkpoint name → id. Ambiguity is fatal: Day 1 had `red 4`, `red 8`, `yellow 5` and
  // `blue 3`, and a trap silently attached to the wrong site is the realistic failure.
  const byName = new Map<string, Checkpoint[]>();
  for (const c of checkpoints) {
    const k = c.name.trim().toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), c]);
  }

  const raw: RawRow[] = table.rows.map((r, i) => ({
    line: i + 2, // +1 for the header, +1 for 1-based
    key: cell(table, r, 'key'),
    checkpoint: cell(table, r, 'checkpoint'),
    entry: cell(table, r, 'entry'),
    priority: cell(table, r, 'priority'),
    trigger: cell(table, r, 'trigger'),
    slot: cell(table, r, 'slot'),
    kind: cell(table, r, 'kind'),
    message: cell(table, r, 'message'),
    audience: cell(table, r, 'audience'),
    reveal: cell(table, r, 'reveal'),
    defaultNone: cell(table, r, 'default_none'),
    startMin: cell(table, r, 'start_min'),
    endMin: cell(table, r, 'end_min'),
    targeted: cell(table, r, 'targeted'),
    maxVictims: cell(table, r, 'max_victims'),
  })).filter((r) => !(r.key === '' && r.checkpoint === '' && r.entry === ''));

  // Group by key, preserving first-seen order so the diff reads like the file.
  const groups = new Map<string, RawRow[]>();
  for (const r of raw) {
    if (r.key === '') {
      errors.push(`Line ${r.line}: every row needs a \`key\` — it is what joins slot rows to their entry.`);
      continue;
    }
    groups.set(r.key, [...(groups.get(r.key) ?? []), r]);
  }

  const entries: PreparedEntry[] = [];
  const seenDocIds = new Map<string, string>();

  for (const [key, rows] of groups) {
    const base = rows.filter((r) => r.slot === '');
    const slotRows = rows.filter((r) => r.slot !== '');

    if (base.length === 0) {
      errors.push(`\`${key}\`: has slot rows but no base row (a row with an empty \`slot\`) to define its trigger.`);
      continue;
    }
    if (base.length > 1) {
      errors.push(`\`${key}\`: ${base.length} base rows (lines ${base.map((b) => b.line).join(', ')}). A key may have only one.`);
      continue;
    }
    const b = base[0];

    // Two different keys must not collapse onto one doc id, or the second silently
    // overwrites the first.
    const docId = importDocId(key);
    const clash = seenDocIds.get(docId);
    if (clash != null && clash !== key) {
      errors.push(`\`${key}\` and \`${clash}\` both reduce to the id \`${docId}\`. Make the keys more distinct.`);
      continue;
    }
    seenDocIds.set(docId, key);

    // --- checkpoint
    const cpKey = b.checkpoint.trim().toLowerCase();
    const matches = byName.get(cpKey) ?? [];
    if (b.checkpoint === '') {
      errors.push(`Line ${b.line} (\`${key}\`): \`checkpoint\` is required.`);
      continue;
    }
    if (matches.length === 0) {
      errors.push(`Line ${b.line} (\`${key}\`): no checkpoint named "${b.checkpoint}".`);
      continue;
    }
    if (matches.length > 1) {
      errors.push(`Line ${b.line} (\`${key}\`): "${b.checkpoint}" matches ${matches.length} checkpoints. Rename them so the import is unambiguous.`);
      continue;
    }
    const checkpointId = matches[0].id;

    // --- trigger
    if (!TRIGGERS.includes(b.trigger as RunbookTriggerType)) {
      errors.push(`Line ${b.line} (\`${key}\`): trigger "${b.trigger}" is not one of ${TRIGGERS.join(' / ')}.`);
      continue;
    }
    const trigger = b.trigger as RunbookTriggerType;

    // --- entry-level effect
    //
    // Whether it needs a message depends on whether it can ever be *delivered*. With
    // `defaultNone` (#60) the entry-level effect is stored but never sent — it only drives
    // the entry's pin colour — which is exactly the shape Day 1's swamp crossing and
    // `trap 5` use: a bare `{ kind: 'hazard' }` base with all the real text in the slots.
    // Demanding a message there would reject the runbook the app itself produced.
    const wantsDefaultNone = trigger === 'fixed-order' && readBool(b.defaultNone);
    const effect = readEffect(b, key, errors, !wantsDefaultNone);
    if (!effect) continue;

    // --- priority
    const priority = b.priority === '' ? 0 : Number(b.priority);
    if (!Number.isFinite(priority) || !Number.isInteger(priority)) {
      errors.push(`Line ${b.line} (\`${key}\`): priority "${b.priority}" is not a whole number.`);
      continue;
    }

    const entry: Omit<RunbookEntry, 'id' | 'createdAt'> = {
      checkpointId,
      name: b.entry || key,
      priority,
      trigger,
      effect,
    };

    // --- reveal
    if (b.reveal !== '') {
      if (!REVEALS.includes(b.reveal as RunbookRevealScope)) {
        errors.push(`Line ${b.line} (\`${key}\`): reveal "${b.reveal}" is not one of ${REVEALS.join(' / ')}.`);
        continue;
      }
      entry.revealOnFire = b.reveal as RunbookRevealScope;
    }

    // --- targeted (#96): intent without identity. uids do not exist during setup, so the
    // CSV can only say "this is meant for specific people"; the entry stays inert until
    // someone is assigned in the editor, which is exactly what #96 added the flag for.
    if (readBool(b.targeted)) {
      entry.targeted = true;
      warnings.push(`\`${key}\` is marked targeted with no players — it stays inert until you assign them.`);
    }

    // --- fixed-order only
    if (trigger === 'fixed-order') {
      if (wantsDefaultNone) entry.defaultNone = true;
      const slots = readSlots(slotRows, key, errors);
      if (slots === null) continue;
      if (slots.length > 0) entry.queueSlots = slots;
    } else {
      if (slotRows.length > 0) {
        errors.push(`\`${key}\`: \`slot\` rows only apply to a fixed-order entry (this one is ${trigger}).`);
        continue;
      }
      if (b.defaultNone !== '') {
        errors.push(`Line ${b.line} (\`${key}\`): \`default_none\` only applies to a fixed-order entry.`);
        continue;
      }
    }

    // --- timed only
    if (trigger === 'timed') {
      const startAt = readBound(b.startMin, 'game-start');
      const endAt = readBound(b.endMin, 'game-end');
      if (startAt === null) {
        errors.push(`Line ${b.line} (\`${key}\`): start_min "${b.startMin}" must be a whole number of minutes, \`game-start\` or \`game-end\`.`);
        continue;
      }
      if (endAt === null) {
        errors.push(`Line ${b.line} (\`${key}\`): end_min "${b.endMin}" must be a whole number of minutes, \`game-start\` or \`game-end\`.`);
        continue;
      }
      const s = boundOrder(startAt);
      const en = boundOrder(endAt);
      if (s >= en) {
        errors.push(`Line ${b.line} (\`${key}\`): the window ends before it starts (start ${b.startMin || 'game-start'}, end ${b.endMin || 'game-end'}).`);
        continue;
      }
      entry.startAt = startAt;
      entry.endAt = endAt;

      // ROADMAP #101. A `timed` + `all-players` entry does not fire on the clock — it fires
      // on a *crossing* inside the window, once per player who walks in. On Day 1 that sent
      // one voucher announcement three times and the gear-drop reveal twenty minutes late.
      // Refused until the server-side fire-once latch lands, rather than letting a
      // spreadsheet reproduce it five times in one paste.
      if (effect.audience === 'all-players') {
        errors.push(
          `\`${key}\`: a timed entry that announces to all players fires once per crossing, ` +
          `not on the clock (ROADMAP #101). Put clock-timed announcements on the run sheet instead.`
        );
        continue;
      }
    } else if (b.startMin !== '' || b.endMin !== '') {
      errors.push(`Line ${b.line} (\`${key}\`): start_min/end_min only apply to a timed entry.`);
      continue;
    }

    // --- max victims (#97). Kits are never imported, so this only takes effect once a
    // trap kit is attached in the editor — worth saying rather than silently storing.
    if (b.maxVictims !== '') {
      const mv = Number(b.maxVictims);
      if (!Number.isInteger(mv) || mv < 1) {
        errors.push(`Line ${b.line} (\`${key}\`): max_victims "${b.maxVictims}" must be a whole number of 1 or more.`);
        continue;
      }
      entry.maxVictims = mv;
      warnings.push(`\`${key}\`: max_victims only applies to a player-armed trap; attach a trap kit in the editor.`);
    }

    entries.push({ docId, key, entry, lines: rows.map((r) => r.line) });
  }

  // Priority ties on one checkpoint resolve by `createdAt`, and a batch import stamps every
  // row within milliseconds. The writer staggers them, but the GM's intent is still
  // ambiguous, so say so.
  const byCheckpoint = new Map<string, Map<number, string[]>>();
  for (const p of entries) {
    const cp = p.entry.checkpointId ?? '';
    const m = byCheckpoint.get(cp) ?? new Map<number, string[]>();
    m.set(p.entry.priority, [...(m.get(p.entry.priority) ?? []), p.key]);
    byCheckpoint.set(cp, m);
  }
  const cpName = new Map(checkpoints.map((c) => [c.id, c.name]));
  for (const [cp, m] of byCheckpoint) {
    for (const [priority, keys] of m) {
      if (keys.length > 1) {
        warnings.push(
          `${cpName.get(cp) ?? 'A checkpoint'}: ${keys.length} entries share priority ${priority} ` +
          `(${keys.join(', ')}). Ties break by creation order — give them distinct priorities if the order matters.`
        );
      }
    }
  }

  // All-or-nothing, enforced here rather than left to the caller.
  //
  // Each validation branch above `continue`s past the offending entry, which on a
  // multi-row file would otherwise return "the nine rows that were fine" alongside the
  // error for the tenth. The import modal already refuses to write while any error
  // stands, so that set was never reachable — but a partially applied runbook is the
  // exact failure this module exists to prevent, and the guarantee belongs in the
  // function rather than in the discipline of every future caller.
  if (errors.length > 0) return { entries: [], errors, warnings };

  return { entries, errors, warnings };
}

/** Read a `RunbookEffect` from a row, pushing errors and returning null when unusable. */
function readEffect(
  r: RawRow,
  key: string,
  errors: string[],
  requireMessage: boolean
): RunbookEffect | null {
  if (r.kind === '') {
    errors.push(`Line ${r.line} (\`${key}\`): \`kind\` is required (${KINDS.join(' / ')}).`);
    return null;
  }
  if (!KINDS.includes(r.kind as CheckpointKind)) {
    errors.push(`Line ${r.line} (\`${key}\`): kind "${r.kind}" is not one of ${KINDS.join(' / ')}.`);
    return null;
  }
  const kind = r.kind as CheckpointKind;
  const effect: RunbookEffect = { kind };
  if (r.message !== '') effect.message = r.message;

  if (r.audience !== '') {
    if (!AUDIENCES.includes(r.audience as NotifyAudience)) {
      errors.push(`Line ${r.line} (\`${key}\`): audience "${r.audience}" is not one of ${AUDIENCES.join(' / ')}.`);
      return null;
    }
    if (kind !== 'notify') {
      // hazard/boon always go to the crossing player, gm-notify to the GM — an audience on
      // those is a misunderstanding worth catching rather than storing inertly.
      errors.push(`Line ${r.line} (\`${key}\`): \`audience\` only applies to kind \`notify\` (this row is \`${kind}\`).`);
      return null;
    }
    effect.audience = r.audience as NotifyAudience;
  }

  // A deliverable effect with no message is a silent no-op — Day 1 shipped one by
  // accident, a `notify` whose text was never filled in. Shared with #107's preset builder
  // so the two authoring paths cannot drift on what counts as silent.
  if (firesSilently(effect, requireMessage)) {
    errors.push(`Line ${r.line} (\`${key}\`): a \`${kind}\` needs a message — without one it fires silently.`);
    return null;
  }
  return effect;
}

/** Build the sparse `queueSlots` array from slot rows. Returns null when a row is unusable. */
function readSlots(rows: RawRow[], key: string, errors: string[]): (RunbookEffect | null)[] | null {
  if (rows.length === 0) return [];
  const byIndex = new Map<number, RunbookEffect>();
  let max = 0;
  let ok = true;

  for (const r of rows) {
    const n = Number(r.slot);
    if (!Number.isInteger(n) || n < 1) {
      errors.push(`Line ${r.line} (\`${key}\`): slot "${r.slot}" must be a whole number of 1 or more (1 = the first arriver).`);
      ok = false;
      continue;
    }
    if (byIndex.has(n - 1)) {
      errors.push(`Line ${r.line} (\`${key}\`): slot ${n} appears twice.`);
      ok = false;
      continue;
    }
    // A slot always fires when its arriver shows up, so its message is never optional.
    const effect = readEffect(r, key, errors, true);
    if (!effect) { ok = false; continue; }
    byIndex.set(n - 1, effect);
    if (n > max) max = n;
  }
  if (!ok) return null;

  const slots: (RunbookEffect | null)[] = [];
  for (let i = 0; i < max; i++) slots.push(byIndex.get(i) ?? null);
  return slots;
}

/** `''` → the field's default; an integer → a time bound; the two literals → themselves. */
function readBound(raw: string, fallback: 'game-start' | 'game-end'): TimedBound | null {
  if (raw === '') return { kind: fallback };
  const lower = raw.toLowerCase();
  if (lower === 'game-start') return { kind: 'game-start' };
  if (lower === 'game-end') return { kind: 'game-end' };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return null;
  return { kind: 'time', atMinute: n };
}

/** Comparable ordering for the window check. */
function boundOrder(b: TimedBound): number {
  if (b.kind === 'game-start') return -1;
  if (b.kind === 'game-end') return Number.POSITIVE_INFINITY;
  return b.atMinute ?? 0;
}

function readBool(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return v === 'true' || v === 'yes' || v === 'y' || v === '1' || v === 'x';
}
