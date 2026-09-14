import { describe, expect, it } from 'vitest';
import {
  announcementGap, cadenceStarts, clashesFor, fillTemplate, planCadence, pxToMinutes, retimeData,
  shiftRange, shiftUpdates, siblingPlan, snap, walkMinutes, type CadenceInput,
} from './cadence';
import type { Checkpoint, RunbookEntry, ScheduledEvent } from '@shared/types';

const D = 210;

function cp(id: string, name: string, lat = 42.43, lng = -71.08): Checkpoint {
  return { id, name, latitude: lat, longitude: lng, radius: 20 };
}

function timed(id: string, checkpointId: string, start: number, end: number, kind: 'boon' | 'hazard' | 'notify' = 'boon'): RunbookEntry {
  return {
    id, name: id, checkpointId, priority: 0, trigger: 'timed',
    effect: { kind },
    startAt: { kind: 'time', atMinute: start },
    endAt: { kind: 'time', atMinute: end },
  } as RunbookEntry;
}

describe('snapping and pointer maths', () => {
  it('snaps to whole minutes inside the game', () => {
    expect(snap(12.4, D)).toBe(12);
    expect(snap(-3, D)).toBe(0);
    expect(snap(999, D)).toBe(D);
  });

  it('maps a pointer position onto the track', () => {
    expect(pxToMinutes(150, 100, 420, D)).toBeCloseTo(25);
  });

  it('writes a window as explicit minute bounds, whichever order it was dragged', () => {
    expect(retimeData(60, 30)).toEqual({
      startAt: { kind: 'time', atMinute: 30 },
      endAt: { kind: 'time', atMinute: 60 },
    });
  });
});

describe('shifting a storyline', () => {
  const members = [timed('a', 's1', 20, 50), timed('b', 's2', 90, 120)];

  it('bounds the shift by the earliest start and latest end together', () => {
    expect(shiftRange(members, D)).toEqual({ min: -20, max: 90 });
  });

  it('moves every member by the same delta, so the gap between them survives', () => {
    const ups = shiftUpdates(members, 15, D);
    expect(ups).toHaveLength(2);
    expect(ups[0].data).toEqual({ startAt: { kind: 'time', atMinute: 35 }, endAt: { kind: 'time', atMinute: 65 } });
    expect(ups[1].data).toEqual({ startAt: { kind: 'time', atMinute: 105 }, endAt: { kind: 'time', atMinute: 135 } });
  });

  // Clamping each member separately would quietly change the gaps the shift exists to keep.
  it('refuses a shift that would push any member out, instead of clamping one', () => {
    expect(shiftUpdates(members, -30, D)).toEqual([]);
  });

  it('ignores members with no clock', () => {
    const always = { ...timed('c', 's3', 0, 0), trigger: 'always-on' } as RunbookEntry;
    expect(shiftUpdates([...members, always], 5, D).map((u) => u.id)).toEqual(['a', 'b']);
  });
});

describe('6a — does a drawn window fit the cadence?', () => {
  // Station 3 on 6 Sept: announced at 0:17, a window drawn at 1:30 — a 73-minute walk-up.
  it('reports the walk-up gap from the latest announcement of that site', () => {
    const ann = timed('ann', 'stonedam', 17, 20, 'notify');
    const gap = announcementGap('stonedam', 90, [ann], [], D);
    expect(gap).toMatchObject({ announcedAt: 17, opensAt: 90, lead: 73, tightenTo: 47 });
  });

  it('counts a run-sheet reveal of the checkpoint as an announcement', () => {
    const reveal = { id: 'r', type: 'reveal-checkpoint', checkpointId: 'stonedam', offsetMinutes: 10 } as ScheduledEvent;
    expect(announcementGap('stonedam', 90, [], [reveal], D)?.lead).toBe(80);
  });

  it('stays quiet inside the threshold', () => {
    const ann = timed('ann', 'stonedam', 70, 72, 'notify');
    expect(announcementGap('stonedam', 90, [ann], [], D)).toBeNull();
  });
});

