import { describe, it, expect } from 'vitest';
import { parseCsv, toCsv } from './csv';
import { runbookToCsv, parseRunbookCsv, importDocId } from './runbookCsv';
import type { Checkpoint, RunbookEntry } from '@shared/types';

/**
 * Contract tests for the #103 runbook CSV.
 *
 * **The fixtures are the real Stonedam Day 1 entries** (`games/6kX2agUKJeLkQeu78Zoh`),
 * not invented ones. That game is the reason this feature exists and it exercises every
 * awkward corner in one place: a five-line quoted boon, a sparse fixed-order queue whose
 * base effect carries no message at all, all three `TimedBound` variants, and flavour text
 * full of commas and quotes.
 *
 * The round trip is the acceptance test. An importer that silently drops a field is far
 * worse than one that refuses a file — the loss is invisible until a player walks into a
 * site mid-game and nothing happens.
 */

const checkpoints: Checkpoint[] = [
  { id: 'cp_dam', name: 'The Old Dam', latitude: 43.6348, longitude: -71.4379, radius: 20 },
  { id: 'cp_swamp', name: 'swamp crossing', latitude: 43.6343, longitude: -71.4376, radius: 20 },
  { id: 'cp_cairn', name: 'The Cairn', latitude: 43.628, longitude: -71.4384, radius: 20 },
  { id: 'cp_yellow', name: 'yellow 5', latitude: 43.6313, longitude: -71.4374, radius: 20 },
  { id: 'cp_beach', name: 'The Isolated Beach', latitude: 43.6317, longitude: -71.4328, radius: 20 },
];

const HDR =
  'key,checkpoint,entry,priority,trigger,slot,kind,message,audience,reveal,default_none,start_min,end_min,targeted,max_victims';

const SWAMP =
  'You found a noxious swamp. The smell makes you violently ill. You will have to eat two ' +
  'rations during this time interval or die from dehydration. This trap can be mitigated by a medkit.';

const hazard = (message: string) => ({ kind: 'hazard' as const, message });

/** Six real Day 1 shapes. `createdAt` is irrelevant to the mapping and omitted. */
const entries = [
  {
    id: 'imp_voucher-plan', checkpointId: 'cp_dam', name: 'The voucher plan', priority: 11,
    trigger: 'always-on', revealOnFire: 'none',
    effect: {
      kind: 'boon',
      message:
        "You found a game master's carelessly discarded itinerary.\n" +
        'The voucher check locations will take place as follows:\n' +
        '1) 0:45 -0:55 The Isolated Beach\n2) 1:15 - 1:25 The Cliff Wall \n3) 1:45 - 1:55 The Cornucopia',
    },
  },
  {
    id: 'imp_swamp-crossing', checkpointId: 'cp_swamp', name: 'The swamp crossing', priority: 0,
    trigger: 'fixed-order', defaultNone: true, revealOnFire: 'triggerer',
    // The base effect deliberately has no message: with `defaultNone` it is never
    // delivered and only drives the pin colour.
    effect: { kind: 'hazard' },
    queueSlots: [null, null, null, hazard(SWAMP), null, null, hazard(SWAMP)],
  },
  {
    id: 'imp_drop-one', checkpointId: 'cp_cairn', name: 'Drop Location One Notification', priority: 0,
    trigger: 'timed', revealOnFire: 'all',
    effect: { kind: 'notify', message: 'The First Gear Drop can be found at The Cairn', audience: 'crossing-player' },
    startAt: { kind: 'time', atMinute: 60 }, endAt: { kind: 'game-end' },
  },
  {
    id: 'imp_yellow-weapon', checkpointId: 'cp_yellow', name: 'Yellow 5 Cornucopia Weapon', priority: 1,
    trigger: 'gm-prompted', revealOnFire: 'none',
    effect: { kind: 'boon', message: 'An anonymous sponsor has gifted you a weapon. Message the GM to arrange delivery.' },
  },
  {
    id: 'imp_trap-5', checkpointId: 'cp_beach', name: 'trap 5', priority: 0,
    trigger: 'fixed-order', defaultNone: true, targeted: true, revealOnFire: 'none',
    effect: { kind: 'hazard' },
    queueSlots: [hazard('If you are travelling by yourself, you must get down on your knees for 15 seconds')],
  },
  {
    id: 'imp_quoted', checkpointId: 'cp_cairn', name: 'Punctuation torture', priority: 7,
    trigger: 'always-on', revealOnFire: 'none',
    effect: { kind: 'notify', message: 'He said "run, now" — then, comma-laden, he fell.', audience: 'all-players' },
  },
] as unknown as RunbookEntry[];

