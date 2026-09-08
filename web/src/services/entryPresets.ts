import type { RunbookEntry, RunbookEffect } from '@shared/types';
import { firesSilently } from '@shared/common/runbook';

/**
 * Runbook entry presets and bulk authoring (ROADMAP #107).
 *
 * **Twelve of Day 1's thirty-three entries are the same entry twelve times** — `fixed-order`,
 * `defaultNone`, `revealOnFire: 'triggerer'`, priority 2, one flavour line each — typed one
 * at a time between 19:46 and 20:13 the night before. The hand-authoring shows in the
 * result: among those near-identical siblings, some fall back to `gm-notify`, some to
 * `notify`, and one is a `notify` with **no message at all**, which is a silent no-op
 * nobody intended.
 *
 * A preset applied across a multi-select of checkpoints collapses that hour *and* removes
 * the drift, because there is only one template to get right. The `trap 5` entry authored
 * at 14:02 during live play is the other case this serves: one checkpoint, one click.
 *
 * **Presets are client-side templates, not stored documents.** They emit ordinary
 * `RunbookEntry` docs — exactly what the editor writes — so there is no second authoring
 * surface to keep in step, and an entry a preset made is indistinguishable afterwards from
 * one typed by hand. That is deliberate: a GM must be able to open any of them and edit it.
 */

/** What a preset needs from the GM before it can build anything. */
export interface PresetField {
  key: 'message' | 'slot' | 'priority';
  label: string;
  hint?: string;
}

export interface EntryPreset {
  id: string;
  label: string;
  /** One line, shown under the label — what this preset is *for*, not what it sets. */
  blurb: string;
  fields: PresetField[];
  defaults: { message?: string; slot?: number; priority?: number };
  /** The entry name written for a given site, before de-duplication. */
  nameFor(site: string): string;
  build(input: PresetInput): Omit<RunbookEntry, 'id' | 'createdAt'>;
}

export interface PresetInput {
  checkpointId: string;
  /** The checkpoint's name, for `{site}` interpolation. */
  site: string;
  message: string;
  slot: number;
  priority: number;
}

/** Substitute `{site}` — the one thing that differs between twelve otherwise identical rows. */
export function interpolate(template: string, site: string): string {
  return template.replace(/\{site\}/g, site);
}

/**
 * The presets, each drawn from a shape Day 1 actually authored by hand.
 *
 * Deliberately few. A preset earns its place by having been typed out more than once in a
 * real game; a library of speculative templates would be its own maintenance burden and
 * would push the genuinely common ones down a list.
 */
export const ENTRY_PRESETS: EntryPreset[] = [
  {
    id: 'cache',
    label: 'Cache site — first arriver takes it',
    blurb:
      'The twelve-times entry. The first player to reach the site gets the drop and the ' +
      'marker sticks on their map; everyone after them finds nothing.',
    fields: [{ key: 'message', label: 'What the finder is told', hint: 'Use {site} for the checkpoint name.' }],
    defaults: { message: 'Found: {site}. Take what is here.', priority: 2 },
    nameFor: (site) => `Found: ${site}`,
    build: ({ checkpointId, site, message, priority }) => ({
      checkpointId,
      name: `Found: ${site}`,
      priority,
      trigger: 'fixed-order',
      // With `defaultNone` the entry-level effect is never delivered — it only drives the
      // pin colour. `gm-notify` is the honest kind for that, and picking it once here is
      // what stops the three-way drift the hand-authored twelve ended up with.
      defaultNone: true,
      effect: { kind: 'gm-notify' },
      queueSlots: [{ kind: 'boon', message: interpolate(message, site) }],
      revealOnFire: 'triggerer',
    }),
  },
  {
    id: 'trap',
    label: 'Trap on the Nth arriver',
    blurb:
      'Nothing happens until the chosen arriver walks in — the Traps tab\'s "give to person ' +
      'number" column, as one entry.',
    fields: [
      { key: 'message', label: 'What the victim is told' },
      { key: 'slot', label: 'Which arriver', hint: '1 = the first person to reach the site.' },
    ],
    defaults: { message: '', slot: 3, priority: 5 },
    nameFor: (site) => `Trap: ${site}`,
    build: ({ checkpointId, site, message, slot, priority }) => ({
      checkpointId,
      name: `Trap: ${site}`,
      priority,
      trigger: 'fixed-order',
      defaultNone: true,
      effect: { kind: 'hazard' },
      // Sparse up to the chosen ordinal: everyone before the Nth arriver gets nothing.
      queueSlots: [
        ...Array<RunbookEffect | null>(Math.max(0, slot - 1)).fill(null),
        { kind: 'hazard', message: interpolate(message, site) },
      ],
      revealOnFire: 'none',
    }),
  },
  {
    id: 'gear-drop',
    label: 'Targeted gear drop',
    blurb:
      'A drop meant for named players. Authored inert (#96) — it fires for nobody until you ' +
      'assign them, which is what lets you write it before anyone has joined.',
    fields: [{ key: 'message', label: 'What the recipient is told' }],
    defaults: { message: 'A sponsor has left something for you at {site}.', priority: 4 },
    nameFor: (site) => `Drop: ${site}`,
    build: ({ checkpointId, site, message, priority }) => ({
      checkpointId,
      name: `Drop: ${site}`,
      priority,
      trigger: 'always-on',
      effect: { kind: 'boon', message: interpolate(message, site) },
      targeted: true,
      playerIds: [],
      revealOnFire: 'targeted',
    }),
  },
  {
    id: 'arrival-ping',
    label: 'Tell me when someone gets here',
    blurb:
      'A GM-only notice on arrival, and nothing on the player\'s screen. Since #83 a bare ' +
      'crossing is silent, so this is how a site pushes without the player knowing.',
    fields: [],
    defaults: { priority: 1 },
    nameFor: (site) => `Arrival: ${site}`,
    build: ({ checkpointId, site, message, priority }) => ({
      checkpointId,
      name: `Arrival: ${site}`,
      priority,
      trigger: 'always-on',
      effect: message.trim() === ''
        ? { kind: 'gm-notify' }
        : { kind: 'gm-notify', message: interpolate(message, site) },
      revealOnFire: 'none',
    }),
  },
];

