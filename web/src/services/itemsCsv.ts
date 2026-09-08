import type { GameItem, ItemKind, Checkpoint } from '@shared/types';
import { parseCsvTable, cell, unknownColumns, toCsv, type CsvTable } from './csv';

/**
 * The numbered-card registry CSV (ROADMAP #105), in the #103 style.
 *
 * Import is the primary direction here, because **the workbook already holds this exact
 * table** — four tabs carrying `ration number` / `voucher number` / `medkit number` /
 * `trapkit number` across starting gear, midgame gear, prepositioned drops and stores. The
 * Day 1 record proves the mapping is faithful rather than aspirational: cards 33, 35, 24,
 * 23, 27, 31, 32, 26 and 25 appear in `rations` precisely as the starting-gear tab assigns
 * them. So this is a transcription the GM has already done once, by hand, in a spreadsheet.
 *
 * Export exists so the generated trap-kit codes and the consumed stamps can come back out —
 * printing the cards needs the former, and reading a game afterwards needs the latter.
 */

export const ITEM_COLUMNS = [
  'kind', 'number', 'assigned_to', 'placed_at', 'note',
] as const;

/** Columns the exporter adds and the importer ignores — state, not authoring. */
const EXPORT_ONLY = ['consumed_by', 'consumed_at'] as const;

export const ITEM_KINDS: readonly ItemKind[] = ['ration', 'voucher', 'medkit', 'trapkit'];

export const KIND_LABELS: Record<ItemKind, string> = {
  ration: 'Ration', voucher: 'Voucher', medkit: 'Medkit', trapkit: 'Trap kit',
};

/** Deterministic doc id, so re-importing an edited sheet updates rather than duplicating. */
export function itemDocId(kind: ItemKind, number: string): string {
  return `${kind}_${number.trim()}`;
}

export interface PreparedItem {
  docId: string;
  item: Omit<GameItem, 'id' | 'createdAt'>;
  line: number;
}

export interface ItemImportResult {
  items: PreparedItem[];
  /** Fatal — nothing is written while any of these stand. */
  errors: string[];
  warnings: string[];
}

/** Who a card is assigned to, for name resolution. */
export interface ItemRosterMember {
  userId: string;
  displayName: string;
}

// --- Export ---------------------------------------------------------------------------

export function itemsToCsv(
  items: readonly GameItem[],
  checkpoints: readonly Checkpoint[]
): string {
  const cpName = new Map(checkpoints.map((c) => [c.id, c.name]));
  const sorted = [...items].sort(
    (a, b) => ITEM_KINDS.indexOf(a.kind) - ITEM_KINDS.indexOf(b.kind) ||
      a.number.localeCompare(b.number, undefined, { numeric: true })
  );
  const rows = sorted.map((it) => [
    it.kind,
    it.number,
    it.assignedToName ?? '',
    it.placedAt?.checkpointId ? cpName.get(it.placedAt.checkpointId) ?? '' : '',
    it.placedAt?.note ?? '',
    it.consumedByName ?? '',
    it.consumedAt ? 'yes' : '',
  ]);
  return toCsv([...ITEM_COLUMNS, ...EXPORT_ONLY], rows);
}

// --- Import ---------------------------------------------------------------------------

/**
 * Parse and validate a registry CSV.
 *
 * All-or-nothing, like the other two importers. The reason is sharper here than anywhere:
 * a half-imported registry means some real card numbers are unknown to the app, and #106's
 * review would then flag a legitimate card as never printed — turning a tool that is
 * supposed to catch forgeries into one that accuses honest players.
 *
 * `assigned_to` and `placed_at` are resolved **strictly**, against the roster and the
 * checkpoints. A name that matches nothing is fatal rather than stored as free text,
 * because a card silently assigned to nobody looks identical to one assigned correctly.
 */
