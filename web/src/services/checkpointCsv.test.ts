import { describe, it, expect } from 'vitest';
import { checkpointsToCsv, parseCheckpointCsv, CHECKPOINT_COLUMNS } from './checkpointCsv';
import type { Checkpoint, MapBoundary } from '@shared/types';

/**
 * Contract tests for the #103 checkpoint CSV.
 *
 * The fixtures are Stonedam sites at their real coordinates and the 20 m radius the Day 2
 * post-mortem measured, inside a boundary drawn around them. The round trip is the
 * acceptance test for the same reason it is on the runbook side — but the stakes here are
 * one step higher, because **the runbook joins to these names**. A rename that half-applies
 * leaves traps attached to a name nothing matches.
 */

const boundary: MapBoundary = {
  minLat: 43.62, maxLat: 43.64, minLng: -71.45, maxLng: -71.42,
};

const existing: Checkpoint[] = [
  { id: 'cp_dam', name: 'The Old Dam', latitude: 43.6348, longitude: -71.4379, radius: 20, icon: 'flag', visibility: 'hidden', order: 0 },
  { id: 'cp_cairn', name: 'The Cairn', latitude: 43.628, longitude: -71.4384, radius: 20, icon: 'cache', visibility: 'shown', order: 1 },
  { id: 'cp_beach', name: 'The Isolated Beach', latitude: 43.6317, longitude: -71.4328, radius: 25, order: 2 },
];

const HDR = CHECKPOINT_COLUMNS.join(',');

describe('checkpointsToCsv', () => {
  it('round-trips every authored field back onto the same checkpoints', () => {
    const csv = checkpointsToCsv(existing);
    const { checkpoints, errors } = parseCheckpointCsv(csv, existing, boundary);
    expect(errors).toEqual([]);
    expect(checkpoints).toHaveLength(3);

    for (const p of checkpoints) {
      const before = existing.find((c) => c.name === p.name)!;
      expect(p.id).toBe(before.id); // matched by name, not re-created
      expect(p.checkpoint.latitude).toBeCloseTo(before.latitude, 6);
      expect(p.checkpoint.longitude).toBeCloseTo(before.longitude, 6);
      expect(p.checkpoint.radius).toBe(before.radius);
      expect(p.checkpoint.icon).toBe(before.icon);
      expect(p.checkpoint.visibility).toBe(before.visibility);
      expect(p.checkpoint.order).toBe(before.order);
    }
  });

  it('emits map order, not insertion order', () => {
    const shuffled = [existing[2], existing[0], existing[1]];
    const rows = checkpointsToCsv(shuffled).trim().split('\r\n').slice(1);
    expect(rows.map((r) => r.split(',')[0])).toEqual([
      'The Old Dam', 'The Cairn', 'The Isolated Beach',
    ]);
  });

  it('never exports runtime state', () => {
    const revealed: Checkpoint[] = [{
      ...existing[0], visibility: 'shown-on-trigger',
      reveal: { trigger: 'player', audience: 'all' },
      revealedAt: null, revealedTo: ['u1'], test: true,
    }];
    const csv = checkpointsToCsv(revealed);
    expect(csv).not.toContain('revealedTo');
    expect(csv).not.toContain('u1');
    expect(csv.trim().split('\r\n')[0].replace('﻿', '')).toBe(HDR);
  });
});

