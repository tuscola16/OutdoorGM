import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { importRunbookEntries } from '@/services/gameService';
import { parseRunbookCsv, RUNBOOK_COLUMNS } from '@/services/runbookCsv';
import { TRIGGER_META } from '@/services/checkpointKinds';
import type { Checkpoint, RunbookEntry } from '@shared/types';

/**
 * Runbook CSV import (ROADMAP #103) — parse, show the diff, then write.
 *
 * **Nothing is written until the GM has seen what will change.** An import replaces
 * behavior a whole game depends on, and the failure mode it guards against is silent: a
 * mistyped checkpoint name attaching a trap to the wrong site is invisible until someone
 * walks into it mid-game. So this is a dry run first, always, with the write behind a
 * second click.
 *
 * Also used by #108's sponsor distribution, which emits ordinary runbook entries.
 */
export function RunbookImportModal({
  gameId, fileName, text, checkpoints, existing, onClose,
}: {
  gameId: string;
  fileName: string;
  text: string;
  checkpoints: Checkpoint[];
  existing: RunbookEntry[];
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ created: number; updated: number } | null>(null);

  const result = useMemo(() => parseRunbookCsv(text, checkpoints), [text, checkpoints]);
  const existingIds = useMemo(() => new Set(existing.map((e) => e.id)), [existing]);
  const cpName = useMemo(() => new Map(checkpoints.map((c) => [c.id, c.name])), [checkpoints]);

  const creates = result.entries.filter((p) => !existingIds.has(p.docId));
  const updates = result.entries.filter((p) => existingIds.has(p.docId));
  const blocked = result.errors.length > 0;

  async function doImport() {
    setBusy(true);
    try {
      const counts = await importRunbookEntries(gameId, result.entries);
      setDone(counts);
    } catch (err) {
      window.alert(friendlyError(err));
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Modal title="Runbook imported" onClose={onClose} maxWidth={520}>
        <div style={{ fontSize: 14 }}>
          Wrote <strong>{done.created}</strong> new {done.created === 1 ? 'entry' : 'entries'} and
          updated <strong>{done.updated}</strong>.
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Imported entries carry no players and no trap kits — assign targets and generate kit
          codes in the editor.
        </div>
        <button className="btn" style={{ justifyContent: 'center' }} onClick={onClose}>Done</button>
      </Modal>
    );
  }

  return (
    <Modal title="Import runbook CSV" onClose={onClose} maxWidth={720}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        📄 {fileName} — {result.entries.length} {result.entries.length === 1 ? 'entry' : 'entries'}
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
            Expected columns: {RUNBOOK_COLUMNS.join(', ')}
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

      {result.entries.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={th}>&nbsp;</th>
                <th style={th}>Entry</th>
                <th style={th}>Checkpoint</th>
                <th style={th}>Trigger</th>
                <th style={th}>Pri</th>
                <th style={th}>Slots</th>
              </tr>
            </thead>
            <tbody>
              {result.entries.map((p) => {
                const isNew = !existingIds.has(p.docId);
                const slots = p.entry.queueSlots?.filter(Boolean).length ?? 0;
                return (
                  <tr key={p.docId} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <span style={{ color: isNew ? 'var(--primary)' : 'var(--text-muted)', fontWeight: 700 }}>
                        {isNew ? 'NEW' : 'UPD'}
                      </span>
                    </td>
                    <td style={td}>{p.entry.name}</td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>
                      {cpName.get(p.entry.checkpointId ?? '') ?? '—'}
                    </td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>
                      {TRIGGER_META[p.entry.trigger]?.label ?? p.entry.trigger}
                    </td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{p.entry.priority}</td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{slots > 0 ? slots : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        An import only ever touches rows it wrote itself — entries you authored in the editor are
        never overwritten. Player targets, trap-kit codes and anything armed during play are left
        alone on an update.
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="btn"
          style={{ flex: 1 }}
          onClick={doImport}
          disabled={busy || blocked || result.entries.length === 0}
        >
          {busy ? 'Importing…' : `Import ${result.entries.length}`}
        </button>
      </div>
    </Modal>
  );
}

const th = { padding: '6px 8px', fontWeight: 700, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4 } as const;
const td = { padding: '6px 8px', verticalAlign: 'top' } as const;
