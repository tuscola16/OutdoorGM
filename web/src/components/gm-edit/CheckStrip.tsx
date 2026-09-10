import { useState } from 'react';
import type { StorylineGroup } from '@/services/storylines';
import { sectionLabel } from './styles';
import type { Issue } from '@shared/common/storylineChecks';

/**
 * The bottom check strip (ROADMAP #117) — the chronology checks, per storyline.
 *
 * These are the reason a GM opens a storyline before game day. All three primary checks are
 * defects from the 2026-09-06 game: stations announced that never opened, a site revealed
 * 78 minutes before it went live, and an entry authored as a hazard whose text read as an
 * announcement — which landed on a real player as damage.
 *
 * **Advisory only.** Nothing here blocks a save; three of the checks are heuristics over free
 * text and coordinates, and a false positive that refused a write would be worse than the
 * defect it guards.
 */
export function CheckStrip({
  groups, issuesByGroup, onSelect,
}: {
  groups: StorylineGroup[];
  issuesByGroup: Map<string, Issue[]>;
  onSelect: (entryId: string) => void;
}) {
  const [open, setOpen] = useState(true);

  const withIssues = groups
    .map((g) => ({ group: g, issues: issuesByGroup.get(g.id) ?? [] }))
    .filter((x) => x.issues.length > 0);

  const total = withIssues.reduce((n, x) => n + x.issues.length, 0);

  if (total === 0) {
    return (
      <div
        style={{
          borderTop: '1px solid var(--border)',
          background: '#141414',
          padding: '7px 14px',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 9,
        }}
      >
        <span style={{ ...sectionLabel, color: 'var(--moss)' }}>Chronology check</span>
        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
          Nothing to flag — every announced site has something that opens it, and no reveal
          runs far ahead of its window.
        </span>
      </div>
    );
  }

  return (
    <div
      style={{
        borderTop: '1px solid var(--border)',
        background: '#141414',
        flexShrink: 0,
        maxHeight: open ? 190 : 34,
        overflowY: 'auto',
      }}
    >
      <div
        onClick={() => setOpen((o) => !o)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 9,
          padding: '8px 14px',
          cursor: 'pointer',
          position: 'sticky',
          top: 0,
          background: '#141414',
        }}
      >
        <span style={{ fontSize: 10, color: 'var(--hazard)' }}>{open ? '▾' : '▸'}</span>
        <span style={{ ...sectionLabel, color: 'var(--hazard)' }}>
          Chronology check · {total} issue{total === 1 ? '' : 's'}
        </span>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          advisory — nothing here blocks a save
        </span>
      </div>

      {open && (
        <div style={{ display: 'flex', gap: 10, padding: '0 14px 12px', flexWrap: 'wrap' }}>
          {withIssues.map(({ group, issues }) => (
            <div
              key={group.id}
              style={{
                flex: '1 1 300px',
                minWidth: 280,
                border: '1px solid rgba(232,64,42,.35)',
                borderRadius: 8,
                padding: '9px 11px',
                background: 'rgba(232,64,42,.05)',
              }}
            >
              <div
                style={{
                  ...sectionLabel,
                  color: group.hex,
                  marginBottom: 6,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span style={{ width: 7, height: 7, borderRadius: 999, background: group.hex }} />
                {group.name} · {issues.length} issue{issues.length === 1 ? '' : 's'}
              </div>
              {issues.map((i, n) => (
                <div
                  key={n}
                  style={{
                    display: 'flex',
                    gap: 7,
                    alignItems: 'flex-start',
                    padding: '4px 0',
                    fontSize: 11.5,
                    lineHeight: 1.5,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span style={{ color: i.severity === 'warn' ? 'var(--hazard)' : 'var(--text-muted)' }}>
                    {i.severity === 'warn' ? '⚠' : '◇'}
                  </span>
                  <span style={{ flex: 1 }}>
                    {i.message}
                    {i.entryIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onSelect(i.entryIds[0])}
                        style={{
                          marginLeft: 6,
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--accent)',
                          fontSize: 11,
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        open →
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