describe('parseCheckpointCsv — placement', () => {
  it('creates a checkpoint that is not on the map yet', () => {
    const csv = `${HDR}\nStone Bench Beach,43.6300,-71.4350,20,water,hidden,3\n`;
    const { checkpoints, errors } = parseCheckpointCsv(csv, existing, boundary);
    expect(errors).toEqual([]);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0].id).toBeNull();
    expect(checkpoints[0].checkpoint).toMatchObject({
      name: 'Stone Bench Beach', radius: 20, icon: 'water', visibility: 'hidden', order: 3,
    });
  });

  it('matches an existing checkpoint case-insensitively and keeps its id', () => {
    const csv = `${HDR}\nTHE OLD DAM,43.6348,-71.4379,,,,\n`;
    const { checkpoints, errors } = parseCheckpointCsv(csv, existing, boundary);
    expect(errors).toEqual([]);
    expect(checkpoints[0].id).toBe('cp_dam');
    // Blank cells fall back to what is already stored rather than clearing it.
    expect(checkpoints[0].checkpoint.radius).toBe(20);
    expect(checkpoints[0].checkpoint.icon).toBe('flag');
    expect(checkpoints[0].checkpoint.order).toBe(0);
  });

  it('defaults a new checkpoint radius and says so', () => {
    const csv = `${HDR}\nNew Site,43.6300,-71.4350,,,,\n`;
    const { checkpoints, warnings } = parseCheckpointCsv(csv, existing, boundary);
    expect(checkpoints[0].checkpoint.radius).toBe(20);
    expect(warnings.join(' ')).toMatch(/New Site.*no radius/);
  });

  it('reports checkpoints on the map but absent from the file, without deleting them', () => {
    const csv = `${HDR}\nThe Cairn,43.6280,-71.4384,20,cache,shown,1\n`;
    const { checkpoints, errors, warnings } = parseCheckpointCsv(csv, existing, boundary);
    expect(errors).toEqual([]);
    expect(checkpoints).toHaveLength(1);
    expect(warnings.join(' ')).toMatch(/2 checkpoint\(s\) on the map are not in this file/);
  });

  it('imports with no boundary drawn yet', () => {
    const csv = `${HDR}\nAnywhere,10.0,10.0,20,,,\n`;
    const { checkpoints, errors } = parseCheckpointCsv(csv, [], null);
    expect(errors).toEqual([]);
    expect(checkpoints).toHaveLength(1);
  });
});

