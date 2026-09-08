import type { Checkpoint, CheckpointVisibility, MapBoundary } from '@shared/types';
import { pointInBoundary } from '@shared/common/geo';
import { parseCsvTable, cell, unknownColumns, toCsv, type CsvTable } from './csv';
import { CHECKPOINT_ICON_EMOJIS } from './checkpointKinds';

/**
 * The checkpoints CSV contract (ROADMAP #103) — the other half of the authoring loop.
 *
 * **Export is the load-bearing direction here**, which is the reverse of the runbook. A
 * checkpoint's coordinates come from placing a pin on the map, never from a sheet, so the
 * workbook's location column is either exported from the app or hand-copied — and Day 1's
 * was hand-copied. The intended loop is:
 *
 *   place pins on the web map → **export checkpoints CSV** → fill in the behaviour columns
 *   in Sheets → import runbook CSV → dry-run diff → `startGamePreflight`
 *
 * Import exists so the round trip closes (rename a site, nudge a radius, set every icon in
 * one pass), not so a GM can type coordinates. It is deliberately narrow: it writes the
 * seven authored columns and nothing else.
 *
 * **`name` is the merge key.** The runbook CSV already resolves checkpoints by name, the
 * workbook refers to sites by name, and a GM has no reason to ever see a Firestore doc id.
 * That makes duplicate names fatal in both directions — in the file, and among the
 * checkpoints already placed — for the same reason they are fatal in the runbook importer:
 * Day 1 had `red 4`, `red 8`, `yellow 5` and `blue 3`, and a site silently updated to the
 * wrong coordinates is worse than a rejected file.
 */

export const CHECKPOINT_COLUMNS = [
  'name', 'latitude', 'longitude', 'radius', 'icon', 'visibility', 'order',
] as const;

const VISIBILITIES: readonly CheckpointVisibility[] = ['hidden', 'shown', 'shown-on-trigger'];
const ICON_KEYS = Object.keys(CHECKPOINT_ICON_EMOJIS);

/**
 * Radius bounds for an imported checkpoint.
 *
 * The floor is #100's finding: the per-checkpoint accuracy gate clamps at
 * `MIN_ACCURACY_FLOOR_M` (25 m), so a radius small enough to demand better fixes than the
 * hardware delivers does not become a *tighter* checkpoint — it becomes a **silent** one.
 * The ceiling is a typo guard (a stray `2000` for `200`), not a game-design opinion.
 */
const MIN_RADIUS_M = 5;
const MAX_RADIUS_M = 1000;

/** A checkpoint ready to write, plus where it came from so errors can name a row. */
export interface PreparedCheckpoint {
  /** Existing doc id when this row updates a placed checkpoint; null when it creates one. */
  id: string | null;
  name: string;
  checkpoint: Omit<Checkpoint, 'id'>;
  /** 1-based line number in the source file, for the diff table. */
  line: number;
}

export interface CheckpointImportResult {
  checkpoints: PreparedCheckpoint[];
  /** Fatal — the import must not write while any of these stand. */
  errors: string[];
  /** Worth showing, but not fatal. */
  warnings: string[];
}

// --- Export ---------------------------------------------------------------------------

/**
 * Serialize a game's checkpoints to CSV, in map order.
 *
 * Runtime state is deliberately absent: `reveal`, `revealedAt`, `revealedTo` and the #43
 * practice `test` flag are not columns. They are set by the game as it runs, and a sheet
 * that carried them would invite a GM to edit them — then a re-import would roll back a
 * reveal that has already happened on twelve players' phones.
 */
export function checkpointsToCsv(checkpoints: readonly Checkpoint[]): string {
  const sorted = [...checkpoints].sort(
    (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name)
  );
  const rows = sorted.map((c) => [
    c.name,
    // Six decimals is ~0.11 m at the equator — an order of magnitude finer than the best
    // fix #82 ever measured, and it keeps the column readable in Sheets, which otherwise
    // renders the full float and invites someone to "tidy" it.
    c.latitude.toFixed(6),
    c.longitude.toFixed(6),
    String(c.radius),
    c.icon ?? '',
    c.visibility ?? '',
    c.order != null ? String(c.order) : '',
  ]);
  return toCsv(CHECKPOINT_COLUMNS, rows);
}

// --- Import ---------------------------------------------------------------------------

interface RawRow {
  line: number;
  name: string;
  latitude: string;
  longitude: string;
  radius: string;
  icon: string;
  visibility: string;
  order: string;
}

