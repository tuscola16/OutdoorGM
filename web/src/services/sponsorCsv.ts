import type { Checkpoint, RunbookEntry } from '@shared/types';
import { parseCsvTable, cell, unknownColumns, toCsv, type CsvTable } from './csv';
import { firesSilently } from '@shared/common/runbook';

/**
 * Sponsor gear distribution, in bulk (ROADMAP #108).
 *
 * The workbook's starting- and midgame-gear tabs are 12 players × specific gear, and rule
 * 34 requires drops *"clearly marked with the name of the person intended to receive it."*
 * The app has been able to *do* the delivery since #80 — `revealOnFire: 'targeted'` plus a
 * targeted push is exactly the shape — but authoring it meant roughly 24 entries typed by
 * hand the night before, on top of the 33 that already were.
 *
 * So Day 1 shipped four entries reading *"An anonymous sponsor has gifted you a weapon.
 * **Message the GM to arrange delivery.**"* and a human handoff. Tellingly, the workbook's
 * own "Sponsor Distributor" and "Where" columns are **blank**: that step did not happen on
 * the day.
 *
 * This is #103's parser plus #107's templating: paste the gear table, get the entries and
 * the pushes. It is barely its own feature, which is the point.
 */

export const SPONSOR_COLUMNS = ['player', 'gear', 'checkpoint', 'message'] as const;

export interface PreparedSponsorEntry {
  playerName: string;
  gear: string;
  checkpointName: string;
  entry: Omit<RunbookEntry, 'id' | 'createdAt'>;
  line: number;
}

export interface SponsorImportResult {
  entries: PreparedSponsorEntry[];
  /** Fatal — nothing is written while any of these stand. */
  errors: string[];
  warnings: string[];
}

export interface SponsorPlayer {
  userId: string;
  displayName: string;
}

/**
 * The default text, when a row doesn't supply its own.
 *
 * `{gear}` is the whole reason a per-player table beats one generic entry: Day 1's players
 * were told "a weapon" and had to message a GM to find out which. Naming the item is what
 * makes the drop self-service, and rule 34's "clearly marked with the name" is why the
 * recipient is targeted rather than the message being broadcast.
 */
const DEFAULT_MESSAGE = 'A sponsor has left something for you here: {gear}.';

export function interpolateGear(template: string, gear: string, site: string): string {
  return template.replace(/\{gear\}/g, gear).replace(/\{site\}/g, site);
}

/**
 * Parse a sponsor gear table into targeted runbook entries.
 *
 * All-or-nothing, like the other importers, and **names are resolved strictly** against the
 * roster in both directions: a gear row for somebody who isn't in the game would silently
 * become an entry that fires for nobody, which is the #96 failure in a new costume.
 *
 * Unlike #103's runbook import, this one *can* set `playerIds` — a per-player gear table
 * exists only once there are players, so the uids are real by definition.
 */
