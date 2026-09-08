import { describe, it, expect } from 'vitest';
import {
  itemsToCsv, parseItemsCsv, checkCard, rationForecast, itemDocId, ITEM_COLUMNS,
} from './itemsCsv';
import type { Checkpoint, GameItem } from '@shared/types';

/**
 * Contract tests for the #105 registry.
 *
 * The card numbers are Day 1's, taken from the record: Aaron 33, Payne 35, Tappan 24,
 * Kurt 23, Chris 27, Joe 31 then 32, James 26 then 25. They appear in Firestore exactly as
 * the workbook's starting-gear tab assigns them, which is what makes this an import rather
 * than a new authoring burden — and what makes them the right fixture.
 */

const roster = [
  { userId: 'u_aaron', displayName: 'Aaron' },
  { userId: 'u_payne', displayName: 'Payne' },
  { userId: 'u_tappan', displayName: 'Tappan' },
  { userId: 'u_kurt', displayName: 'Kurt' },
];

const checkpoints: Checkpoint[] = [
  { id: 'cp_cairn', name: 'The Cairn', latitude: 43.628, longitude: -71.438, radius: 20 },
  { id: 'cp_dam', name: 'The Old Dam', latitude: 43.635, longitude: -71.438, radius: 20 },
];

const HDR = ITEM_COLUMNS.join(',');

describe('parseItemsCsv', () => {
  it('reads the starting-gear tab', () => {
    const csv =
      `${HDR}\n` +
      'ration,33,Aaron,,\n' +
      'ration,35,Payne,,\n' +
      'ration,24,Tappan,,\n';
    const { items, errors } = parseItemsCsv(csv, roster, checkpoints, []);
    expect(errors).toEqual([]);
    expect(items.map((p) => p.docId)).toEqual(['ration_33', 'ration_35', 'ration_24']);
    expect(items[0].item).toMatchObject({
      kind: 'ration', number: '33', assignedTo: 'u_aaron', assignedToName: 'Aaron',
    });
  });

  it('reads the drop-plan tab, resolving the site', () => {
    const csv = `${HDR}\nmedkit,06,,The Cairn,under the flat stone\n`;
    const { items, errors } = parseItemsCsv(csv, roster, checkpoints, []);
    expect(errors).toEqual([]);
    expect(items[0].item.placedAt).toEqual({
      checkpointId: 'cp_cairn', note: 'under the flat stone',
    });
  });

  it('keeps a leading zero, because it is what is printed on the card', () => {
    const csv = `${HDR}\nvoucher,06,,,\n`;
    const { items } = parseItemsCsv(csv, roster, checkpoints, []);
    expect(items[0].item.number).toBe('06');
    expect(items[0].docId).toBe('voucher_06');
    // "06" and "6" are different cards, and must not collide.
    expect(itemDocId('voucher', '6')).not.toBe(itemDocId('voucher', '06'));
  });

  it('takes a note with no site', () => {
    const csv = `${HDR}\nvoucher,9,,,handed out at the store\n`;
    const { items, errors } = parseItemsCsv(csv, roster, checkpoints, []);
    expect(errors).toEqual([]);
    expect(items[0].item.placedAt).toEqual({ note: 'handed out at the store' });
  });

  it('warns that a redeemed card stays spent, without blocking the re-import', () => {
    const existing = [{
      id: 'ration_33', kind: 'ration', number: '33',
      consumedAt: { toMillis: () => 1 } as never,
    }] as GameItem[];
    const csv = `${HDR}\nration,33,Aaron,,\n`;
    const { items, errors, warnings } = parseItemsCsv(csv, roster, checkpoints, existing);
    expect(errors).toEqual([]);
    expect(items).toHaveLength(1);
    expect(warnings.join(' ')).toMatch(/already been redeemed; it stays spent/);
  });

  const refusals: [string, string, RegExp][] = [
    ['an unknown kind', `${HDR}\nsnack,1,,,\n`, /kind "snack"/],
    ['a missing number', `${HDR}\nration,,Aaron,,\n`, /`number` is required/],
    ['a repeated card', `${HDR}\nration,33,,,\nration,33,,,\n`, /also appears on line 2/],
    ['an unknown player', `${HDR}\nration,33,Katniss,,\n`, /nobody in this game is called "Katniss"/],
    ['an unknown checkpoint', `${HDR}\nmedkit,1,,Nowhere,\n`, /no checkpoint named "Nowhere"/],
    ['an unknown column', 'kind,number,qty\nration,1,2\n', /Unknown column/],
    ['a missing required column', 'kind\nration\n', /Missing required column/],
    ['an empty file', `${HDR}\n`, /no item rows/],
  ];

  for (const [label, csv, pattern] of refusals) {
    it(`refuses ${label}, and writes nothing`, () => {
      const { items, errors } = parseItemsCsv(csv, roster, checkpoints, []);
      expect(errors.join(' ')).toMatch(pattern);
      // All-or-nothing. A half-imported registry makes #105's own check accuse honest
      // players, because their real card would read as never printed.
      expect(items).toEqual([]);
    });
  }

  it('holds back the whole file when one row of many is bad', () => {
    const csv = `${HDR}\nration,33,Aaron,,\nration,34,Katniss,,\nration,35,Payne,,\n`;
    const { items, errors } = parseItemsCsv(csv, roster, checkpoints, []);
    expect(errors).toHaveLength(1);
    expect(items).toEqual([]);
  });
});