export function presetById(id: string): EntryPreset | undefined {
  return ENTRY_PRESETS.find((p) => p.id === id);
}

export interface PreparedPresetEntry {
  checkpointId: string;
  site: string;
  entry: Omit<RunbookEntry, 'id' | 'createdAt'>;
}

export interface PresetBuildResult {
  entries: PreparedPresetEntry[];
  /** Fatal — nothing is written while any of these stand. */
  errors: string[];
  warnings: string[];
}

/**
 * Build one entry per selected checkpoint.
 *
 * **All-or-nothing**, matching the CSV importers, and validated by the same
 * `firesSilently` rule they use — a bulk apply is precisely where a template with an empty
 * message would be replicated twelve times in one click, which is the defect this item
 * exists to remove rather than automate.
 */
export function buildPresetEntries(
  preset: EntryPreset,
  sites: readonly { id: string; name: string }[],
  input: { message: string; slot: number; priority: number },
  existing: readonly RunbookEntry[]
): PresetBuildResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (sites.length === 0) errors.push('Pick at least one checkpoint.');

  if (!Number.isInteger(input.priority) || input.priority < 0) {
    errors.push('Priority must be a whole number of 0 or more.');
  }
  if (preset.fields.some((f) => f.key === 'slot')) {
    if (!Number.isInteger(input.slot) || input.slot < 1) {
      errors.push('The arriver number must be a whole number of 1 or more.');
    }
  }

  const entries: PreparedPresetEntry[] = [];
  for (const site of sites) {
    const entry = preset.build({
      checkpointId: site.id,
      site: site.name,
      message: input.message,
      slot: input.slot,
      priority: input.priority,
    });

    // The entry-level effect is only delivered when `defaultNone` is off; a slot effect
    // always is. Both go through the same rule the importer uses.
    if (firesSilently(entry.effect, !entry.defaultNone)) {
      errors.push(`"${site.name}": a ${entry.effect.kind} with no message would fire silently.`);
      continue;
    }
    for (const slot of entry.queueSlots ?? []) {
      if (slot && firesSilently(slot)) {
        errors.push(`"${site.name}": the arriver's ${slot.kind} needs a message.`);
      }
    }

    entries.push({ checkpointId: site.id, site: site.name, entry });
  }

  // A preset writes ordinary `addDoc` entries, so applying the same one twice really would
  // produce twins — and the geofence would then resolve between them by priority, with the
  // tie broken by creation order. Not fatal (a second cache at one site is a legitimate
  // design), but never silent.
  const existingNames = new Set(existing.map((e) => `${e.checkpointId} ${e.name}`));
  const dupes = entries.filter((p) => existingNames.has(`${p.checkpointId} ${p.entry.name}`));
  if (dupes.length > 0) {
    warnings.push(
      `${dupes.length} site(s) already have an entry with this name and will get a second one ` +
      `(${dupes.slice(0, 4).map((d) => d.site).join(', ')}${dupes.length > 4 ? '…' : ''}).`
    );
  }

  // Priority ties on one checkpoint resolve by creation order, same caveat the importer
  // raises — worth saying when a preset is dropped onto a site that already has entries.
  const clashes = entries.filter((p) =>
    existing.some((e) => e.checkpointId === p.checkpointId && e.priority === p.entry.priority)
  );
  if (clashes.length > 0) {
    warnings.push(
      `${clashes.length} site(s) already have an entry at priority ${input.priority}. ` +
      `Ties break by creation order — raise it if this should win.`
    );
  }

  if (errors.length > 0) return { entries: [], errors, warnings };
  return { entries, errors, warnings };
}
