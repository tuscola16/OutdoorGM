import type { UserRole } from '../types';

/**
 * Role predicates (ROADMAP #109).
 *
 * **This file exists because `role !== 'gm'` was the app's definition of "is a player" in
 * about fifteen places.** Every one of them was written when there were exactly two roles,
 * and every one would have silently admitted crew — meaning a never-playing helper would
 * have counted toward the living, received player broadcasts and ration reminders, tripped
 * checkpoints, and, at the end, been eligible to be **crowned the winner**.
 *
 * So the audit the roadmap called for is expressed as a predicate rather than as care: with
 * one definition of "counts as a tribute", a fourth role added later cannot quietly inherit
 * player semantics from an inverted GM check.
 *
 * `functions/` cannot import from here (it is a separate package with its own tsconfig), so
 * it mirrors these in `functions/src/roles.ts`. The two must agree; both say so.
 */

/**
 * Is this member a **tribute** — someone who is playing the game?
 *
 * True for `player`. False for `gm` and for `crew`. This is the test for: counted alive,
 * eligible to win, tracked, geofenced, fed, sent player broadcasts, listed in the roster.
 *
 * A missing role reads as `player`, matching every legacy member doc written before roles
 * were stored — those are all players.
 */
export function isPlayerRole(role: UserRole | string | undefined | null): boolean {
  return role == null || role === 'player';
}

/** Is this member a Game Master? The one role that may change the game. */
export function isGmRole(role: UserRole | string | undefined | null): boolean {
  return role === 'gm';
}

/**
 * Is this member **crew** — present from setup, never playing, and holding the run sheet
 * rather than the map?
 *
 * The workbook has a whole tab ("Gus-only Cadence") that is nothing but the run sheet
 * filtered to one person, and the main cadence tab splits rows between two names in a
 * "Responsible Party" column. The crew *were* in the app on Day 1 — as GMs, which handed
 * each of them elimination, `fireRunbookEntry` and the entire runbook to run a voucher site.
 */
export function isCrewRole(role: UserRole | string | undefined | null): boolean {
  return role === 'crew';
}
