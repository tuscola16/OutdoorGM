import type { RunbookEntry } from '../types';

/**
 * ROADMAP #96: is this entry **inert** — meant to be player-targeted, but with nobody
 * assigned yet, so it fires for nobody?
 *
 * Pure and shared (`@/common/runbook` on mobile, `@shared/common/runbook` on web) so both
 * GM surfaces and the Start preflight agree with `entryTargetsPlayer` in
 * `functions/src/geofence.ts`. That agreement is the whole point: this state used to be
 * unrepresentable, and the previous behaviour of an unassigned targeted entry was to fire
 * for *everyone* — the exact opposite of what a GM authoring it intended.
 *
 * `targeted` absent = legacy, where `playerIds` alone decided; such an entry is never inert.
 */
export function isInertEntry(e: Pick<RunbookEntry, 'targeted' | 'playerIds'>): boolean {
  return e.targeted === true && !(Array.isArray(e.playerIds) && e.playerIds.length > 0);
}

/**
 * ROADMAP #103/#107: would this effect fire **silently**?
 *
 * A deliverable effect with no message is a no-op nobody intended — Day 1 shipped one by
 * accident, a `notify` whose text was never filled in, sitting among twelve near-identical
 * hand-typed siblings. The CSV importer rejects it and the preset builder refuses to emit
 * it, and they agree here rather than each carrying their own copy of the rule.
 *
 * Two exemptions, both real:
 * - **`gm-notify`** — the GM gets the arrival either way, so its message is genuinely
 *   optional.
 * - **`defaultNone`** (the caller passes `deliverable: false`) — the entry-level effect is
 *   stored but never sent; it only drives the pin colour, which is exactly the shape a
 *   fixed-order cache site uses, with all the real text down in the slots.
 */
export function firesSilently(
  effect: Pick<RunbookEntry['effect'], 'kind' | 'message'>,
  deliverable = true
): boolean {
  if (!deliverable) return false;
  if (effect.kind === 'gm-notify') return false;
  return !effect.message || effect.message.trim() === '';
}
