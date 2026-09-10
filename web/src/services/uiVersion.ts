import { useSearchParams } from 'react-router-dom';

/**
 * Which build of a redesigned screen to render (ROADMAP #117).
 *
 * `legacy` is what ships today; `next` is the #117 GM edit view. The switch exists so the
 * two can be compared **in place, on the same URL and the same game**, rather than by
 * deploying one and remembering what the other looked like.
 */
export type UiVersion = 'legacy' | 'next';

const PARAM = 'ui';
const KEY = 'og.ui.version';

/** `?ui=` spellings accepted, so a typo shows the old screen rather than a blank one. */
const NEXT = new Set(['next', 'new', '2']);
const LEGACY = new Set(['legacy', 'old', '1']);

/**
 * Session storage, deliberately **not** local storage.
 *
 * The whole point is two windows side by side — one legacy, one next, same game. Local
 * storage is shared across tabs and would snap both to whichever was set last, which is
 * exactly the comparison this is for. Session storage is per-tab, so each window keeps the
 * version it was opened with.
 */
function readStored(): UiVersion | null {
  try {
    const v = sessionStorage.getItem(KEY);
    return v === 'next' || v === 'legacy' ? v : null;
  } catch {
    return null; // private window, blocked site data — fall through to the default
  }
}

function writeStored(v: UiVersion): void {
  try {
    sessionStorage.setItem(KEY, v);
  } catch {
    /* nothing to do; the param still governs this render */
  }
}

/**
 * Resolve the active UI version.
 *
 * `?ui=next` / `?ui=legacy` wins and is remembered for the rest of the tab's session, so
 * following an in-app link doesn't silently drop you back to the other build. With no
 * param, the remembered value applies; with neither, **legacy** — the redesign is opt-in
 * until #117 lands, so nobody running a real game meets a half-built screen.
 */
export function useUiVersion(): UiVersion {
  return useUiVersionState().version;
}

/**
 * As `useUiVersion`, plus whether the version was *chosen* (by param or by an earlier
 * choice this session) rather than merely defaulted. The switcher badge keys off that, so a
 * GM who has never touched `?ui=` never sees it.
 */
export function useUiVersionState(): { version: UiVersion; explicit: boolean } {
  const [params] = useSearchParams();
  const raw = (params.get(PARAM) ?? '').trim().toLowerCase();

  if (NEXT.has(raw)) {
    writeStored('next');
    return { version: 'next', explicit: true };
  }
  if (LEGACY.has(raw)) {
    writeStored('legacy');
    return { version: 'legacy', explicit: true };
  }
  const stored = readStored();
  return { version: stored ?? 'legacy', explicit: stored !== null };
}

/** The `?ui=` value that flips to the other build, for the switcher link. */
export function otherVersion(v: UiVersion): UiVersion {
  return v === 'next' ? 'legacy' : 'next';
}
