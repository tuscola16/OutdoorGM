import { useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, Collections } from '@/services/firebase';
import { Modal } from '@/components/Modal';
import { downloadCsv } from '@/services/csv';
import { toCsv } from '@/services/csv';
import type { GameSummary } from '@shared/types';

/**
 * The after-action report (ROADMAP #112).
 *
 * Day 1 planned 210 minutes and ran 87. No deaths for 46 minutes, then eleven in 41. Four
 * of six ration windows never happened; voucher sites 3, 4 and 5 never opened; the second
 * gear drop and the whole end-game never ran.
 *
 * **This screen leads with the zeros**, because a zero is exactly what you cannot see by
 * scrolling a feed of things that happened — and the zeros are what the workbook's Drop
 * Plan tab was trying to predict. Everything else is context for them.
 */
export function SummaryModal({
  gameId, gameName, onClose,
}: {
  gameId: string;
  gameName: string;
  onClose: () => void;
}) {
  const [report, setReport] = useState<GameSummary | null | undefined>(undefined);

  useEffect(() => {
    return onSnapshot(
      doc(db, Collections.GAMES, gameId, Collections.SUMMARY, 'report'),
      (snap) => setReport(snap.exists() ? (snap.data() as GameSummary) : null),
      (err) => { console.error('[SummaryModal] listener error', err); setReport(null); }
    );
  }, [gameId]);

  const neverFired = useMemo(
    () => (report?.entries ?? []).filter((e) => e.fires === 0),
    [report]
  );
  const neverReached = useMemo(
    () => (report?.checkpoints ?? []).filter((c) => c.arrivals === 0),
    [report]
  );
  const neverRan = useMemo(
    () => (report?.runSheet ?? []).filter((r) => !r.firedAt),
    [report]
  );
  const late = useMemo(
    () => (report?.runSheet ?? []).filter((r) => (r.lateMinutes ?? 0) >= 2),
    [report]
  );

  function exportCsv() {
    if (!report) return;
    const rows = report.players.map((p) => [
      p.name,
      String(p.survivedMinutes ?? ''),
      String(p.rationsSubmitted),
      String(p.rationsMissed),
      String(p.arrivals),
      p.killedByName ?? '',
    ]);
    const safe = gameName.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    downloadCsv(
      `${safe}-after-action.csv`,
      toCsv(['player', 'survived_minutes', 'rations_eaten', 'rations_missed', 'arrivals', 'killed_by'], rows)
    );
  }

  if (report === undefined) {
    return (
      <Modal title="After-action report" onClose={onClose} maxWidth={720}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Loading…</div>
      </Modal>
    );
  }

  if (report === null) {
    return (
      <Modal title="After-action report" onClose={onClose} maxWidth={520}>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          No report yet. One is written automatically the moment you declare a victor, or when
          you close the game — before anything is deleted.
        </div>
        <button className="btn" style={{ justifyContent: 'center' }} onClick={onClose}>Close</button>
      </Modal>
    );
  }

  const ranShort = report.actualMinutes != null && report.actualMinutes < report.plannedMinutes;
  const maxDeaths = Math.max(1, ...report.deathsByWindow.map((w) => w.deaths));

  return (
    <Modal title="After-action report" onClose={onClose} maxWidth={760}>
      <div style={{ fontSize: 13 }}>
        Ran <strong>{report.actualMinutes ?? '—'}</strong> of a planned{' '}
        <strong>{report.plannedMinutes}</strong> minutes
        {ranShort && (
          <span style={{ color: 'var(--text-secondary)' }}>
            {' '}— {report.plannedMinutes - (report.actualMinutes ?? 0)} minutes of plan never ran.
          </span>
        )}
      </div>

      {/* The zeros, first. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <Stat n={neverFired.length} label="entries never fired" />
        <Stat n={neverReached.length} label="sites never reached" />
        <Stat n={neverRan.length} label="run-sheet rows never ran" />
        <Stat n={late.length} label="rows fired late" />
      </div>

      {report.deathsByWindow.some((w) => w.deaths > 0) && (
        <div>
          <SectionLabel>Deaths per window</SectionLabel>
          {/* A sparkline in divs — the shape is the finding, and Day 1's is flat then
              vertical, which no table conveys as fast. */}
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 64, marginTop: 6 }}>
            {report.deathsByWindow.map((w) => (
              <div key={w.windowIndex} style={{ flex: 1, textAlign: 'center' }}>
                <div
                  title={`Window ${w.windowIndex + 1}: ${w.deaths} death${w.deaths === 1 ? '' : 's'}`}
                  style={{
                    height: `${(w.deaths / maxDeaths) * 48}px`,
                    minHeight: w.deaths > 0 ? 3 : 0,
                    background: 'var(--danger)',
                    borderRadius: 2,
                  }}
                />
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>
                  {w.deaths || ''}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {neverFired.length > 0 && (
        <div>
          <SectionLabel>Never fired</SectionLabel>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {neverFired.map((e) => e.name).join(' · ')}
          </div>
        </div>
      )}

      {neverReached.length > 0 && (
        <div>
          <SectionLabel>Never reached</SectionLabel>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {neverReached.map((c) => c.name).join(' · ')}
          </div>
        </div>
      )}

      {late.length > 0 && (
        <div>
          <SectionLabel>Fired late</SectionLabel>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {late.map((r) => `${r.type} at +${r.offsetMinutes} (${r.lateMinutes} min late)`).join(' · ')}
          </div>
        </div>
      )}

      <SectionLabel>Players</SectionLabel>
      <div style={{ overflowX: 'auto', maxHeight: 280, overflowY: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
              <th style={th}>Player</th>
              <th style={th}>Survived</th>
              <th style={th}>Ate</th>
              <th style={th}>Missed</th>
              <th style={th}>Arrivals</th>
              <th style={th}>Killed by</th>
            </tr>
          </thead>
          <tbody>
            {report.players.map((p) => (
              <tr key={p.playerId} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={td}><strong>{p.name}</strong></td>
                <td style={td}>{p.survivedMinutes != null ? `${p.survivedMinutes} min` : '—'}</td>
                <td style={td}>{p.rationsSubmitted}</td>
                <td style={{ ...td, color: p.rationsMissed > 0 ? 'var(--danger)' : undefined }}>
                  {p.rationsMissed}
                </td>
                <td style={td}>{p.arrivals}</td>
                <td style={{ ...td, color: 'var(--text-secondary)' }}>{p.killedByName ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <button className="btn btn--ghost" style={{ justifyContent: 'center' }} onClick={exportCsv}>
        ⬇ Export players CSV
      </button>
    </Modal>
  );
}

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div
      className="card"
      style={{ padding: '8px 12px', minWidth: 110, display: 'flex', flexDirection: 'column', gap: 2 }}
    >
      <strong style={{ fontSize: 20, color: n > 0 ? 'var(--primary)' : 'var(--text-muted)' }}>{n}</strong>
      <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{label}</span>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 11, fontWeight: 700, textTransform: 'uppercase',
        letterSpacing: 0.5, color: 'var(--text-secondary)',
      }}
    >
      {children}
    </div>
  );
}

const th = { padding: '6px 8px', fontWeight: 700, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4 } as const;
const td = { padding: '6px 8px', verticalAlign: 'top' } as const;
