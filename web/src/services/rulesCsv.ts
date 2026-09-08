import type { GameRule } from '@shared/types';
import { parseCsvTable, cell, unknownColumns, toCsv, type CsvTable } from './csv';

/**
 * The rulebook CSV (ROADMAP #111), in the #103 style.
 *
 * The columns are the workbook's Rules tab verbatim, because that tab is where all 38 of
 * Day 1's rules actually lived — seven sections, briefed at an evening meeting, repeated in
 * a morning-of tab, closed with *"PLEASE RE-READ THE ENTIRE RULE SET before we play
 * tomorrow"* — while `game.rules` in Firestore stayed the empty string.
 *
 * Numbers are **preserved, never regenerated**. Players cite them aloud during a game, so
 * renumbering on import would break every conversation that refers to "rule 23".
 */

export const RULE_COLUMNS = ['number', 'section', 'text'] as const;

export interface PreparedRule {
  docId: string;
  rule: Omit<GameRule, 'id'>;
  line: number;
}

export interface RuleImportResult {
  rules: PreparedRule[];
  /** Fatal — nothing is written while any of these stand. */
  errors: string[];
  warnings: string[];
}

/**
 * Deterministic doc id from the rule's own number, so a re-import of an edited sheet
 * updates rather than duplicating — and so a rule keeps its identity when its text changes,
 * which is the whole point of "update the rules with lessons learned".
 */
export function ruleDocId(number: string): string {
  const slug = number.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `r_${slug || 'x'}`;
}

export function rulesToCsv(rules: readonly GameRule[]): string {
  const sorted = [...rules].sort((a, b) => a.order - b.order);
  return toCsv(RULE_COLUMNS, sorted.map((r) => [r.number, r.section, r.text]));
}

/**
 * Parse a rulebook CSV.
 *
 * All-or-nothing, like the other importers. A half-imported rulebook is worse than none:
 * players would read a set with gaps in the numbering and have no way to tell whether rule
 * 23 is missing or simply doesn't exist.
 */
export function parseRulesCsv(text: string): RuleImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let table: CsvTable;
  try {
    table = parseCsvTable(text);
  } catch (err) {
    return { rules: [], errors: [(err as Error).message], warnings };
  }

  const unknown = unknownColumns(table, RULE_COLUMNS);
  if (unknown.length > 0) {
    errors.push(`Unknown column(s): ${unknown.join(', ')}. Expected: ${RULE_COLUMNS.join(', ')}.`);
  }
  for (const required of ['number', 'text'] as const) {
    if (!table.header.includes(required)) errors.push(`Missing required column \`${required}\`.`);
  }
  if (errors.length > 0) return { rules: [], errors, warnings };

  const rules: PreparedRule[] = [];
  const seen = new Map<string, number>();

  table.rows.forEach((r, i) => {
    const line = i + 2;
    const number = cell(table, r, 'number');
    const section = cell(table, r, 'section');
    const ruleText = cell(table, r, 'text');

    if (number === '' && section === '' && ruleText === '') return;

    if (number === '') {
      errors.push(`Line ${line}: \`number\` is required — it is how players cite the rule.`);
      return;
    }
    if (ruleText === '') {
      errors.push(`Line ${line} (rule ${number}): \`text\` is empty.`);
      return;
    }

    const docId = ruleDocId(number);
    const dupe = seen.get(docId);
    if (dupe != null) {
      errors.push(`Line ${line}: rule ${number} also appears on line ${dupe}.`);
      return;
    }
    seen.set(docId, line);

    // `order` is the file's own order, not the number: "6.0" and "10.0" don't sort as
    // strings and needn't sort as numbers either — a GM may deliberately group by section.
    // The sheet is already in reading order, so trust it.
    rules.push({
      docId,
      rule: { number: number.trim(), section: section.trim(), text: ruleText, order: rules.length },
      line,
    });
  });

  if (rules.length === 0 && errors.length === 0) {
    errors.push('That file has no rules in it.');
  }
  // A section left blank groups under "Other" rather than failing — Day 1 had seven
  // sections, and the next game's format will not have the same seven.
  const unsectioned = rules.filter((r) => r.rule.section === '').length;
  if (unsectioned > 0 && errors.length === 0) {
    warnings.push(`${unsectioned} rule(s) have no section and will be grouped under "Other".`);
  }

  if (errors.length > 0) return { rules: [], errors, warnings };
  return { rules, errors, warnings };
}

/** Group rules for display, preserving first-seen section order. */
export function groupRules(
  rules: readonly GameRule[]
): { section: string; rules: GameRule[] }[] {
  const groups = new Map<string, GameRule[]>();
  for (const r of [...rules].sort((a, b) => a.order - b.order)) {
    const key = r.section.trim() || 'Other';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].map(([section, rs]) => ({ section, rules: rs }));
}
