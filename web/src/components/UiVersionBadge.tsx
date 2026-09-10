import { useLocation, useNavigate } from 'react-router-dom';
import { otherVersion, useUiVersionState } from '@/services/uiVersion';

/**
 * A corner badge naming the build on screen, with one click to the other (ROADMAP #117).
 *
 * Shown only once a version has been chosen via `?ui=`, so a GM running a real game never
 * meets it. Two windows open on the same game, one legacy and one next, is the intended
 * use — session storage keeps them apart (see `uiVersion.ts`).
 */
export function UiVersionBadge() {
  const { version, explicit } = useUiVersionState();
  const location = useLocation();
  const navigate = useNavigate();

  if (!explicit) return null;

  const next = otherVersion(version);
  const isNext = version === 'next';

  function flip() {
    const params = new URLSearchParams(location.search);
    params.set('ui', next);
    navigate({ pathname: location.pathname, search: `?${params}` }, { replace: true });
  }

  return (
    <button
      type="button"
      onClick={flip}
      title={`Showing the ${isNext ? '#117 redesign' : 'current'} build — click for the other`}
      style={{
        position: 'fixed',
        right: 12,
        bottom: 12,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '5px 10px',
        borderRadius: 999,
        border: `1px solid ${isNext ? 'var(--primary)' : 'var(--border)'}`,
        background: isNext ? 'rgba(212,137,63,.16)' : 'var(--surface)',
        color: isNext ? 'var(--primary)' : 'var(--text-secondary)',
        font: "700 10.5px 'JetBrains Mono', ui-monospace, monospace",
        letterSpacing: 0.6,
        opacity: 0.9,
      }}
    >
      {isNext ? 'NEW · #117' : 'CURRENT'}
      <span style={{ opacity: 0.6, fontWeight: 500 }}>⇄ {next === 'next' ? 'new' : 'current'}</span>
    </button>
  );
}
