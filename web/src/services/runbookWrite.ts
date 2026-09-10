import { deleteField } from 'firebase/firestore';
import type {
  ObligationSpec, RunbookEffect, RunbookEntry, RunbookRevealScope, RunbookTriggerType,
  TimedBound,
} from '@shared/types';

/**
 * The one place a runbook entry is turned into a Firestore payload (ROADMAP #117).
 *
 * Extracted verbatim from `EntryEditor.save()`, where it had accumulated several pieces of
 * correctness that are not obvious and are expensive to rediscover:
 *
 * - **`deleteField()` on update, `undefined` on create.** Trigger-specific fields have to be
 *   actively removed when the trigger changes, but `deleteField()` cannot appear in a
 *   non-merging create, so the create path filters `undefined` out instead.
 * - **#104**: an obligation is dropped unless the effect actually lands on one player.
 * - **#97**: an unarmed trap kit is unplaced and inert, and must stay that way.
 * - **#96**: `targeted: true` with an empty `playerIds` is a legitimate INERT state, not an
 *   error. The old "pick at least one player" guard is gone deliberately.
 *
 * Both the legacy `EntryEditor` and the #117 inline row call this, so the two authoring
 * surfaces cannot drift while they coexist behind `?ui=`.
 */

export interface EntryForm {
  checkpointId: string;
  name: string;
  priority: number;
  trigger: RunbookTriggerType;
  effect: RunbookEffect;
  slots: (RunbookEffect | null)[];
  defaultNone: boolean;
  startAt: TimedBound;
  endAt: TimedBound;
  targeted: boolean;
  playerIds: string[];
  revealOnFire: RunbookRevealScope;
  trapKitCode: string | null;
  maxVictims: number;
  storylineIds?: string[];
}

/** #104: can this effect put someone on a clock? Only if it lands on exactly one player. */
export function canCarryObligation(e: Pick<RunbookEffect, 'kind' | 'audience'>): boolean {
  if (e.kind === 'gm-notify') return false;
  if (e.kind === 'notify' && e.audience === 'all-players') return false;
  return true;
}

export function cleanEffect(e: RunbookEffect): RunbookEffect {
  const out: RunbookEffect = { kind: e.kind };
  if (e.kind !== 'gm-notify' && e.message?.trim()) out.message = e.message.trim();
  if (e.kind === 'notify' && e.audience === 'all-players') out.audience = 'all-players';
  // #104: an obligation only survives on an effect that actually reaches one player. A
  // `gm-notify` hits nobody and an `all-players` broadcast has no single player to hold to a
  // deadline, so the field is dropped rather than stored where the server would ignore it.
  if (e.obligation && canCarryObligation(out)) {
    const o = e.obligation;
    const spec: ObligationSpec = {
      kind: o.kind,
      withinMinutes: Math.max(1, Math.round(Number(o.withinMinutes) || 0)),
    };
    if (o.kind === 'reach' && o.checkpointId) spec.checkpointId = o.checkpointId;
    if (o.kind === 'rations') {
      spec.requiredCount = Math.max(1, Math.round(Number(o.requiredCount) || 1));
    }
    // A `reach` obligation with nowhere to reach can only ever expire, so it is not saved.
    if (spec.kind !== 'reach' || spec.checkpointId) out.obligation = spec;
  }
  return out;
}

export function cleanBound(b: TimedBound): TimedBound {
  if (b.kind === 'time') {
    return { kind: 'time', atMinute: Math.max(0, Math.round(b.atMinute ?? 0)) };
  }
  return { kind: b.kind };
}

/**
 * Build the write payload.
 *
 * `existing` is the entry being edited, or `null` for a create — it decides `deleteField()`
 * versus `undefined`, and whether an already-armed kit's placement is left alone.
 */
export function buildEntryPayload(
  form: EntryForm,
  existing: RunbookEntry | null
): Record<string, unknown> {
  const isKit = !!form.trapKitCode;
  const armed = !!existing?.armedAt;

  const base: Record<string, unknown> = {
    checkpointId: form.checkpointId,
    name: form.name.trim(),
    priority: Math.round(Number(form.priority) || 0),
    trigger: form.trigger,
    effect: cleanEffect(form.effect),
    // #80: who may trip it, and whether firing puts the checkpoint on their map.
    // #96: `targeted` carries the intent even while the list is empty.
    targeted: form.targeted,
    playerIds: form.targeted ? form.playerIds : null,
    revealOnFire: form.revealOnFire,
  };

  // #117: tags are always written, so clearing the last one actually clears it. An empty
  // array is meaningful ("Untagged"), which is why this is not conditional.
  if (form.storylineIds) base.storylineIds = form.storylineIds;

  // #97: an UNARMED kit is inert and unplaced — it has no site until a player stands
  // somewhere and enters the code, and it must not fire in the meantime. `armPlayerTrap`
  // stamps the site and clears `targeted` when it deploys, so this only ever describes the
  // pre-deployment state; an already-armed kit's placement is left alone.
  if (isKit) {
    base.trapKitCode = form.trapKitCode;
    base.maxVictims = Math.max(1, Math.round(Number(form.maxVictims) || 1));
    if (!armed) {
      base.targeted = true;
      base.playerIds = [];
      base.checkpointId = existing ? deleteField() : undefined;
    }
  } else if (existing?.trapKitCode) {
    base.trapKitCode = deleteField();
    base.maxVictims = deleteField();
  }

  // Trigger-specific fields: set the relevant ones, clear the rest on update.
  if (form.trigger === 'fixed-order') {
    base.queueSlots = form.slots.map((s) => (s ? cleanEffect(s) : null));
    base.defaultNone = form.defaultNone;
  } else {
    base.queueSlots = existing ? deleteField() : undefined;
    base.defaultNone = existing ? deleteField() : undefined;
  }

  if (form.trigger === 'timed') {
    base.startAt = cleanBound(form.startAt);
    base.endAt = cleanBound(form.endAt);
  } else {
    base.startAt = existing ? deleteField() : undefined;
    base.endAt = existing ? deleteField() : undefined;
  }

  return base;
}

/** Strip the `undefined` placeholders a create can't carry. */
export function forCreate(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined));
}

/** Seed a form from an entry, or from scratch for a new one. */
export function formFromEntry(
  entry: RunbookEntry | null,
  fallbackCheckpointId: string,
  storylineIds: string[] = []
): EntryForm {
  return {
    checkpointId: entry?.checkpointId ?? fallbackCheckpointId,
    name: entry?.name ?? '',
    priority: entry?.priority ?? 0,
    trigger: entry?.trigger ?? 'always-on',
    effect: entry?.effect ?? { kind: 'notify' },
    slots: entry?.queueSlots ?? [],
    defaultNone: entry?.defaultNone ?? false,
    startAt: entry?.startAt ?? { kind: 'game-start' },
    endAt: entry?.endAt ?? { kind: 'game-end' },
    // #96: the flag is the source of truth; the list length is the legacy fallback for
    // entries saved before it existed.
    targeted: entry?.targeted === true || (entry?.playerIds ?? []).length > 0,
    playerIds: entry?.playerIds ?? [],
    revealOnFire: entry?.revealOnFire ?? 'none',
    trapKitCode: entry?.trapKitCode ?? null,
    maxVictims: entry?.maxVictims ?? 1,
    storylineIds: entry?.storylineIds ?? storylineIds,
  };
}