/**
 * Parse and validate a checkpoints CSV against the game's existing checkpoints and boundary.
 *
 * Validation is **all-or-nothing**, like the runbook importer: any fatal error and nothing
 * is written. A half-applied checkpoint set is the worst outcome available here, because
 * the runbook resolves entries *by checkpoint name* — a rename that lands on nine sites and
 * fails on the tenth leaves that tenth site's traps attached to a name nothing matches.
 */
export function parseCheckpointCsv(
  text: string,
  existing: readonly Checkpoint[],
  boundary: MapBoundary | null | undefined
): CheckpointImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let table: CsvTable;
  try {
    table = parseCsvTable(text);
  } catch (err) {
    return { checkpoints: [], errors: [(err as Error).message], warnings };
  }

  const unknown = unknownColumns(table, CHECKPOINT_COLUMNS);
  if (unknown.length > 0) {
    errors.push(
      `Unknown column(s): ${unknown.join(', ')}. Expected: ${CHECKPOINT_COLUMNS.join(', ')}.`
    );
  }
  for (const required of ['name', 'latitude', 'longitude'] as const) {
    if (!table.header.includes(required)) errors.push(`Missing required column \`${required}\`.`);
  }
  if (errors.length > 0) return { checkpoints: [], errors, warnings };

  // Existing checkpoints by name. Duplicates already in the game are fatal for the same
  // reason they are in the runbook importer: there is no way to tell which one a row means.
  const byName = new Map<string, Checkpoint[]>();
  for (const c of existing) {
    const k = c.name.trim().toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), c]);
  }

  const raw: RawRow[] = table.rows.map((r, i) => ({
    line: i + 2, // +1 for the header, +1 for 1-based
    name: cell(table, r, 'name'),
    latitude: cell(table, r, 'latitude'),
    longitude: cell(table, r, 'longitude'),
    radius: cell(table, r, 'radius'),
    icon: cell(table, r, 'icon'),
    visibility: cell(table, r, 'visibility'),
    order: cell(table, r, 'order'),
  })).filter((r) => !(r.name === '' && r.latitude === '' && r.longitude === ''));

  if (raw.length === 0) {
    return { checkpoints: [], errors: ['That file has no checkpoint rows in it.'], warnings };
  }

  const prepared: PreparedCheckpoint[] = [];
  const seenNames = new Map<string, number>();

  for (const r of raw) {
    if (r.name === '') {
      errors.push(`Line ${r.line}: \`name\` is required — it is how the row is matched to a checkpoint.`);
      continue;
    }
    const key = r.name.trim().toLowerCase();

    const dupeLine = seenNames.get(key);
    if (dupeLine != null) {
      errors.push(`Line ${r.line}: "${r.name}" also appears on line ${dupeLine}. Names must be unique.`);
      continue;
    }
    seenNames.set(key, r.line);

    const matches = byName.get(key) ?? [];
    if (matches.length > 1) {
      errors.push(
        `Line ${r.line}: "${r.name}" matches ${matches.length} checkpoints already in this game. ` +
        `Rename them on the map so the import is unambiguous.`
      );
      continue;
    }
    const target = matches[0] ?? null;

    // --- coordinates
    const latitude = readNumber(r.latitude);
    const longitude = readNumber(r.longitude);
    if (latitude === null || latitude < -90 || latitude > 90) {
      errors.push(`Line ${r.line} ("${r.name}"): latitude "${r.latitude}" is not a number between -90 and 90.`);
      continue;
    }
    if (longitude === null || longitude < -180 || longitude > 180) {
      errors.push(`Line ${r.line} ("${r.name}"): longitude "${r.longitude}" is not a number between -180 and 180.`);
      continue;
    }
    // #64/#68: a checkpoint outside the play area can never fire. Fatal rather than a
    // warning — unlike the GPX importer, where a GM is picking wanted points out of a file
    // of many and can exclude the strays, every row here was authored on purpose.
    if (boundary && !pointInBoundary(latitude, longitude, boundary)) {
      errors.push(
        `Line ${r.line} ("${r.name}"): that position is outside the play boundary, so the ` +
        `geofence could never fire it.`
      );
      continue;
    }

    // --- radius
    let radius = target?.radius ?? 20;
    if (r.radius !== '') {
      const n = readNumber(r.radius);
      if (n === null || !Number.isFinite(n)) {
        errors.push(`Line ${r.line} ("${r.name}"): radius "${r.radius}" is not a number.`);
        continue;
      }
      if (n < MIN_RADIUS_M || n > MAX_RADIUS_M) {
        errors.push(
          `Line ${r.line} ("${r.name}"): radius ${n} m is outside ${MIN_RADIUS_M}–${MAX_RADIUS_M} m. ` +
          `Below ${MIN_RADIUS_M} m the accuracy gate can never be satisfied and the checkpoint goes silent.`
        );
        continue;
      }
      radius = n;
    } else if (target == null) {
      // A new checkpoint with no radius column takes the default the map uses, and says so
      // — silently inventing a 20 m circle for a site the GM never sized is worth a line.
      warnings.push(`"${r.name}" is new and has no radius — using ${radius} m.`);
    }

    // --- icon
    let icon = target?.icon;
    if (r.icon !== '') {
      if (!ICON_KEYS.includes(r.icon)) {
        errors.push(
          `Line ${r.line} ("${r.name}"): icon "${r.icon}" is not one of ${ICON_KEYS.join(', ')}.`
        );
        continue;
      }
      icon = r.icon;
    }

    // --- visibility
    let visibility = target?.visibility;
    if (r.visibility !== '') {
      if (!VISIBILITIES.includes(r.visibility as CheckpointVisibility)) {
        errors.push(
          `Line ${r.line} ("${r.name}"): visibility "${r.visibility}" is not one of ${VISIBILITIES.join(' / ')}.`
        );
        continue;
      }
      visibility = r.visibility as CheckpointVisibility;
      // `shown-on-trigger` is only half a decision: the `reveal` block that says *how* and
      // *to whom* is authored on the map, and this importer deliberately doesn't write it.
      if (visibility === 'shown-on-trigger' && !target?.reveal) {
        warnings.push(
          `"${r.name}" is set to shown-on-trigger but has no reveal rule yet — set one on the ` +
          `map, or it stays hidden.`
        );
      }
    }

    // --- order
    let order = target?.order;
    if (r.order !== '') {
      const n = readNumber(r.order);
      if (n === null || !Number.isInteger(n) || n < 0) {
        errors.push(`Line ${r.line} ("${r.name}"): order "${r.order}" must be a whole number of 0 or more.`);
        continue;
      }
      order = n;
    }

    /**
     * #110: a re-import can silently undo a survey.
     *
     * Once someone has walked to a site and recorded where they actually stood, that
     * coordinate is better evidence than the one in the sheet — which is very likely the
     * map guess the survey *replaced*, since the sheet was exported before the walk. Moving
     * it back is a real thing a GM might want (the drop moved), so this warns rather than
     * refuses, but it must never be silent: #100 exists because a checkpoint being 30 m
     * from where anyone thought is invisible until crossings start behaving oddly.
     */
    if (target?.placedAt) {
      const moved = Math.round(
        Math.hypot(
          (latitude - target.latitude) * 111_320,
          (longitude - target.longitude) * 111_320 * Math.cos((latitude * Math.PI) / 180)
        )
      );
      if (moved > 5) {
        warnings.push(
          `"${r.name}" was surveyed on the ground${target.placedByName ? ` by ${target.placedByName}` : ''}; ` +
          `this moves it ${moved} m back to the sheet's coordinate.`
        );
      }
    }

    const checkpoint: Omit<Checkpoint, 'id'> = { name: r.name.trim(), latitude, longitude, radius };
    if (icon !== undefined) checkpoint.icon = icon;
    if (visibility !== undefined) checkpoint.visibility = visibility;
    if (order !== undefined) checkpoint.order = order;

    prepared.push({ id: target?.id ?? null, name: r.name.trim(), checkpoint, line: r.line });
  }

  // A checkpoint placed on the map but missing from the sheet is *not* deleted — this
  // importer only ever creates and updates. Say so, because the natural reading of "import
  // my checkpoint list" is that the list is authoritative, and it isn't.
  const inFile = new Set(prepared.map((p) => p.name.trim().toLowerCase()));
  const missing = existing.filter((c) => !inFile.has(c.name.trim().toLowerCase()));
  if (missing.length > 0) {
    warnings.push(
      `${missing.length} checkpoint(s) on the map are not in this file and will be left alone ` +
      `(${missing.slice(0, 4).map((c) => c.name).join(', ')}${missing.length > 4 ? '…' : ''}). ` +
      `Delete them on the map if you meant to remove them.`
    );
  }

  // All-or-nothing, enforced here rather than left to the caller — same guarantee as the
  // runbook importer, and for a sharper reason: the runbook joins to these names.
  if (errors.length > 0) return { checkpoints: [], errors, warnings };

  return { checkpoints: prepared, errors, warnings };
}

/**
 * Strict numeric read.
 *
 * `Number('')` is 0 and `Number(' 12 ')` is 12, both of which would let an empty or padded
 * cell become a real coordinate. Callers handle `''` before getting here; this rejects
 * anything else that isn't wholly a number.
 */
function readNumber(raw: string): number | null {
  const v = raw.trim();
  if (v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
