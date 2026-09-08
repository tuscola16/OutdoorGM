import { describe, it, expect } from 'vitest';
import { ENTRY_PRESETS, presetById, buildPresetEntries, interpolate } from './entryPresets';
import { parseRunbookCsv, runbookToCsv } from './runbookCsv';
import type { Checkpoint, RunbookEntry } from '@shared/types';

/**
 * Contract tests for #107.
 *
 * The load-bearing one is the round trip at the bottom: a preset's output must survive the
 * #103 exporter and importer unchanged. Both are authoring paths onto the same collection,
 * and if a preset can emit a shape the importer rejects, the two have already drifted —
 * which is the exact failure (twelve siblings, three different fallback kinds) this item
 * exists to remove.
 */

const sites = [
  { id: 'cp_dam', name: 'The Old Dam' },
  { id: 'cp_cairn', name: 'The Cairn' },
  { id: 'cp_beach', name: 'The Isolated Beach' },
];

const checkpoints: Checkpoint[] = sites.map((s, i) => ({
  id: s.id, name: s.name, latitude: 43.63 + i / 1000, longitude: -71.43, radius: 20,
}));

const input = { message: 'Found: {site}. Take what is here.', slot: 3, priority: 2 };

describe('presets', () => {
  it('exposes every preset by id', () => {
    for (const p of ENTRY_PRESETS) expect(presetById(p.id)).toBe(p);
    expect(presetById('nope')).toBeUndefined();
  });

  it('interpolates the site name, which is the only thing that differs between rows', () => {
    expect(interpolate('Found: {site}, at {site}.', 'The Cairn'))
      .toBe('Found: The Cairn, at The Cairn.');
    expect(interpolate('No placeholder', 'The Cairn')).toBe('No placeholder');
  });
});

describe('cache preset', () => {
  const preset = presetById('cache')!;

  it('writes one entry per checkpoint, each named for its site', () => {
    const { entries, errors } = buildPresetEntries(preset, sites, input, []);
    expect(errors).toEqual([]);
    expect(entries.map((e) => e.entry.name)).toEqual([
      'Found: The Old Dam', 'Found: The Cairn', 'Found: The Isolated Beach',
    ]);
  });

  it('produces the Day 1 shape, with one consistent fallback kind', () => {
    const { entries } = buildPresetEntries(preset, sites, input, []);
    for (const p of entries) {
      expect(p.entry).toMatchObject({
        trigger: 'fixed-order', defaultNone: true, priority: 2, revealOnFire: 'triggerer',
      });
      // The base effect is never delivered under defaultNone, so it is `gm-notify` every
      // time — the hand-authored twelve drifted across three different kinds here.
      expect(p.entry.effect.kind).toBe('gm-notify');
      expect(p.entry.queueSlots).toHaveLength(1);
      expect(p.entry.queueSlots![0]).toMatchObject({ kind: 'boon' });
    }
  });

  it('gives the first arriver the interpolated text', () => {
    const { entries } = buildPresetEntries(preset, sites, input, []);
    expect(entries[1].entry.queueSlots![0]!.message).toBe('Found: The Cairn. Take what is here.');
  });

  it('refuses an empty message rather than replicating a silent no-op', () => {
    const { entries, errors } = buildPresetEntries(preset, sites, { ...input, message: '  ' }, []);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join(' ')).toMatch(/needs a message/);
    expect(entries).toEqual([]);
  });
});

describe('trap preset', () => {
  const preset = presetById('trap')!;

  it('leaves the slots before the chosen arriver empty', () => {
    const { entries, errors } = buildPresetEntries(
      preset, [sites[0]], { message: 'A snare!', slot: 4, priority: 5 }, []
    );
    expect(errors).toEqual([]);
    const slots = entries[0].entry.queueSlots!;
    expect(slots).toHaveLength(4);
    expect(slots.slice(0, 3)).toEqual([null, null, null]);
    expect(slots[3]).toMatchObject({ kind: 'hazard', message: 'A snare!' });
  });

  it('catches the first arriver when slot is 1', () => {
    const { entries } = buildPresetEntries(
      preset, [sites[0]], { message: 'A snare!', slot: 1, priority: 5 }, []
    );
    expect(entries[0].entry.queueSlots).toHaveLength(1);
  });

  it('refuses a slot below one', () => {
    const { entries, errors } = buildPresetEntries(
      preset, [sites[0]], { message: 'A snare!', slot: 0, priority: 5 }, []
    );
    expect(errors.join(' ')).toMatch(/whole number of 1 or more/);
    expect(entries).toEqual([]);
  });
});

