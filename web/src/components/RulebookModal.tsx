import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db, Collections } from '@/services/firebase';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { importRules, clearRules } from '@/services/gameService';
import { parseRulesCsv, rulesToCsv, groupRules, RULE_COLUMNS } from '@/services/rulesCsv';
import { downloadCsv } from '@/services/csv';
import type { GameMember, GameRule } from '@shared/types';

/**
 * The numbered rulebook (ROADMAP #111).
 *
 * **`game.rules` in the Day 1 record is the empty string.** All 38 rules — seven sections,
 * briefed at an evening meeting, repeated in a morning-of tab, and closed with *"PLEASE
 * RE-READ THE ENTIRE RULE SET before we play tomorrow"* — stayed in the workbook, because
 * the app's rules field was free text shown once in the tutorial and unreachable after
 * that.
 *
 * So this is an import, not an authoring screen: the columns are the workbook's Rules tab
 * verbatim, and the point is to get the set out of the spreadsheet and in front of players
 * where they can search it mid-game.
 *
 * The acknowledgement count is the other half. It records that the set was put in front of
 * someone — which is what briefing it twice was trying to achieve — and gives the GM a
 * glance at who has not looked.
 */
export function RulebookModal({
  gameId, members, onClose,
}: {
  gameId: string;
  members: GameMember[];
  onClose: () => void;
}) {
  const [rules, setRules] = useState<GameRule[]>([]);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    return onSnapshot(
      collection(db, Collections.GAMES, gameId, Collections.RULES),
      (snap) => setRules(snap.docs.map((d) => ({ id: d.id, ...d.data() } as GameRule))),
      (err) => console.error('[RulebookModal] listener error', err)
    );
  }, [gameId]);

  const grouped = useMemo(() => groupRules(rules), [rules]);
  const parsed = useMemo(() => (file ? parseRulesCsv(file.text) : null), [file]);

  const players = members.filter((m) => m.role === 'player');
  const acked = players.filter((m) => m.rulesAckAt).length;

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try { setFile({ name: f.name, text: await f.text() }); }
    catch (err) { window.alert(friendlyError(err)); }
  }

  async function doImport() {
    if (!parsed || parsed.errors.length > 0) return;
    setBusy(true);
    try {
      await importRules(gameId, parsed.rules);
      setFile(null);
    } catch (err) {
      window.alert(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function doClear() {
    if (!window.confirm(`Delete all ${rules.length} rules? Players will see none.`)) return;
    setBusy(true);
    try { await clearRules(gameId); }
    catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  return (
    <Modal title="Rulebook" onClose={onClose} maxWidth={720}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        {rules.length === 0
          ? 'No rules yet. Import the workbook\'s Rules tab as a CSV — columns: ' + RULE_COLUMNS.join(', ') + '.'
          : `${rules.length} rules in ${grouped.length} section${grouped.length === 1 ? '' : 's'}. Players can read and search them during the game.`}
      </div>

      {rules.length > 0 && players.length > 0 && (
        <div className="card" style={{ padding: '8px 12px', fontSize: 12 }}>
          <strong>{acked}</strong> of {players.length} players have read to the end
          {acked < players.length && (
            <span style={{ color: 'var(--text-secondary)' }}>
              {' — '}
              {players.filter((m) => !m.rulesAckAt).slice(0, 5).map((m) => m.displayName).join(', ')}
              {players.filter((m) => !m.rulesAckAt).length > 5 ? '…' : ''} have not
            </span>
          )}
        </div>
      )}

      {parsed && (
        <div
          style={{
            border: `1px solid ${parsed.errors.length > 0 ? 'var(--danger)' : 'var(--border)'}`,
            borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 6,
          }}
        >
          <strong style={{ fontSize: 13, color: parsed.errors.length > 0 ? 'var(--danger)' : undefined }}>
            📄 {file?.name} — {parsed.errors.length > 0
              ? `nothing will be imported, fix ${parsed.errors.length === 1 ? 'this' : 'these'} first:`
              : `${parsed.rules.length} rules ready`}
          </strong>
          {parsed.errors.map((e, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {e}</div>
          ))}
          {parsed.warnings.map((w, i) => (
            <div key={`w${i}`} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {w}</div>
          ))}
          {parsed.errors.length === 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              This replaces the whole rulebook — a rule you deleted from the sheet is deleted
              here, so players never read one you retired.
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn--ghost" style={{ flex: 1 }} onClick={() => setFile(null)} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn"
              style={{ flex: 1 }}
              onClick={doImport}
              disabled={busy || parsed.errors.length > 0}
            >
              {busy ? 'Importing…' : `Replace with ${parsed.rules.length}`}
            </button>
          </div>
        </div>
      )}

      {rules.length > 0 && (
        <div style={{ maxHeight: 340, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {grouped.map((g) => (
            <div key={g.section}>
              <div
                style={{
                  fontSize: 11, fontWeight: 700, textTransform: 'uppercase',
                  letterSpacing: 0.5, color: 'var(--text-secondary)', marginBottom: 4,
                }}
              >
                {g.section}
              </div>
              {g.rules.map((r) => (
                <div key={r.id} style={{ display: 'flex', gap: 8, fontSize: 13, padding: '3px 0' }}>
                  <span style={{ color: 'var(--text-muted)', minWidth: 34, fontVariantNumeric: 'tabular-nums' }}>
                    {r.number}
                  </span>
                  <span style={{ flex: 1 }}>{r.text}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <button
          className="btn btn--ghost"
          style={{ flex: 1 }}
          onClick={() => downloadCsv('rules.csv', rulesToCsv(rules))}
          disabled={rules.length === 0}
        >
          ⬇ Export CSV
        </button>
        <label className="btn btn--ghost" style={{ flex: 1, cursor: 'pointer', justifyContent: 'center' }}>
          ⬆ Import CSV
          <input type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={pick} />
        </label>
        <button
          className="btn btn--ghost"
          style={{ flex: 1 }}
          onClick={doClear}
          disabled={busy || rules.length === 0}
        >
          Clear all
        </button>
      </div>
    </Modal>
  );
}
