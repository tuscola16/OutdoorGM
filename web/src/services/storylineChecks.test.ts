import { describe, expect, it } from 'vitest';
import { REVEAL_LEAD_WARN_MIN, storylineIssues } from '@shared/common/storylineChecks';
import type { Checkpoint, EntryTrip, RunbookEntry } from '@shared/types';

/**
 * ROADMAP #117 — the chronology checks, tested against the game they were written from.
 *
 * Every message string below is **verbatim from
 * `field-data/2026-09-06-stonedam-day-2/entryTrips.json`** (game `ONF7WbsoKyXH8y3lS5l6`), which
 * is the only surviving copy of what actually fired that day — `cleanupOnGameEnd` deletes the
 * collection when a game ends.
 *
 * The point of using real text is that invented examples make a heuristic look better than it
 * is. These are the sentences a GM actually wrote at 2am the night before a game.
 */

const DURATION = 180;

function cp(id: string, name: string, lat = 43.6, lng = -71.5, radius = 20): Checkpoint {
  return { id, name, latitude: lat, longitude: lng, radius };
}

function entry(over: Partial<RunbookEntry> & { id: string }): RunbookEntry {
  return {
    name: over.id,
    priority: 0,
    trigger: 'always-on',
    effect: { kind: 'notify' },
    ...over,
  } as RunbookEntry;
}

describe('effect / text mismatch', () => {
  // The defect that shipped: "South Beach Start – Fifth Arrival" was authored as a hazard and
  // landed on Big DAWG as damage, while its sibling with almost the same sentence was a notify.
  it('flags the hazard whose message reads as an announcement', () => {
    const e = entry({
      id: 'fifth',
      name: 'South Beach Start - Fifth Arrival',
      checkpointId: 'sb',
      effect: { kind: 'hazard', message: 'The fifth voucher location will be at South Beach' },
    });
    const issues = storylineIssues([e], {
      entries: [e],
      checkpoints: [cp('sb', 'South Beach')],
      durationMinutes: DURATION,
    });
    const mismatch = issues.find((i) => i.kind === 'effect-text-mismatch');
    expect(mismatch).toBeDefined();
    expect(mismatch?.entryIds).toContain('fifth');
    expect(mismatch?.badge).toBe('HAZARD, NOTIFY TEXT');
  });

  it('leaves the same sentence alone when it is authored as a notify', () => {
    const e = entry({
      id: 'fifth-ok',
      name: 'Old Dam Start - Fifth Arrival',
      checkpointId: 'sb',
      effect: { kind: 'notify', message: 'The fifth voucher station will be at South Beach' },
    });
    const issues = storylineIssues([e], {
      entries: [e],
      checkpoints: [cp('sb', 'South Beach')],
      durationMinutes: DURATION,
    });
    expect(issues.find((i) => i.kind === 'effect-text-mismatch')).toBeUndefined();
  });

  // Both real hazards mention a place and a deadline, so a naive "does it sound like an
  // announcement" test would flag them. They must not be flagged: a check that cries wolf on
  // the game's actual hazards is a check a GM learns to ignore.
  it.each([
    [
      'Voucher Site 2 Timed Trap',
      'Oops! This site is serving food in a swamp. Get to stone beach bench in the next 5 minutes or die from foul air!',
    ],
    [
      'Top of stonedam voucher trap',
      "Oh no! You've been poisoned! The antidote is at your original gear drop location from your cornucopia arrival order!",
    ],
  ])('does not flag the genuine hazard %s', (name, message) => {
    const e = entry({ id: name, name, checkpointId: 'x', effect: { kind: 'hazard', message } });
    const issues = storylineIssues([e], {
      entries: [e],
      checkpoints: [cp('x', 'Somewhere')],
      durationMinutes: DURATION,
    });
    expect(issues.find((i) => i.kind === 'effect-text-mismatch')).toBeUndefined();
  });
});

