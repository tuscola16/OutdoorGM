/**
 * Role predicates (ROADMAP #109) — the `functions/` mirror of `common/roles.ts`.
 *
 * `functions/` is a separate package and cannot import the shared `common/`, so these are
 * duplicated deliberately, the same way `TRAP_COARRIVAL_WINDOW_MS` and the geofence's
 * `RunbookEntry` shape are. **The two files must agree**; if one changes, change both.
 *
 * Why they exist at all: `role !== 'gm'` was this codebase's definition of "is a player" in
 * about fifteen places, written when there were exactly two roles. Every one of them would
 * have silently admitted crew — a never-playing helper would have counted toward the living,
 * been sent player broadcasts and ration reminders, tripped checkpoints, and been eligible
 * to be **crowned the winner**. A predicate makes that impossible by construction rather
 * than by everyone remembering.
 */

/**
 * Is this member a **tribute** — someone playing the game?
 *
 * True for `player`; false for `gm` and `crew`. The test for: counted alive, eligible to
 * win, tracked, geofenced, fed, sent player broadcasts, listed in the roster.
 *
 * A missing role reads as `player`, matching legacy member docs.
 */
export function isPlayerRole(role: unknown): boolean {
  return role == null || role === 'player';
}

/** Is this member a Game Master? */
export function isGmRole(role: unknown): boolean {
  return role === 'gm';
}

/** Is this member crew — present from setup, never playing, holding the run sheet? */
export function isCrewRole(role: unknown): boolean {
  return role === 'crew';
}
