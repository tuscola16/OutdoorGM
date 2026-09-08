import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { importItems, deleteItem } from '@/services/gameService';
import {
  itemsToCsv, parseItemsCsv, rationForecast, ITEM_COLUMNS, ITEM_KINDS, KIND_LABELS,
} from '@/services/itemsCsv';
import { downloadCsv } from '@/services/csv';
import type { Checkpoint, GameItem, ItemKind } from '@shared/types';

/**
 * The numbered-card registry (ROADMAP #105).
 *
 * Four tabs of the planning workbook carry this one table, and Day 1's ration numbers land
 * in Firestore exactly as the starting-gear tab assigns them — so the GM has already
 * transcribed it once, by hand, and the app's only card field was an optional number on a
 * ration submission. This is where the four kinds become one inventory.
 *
 * The forecast at the top is the Drop Plan tab's rows 33–46 (*"maximum theoretically needed
 * 72 / estimated need 44 / total available 53"*) as a count rather than arithmetic done on
 * a whiteboard the night before.
 */
export function ItemsModal({
  gameId, items, checkpoints, roster, playersAlive, onClose,
}: {
  gameId: string;
  items: GameItem[];
  checkpoints: Checkpoint[];
  roster: { userId: string; displayName: string }[];
  playersAlive: number;
  onClose: () => void;
}) {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [kindFilter, setKindFilter] = useState<ItemKind | 'all'>('all');
  const [busy, setBusy] = useState(false);

  const cpName = useMemo(() => new Map(checkpoints.map((c) => [c.id, c.name])), [checkpoints]);
  const forecast = useMemo(() => rationForecast(items, playersAlive), [items, playersAlive]);

  const shown = useMemo(() => {
    const list = kindFilter === 'all' ? items : items.filter((i) => i.kind === kindFilter);
    return [...list].sort(
      (a, b) => ITEM_KINDS.indexOf(a.kind) - ITEM_KINDS.indexOf(b.kind) ||
        a.number.localeCompare(b.number, undefined, { numeric: true })
    );
  }, [items, kindFilter]);

  const counts = useMemo(() => {
    const m = new Map<ItemKind, { total: number; spent: number }>();
    for (const k of ITEM_KINDS) m.set(k, { total: 0, spent: 0 });
    for (const it of items) {
      const c = m.get(it.kind)!;
      c.total++;
      if (it.consumedAt) c.spent++;
    }
    return m;
  }, [items]);

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      setFile({ name: f.name, text: await f.text() });
    } catch (err) {
      window.alert(friendlyError(err));
    }
  }

  async function remove(it: GameItem) {
    if (!window.confirm(
      `Remove ${KIND_LABELS[it.kind]} ${it.number} from the registry? ` +
      `This does not affect any card already in the field.`
    )) return;
    setBusy(true);
    try { await deleteItem(gameId, it.id); }
    catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  if (file) {
    return (
      <ItemImportModal
        gameId={gameId}
        fileName={file.name}
        text={file.text}
        roster={roster}
        checkpoints={checkpoints}
        existing={items}
        onClose={() => setFile(null)}
      />
    );
  }

  return (
    <Modal title="Numbered cards" onClose={onClose} maxWidth={720}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        Every ration, voucher, medkit and trap kit you printed. Players never see this —
        it is the map of every card in the game.
      </div>

      {counts.get('ration')!.total > 0 && (
        <div className="card" style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <strong style={{ fontSize: 13 }}>Ration supply</strong>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {forecast.available} of {forecast.total} unspent
            {forecast.windowsRemaining != null && playersAlive > 0 && (
              <> · enough for <strong>{forecast.windowsRemaining}</strong> more window
                {forecast.windowsRemaining === 1 ? '' : 's'} at {playersAlive} alive</>
            )}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {(['all', ...ITEM_KINDS] as const).map((k) => {
          const on = kindFilter === k;
          const c = k === 'all' ? null : counts.get(k)!;
          return (
            <button
              key={k}
              onClick={() => setKindFilter(k)}
              style={{
                fontSize: 12, padding: '4px 10px', borderRadius: 999, cursor: 'pointer',
                border: `1px solid ${on ? 'var(--primary)' : 'var(--border)'}`,
                background: on ? 'rgba(212,137,63,0.15)' : 'transparent',
                color: on ? undefined : 'var(--text-secondary)', fontWeight: on ? 700 : 400,
              }}
            >
              {k === 'all' ? `All (${items.length})` : `${KIND_LABELS[k]} (${c!.total})`}
            </button>
          );
        })}
      </div>

      {items.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          No cards registered yet. Import the workbook's gear and drop tabs as a CSV —
          columns: {ITEM_COLUMNS.join(', ')}.
        </p>
      ) : (
        <div style={{ overflowX: 'auto', maxHeight: 320, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={th}>Card</th>
                <th style={th}>Assigned</th>
                <th style={th}>Placed</th>
                <th style={th}>Status</th>
                <th style={th}>&nbsp;</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((it) => (
                <tr key={it.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    <strong>{KIND_LABELS[it.kind]} {it.number}</strong>
                  </td>
                  <td style={{ ...td, color: 'var(--text-secondary)' }}>
                    {it.assignedToName ?? '—'}
                  </td>
                  <td style={{ ...td, color: 'var(--text-secondary)' }}>
                    {it.placedAt?.checkpointId ? cpName.get(it.placedAt.checkpointId) ?? '?' : ''}
                    {it.placedAt?.note ? ` (${it.placedAt.note})` : ''}
                    {!it.placedAt ? '—' : ''}
                  </td>
                  <td style={{ ...td, color: it.consumedAt ? 'var(--text-muted)' : 'var(--text-secondary)' }}>
                    {it.consumedAt ? `spent${it.consumedByName ? ` — ${it.consumedByName}` : ''}` : 'in play'}
                  </td>
                  <td style={td}>
                    <button
                      className="btn btn--ghost"
                      style={{ padding: '2px 8px', fontSize: 11 }}
                      onClick={() => remove(it)}
                      disabled={busy}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <button
          className="btn btn--ghost"
          style={{ flex: 1 }}
          onClick={() => downloadCsv('items.csv', itemsToCsv(items, checkpoints))}
          disabled={items.length === 0}
          title="Includes the generated trap-kit codes, for printing"
        >
          ⬇ Export CSV
        </button>
        <label className="btn btn--ghost" style={{ flex: 1, cursor: 'pointer', justifyContent: 'center' }}>
          ⬆ Import CSV
          <input type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={pick} />
        </label>
      </div>
    </Modal>
  );
}

/** Dry-run diff for a registry import — same contract as the other two importers. */
function ItemImportModal({
  gameId, fileName, text, roster, checkpoints, existing, onClose,
}: {
  gameId: string;
  fileName: string;
  text: string;
  roster: { userId: string; displayName: string }[];
  checkpoints: Checkpoint[];
  existing: GameItem[];
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ created: number; updated: number } | null>(null);

  const result = useMemo(
    () => parseItemsCsv(text, roster, checkpoints, existing),
    [text, roster, checkpoints, existing]
  );
  const existingIds = useMemo(() => new Set(existing.map((i) => i.id)), [existing]);
  const cpName = useMemo(() => new Map(checkpoints.map((c) => [c.id, c.name])), [checkpoints]);
  const blocked = result.errors.length > 0;

  async function doImport() {
    setBusy(true);
    try { setDone(await importItems(gameId, result.items)); }
    catch (err) { window.alert(friendlyError(err)); setBusy(false); }
  }

  if (done) {
    return (
      <Modal title="Cards imported" onClose={onClose} maxWidth={480}>
        <div style={{ fontSize: 14 }}>
          Registered <strong>{done.created}</strong> new and updated <strong>{done.updated}</strong>.
        </div>
        <button className="btn" style={{ justifyContent: 'center' }} onClick={onClose}>Done</button>
      </Modal>
    );
  }

  return (
    <Modal title="Import numbered cards" onClose={onClose} maxWidth={680}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        📄 {fileName} — {result.items.length} card{result.items.length === 1 ? '' : 's'}
      </div>

      {blocked && (
        <div style={{ border: '1px solid var(--danger)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ color: 'var(--danger)', fontSize: 13 }}>
            Nothing will be imported — fix {result.errors.length === 1 ? 'this' : 'these'} first:
          </strong>
          {result.errors.map((e, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {e}</div>
          ))}
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
            Expected columns: {ITEM_COLUMNS.join(', ')}
          </div>
        </div>
      )}

      {result.warnings.length > 0 && (
        <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ fontSize: 13 }}>Worth a look</strong>
          {result.warnings.map((w, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {w}</div>
          ))}
        </div>
      )}

      {result.items.length > 0 && (
        <div style={{ overflowX: 'auto', maxHeight: 260, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={th}>&nbsp;</th>
                <th style={th}>Card</th>
                <th style={th}>Assigned</th>
                <th style={th}>Placed</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((p) => {
                const isNew = !existingIds.has(p.docId);
                return (
                  <tr key={p.docId} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <span style={{ color: isNew ? 'var(--primary)' : 'var(--text-muted)', fontWeight: 700 }}>
                        {isNew ? 'NEW' : 'UPD'}
                      </span>
                    </td>
                    <td style={td}>{KIND_LABELS[p.item.kind]} {p.item.number}</td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{p.item.assignedToName ?? '—'}</td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>
                      {p.item.placedAt?.checkpointId ? cpName.get(p.item.placedAt.checkpointId) ?? '?' : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        A card that has already been redeemed stays spent — an import updates the plan, never
        what happened during play.
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose} disabled={busy}>Cancel</button>
        <button
          className="btn"
          style={{ flex: 1 }}
          onClick={doImport}
          disabled={busy || blocked || result.items.length === 0}
        >
          {busy ? 'Importing…' : `Import ${result.items.length}`}
        </button>
      </div>
    </Modal>
  );
}

const th = { padding: '6px 8px', fontWeight: 700, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4 } as const;
const td = { padding: '6px 8px', verticalAlign: 'top' } as const;