describe('6a — do the same for the others', () => {
  const checkpoints = [cp('s1', 'Isolated Beach'), cp('s2', 'Southern Swamp'), cp('s3', 'Top of Stonedam'), cp('s4', 'The Docks'), cp('s5', 'South Beach')];
  // The storyline announces five stations in order; station 1 already has an open window.
  const storyline = [
    timed('n1', 's1', 5, 6, 'notify'), timed('n2', 's2', 10, 11, 'notify'), timed('n3', 's3', 15, 16, 'notify'),
    timed('n4', 's4', 20, 21, 'notify'), timed('n5', 's5', 25, 26, 'notify'), timed('open1', 's1', 30, 60),
  ];

  it('lays siblings one window-length apart in storyline order, as the design shows', () => {
    const rows = siblingPlan({ checkpointId: 's3', start: 90, end: 120 }, storyline, storyline, checkpoints, D);
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName['The Docks']).toMatchObject({ start: 120, end: 150, status: 'ok' });
    expect(byName['South Beach']).toMatchObject({ start: 150, end: 180, status: 'ok' });
  });

  it('marks a site that already opens rather than doubling it', () => {
    const rows = siblingPlan({ checkpointId: 's3', start: 90, end: 120 }, storyline, storyline, checkpoints, D);
    expect(rows.find((r) => r.name === 'Isolated Beach')?.status).toBe('already-open');
  });

  it('marks a slot outside the game instead of clamping it', () => {
    const rows = siblingPlan({ checkpointId: 's3', start: 150, end: 190 }, storyline, storyline, checkpoints, D);
    expect(rows.find((r) => r.name === 'South Beach')?.status).toBe('no-fit');
  });
});

describe('6b — the cadence builder', () => {
  const sites = [cp('a', 'Isolated Beach', 42.4300, -71.0800), cp('b', 'Southern Swamp', 42.4313, -71.0800), cp('c', 'Top of Stonedam', 42.4326, -71.0800)];
  const base: CadenceInput = {
    sites,
    announce: { on: true, leadMin: 15, template: 'The {nth} station opens at {site} in {lead} minutes.' },
    reveal: { on: true },
    open: { on: true, lengthMin: 30, template: 'The {nth} voucher station is open at {site}.' },
    lastCall: { on: false, leadMin: 5, template: 'Last call at {site}.' },
    spacing: { mode: 'every', everyMin: 30 },
    fromMin: 30,
    toMin: 180,
  };

  it('fills the message template per site', () => {
    expect(fillTemplate('The {nth} station is open at {site}.', { nth: 3, site: 'Top of Stonedam' }))
      .toBe('The third station is open at Top of Stonedam.');
  });

  it('spaces windows every N minutes', () => {
    expect(cadenceStarts(base)).toEqual([30, 60, 90]);
  });

  it('spreads windows evenly so the last one ends at the range end', () => {
    expect(cadenceStarts({ ...base, spacing: { mode: 'spread' } })).toEqual([30, 90, 150]);
  });

  it('spaces by straight-line walk time between consecutive sites', () => {
    // 0.0013 deg of latitude is ~145 m; at 3 km/h that is ~2.9 minutes, rounded up to 3.
    // (The first fixture sat 100.08 m apart — 2.0016 min — and "rounded up" meant 3, not the
    // 2 the test expected: a fixture on a rounding boundary tests the boundary, not the rule.)
    expect(walkMinutes(sites[0], sites[1], 3)).toBe(3);
    expect(cadenceStarts({ ...base, spacing: { mode: 'walk', paceKmh: 3 } })).toEqual([30, 33, 36]);
  });

  it('writes 3 of 4 rows per site when last call is off, in time order', () => {
    const rows = planCadence(base, D);
    expect(rows).toHaveLength(9);
    expect(rows.filter((r) => r.kind === 'open').map((r) => [r.at, r.end])).toEqual([[30, 60], [60, 90], [90, 120]]);
    const firstAnnounce = rows.find((r) => r.kind === 'announce' && r.checkpointId === 'a');
    expect(firstAnnounce).toMatchObject({ at: 15, message: 'The first station opens at Isolated Beach in 15 minutes.' });
    expect(rows.find((r) => r.kind === 'reveal' && r.checkpointId === 'a')?.at).toBe(15);
  });

  it('honours a per-site override from the preview', () => {
    const rows = planCadence({ ...base, overrides: { b: 75 } }, D);
    expect(rows.find((r) => r.kind === 'open' && r.checkpointId === 'b')).toMatchObject({ at: 75, end: 105 });
  });
});

describe('clashes', () => {
  it('finds an existing trap inside a proposed window, and by how much', () => {
    const trap = timed('trap', 'stonedam', 113, 140, 'hazard');
    const c = clashesFor('stonedam', 90, 120, [trap], D);
    expect(c).toHaveLength(1);
    expect(c[0].overlapMin).toBe(7);
  });

  it('treats an always-on entry as live all game', () => {
    const always = { ...timed('x', 'stonedam', 0, 0, 'hazard'), trigger: 'always-on' } as RunbookEntry;
    expect(clashesFor('stonedam', 90, 120, [always], D)).toHaveLength(1);
  });

  it('ignores other sites and excluded ids', () => {
    const t = timed('t', 'stonedam', 95, 100);
    expect(clashesFor('docks', 90, 120, [t], D)).toEqual([]);
    expect(clashesFor('stonedam', 90, 120, [t], D, ['t'])).toEqual([]);
  });
});
