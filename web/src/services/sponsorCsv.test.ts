import { describe, it, expect } from 'vitest';
import { parseSponsorCsv, sponsorTemplateCsv, SPONSOR_COLUMNS } from './sponsorCsv';
import type { Checkpoint } from '@shared/types';

/**
 * Contract tests for #108.
 *
 * The failure this replaces is specific: Day 1 shipped four entries reading "An anonymous
 * sponsor has gifted you a weapon. Message the GM to arrange delivery." and did the handoff
 * by hand — and the workbook's own "Sponsor Distributor" and "Where" columns are blank,
 * meaning that step never happened. So the tests care most about the two columns that were
 * missing: *which* gear, and *where*.
 */

const players = [
  { userId: 'u_aaron', displayName: 'Aaron' },
  { userId: 'u_payne', displayName: 'Payne' },
  { userId: 'u_kurt', displayName: 'Kurt' },
];

const checkpoints: Checkpoint[] = [
  { id: 'cp_cairn', name: 'The Cairn', latitude: 43.628, longitude: -71.438, radius: 20 },
  { id: 'cp_dam', name: 'The Old Dam', latitude: 43.635, longitude: -71.438, radius: 20 },
];

const HDR = SPONSOR_COLUMNS.join(',');

describe('parseSponsorCsv', () => {
  it('turns a gear table into targeted drops', () => {
    const csv = `${HDR}\nAaron,machete,The Cairn,\nPayne,rope + flint,The Old Dam,\n`;
    const { entries, errors } = parseSponsorCsv(csv, players, checkpoints);
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(2);
    expect(entries[0].entry).toMatchObject({
      checkpointId: 'cp_cairn',
      trigger: 'always-on',
      targeted: true,
      playerIds: ['u_aaron'],
      revealOnFire: 'targeted',
    });
    expect(entries[0].entry.effect.kind).toBe('boon');
  });

  it('names the gear, which is what Day 1 could not', () => {
    const csv = `${HDR}\nAaron,a machete,The Cairn,\n`;
    const { entries } = parseSponsorCsv(csv, players, checkpoints);
    // "An anonymous sponsor has gifted you a weapon. Message the GM" is the thing being
    // replaced — the drop has to say what it is and where.
    expect(entries[0].entry.effect.message).toContain('a machete');
    expect(entries[0].entry.effect.message).not.toMatch(/message the gm/i);
  });

  it('interpolates a GM-written message', () => {
    const csv = `${HDR}\nAaron,a machete,The Cairn,"Your patron left {gear} at {site}."\n`;
    const { entries, errors } = parseSponsorCsv(csv, players, checkpoints);
    expect(errors).toEqual([]);
    expect(entries[0].entry.effect.message).toBe('Your patron left a machete at The Cairn.');
  });

  it('assigns real uids — unlike #96, the players exist by now', () => {
    const csv = `${HDR}\nkurt,knife,The Cairn,\n`;
    const { entries } = parseSponsorCsv(csv, players, checkpoints);
    expect(entries[0].entry.playerIds).toEqual(['u_kurt']);
    expect(entries[0].playerName).toBe('Kurt'); // matched case-insensitively, stored properly
  });

  it('lets one player have drops at two different sites', () => {
    const csv = `${HDR}\nAaron,machete,The Cairn,\nAaron,rope,The Old Dam,\n`;
    const { entries, errors } = parseSponsorCsv(csv, players, checkpoints);
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(2);
  });

  it('reports players who get nothing, without blocking', () => {
    const csv = `${HDR}\nAaron,machete,The Cairn,\n`;
    const { entries, errors, warnings } = parseSponsorCsv(csv, players, checkpoints);
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(warnings.join(' ')).toMatch(/2 player\(s\) get nothing: Payne, Kurt/);
  });

  const refusals: [string, string, RegExp][] = [
    ['a player nobody knows', `${HDR}\nKatniss,bow,The Cairn,\n`, /nobody in this game is called "Katniss"/],
    ['a missing checkpoint', `${HDR}\nAaron,machete,Nowhere,\n`, /no checkpoint named "Nowhere"/],
    ['a row with no gear', `${HDR}\nAaron,,The Cairn,\n`, /`gear` is required/],
    ['a row with no site', `${HDR}\nAaron,machete,,\n`, /`checkpoint` is required/],
    ['a row with no player', `${HDR}\n,machete,The Cairn,\n`, /`player` is required/],
    ['two drops for one player at one site', `${HDR}\nAaron,machete,The Cairn,\nAaron,rope,The Cairn,\n`, /already has a drop at "The Cairn"/],
    ['an unknown column', 'player,gear,checkpoint,qty\nA,b,c,1\n', /Unknown column/],
    ['an empty table', `${HDR}\n`, /no gear rows/],
  ];

  for (const [label, csv, pattern] of refusals) {
    it(`refuses ${label}, and writes nothing`, () => {
      const { entries, errors } = parseSponsorCsv(csv, players, checkpoints);
      expect(errors.join(' ')).toMatch(pattern);
      // All-or-nothing: a half-written gear table means some players find a drop and others
      // are told to message the GM, which is the state this replaces.
      expect(entries).toEqual([]);
    });
  }
});

describe('sponsorTemplateCsv', () => {
  it('pre-fills the roster so the GM types gear, not names', () => {
    const csv = sponsorTemplateCsv(players);
    expect(csv).toContain('Aaron');
    expect(csv).toContain('Payne');
    expect(csv).toContain('Kurt');
    // And it round-trips back in once filled — an empty template is a valid file with
    // nothing to write, not a parse error about columns.
    const { errors } = parseSponsorCsv(csv, players, checkpoints);
    expect(errors.join(' ')).toMatch(/`gear` is required/);
  });
});
