import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { importCheckpointRows } from '@/services/gameService';
import { parseCheckpointCsv, CHECKPOINT_COLUMNS } from '@/services/checkpointCsv';
import { checkpointIconEmoji } from '@/services/checkpointKinds';
import type { Checkpoint, MapBoundary } from '@shared/types';

/**
 * Checkpoint CSV import (ROADMAP #103) — parse, show the diff, then write.
 *
 * Same dry-run-first contract as the runbook importer, and the diff matters more here than
 * the count does: a row that reads UPD is about to move or rename a site the runbook joins
 * to *by name*, so the GM needs to see which of their placed checkpoints each row landed on
 * before anything is written.
 */
export function CheckpointImportModal({
  gameId, fileName, text, existing, boundary, onClose,
}: {
  gameId: string;
  fileName: string;
  text: string;
  existing: Checkpoint[];
  boundary: MapBoundary | null | undefined;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ created: number; updated: number } | null>(null);

  const result = useMemo(
    () => parseCheckpointCsv(text, existing, boundary),
    [text, existing, boundary]
  );
  const byId = useMemo(() => new Map(existing.map((c) => [c.id, c])), [existing]);

  const creates = result.checkpoints.filter((p) => p.id == null);
  const updates = result.checkpoints.filter((p) => p.id != null);
  const blocked = result.errors.length > 0;

  async function doImport() {
    setBusy(true);
    try {
      setDone(await importCheckpointRows(gameId, result.checkpoints));
    } catch (err) {
      window.alert(friendlyError(err));
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Modal title="Checkpoints imported" onClose={onClose} maxWidth={520}>
        <div style={{ fontSize: 14 }}>
          Placed <strong>{done.created}</strong> new{' '}
          {done.created === 1 ? 'checkpoint' : 'checkpoints'} and updated{' '}
          <strong>{done.updated}</strong>.
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Behavior lives in the runbook, not here — new checkpoints have none until you give them
          entries.
        </div>
        <button className="btn" style={{ justifyContent: 'center' }} onClick={onClose}>Done</button>
      </Modal>
    );
  }

  return (
    <Modal title="Import checkpoints CSV" onClose={onClose} maxWidth={720}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        📄 {fileName} — {result.checkpoints.length}{' '}
        {result.checkpoints.length === 1 ? 'checkpoint' : 'checkpoints'}
        {' · '}{creates.length} new, {updates.length} updated
      </div>

      {blocked && (
        <div
          style={{
            border: '1px solid var(--danger)', borderRadius: 8, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 6,
          }}
        >
          <strong style={{ color: 'var(--danger)', fontSize: 13 }}>
            Nothing will be imported — fix {result.errors.length === 1 ? 'this' : 'these'} first:
          </strong>
          {result.errors.map((e, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {e}</div>
          ))}
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
            Expected columns: {CHECKPOINT_COLUMNS.join(', ')}
          </div>
        </div>
      )}

      {result.warnings.length > 0 && (
        <div
          style={{
            border: '1px solid var(--border)', borderRadius: 8, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 6,
          }}
        >
          <strong style={{ fontSize: 13 }}>Worth a look</strong>
          {result.warnings.map((w, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {w}</div>
          ))}
        </div>
      )}

      {result.checkpoints.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={th}>&nbsp;</th>
                <th style={th}>Name</th>
                <th style={th}>Position</th>
                <th style={th}>Radius</th>
                <th style={th}>Icon</th>
                <th style={th}>Visibility</th>
              </tr>
            </thead>
            <tbody>
              {result.checkpoints.map((p) => {
                const prior = p.id ? byId.get(p.id) : null;
                const c = p.checkpoint;
                // A move is the change worth calling out — a renamed pin is obvious in the
                // table, but a site nudged 40 m is not, and it is the one that quietly
                // changes whether a crossing fires.
                const moved = prior != null &&
                  (prior.latitude !== c.latitude || prior.longitude !== c.longitude);
                return (
                  <tr key={`${p.line}-${p.name}`} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <span style={{ color: prior ? 'var(--text-muted)' : 'var(--primary)', fontWeight: 700 }}>
                        {prior ? 'UPD' : 'NEW'}
                      </span>
                    </td>
                    <td style={td}>{c.name}</td>
                    <td style={{ ...td, color: moved ? 'var(--primary)' : 'var(--text-secondary)' }}>
                      {c.latitude.toFixed(5)}, {c.longitude.toFixed(5)}
                      {moved && ' (moved)'}
                    </td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{c.radius} m</td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>
                      {checkpointIconEmoji(c.icon)}
                    </td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>
                      {c.visibility ?? 'hidden'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        Rows are matched to placed checkpoints <strong>by name</strong>. Reveal rules and anything
        already revealed during play are left alone, and a checkpoint missing from the file is never
        deleted.
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="btn"
          style={{ flex: 1 }}
          onClick={doImport}
          disabled={busy || blocked || result.checkpoints.length === 0}
        >
          {busy ? 'Importing…' : `Import ${result.checkpoints.length}`}
        </button>
      </div>
    </Modal>
  );
}

const th = { padding: '6px 8px', fontWeight: 700, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4 } as const;
const td = { padding: '6px 8px', verticalAlign: 'top' } as const;