describe('itemsToCsv', () => {
  it('round-trips through the importer', () => {
    const items: GameItem[] = [
      { id: 'ration_33', kind: 'ration', number: '33', assignedTo: 'u_aaron', assignedToName: 'Aaron' },
      { id: 'medkit_06', kind: 'medkit', number: '06', placedAt: { checkpointId: 'cp_cairn', note: 'flat stone' } },
    ];
    const { items: back, errors } = parseItemsCsv(
      itemsToCsv(items, checkpoints), roster, checkpoints, []
    );
    expect(errors).toEqual([]);
    expect(back.map((p) => p.docId).sort()).toEqual(['medkit_06', 'ration_33']);
    const medkit = back.find((p) => p.docId === 'medkit_06')!;
    expect(medkit.item.placedAt).toEqual({ checkpointId: 'cp_cairn', note: 'flat stone' });
  });

  it('carries the consumed state out, and ignores it coming back in', () => {
    const items: GameItem[] = [{
      id: 'trapkit_A7K2', kind: 'trapkit', number: 'A7K2',
      consumedAt: { toMillis: () => 1 } as never, consumedByName: 'Gus',
    }];
    const csv = itemsToCsv(items, checkpoints);
    expect(csv).toContain('Gus');
    const { items: back, errors } = parseItemsCsv(csv, roster, checkpoints, []);
    expect(errors).toEqual([]);
    // The plan doesn't know what happened during play, so the importer never writes it.
    expect(back[0].item).not.toHaveProperty('consumedAt');
    expect(back[0].item).not.toHaveProperty('consumedByName');
  });
});

describe('checkCard', () => {
  const registry: GameItem[] = [
    { id: 'ration_33', kind: 'ration', number: '33', assignedTo: 'u_aaron', assignedToName: 'Aaron' },
    { id: 'ration_35', kind: 'ration', number: '35' },
    { id: 'ration_24', kind: 'ration', number: '24', consumedAt: { toMillis: () => 1 } as never },
  ];

  it('says nothing at all when the GM never imported a registry', () => {
    expect(checkCard('ration', '33', 'u_aaron', [])).toBeNull();
  });

  it('says nothing when the registry has no cards of that kind', () => {
    expect(checkCard('medkit', '1', 'u_aaron', registry)).toBeNull();
  });

  it('says nothing when no number was submitted', () => {
    expect(checkCard('ration', '', 'u_aaron', registry)).toBeNull();
    expect(checkCard('ration', undefined, 'u_aaron', registry)).toBeNull();
  });

  it('passes a card held by the player it was issued to', () => {
    expect(checkCard('ration', '33', 'u_aaron', registry))
      .toEqual({ unregistered: false, assignedElsewhere: null, spent: false });
  });

  it('flags a number that was never printed', () => {
    expect(checkCard('ration', '99', 'u_aaron', registry)?.unregistered).toBe(true);
  });

  it('flags a card issued to someone else — a note, not a verdict', () => {
    // Bags get looted, so this is legitimate often enough that it must never auto-reject.
    expect(checkCard('ration', '33', 'u_payne', registry)?.assignedElsewhere).toBe('Aaron');
  });

  it('does not flag an unassigned card whoever submits it', () => {
    expect(checkCard('ration', '35', 'u_payne', registry)?.assignedElsewhere).toBeNull();
  });

  it('flags a card that is already spent', () => {
    expect(checkCard('ration', '24', 'u_aaron', registry)?.spent).toBe(true);
  });

  it('ignores surrounding whitespace, which is what a typed field produces', () => {
    expect(checkCard('ration', '  33 ', 'u_aaron', registry)?.unregistered).toBe(false);
  });
});

describe('rationForecast', () => {
  const registry: GameItem[] = [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `ration_${i}`, kind: 'ration' as const, number: String(i),
    })),
    { id: 'medkit_1', kind: 'medkit', number: '1' },
  ];

  it('counts only rations, and only the unspent ones', () => {
    const spent = registry.map((it, i) =>
      i < 4 && it.kind === 'ration' ? { ...it, consumedAt: { toMillis: () => 1 } as never } : it
    );
    expect(rationForecast(spent, 3)).toEqual({
      total: 10, spent: 4, available: 6, windowsRemaining: 2,
    });
  });

  it('reports no windows rather than infinity when nobody is alive', () => {
    expect(rationForecast(registry, 0).windowsRemaining).toBeNull();
  });

  it('rounds down — a window nobody can fully eat is not a window', () => {
    expect(rationForecast(registry, 4).windowsRemaining).toBe(2);
    expect(rationForecast(registry, 11).windowsRemaining).toBe(0);
  });
});
