import { useNavigate, useParams } from 'react-router-dom';

/**
 * The #117 GM edit view — storylines over a timeline (5a) and an inline-edit table (7a).
 *
 * **Placeholder.** The build plan is [PLAN_117.md](../../../PLAN_117.md); this screen is
 * Phase 1's landing site and is deliberately empty until then. It exists now so the
 * `?ui=next` switch can be exercised end-to-end before there is anything behind it — see
 * `services/uiVersion.ts`.
 *
 * Reached only via `?ui=next`; `?ui=legacy` (the default) keeps `RunbookScreen`.
 */
export function GmEditScreen() {
  const { gameId } = useParams<{ gameId: string }>();
  const navigate = useNavigate();

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          padding: '12px 20px',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <button
          className="btn btn--ghost"
          style={{ padding: '6px 12px' }}
          onClick={() => navigate(`/games/${gameId}`)}
        >
          ← Game
        </button>
        <div style={{ fontSize: 18, fontWeight: 800 }}>GM edit view</div>
      </header>

      <div
        style={{
          flex: 1,
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          textAlign: 'center',
          color: 'var(--text-secondary)',
        }}
      >
        <div style={{ maxWidth: 520, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>
            Not built yet — this is the #117 landing site.
          </div>
          <p style={{ fontSize: 13, lineHeight: 1.6, margin: 0 }}>
            The storyline timeline and the inline-edit table arrive in Phase 1 of{' '}
            <code>PLAN_117.md</code>. The version switch itself is live: the badge in the
            corner flips between this and the current runbook, on the same game.
          </p>
        </div>
      </div>
    </div>
  );
}