describe('gear-drop preset', () => {
  const preset = presetById('gear-drop')!;

  it('is authored inert (#96) so it can be written before anyone has joined', () => {
    const { entries, errors } = buildPresetEntries(
      preset, [sites[0]], { message: 'A sponsor left you something.', slot: 1, priority: 4 }, []
    );
    expect(errors).toEqual([]);
    expect(entries[0].entry).toMatchObject({
      targeted: true, playerIds: [], revealOnFire: 'targeted', trigger: 'always-on',
    });
  });
});

describe('arrival-ping preset', () => {
  const preset = presetById('arrival-ping')!;

  it('needs no message — the GM gets the arrival either way', () => {
    const { entries, errors } = buildPresetEntries(
      preset, sites, { message: '', slot: 1, priority: 1 }, []
    );
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(3);
    expect(entries[0].entry.effect).toEqual({ kind: 'gm-notify' });
  });
});

describe('build-time guardrails', () => {
  const preset = presetById('cache')!;

  it('refuses an empty selection', () => {
    const { entries, errors } = buildPresetEntries(preset, [], input, []);
    expect(errors.join(' ')).toMatch(/at least one checkpoint/);
    expect(entries).toEqual([]);
  });

  it('refuses a negative priority', () => {
    const { errors } = buildPresetEntries(preset, sites, { ...input, priority: -1 }, []);
    expect(errors.join(' ')).toMatch(/whole number of 0 or more/);
  });

  it('warns about a duplicate name without blocking it', () => {
    const existing = [{
      id: 'e1', checkpointId: 'cp_dam', name: 'Found: The Old Dam', priority: 9,
      trigger: 'fixed-order', effect: { kind: 'boon', message: 'x' },
    }] as unknown as RunbookEntry[];
    const { entries, errors, warnings } = buildPresetEntries(preset, sites, input, existing);
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(3);
    expect(warnings.join(' ')).toMatch(/already have an entry with this name/);
  });

  it('warns about a priority tie, which resolves by creation order', () => {
    const existing = [{
      id: 'e1', checkpointId: 'cp_cairn', name: 'Something else', priority: 2,
      trigger: 'always-on', effect: { kind: 'hazard', message: 'x' },
    }] as unknown as RunbookEntry[];
    const { errors, warnings } = buildPresetEntries(preset, sites, input, existing);
    expect(errors).toEqual([]);
    expect(warnings.join(' ')).toMatch(/already have an entry at priority 2/);
  });
});

describe('presets round-trip through the #103 CSV', () => {
  it('every preset emits a shape the importer accepts back unchanged', () => {
    for (const preset of ENTRY_PRESETS) {
      const { entries, errors } = buildPresetEntries(
        preset, sites, { message: 'Text for {site}.', slot: 2, priority: 3 }, []
      );
      expect(errors, preset.id).toEqual([]);

      // Give them ids the exporter can key on, as Firestore would.
      const written = entries.map((p, i) => ({ id: `gen${i}`, ...p.entry })) as RunbookEntry[];
      const csv = runbookToCsv(written, checkpoints);
      const reparsed = parseRunbookCsv(csv, checkpoints);

      expect(reparsed.errors, `${preset.id} failed to re-import`).toEqual([]);
      expect(reparsed.entries).toHaveLength(entries.length);

      for (let i = 0; i < entries.length; i++) {
        const before = entries[i].entry;
        const after = reparsed.entries[i].entry;
        expect(after.checkpointId).toBe(before.checkpointId);
        expect(after.name).toBe(before.name);
        expect(after.trigger).toBe(before.trigger);
        expect(after.priority).toBe(before.priority);
        expect(after.effect.kind).toBe(before.effect.kind);
        expect(after.queueSlots ?? []).toEqual(before.queueSlots ?? []);
        expect(after.revealOnFire).toBe(before.revealOnFire);
        expect(!!after.targeted).toBe(!!before.targeted);
        expect(!!after.defaultNone).toBe(!!before.defaultNone);
      }
    }
  });
});
