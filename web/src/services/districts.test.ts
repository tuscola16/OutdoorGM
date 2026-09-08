import { describe, it, expect } from 'vitest';
import {
  assignRandomDistricts, parseDistrictPaste, summarizeDistricts, hasDistrict,
  type RosterMember,
} from './districts';

/**
 * Contract tests for #116.
 *
 * The roster is Stonedam Day 1's twelve tributes, which is the case the item exists for:
 * the workbook paired all twelve with `RAND()` and not one member doc carried a district,
 * so #5's same-district trap suppression never ran in a game designed around it.
 */
const NAMES = [
  'Aaron', 'Payne', 'Tappan', 'Kurt', 'Chris', 'Joe',
  'James', 'Big DAWG', 'Emma', 'Gus', 'Will', 'Shannon',
];
const roster: RosterMember[] = NAMES.map((n, i) => ({ userId: `u${i}`, displayName: n }));

/** Identity "shuffle" so the deal is deterministic under test. */
const noShuffle = (a: string[]) => a;

describe('assignRandomDistricts', () => {
  it('deals twelve players into six pairs', () => {
    const { assignments, warning } = assignRandomDistricts(roster, 2, noShuffle);
    expect(warning).toBeNull();
    expect(assignments).toHaveLength(12);
    expect(new Set(assignments.map((a) => a.district)).size).toBe(6);
    expect(assignments[0].district).toBe('1');
    expect(assignments[1].district).toBe('1');
    expect(assignments[2].district).toBe('2');
    expect(assignments[11].district).toBe('6');
  });

  it('gives everyone exactly one district and loses nobody', () => {
    const { assignments } = assignRandomDistricts(roster, 3, noShuffle);
    expect(new Set(assignments.map((a) => a.userId)).size).toBe(roster.length);
    expect(assignments.every((a) => a.district != null)).toBe(true);
  });

  it('puts the remainder in the last district rather than spreading it', () => {
    const thirteen = [...roster, { userId: 'u12', displayName: 'Odd One' }];
    const { assignments, warning } = assignRandomDistricts(thirteen, 2, noShuffle);
    const counts = new Map<string, number>();
    for (const a of assignments) counts.set(a.district!, (counts.get(a.district!) ?? 0) + 1);
    expect(counts.size).toBe(6);
    expect(counts.get('6')).toBe(3);
    expect(warning).toMatch(/district 6 gets 3/);
  });

  it('warns when there are fewer players than a district holds', () => {
    const { assignments, warning } = assignRandomDistricts(roster.slice(0, 2), 4, noShuffle);
    expect(assignments.every((a) => a.district === '1')).toBe(true);
    expect(warning).toMatch(/they all land in district 1/);
  });

  it('actually shuffles — the deal follows the shuffled order, not the roster order', () => {
    const reversed = (a: string[]) => [...a].reverse();
    const { assignments } = assignRandomDistricts(roster, 2, reversed);
    const shannon = assignments.find((a) => a.displayName === 'Shannon');
    expect(shannon?.district).toBe('1'); // last in the roster, first after the reverse
  });

  it('refuses a district size below one', () => {
    const { assignments, warning } = assignRandomDistricts(roster, 0, noShuffle);
    expect(assignments).toEqual([]);
    expect(warning).toMatch(/at least one player/);
  });
});

