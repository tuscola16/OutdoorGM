import { describe, it, expect } from 'vitest';
import { parseRulesCsv, rulesToCsv, groupRules, ruleDocId, RULE_COLUMNS } from './rulesCsv';
import type { GameRule } from '@shared/types';

/**
 * Contract tests for #111.
 *
 * The fixtures are Day 1's own sections and a few of its actual rules — including rule 27,
 * which is #114's whole justification, and rule 29, which exists only because the app
 * couldn't do #77/#82.
 */

const HDR = RULE_COLUMNS.join(',');

const DAY1 =
  `${HDR}\n` +
  '1.0,GENERAL,Play fair.\n' +
  '6.0,FOOD,Eat one ration per interval and photograph the card.\n' +
  '21.0,COMBAT,"Tap ""I\'ve been killed"" in the app, then message the GMs."\n' +
  '26.0,COMMUNICATION,You will get a player-count update every 30 minutes.\n' +
  '27.0,COMMUNICATION,"DO NOT KEEP YOUR PHONE ON SILENT. You may miss out on important updates. Importantly, though, loud phone notifications may also give away your position to nearby tributes."\n' +
  '29.0,ARENA,Keep all other apps closed.\n';

describe('parseRulesCsv', () => {
  it('reads the workbook Rules tab, quotes and commas and all', () => {
    const { rules, errors } = parseRulesCsv(DAY1);
    expect(errors).toEqual([]);
    expect(rules).toHaveLength(6);
    expect(rules[4].rule.text).toContain('DO NOT KEEP YOUR PHONE ON SILENT');
    expect(rules[4].rule.text).toContain('give away your position');
    expect(rules[2].rule.text).toContain('"I\'ve been killed"');
  });

  it('preserves the sheet\'s own numbering rather than regenerating it', () => {
    const { rules } = parseRulesCsv(DAY1);
    expect(rules.map((r) => r.rule.number)).toEqual(['1.0', '6.0', '21.0', '26.0', '27.0', '29.0']);
  });

  it('orders by the file, not by the number', () => {
    // "10.0" before "9.0" is a legitimate GM choice (grouping by section beats numeric
    // order), and string-sorting the numbers would silently reorder the set.
    const csv = `${HDR}\n10.0,A,Ten.\n9.0,A,Nine.\n`;
    const { rules } = parseRulesCsv(csv);
    expect(rules.map((r) => r.rule.number)).toEqual(['10.0', '9.0']);
    expect(rules.map((r) => r.rule.order)).toEqual([0, 1]);
  });

  it('gives each rule a stable id derived from its number', () => {
    const { rules } = parseRulesCsv(DAY1);
    expect(rules[0].docId).toBe(ruleDocId('1.0'));
    // Editing a rule's text must not change its identity — that is what makes "update the
    // rules with lessons learned" a diff.
    const edited = parseRulesCsv(`${HDR}\n1.0,GENERAL,Play fair. Really.\n`);
    expect(edited.rules[0].docId).toBe(rules[0].docId);
  });

  it('allows a blank section, and says where those rules land', () => {
    const { rules, errors, warnings } = parseRulesCsv(`${HDR}\n1.0,,Orphan rule.\n`);
    expect(errors).toEqual([]);
    expect(rules[0].rule.section).toBe('');
    expect(warnings.join(' ')).toMatch(/grouped under "Other"/);
  });

  const refusals: [string, string, RegExp][] = [
    ['a rule with no number', `${HDR}\n,GENERAL,Something.\n`, /`number` is required/],
    ['a rule with no text', `${HDR}\n1.0,GENERAL,\n`, /`text` is empty/],
    ['a repeated number', `${HDR}\n1.0,A,One.\n1.0,B,Also one.\n`, /also appears on line 2/],
    ['an unknown column', 'number,text,severity\n1.0,x,high\n', /Unknown column/],
    ['a missing required column', 'section\nGENERAL\n', /Missing required column/],
    ['an empty file', `${HDR}\n`, /no rules in it/],
  ];

  for (const [label, csv, pattern] of refusals) {
    it(`refuses ${label}, and writes nothing`, () => {
      const { rules, errors } = parseRulesCsv(csv);
      expect(errors.join(' ')).toMatch(pattern);
      // All-or-nothing: a rulebook with gaps in the numbering is unreadable as a set —
      // players can't tell a missing rule from one that doesn't exist.
      expect(rules).toEqual([]);
    });
  }
});

describe('rulesToCsv', () => {
  it('round-trips Day 1 unchanged', () => {
    const { rules } = parseRulesCsv(DAY1);
    const asStored: GameRule[] = rules.map((p) => ({ id: p.docId, ...p.rule }));
    const { rules: back, errors } = parseRulesCsv(rulesToCsv(asStored));
    expect(errors).toEqual([]);
    expect(back.map((p) => p.rule)).toEqual(rules.map((p) => p.rule));
  });
});

describe('groupRules', () => {
  it('groups by section in first-seen order, not alphabetically', () => {
    const { rules } = parseRulesCsv(DAY1);
    const grouped = groupRules(rules.map((p) => ({ id: p.docId, ...p.rule })));
    expect(grouped.map((g) => g.section)).toEqual([
      'GENERAL', 'FOOD', 'COMBAT', 'COMMUNICATION', 'ARENA',
    ]);
    expect(grouped.find((g) => g.section === 'COMMUNICATION')!.rules).toHaveLength(2);
  });

  it('files a sectionless rule under Other', () => {
    const grouped = groupRules([
      { id: 'a', number: '1.0', section: '  ', text: 'x', order: 0 },
    ]);
    expect(grouped[0].section).toBe('Other');
  });
});