describe('announce-only storyline', () => {
  // Stations 3, 4 and 5 were announced in the first 38 minutes and never opened, because no
  // row existed anywhere in the runbook that made those sites do anything.
  it('flags sites that are announced but never open', () => {
    const entries = [
      entry({
        id: 'a3',
        name: 'Third station — Top of Stonedam',
        checkpointId: 'stonedam',
        effect: { kind: 'notify', message: 'The third voucher site will be at the Top of Stonedam' },
      }),
      entry({
        id: 'a4',
        name: 'Fourth station — The Docks',
        checkpointId: 'docks',
        effect: { kind: 'notify', message: 'The fourth voucher location will be at The Docks' },
      }),
    ];
    const issues = storylineIssues(entries, {
      entries,
      checkpoints: [cp('stonedam', 'Top of Stonedam'), cp('docks', 'The Docks', 43.7, -71.6)],
      durationMinutes: DURATION,
    });
    const orphan = issues.find((i) => i.kind === 'announce-only');
    expect(orphan).toBeDefined();
    expect(orphan?.message).toContain('Top of Stonedam');
    expect(orphan?.message).toContain('The Docks');
  });

  it('stays quiet when an opening row exists — even in another storyline', () => {
    const announce = entry({
      id: 'a3',
      checkpointId: 'stonedam',
      effect: { kind: 'notify', message: 'The third voucher site will be at the Top of Stonedam' },
    });
    // The row that opens the site lives outside this storyline, which is legitimate.
    const opener = entry({
      id: 'open3',
      checkpointId: 'stonedam',
      trigger: 'timed',
      effect: { kind: 'boon', message: 'The station is open.' },
      startAt: { kind: 'time', atMinute: 90 },
      endAt: { kind: 'time', atMinute: 120 },
    });
    const issues = storylineIssues([announce], {
      entries: [announce, opener],
      checkpoints: [cp('stonedam', 'Top of Stonedam')],
      durationMinutes: DURATION,
    });
    expect(issues.find((i) => i.kind === 'announce-only')).toBeUndefined();
  });
});

describe('reveal long before open', () => {
  it('flags a reveal far ahead of the window, and offers to move it', () => {
    const announce = entry({
      id: 'ann',
      checkpointId: 'stonedam',
      trigger: 'timed',
      effect: { kind: 'notify', message: 'The third voucher site will be at the Top of Stonedam' },
      startAt: { kind: 'time', atMinute: 17 },
      endAt: { kind: 'time', atMinute: 20 },
    });
    const opener = entry({
      id: 'open',
      checkpointId: 'stonedam',
      trigger: 'timed',
      effect: { kind: 'boon', message: 'Open.' },
      startAt: { kind: 'time', atMinute: 90 },
      endAt: { kind: 'time', atMinute: 120 },
    });
    const issues = storylineIssues([announce, opener], {
      entries: [announce, opener],
      checkpoints: [cp('stonedam', 'Top of Stonedam')],
      durationMinutes: DURATION,
    });
    const early = issues.find((i) => i.kind === 'reveal-before-open');
    expect(early).toBeDefined();
    expect(early?.message).toContain('73 min');
    // The fix moves the reveal to shortly before the open, not to the open itself.
    expect(early?.fix?.startAtMinute).toBe(84);
  });

  // Found by seeding a live test game: a whole-game `notify` at a site that opens later was
  // flagged "announced 40 min before it opens". It is ambient signage, not a one-shot
  // announcement — it is still live when the site opens, so nobody walks to a dead site.
  it('stays quiet when the announcement is still live at opening time', () => {
    const standing = entry({
      id: 'standing',
      checkpointId: 'loop',
      trigger: 'timed',
      effect: { kind: 'notify', message: 'The station will be at the far end of the loop.' },
      startAt: { kind: 'game-start' },
      endAt: { kind: 'game-end' },
    });
    const opener = entry({
      id: 'open',
      checkpointId: 'loop',
      trigger: 'timed',
      effect: { kind: 'boon', message: 'Open.' },
      startAt: { kind: 'time', atMinute: 40 },
      endAt: { kind: 'time', atMinute: 70 },
    });
    const issues = storylineIssues([standing, opener], {
      entries: [standing, opener],
      checkpoints: [cp('loop', 'far end of poop loop')],
      durationMinutes: DURATION,
    });
    expect(issues.find((i) => i.kind === 'reveal-before-open')).toBeUndefined();
  });

  it('still flags a one-shot announcement that closes before the site opens', () => {
    const oneShot = entry({
      id: 'oneshot',
      checkpointId: 'loop',
      trigger: 'timed',
      effect: { kind: 'notify', message: 'The station will be at the far end of the loop.' },
      startAt: { kind: 'time', atMinute: 5 },
      endAt: { kind: 'time', atMinute: 10 },
    });
    const opener = entry({
      id: 'open',
      checkpointId: 'loop',
      trigger: 'timed',
      effect: { kind: 'boon', message: 'Open.' },
      startAt: { kind: 'time', atMinute: 90 },
      endAt: { kind: 'time', atMinute: 120 },
    });
    const issues = storylineIssues([oneShot, opener], {
      entries: [oneShot, opener],
      checkpoints: [cp('loop', 'far end of poop loop')],
      durationMinutes: DURATION,
    });
    expect(issues.find((i) => i.kind === 'reveal-before-open')?.message).toContain('85 min');
  });

  it('stays quiet inside the threshold', () => {
    const announce = entry({
      id: 'ann',
      checkpointId: 'stonedam',
      trigger: 'timed',
      effect: { kind: 'notify', message: 'The station will be at the Top of Stonedam' },
      startAt: { kind: 'time', atMinute: 90 - REVEAL_LEAD_WARN_MIN + 1 },
      endAt: { kind: 'time', atMinute: 90 },
    });
    const opener = entry({
      id: 'open',
      checkpointId: 'stonedam',
      trigger: 'timed',
      effect: { kind: 'boon', message: 'Open.' },
      startAt: { kind: 'time', atMinute: 90 },
      endAt: { kind: 'time', atMinute: 120 },
    });
    const issues = storylineIssues([announce, opener], {
      entries: [announce, opener],
      checkpoints: [cp('stonedam', 'Top of Stonedam')],
      durationMinutes: DURATION,
    });
    expect(issues.find((i) => i.kind === 'reveal-before-open')).toBeUndefined();
  });
});