describe('parseDistrictPaste', () => {
  it('reads a tab-separated column out of the workbook', () => {
    const { assignments, errors } = parseDistrictPaste('Aaron\t1\nPayne\t1\nTappan\t2\n', roster);
    expect(errors).toEqual([]);
    expect(assignments).toEqual([
      { userId: 'u0', displayName: 'Aaron', district: '1' },
      { userId: 'u1', displayName: 'Payne', district: '1' },
      { userId: 'u2', displayName: 'Tappan', district: '2' },
    ]);
  });

  it('accepts commas and colons, and ignores blank lines', () => {
    const { assignments, errors } = parseDistrictPaste('Aaron,1\n\n  \nPayne: 2\n', roster);
    expect(errors).toEqual([]);
    expect(assignments.map((a) => a.district)).toEqual(['1', '2']);
  });

  it('matches names case-insensitively', () => {
    const { assignments, errors } = parseDistrictPaste('big dawg\t4', roster);
    expect(errors).toEqual([]);
    expect(assignments[0]).toMatchObject({ userId: 'u7', displayName: 'Big DAWG' });
  });

  it('takes a non-numeric district as written', () => {
    const { assignments, errors } = parseDistrictPaste('Aaron\tCareer', roster);
    expect(errors).toEqual([]);
    expect(assignments[0].district).toBe('Career');
  });

  it('reports players the paste left out, without touching them', () => {
    const { assignments, errors, warnings } = parseDistrictPaste('Aaron\t1\nPayne\t1', roster);
    expect(errors).toEqual([]);
    expect(assignments).toHaveLength(2);
    expect(warnings.join(' ')).toMatch(/10 player\(s\) are not in this list/);
  });

  const refusals: [string, string, RegExp][] = [
    ['a name nobody has', 'Katniss\t1', /nobody in this game is called "Katniss"/],
    ['a line with no separator', 'Aaron 1', /has no district/],
    ['a missing district', 'Aaron\t', /missing a district/],
    ['a missing name', '\t3', /missing a name/],
    ['a repeated name', 'Aaron\t1\nAaron\t2', /also appears on line 1/],
    ['an empty paste', '   \n  \n', /Nothing to assign/],
  ];

  for (const [label, text, pattern] of refusals) {
    it(`refuses ${label}, and assigns nothing`, () => {
      const { assignments, errors } = parseDistrictPaste(text, roster);
      expect(errors.join(' ')).toMatch(pattern);
      // All-or-nothing: half a district table is read by #5 as fact.
      expect(assignments).toEqual([]);
    });
  }

  it('holds back the whole paste when one line of many is bad', () => {
    const { assignments, errors } = parseDistrictPaste('Aaron\t1\nKatniss\t1\nPayne\t2', roster);
    expect(errors).toHaveLength(1);
    expect(assignments).toEqual([]);
  });

  it('refuses an ambiguous name rather than guessing', () => {
    const twins: RosterMember[] = [
      { userId: 'a', displayName: 'Joe' },
      { userId: 'b', displayName: 'joe' },
    ];
    const { assignments, errors } = parseDistrictPaste('Joe\t1', twins);
    expect(errors.join(' ')).toMatch(/2 players are called "Joe"/);
    expect(assignments).toEqual([]);
  });
});

describe('summarizeDistricts', () => {
  it('reports an even deal', () => {
    const { assignments } = assignRandomDistricts(roster, 2, noShuffle);
    expect(summarizeDistricts(assignments)).toBe('6 districts, 2 each.');
  });

  it('reports a ragged one as a range', () => {
    const thirteen = [...roster, { userId: 'u12', displayName: 'Odd One' }];
    const { assignments } = assignRandomDistricts(thirteen, 2, noShuffle);
    expect(summarizeDistricts(assignments)).toBe('6 districts, 2–3 each.');
  });

  it('ignores cleared assignments', () => {
    expect(summarizeDistricts([{ userId: 'a', displayName: 'A', district: null }]))
      .toBe('No districts.');
  });
});

describe('hasDistrict', () => {
  it('treats blank and whitespace as unassigned', () => {
    expect(hasDistrict({ userId: 'a', displayName: 'A' })).toBe(false);
    expect(hasDistrict({ userId: 'a', displayName: 'A', district: '' })).toBe(false);
    expect(hasDistrict({ userId: 'a', displayName: 'A', district: '  ' })).toBe(false);
    expect(hasDistrict({ userId: 'a', displayName: 'A', district: 0 })).toBe(true);
    expect(hasDistrict({ userId: 'a', displayName: 'A', district: '3' })).toBe(true);
  });
});
