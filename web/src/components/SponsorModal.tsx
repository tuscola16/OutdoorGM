import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { addRunbookEntries } from '@/services/gameService';
import { parseSponsorCsv, sponsorTemplateCsv, SPONSOR_COLUMNS } from '@/services/sponsorCsv';
import { downloadCsv } from '@/services/csv';
import type { Checkpoint, GameMember } from '@shared/types';

/**
 * Sponsor gear distribution (ROADMAP #108).
 *
 * Rule 34 requires drops *"clearly marked with the name of the person intended to receive
 * it"*, and the workbook's gear tabs are exactly that table. What the app was missing was
 * not the delivery — #80's targeted reveal is the right shape — but a way to author 24
 * entries without typing them.
 *
 * The template download is half the feature: it comes out pre-filled with the roster, so
 * the GM fills in gear rather than re-typing names the app already knows and the importer
 * will only reject.
 */
export function SponsorModal({
  gameId, members, checkpoints, onClose,
}: {
  gameId: string;
  members: GameMember[];
  checkpoints: Checkpoint[];
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  const players = useMemo(
    () => members
      .filter((m) => m.role === 'player')
      .map((m) => ({ userId: m.userId, displayName: m.displayName })),
    [members]
  );

  const result = useMemo(
    () => (text.trim() ? parseSponsorCsv(text, players, checkpoints) : null),
    [text, players, checkpoints]
  );
  const blocked = !result || result.errors.length > 0;

  async function apply() {
    if (!result || result.errors.length > 0) return;
    setBusy(true);
    try {
      setDone(await addRunbookEntries(gameId, result.entries.map((e) => e.entry)));
    } catch (err) {
      window.alert(friendlyError(err));
      setBusy(false);
    }
  }

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try { setText(await f.text()); }
    catch (err) { window.alert(friendlyError(err)); }
  }

  if (done != null) {
    return (
      <Modal title="Sponsor drops created" onClose={onClose} maxWidth={480}>
        <div style={{ fontSize: 14 }}>
          Wrote <strong>{done}</strong> targeted {done === 1 ? 'drop' : 'drops'}.
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Each fires only for its recipient and reveals the site on their map afterwards.
          Nobody else who crosses learns it was there.
        </div>
        <button className="btn" style={{ justifyContent: 'center' }} onClick={onClose}>Done</button>
      </Modal>
    );
  }

  return (
    <Modal title="Sponsor gear" onClose={onClose} maxWidth={720}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        Paste the workbook's gear table — one row per player per drop. Each row becomes a
        targeted drop only that player can trip.
      </div>

      {players.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
          Nobody has joined yet. Gear is assigned to real players, so come back once the lobby
          has filled — or author the drops as inert targeted entries with a preset and assign
          them later.
        </p>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn btn--ghost"
              style={{ flex: 1 }}
              onClick={() => downloadCsv('sponsor-gear.csv', sponsorTemplateCsv(players))}
              title="A blank sheet, one row per player"
            >
              ⬇ Template ({players.length} players)
            </button>
            <label className="btn btn--ghost" style={{ flex: 1, cursor: 'pointer', justifyContent: 'center' }}>
              ⬆ Load CSV
              <input type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={pick} />
            </label>
          </div>

          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={8}
            placeholder={`${SPONSOR_COLUMNS.join(',')}\nAaron,machete,The Cairn,\nPayne,rope + flint,The Old Dam,`}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
          />
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            Columns: {SPONSOR_COLUMNS.join(', ')}. The message is optional — leave it blank and
            the drop names the gear itself. Use {'{gear}'} and {'{site}'} in your own text.
          </div>
        </>
      )}

      {result && result.errors.length > 0 && (
        <div style={{ border: '1px solid var(--danger)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ color: 'var(--danger)', fontSize: 13 }}>
            Nothing will be written — fix {result.errors.length === 1 ? 'this' : 'these'} first:
          </strong>
          {result.errors.map((e, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {e}</div>
          ))}
        </div>
      )}

      {result?.warnings.map((w, i) => (
        <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
          {w}
        </div>
      ))}

      {result && result.entries.length > 0 && (
        <div style={{ overflowX: 'auto', maxHeight: 260, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                <th style={th}>For</th>
                <th style={th}>Gear</th>
                <th style={th}>At</th>
                <th style={th}>They'll read</th>
              </tr>
            </thead>
            <tbody>
              {result.entries.map((e) => (
                <tr key={`${e.line}`} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={td}><strong>{e.playerName}</strong></td>
                  <td style={{ ...td, color: 'var(--text-secondary)' }}>{e.gear}</td>
                  <td style={{ ...td, color: 'var(--text-secondary)' }}>{e.checkpointName}</td>
                  <td style={{ ...td, color: 'var(--text-secondary)' }}>{e.entry.effect.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose} disabled={busy}>Cancel</button>
        <button
          className="btn"
          style={{ flex: 2 }}
          onClick={apply}
          disabled={busy || blocked || result.entries.length === 0}
        >
          {busy ? 'Writing…' : `Create ${result?.entries.length ?? 0} drops`}
        </button>
      </div>
    </Modal>
  );
}

const th = { padding: '6px 8px', fontWeight: 700, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4 } as const;
const td = { padding: '6px 8px', verticalAlign: 'top' } as const;