export function parseSponsorCsv(
  text: string,
  players: readonly SponsorPlayer[],
  checkpoints: readonly Checkpoint[]
): SponsorImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let table: CsvTable;
  try {
    table = parseCsvTable(text);
  } catch (err) {
    return { entries: [], errors: [(err as Error).message], warnings };
  }

  const unknown = unknownColumns(table, SPONSOR_COLUMNS);
  if (unknown.length > 0) {
    errors.push(`Unknown column(s): ${unknown.join(', ')}. Expected: ${SPONSOR_COLUMNS.join(', ')}.`);
  }
  for (const required of ['player', 'gear', 'checkpoint'] as const) {
    if (!table.header.includes(required)) errors.push(`Missing required column \`${required}\`.`);
  }
  if (errors.length > 0) return { entries: [], errors, warnings };

  const byPlayer = new Map<string, SponsorPlayer[]>();
  for (const p of players) {
    const k = p.displayName.trim().toLowerCase();
    byPlayer.set(k, [...(byPlayer.get(k) ?? []), p]);
  }
  const byCheckpoint = new Map<string, Checkpoint[]>();
  for (const c of checkpoints) {
    const k = c.name.trim().toLowerCase();
    byCheckpoint.set(k, [...(byCheckpoint.get(k) ?? []), c]);
  }

  const entries: PreparedSponsorEntry[] = [];
  const seen = new Map<string, number>();

  table.rows.forEach((r, i) => {
    const line = i + 2;
    const playerName = cell(table, r, 'player');
    const gear = cell(table, r, 'gear');
    const checkpointName = cell(table, r, 'checkpoint');
    const message = cell(table, r, 'message');

    if (playerName === '' && gear === '' && checkpointName === '') return;

    if (playerName === '') {
      errors.push(`Line ${line}: \`player\` is required — rule 34 wants the drop marked with a name.`);
      return;
    }
    if (gear === '') {
      errors.push(`Line ${line} (${playerName}): \`gear\` is required.`);
      return;
    }

    const pMatches = byPlayer.get(playerName.toLowerCase()) ?? [];
    if (pMatches.length === 0) {
      errors.push(`Line ${line}: nobody in this game is called "${playerName}".`);
      return;
    }
    if (pMatches.length > 1) {
      errors.push(`Line ${line}: ${pMatches.length} players are called "${playerName}".`);
      return;
    }
    const player = pMatches[0];

    if (checkpointName === '') {
      errors.push(`Line ${line} (${playerName}): \`checkpoint\` is required — a drop needs somewhere to be.`);
      return;
    }
    const cMatches = byCheckpoint.get(checkpointName.toLowerCase()) ?? [];
    if (cMatches.length === 0) {
      errors.push(`Line ${line}: no checkpoint named "${checkpointName}".`);
      return;
    }
    if (cMatches.length > 1) {
      errors.push(`Line ${line}: "${checkpointName}" matches ${cMatches.length} checkpoints.`);
      return;
    }
    const checkpoint = cMatches[0];

    // One drop per player per site. Two rows for the same pair would be two entries the
    // geofence resolves between by priority, which is not what "she gets a knife and a
    // rope at the dam" means — that is one row with both items.
    const key = `${player.userId}|${checkpoint.id}`;
    const dupe = seen.get(key);
    if (dupe != null) {
      errors.push(
        `Line ${line}: ${playerName} already has a drop at "${checkpointName}" on line ${dupe}. ` +
        `Put both items in one row.`
      );
      return;
    }
    seen.set(key, line);

    const body = interpolateGear(message || DEFAULT_MESSAGE, gear, checkpoint.name);
    const effect = { kind: 'boon' as const, message: body };
    if (firesSilently(effect)) {
      errors.push(`Line ${line} (${playerName}): the message came out empty.`);
      return;
    }

    entries.push({
      playerName: player.displayName,
      gear,
      checkpointName: checkpoint.name,
      line,
      entry: {
        checkpointId: checkpoint.id,
        name: `Sponsor: ${player.displayName} @ ${checkpoint.name}`,
        priority: 4,
        trigger: 'always-on',
        effect,
        // #80/#96: the recipient is real, so the entry is targeted *and* assigned — anyone
        // else who crosses falls through to the next entry and never learns it was here.
        targeted: true,
        playerIds: [player.userId],
        // The site stays on their map afterwards, which is what turns "message the GM to
        // arrange delivery" into "go and get it".
        revealOnFire: 'targeted',
      },
    });
  });

  if (entries.length === 0 && errors.length === 0) {
    errors.push('That file has no gear rows in it.');
  }

  // A player with no gear is a legitimate design (not everyone gets a sponsor), but it is
  // also exactly what a half-pasted table looks like, so it is worth a line.
  const covered = new Set(entries.map((e) => e.playerName.toLowerCase()));
  const missed = players.filter((p) => !covered.has(p.displayName.toLowerCase()));
  if (errors.length === 0 && missed.length > 0) {
    warnings.push(
      `${missed.length} player(s) get nothing: ` +
      `${missed.slice(0, 5).map((p) => p.displayName).join(', ')}${missed.length > 5 ? '…' : ''}.`
    );
  }

  if (errors.length > 0) return { entries: [], errors, warnings };
  return { entries, errors, warnings };
}

/** A blank sheet with one row per player, so the GM fills in gear rather than names. */
export function sponsorTemplateCsv(players: readonly SponsorPlayer[]): string {
  return toCsv(
    SPONSOR_COLUMNS,
    players.map((p) => [p.displayName, '', '', ''])
  );
}