export function parseItemsCsv(
  text: string,
  roster: readonly ItemRosterMember[],
  checkpoints: readonly Checkpoint[],
  existing: readonly GameItem[]
): ItemImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let table: CsvTable;
  try {
    table = parseCsvTable(text);
  } catch (err) {
    return { items: [], errors: [(err as Error).message], warnings };
  }

  const unknown = unknownColumns(table, [...ITEM_COLUMNS, ...EXPORT_ONLY]);
  if (unknown.length > 0) {
    errors.push(`Unknown column(s): ${unknown.join(', ')}. Expected: ${ITEM_COLUMNS.join(', ')}.`);
  }
  for (const required of ['kind', 'number'] as const) {
    if (!table.header.includes(required)) errors.push(`Missing required column \`${required}\`.`);
  }
  if (errors.length > 0) return { items: [], errors, warnings };

  const byPlayer = new Map<string, ItemRosterMember[]>();
  for (const m of roster) {
    const k = m.displayName.trim().toLowerCase();
    byPlayer.set(k, [...(byPlayer.get(k) ?? []), m]);
  }
  const byCheckpoint = new Map<string, Checkpoint[]>();
  for (const c of checkpoints) {
    const k = c.name.trim().toLowerCase();
    byCheckpoint.set(k, [...(byCheckpoint.get(k) ?? []), c]);
  }
  const consumed = new Map(existing.map((it) => [it.id, it.consumedAt != null]));

  const items: PreparedItem[] = [];
  const seen = new Map<string, number>();

  table.rows.forEach((r, i) => {
    const line = i + 2;
    const kindRaw = cell(table, r, 'kind').toLowerCase();
    const number = cell(table, r, 'number');
    const assignedTo = cell(table, r, 'assigned_to');
    const placedAt = cell(table, r, 'placed_at');
    const note = cell(table, r, 'note');

    if (kindRaw === '' && number === '' && assignedTo === '' && placedAt === '') return;

    if (!ITEM_KINDS.includes(kindRaw as ItemKind)) {
      errors.push(`Line ${line}: kind "${kindRaw}" is not one of ${ITEM_KINDS.join(' / ')}.`);
      return;
    }
    const kind = kindRaw as ItemKind;

    if (number === '') {
      errors.push(`Line ${line}: \`number\` is required — it is what is printed on the card.`);
      return;
    }

    const docId = itemDocId(kind, number);
    const dupe = seen.get(docId);
    if (dupe != null) {
      errors.push(`Line ${line}: ${KIND_LABELS[kind]} ${number} also appears on line ${dupe}.`);
      return;
    }
    seen.set(docId, line);

    const item: Omit<GameItem, 'id' | 'createdAt'> = { kind, number: number.trim() };

    if (assignedTo !== '') {
      const matches = byPlayer.get(assignedTo.toLowerCase()) ?? [];
      if (matches.length === 0) {
        errors.push(`Line ${line}: nobody in this game is called "${assignedTo}".`);
        return;
      }
      if (matches.length > 1) {
        errors.push(`Line ${line}: ${matches.length} players are called "${assignedTo}".`);
        return;
      }
      item.assignedTo = matches[0].userId;
      item.assignedToName = matches[0].displayName;
    }

    if (placedAt !== '' || note !== '') {
      const place: { checkpointId?: string | null; note?: string | null } = {};
      if (placedAt !== '') {
        const matches = byCheckpoint.get(placedAt.toLowerCase()) ?? [];
        if (matches.length === 0) {
          errors.push(`Line ${line}: no checkpoint named "${placedAt}".`);
          return;
        }
        if (matches.length > 1) {
          errors.push(`Line ${line}: "${placedAt}" matches ${matches.length} checkpoints.`);
          return;
        }
        place.checkpointId = matches[0].id;
      }
      if (note !== '') place.note = note;
      item.placedAt = place;
    }

    // Re-importing over a spent card is legal — the sheet is the plan, and the plan doesn't
    // know what happened during play — but the consumed stamp is never rolled back by an
    // import, and the GM should know which rows those are.
    if (consumed.get(docId)) {
      warnings.push(`${KIND_LABELS[kind]} ${number} has already been redeemed; it stays spent.`);
    }

    items.push({ docId, item, line });
  });

  if (items.length === 0 && errors.length === 0) {
    errors.push('That file has no item rows in it.');
  }
  if (errors.length > 0) return { items: [], errors, warnings };
  return { items, errors, warnings };
}

/**
 * What the registry has to say about a card number a player submitted (ROADMAP #105).
 *
 * This is the immediate payoff beyond `enforceUniqueRationCards`, which could only catch a
 * *repeat*: nothing checked that a number was ever printed, or that it belonged to the
 * player holding it. On Day 1 twenty submissions were approved by eye against a
 * spreadsheet.
 *
 * **Every result is a flag for the GM, never a rejection.** `assignedElsewhere` in
 * particular is not evidence of anything — cards change hands when players die and bags are
 * looted, which is why #105 models the *initial* distribution and not possession. The GM
 * still decides; they just no longer have to hold the spreadsheet in their head.
 *
 * Returns nothing at all when the registry holds no cards of that kind, so a GM who never
 * imported one is never shown a wall of "unregistered".
 */
export interface CardCheck {
  /** No card with this number was ever registered — a forgery, or a typo. */
  unregistered: boolean;
  /** Registered, but the sheet gave it to someone else. Looting makes this legitimate. */
  assignedElsewhere: string | null;
  /** Already redeemed. */
  spent: boolean;
}

export function checkCard(
  kind: ItemKind,
  cardNumber: string | undefined | null,
  playerId: string,
  items: readonly GameItem[]
): CardCheck | null {
  const number = cardNumber?.trim();
  if (!number) return null;
  // No registry for this kind → nothing to check against, and no accusations.
  if (!items.some((it) => it.kind === kind)) return null;

  const item = items.find((it) => it.id === itemDocId(kind, number));
  if (!item) return { unregistered: true, assignedElsewhere: null, spent: false };

  return {
    unregistered: false,
    assignedElsewhere:
      item.assignedTo && item.assignedTo !== playerId ? item.assignedToName ?? 'someone else' : null,
    spent: item.consumedAt != null,
  };
}

/**
 * The supply forecast the Drop Plan tab computed by hand (rows 33–46: *"maximum
 * theoretically needed 72 / estimated need 44 / total available 53"*).
 *
 * Once every card is a row, this is a count rather than arithmetic on a whiteboard.
 * `needPerWindow` is players still alive — the number of rations one eat-window consumes —
 * so `windowsRemaining` is the honest answer to "do we have enough food to finish?".
 */
export function rationForecast(
  items: readonly GameItem[],
  playersAlive: number
): { total: number; spent: number; available: number; windowsRemaining: number | null } {
  const rations = items.filter((it) => it.kind === 'ration');
  const spent = rations.filter((it) => it.consumedAt != null).length;
  const available = rations.length - spent;
  return {
    total: rations.length,
    spent,
    available,
    // Undefined rather than Infinity when nobody is alive — there is no window to survive.
    windowsRemaining: playersAlive > 0 ? Math.floor(available / playersAlive) : null,
  };
}