describe('the checks that read existing data', () => {
  it('flags a targeted entry with nobody assigned (#96 inert)', () => {
    const e = entry({
      id: 'sponsor',
      name: 'Sponsor drop',
      checkpointId: 'x',
      targeted: true,
      playerIds: [],
      effect: { kind: 'boon', message: 'A sponsor drop.' },
    });
    const issues = storylineIssues([e], {
      entries: [e],
      checkpoints: [cp('x', 'Somewhere')],
      durationMinutes: DURATION,
    });
    expect(issues.find((i) => i.kind === 'fires-for-nobody')).toBeDefined();
  });

  it('flags two sites whose detection circles intersect', () => {
    // ~22 m apart with 20 m radii each: a player standing in one is inside the other.
    const a = cp('a', 'Stone bench', 43.6, -71.5, 20);
    const b = cp('b', 'Swamp edge', 43.6002, -71.5, 20);
    const entries = [
      entry({ id: 'e1', checkpointId: 'a', effect: { kind: 'boon', message: 'x' } }),
      entry({ id: 'e2', checkpointId: 'b', effect: { kind: 'hazard', message: 'you lose a ration' } }),
    ];
    const issues = storylineIssues(entries, {
      entries,
      checkpoints: [a, b],
      durationMinutes: DURATION,
    });
    const overlap = issues.find((i) => i.kind === 'overlapping-radii');
    expect(overlap).toBeDefined();
    expect(overlap?.message).toContain('Stone bench');
  });

  it('only reports never-fired after the game is over', () => {
    const e = entry({ id: 'cold', checkpointId: 'x', effect: { kind: 'boon', message: 'x' } });
    const ctx = {
      entries: [e],
      checkpoints: [cp('x', 'Somewhere')],
      trips: [] as EntryTrip[],
      durationMinutes: DURATION,
    };
    expect(storylineIssues([e], ctx).find((i) => i.kind === 'never-fired')).toBeUndefined();
    expect(
      storylineIssues([e], { ...ctx, isFinished: true }).find((i) => i.kind === 'never-fired')
    ).toBeDefined();
  });
});