describe('csv primitives', () => {
  it('survives commas, quotes and newlines inside a field', () => {
    const back = parseCsv(toCsv(['a', 'b'], [['x,1', 'he said "hi"'], ['multi\nline', '']]));
    expect(back[0][0]).toBe('a'); // BOM stripped
    expect(back[1][0]).toBe('x,1');
    expect(back[1][1]).toBe('he said "hi"');
    expect(back[2][0]).toBe('multi\nline');
    expect(back[2]).toHaveLength(2); // trailing empty cell kept
  });
});

describe('round trip of the real Day 1 runbook', () => {
  const result = parseRunbookCsv(runbookToCsv(entries, checkpoints), checkpoints);

  it('parses without errors', () => {
    expect(result.errors).toEqual([]);
    expect(result.entries).toHaveLength(entries.length);
  });

  it.each(entries.map((e) => [e.name, e] as const))('%s is identical after a round trip', (_name, original) => {
    const got = result.entries.find((p) => p.docId === original.id);
    expect(got, 'entry not found after round trip').toBeDefined();
    const e = got!.entry as Record<string, unknown>;
    const o = original as unknown as Record<string, unknown>;
    expect(e.checkpointId).toBe(o.checkpointId);
    expect(e.name).toBe(o.name);
    expect(e.priority).toBe(o.priority);
    expect(e.trigger).toBe(o.trigger);
    expect(e.effect).toEqual(o.effect);
    expect(e.queueSlots ?? null).toEqual(o.queueSlots ?? null);
    expect(e.defaultNone ?? false).toBe(o.defaultNone ?? false);
    expect(e.targeted ?? false).toBe(o.targeted ?? false);
    expect(e.revealOnFire ?? 'none').toBe(o.revealOnFire ?? 'none');
    expect(e.startAt ?? null).toEqual(o.startAt ?? null);
    expect(e.endAt ?? null).toEqual(o.endAt ?? null);
  });

  it('is idempotent — the same file yields the same ids, all in the imp_ namespace', () => {
    const second = parseRunbookCsv(runbookToCsv(entries, checkpoints), checkpoints);
    expect(second.entries.map((e) => e.docId).sort()).toEqual(result.entries.map((e) => e.docId).sort());
    expect(second.entries.every((e) => e.docId.startsWith('imp_'))).toBe(true);
  });

  it('never lets two keys collapse onto one doc id silently', () => {
    expect(importDocId('Drop One')).toBe(importDocId('drop---one'));
    const r = parseRunbookCsv(
      `${HDR}\nDrop One,The Cairn,A,0,always-on,,notify,hi,,,,,,,\ndrop---one,The Cairn,B,0,always-on,,notify,ho,,,,,,,\n`,
      checkpoints
    );
    expect(r.errors.some((e) => e.includes('reduce to the id'))).toBe(true);
    expect(r.entries).toHaveLength(0);
  });
});

describe('fatal validation — each aborts the whole import', () => {
  const cases: [name: string, body: string, fragment: string][] = [
    ['unknown checkpoint', 'k,Nowhere Beach,E,0,always-on,,notify,hi,,,,,,,', 'no checkpoint named'],
    ['timed + all-players (#101)', 'k,The Cairn,E,0,timed,,notify,hi,all-players,,,10,20,,', 'ROADMAP #101'],
    ['slot row on a non-fixed-order entry', 'k,The Cairn,E,0,always-on,,notify,hi,,,,,,,\nk,The Cairn,E,,,2,hazard,boom,,,,,,,', 'only apply to a fixed-order'],
    ['deliverable effect with no message', 'k,The Cairn,E,0,always-on,,notify,,,,,,,,', 'needs a message'],
    ['duplicate slot', 'k,The Cairn,E,0,fixed-order,,hazard,x,,,,,,,\nk,The Cairn,E,,,2,hazard,a,,,,,,,\nk,The Cairn,E,,,2,hazard,b,,,,,,,', 'appears twice'],
    ['two base rows for one key', 'k,The Cairn,E,0,always-on,,notify,hi,,,,,,,\nk,The Cairn,E,0,always-on,,notify,hi,,,,,,,', 'only one'],
    ['window ends before it starts', 'k,The Cairn,E,0,timed,,notify,hi,,,,90,30,,', 'ends before it starts'],
    ['unknown trigger', 'k,The Cairn,E,0,whenever,,notify,hi,,,,,,,', 'is not one of'],
    ['audience on a hazard', 'k,The Cairn,E,0,always-on,,hazard,hi,all-players,,,,,,', 'only applies to kind'],
    ['slot rows with no base row', 'k,The Cairn,E,,,2,hazard,boom,,,,,,,', 'no base row'],
    ['missing key', ',The Cairn,E,0,always-on,,notify,hi,,,,,,,', 'needs a `key`'],
    ['start/end on a non-timed entry', 'k,The Cairn,E,0,always-on,,notify,hi,,,,10,20,,', 'only apply to a timed'],
  ];

  it.each(cases)('%s', (_name, body, fragment) => {
    const r = parseRunbookCsv(`${HDR}\n${body}\n`, checkpoints);
    expect(r.errors.join(' | ')).toContain(fragment);
    expect(r.entries).toHaveLength(0);
  });

  it('rejects an unrecognised column rather than dropping it', () => {
    const r = parseRunbookCsv(`${HDR},extra\nk,The Cairn,E,0,always-on,,notify,m,,,,,,,,junk\n`, checkpoints);
    expect(r.errors.some((e) => e.includes('Unknown column'))).toBe(true);
    expect(r.entries).toHaveLength(0);
  });

  it('rejects a misspelled header rather than dropping its column', () => {
    const r = parseRunbookCsv('key,checkpoint,entry,trigger,kind,messsage\nk,The Cairn,E,always-on,notify,hi\n', checkpoints);
    expect(r.errors.some((e) => e.includes('Unknown column'))).toBe(true);
  });

  it('refuses an ambiguous checkpoint name instead of guessing', () => {
    const dupes: Checkpoint[] = [
      ...checkpoints,
      { id: 'cp_dam2', name: 'the old dam', latitude: 0, longitude: 0, radius: 20 },
    ];
    const r = parseRunbookCsv(`${HDR}\nk,The Old Dam,E,0,always-on,,notify,hi,,,,,,,\n`, dupes);
    expect(r.errors.some((e) => e.includes('matches 2 checkpoints'))).toBe(true);
  });
});