describe('parseCheckpointCsv — refusals', () => {
  const cases: [string, string, RegExp][] = [
    ['an unknown column', `name,latitude,longitude,radus\nA,43.63,-71.43,20\n`, /Unknown column/],
    ['a missing required column', `name,latitude\nA,43.63\n`, /Missing required column/],
    ['a row with no name', `${HDR}\n,43.63,-71.43,20,,,\n`, /\`name\` is required/],
    ['a duplicate name in the file', `${HDR}\nA,43.63,-71.43,20,,,\nA,43.632,-71.431,20,,,\n`, /also appears on line/],
    ['a non-numeric latitude', `${HDR}\nA,north,-71.43,20,,,\n`, /latitude "north"/],
    ['a latitude out of range', `${HDR}\nA,143.63,-71.43,20,,,\n`, /between -90 and 90/],
    ['a longitude out of range', `${HDR}\nA,43.63,-271.43,20,,,\n`, /between -180 and 180/],
    ['a position outside the boundary', `${HDR}\nA,43.70,-71.43,20,,,\n`, /outside the play boundary/],
    ['a non-numeric radius', `${HDR}\nA,43.63,-71.43,wide,,,\n`, /radius "wide"/],
    ['a radius below the accuracy floor', `${HDR}\nA,43.63,-71.43,2,,,\n`, /goes silent/],
    ['an absurd radius', `${HDR}\nA,43.63,-71.43,2000,,,\n`, /outside 5–1000 m/],
    ['an unknown icon', `${HDR}\nA,43.63,-71.43,20,banana,,\n`, /icon "banana"/],
    ['an unknown visibility', `${HDR}\nA,43.63,-71.43,20,,sometimes,\n`, /visibility "sometimes"/],
    ['a fractional order', `${HDR}\nA,43.63,-71.43,20,,,1.5\n`, /order "1.5"/],
    ['an empty file', 'name,latitude,longitude\n', /no checkpoint rows/],
  ];

  for (const [label, csv, pattern] of cases) {
    it(`refuses ${label}, and writes nothing`, () => {
      const { checkpoints, errors } = parseCheckpointCsv(csv, existing, boundary);
      expect(errors.join(' ')).toMatch(pattern);
      // All-or-nothing: a rejected file never yields a partial set to write.
      expect(checkpoints).toEqual([]);
    });
  }

  it('refuses a name that is ambiguous among the placed checkpoints', () => {
    const twins: Checkpoint[] = [
      { id: 'a', name: 'red 4', latitude: 43.63, longitude: -71.43, radius: 20 },
      { id: 'b', name: 'Red 4', latitude: 43.632, longitude: -71.431, radius: 20 },
    ];
    const csv = `${HDR}\nred 4,43.6300,-71.4300,20,,,\n`;
    const { checkpoints, errors } = parseCheckpointCsv(csv, twins, boundary);
    expect(errors.join(' ')).toMatch(/matches 2 checkpoints/);
    expect(checkpoints).toEqual([]);
  });

  it('holds back the whole file when one row of many is bad', () => {
    const csv = `${HDR}\nGood One,43.630,-71.430,20,,,\nBad One,43.631,-71.431,3,,,\n`;
    const { checkpoints, errors } = parseCheckpointCsv(csv, [], boundary);
    expect(errors).toHaveLength(1);
    expect(checkpoints).toEqual([]);
  });
});

describe('parseCheckpointCsv — warnings that do not block', () => {
  it('flags shown-on-trigger with no reveal rule authored', () => {
    const csv = `${HDR}\nThe Old Dam,43.6348,-71.4379,20,flag,shown-on-trigger,0\n`;
    const { checkpoints, errors, warnings } = parseCheckpointCsv(csv, existing, boundary);
    expect(errors).toEqual([]);
    expect(checkpoints).toHaveLength(1);
    expect(warnings.join(' ')).toMatch(/no reveal rule yet/);
  });

  it('stays quiet when the checkpoint already has one', () => {
    const withReveal: Checkpoint[] = [{
      ...existing[0], reveal: { trigger: 'player', audience: 'all' },
    }];
    const csv = `${HDR}\nThe Old Dam,43.6348,-71.4379,20,flag,shown-on-trigger,0\n`;
    const { warnings } = parseCheckpointCsv(csv, withReveal, boundary);
    expect(warnings.join(' ')).not.toMatch(/no reveal rule/);
  });
});

describe('parseCheckpointCsv — surveyed sites (#110)', () => {
  const surveyed: Checkpoint[] = [{
    ...existing[0],
    latitude: 43.6350, longitude: -71.4380,
    placedAt: { toMillis: () => 1 } as never,
    placedByName: 'Gus',
  }];

  it('warns when a re-import would move a site back to the sheet\'s guess', () => {
    // The sheet still holds the pre-survey coordinate, ~25 m from where Gus stood.
    const csv = `${HDR}\nThe Old Dam,43.6348,-71.4379,20,flag,hidden,0\n`;
    const { checkpoints, errors, warnings } = parseCheckpointCsv(csv, surveyed, boundary);
    expect(errors).toEqual([]);
    expect(checkpoints).toHaveLength(1); // a warning, not a refusal — the drop may have moved
    expect(warnings.join(' ')).toMatch(/surveyed on the ground by Gus/);
    expect(warnings.join(' ')).toMatch(/moves it \d+ m back/);
  });

  it('stays quiet when the sheet already agrees with the survey', () => {
    const csv = `${HDR}\nThe Old Dam,43.6350,-71.4380,20,flag,hidden,0\n`;
    const { warnings } = parseCheckpointCsv(csv, surveyed, boundary);
    expect(warnings.join(' ')).not.toMatch(/surveyed on the ground/);
  });

  it('stays quiet for a site nobody has walked to', () => {
    const csv = `${HDR}\nThe Cairn,43.6285,-71.4384,20,cache,shown,1\n`;
    const { warnings } = parseCheckpointCsv(csv, existing, boundary);
    expect(warnings.join(' ')).not.toMatch(/surveyed on the ground/);
  });
});