describe('the bare-base rule follows deliverability, not kind', () => {
  it('accepts a message-less base when default_none means it is never delivered', () => {
    const r = parseRunbookCsv(
      `${HDR}\nh,The Cairn,H,0,fixed-order,,hazard,,,,true,,,,\nh,The Cairn,H,,,1,hazard,ouch,,,,,,,\n`,
      checkpoints
    );
    expect(r.errors).toEqual([]);
    expect(r.entries[0].entry.defaultNone).toBe(true);
  });

  it('rejects the same base when it would actually fire', () => {
    const r = parseRunbookCsv(`${HDR}\nh,The Cairn,H,0,fixed-order,,hazard,,,,,,,,\n`, checkpoints);
    expect(r.errors.some((e) => e.includes('needs a message'))).toBe(true);
  });

  it('exempts gm-notify, whose message is genuinely optional', () => {
    const r = parseRunbookCsv(`${HDR}\ng,The Cairn,G,0,always-on,,gm-notify,,,,,,,,\n`, checkpoints);
    expect(r.errors).toEqual([]);
  });
});

describe('warnings surface without blocking', () => {
  it('flags a priority tie on one checkpoint', () => {
    const r = parseRunbookCsv(
      `${HDR}\na,The Cairn,A,3,always-on,,notify,hi,,,,,,,\nb,The Cairn,B,3,always-on,,notify,ho,,,,,,,\n`,
      checkpoints
    );
    expect(r.errors).toEqual([]);
    expect(r.entries).toHaveLength(2);
    expect(r.warnings.some((w) => w.includes('share priority 3'))).toBe(true);
  });

  it('flags a targeted entry as inert until players are assigned (#96)', () => {
    const r = parseRunbookCsv(`${HDR}\nt,The Cairn,T,0,always-on,,notify,hi,,,,,,true,\n`, checkpoints);
    expect(r.errors).toEqual([]);
    expect(r.entries[0].entry.targeted).toBe(true);
    expect(r.warnings.some((w) => w.includes('inert'))).toBe(true);
  });
});

describe('tolerance for how a spreadsheet actually arrives', () => {
  it('accepts capitalised headers, padded names and a minimal column set', () => {
    const r = parseRunbookCsv(
      'KEY,Checkpoint,Entry,Trigger,Kind,Message\nk,  the cairn  ,E,always-on,notify,hi\n',
      checkpoints
    );
    expect(r.errors).toEqual([]);
    expect(r.entries[0].entry.checkpointId).toBe('cp_cairn');
  });

  it('reads the slot column 1-based, as a GM counts arrivals', () => {
    const r = parseRunbookCsv(
      `${HDR}\ns,The Cairn,S,0,fixed-order,,hazard,,,,true,,,,\ns,The Cairn,S,,,3,hazard,third,,,,,,,\n`,
      checkpoints
    );
    expect(r.errors).toEqual([]);
    // "the 3rd arriver" → index 2, with the gaps before it left empty.
    expect(r.entries[0].entry.queueSlots).toEqual([null, null, { kind: 'hazard', message: 'third' }]);
  });
});
