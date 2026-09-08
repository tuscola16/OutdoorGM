import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { setMemberDistricts } from '@/services/gameService';
import {
  assignRandomDistricts, parseDistrictPaste, summarizeDistricts, hasDistrict,
  type Assignment, type RosterMember,
} from '@/services/districts';

/**
 * Bulk district assignment (ROADMAP #116).
 *
 * The whole point is that this replaces twelve trips through a per-player prompt, so it
 * shows the proposed pairing *before* writing — a district table is read by #5's trap
 * suppression as fact, and the GM has to be able to see that the pairs came out the way
 * they meant.
 */
export function DistrictsModal({
  gameId, players, onClose,
}: {
  gameId: string;
  players: RosterMember[];
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'random' | 'paste'>('random');
  const [size, setSize] = useState(2);
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [paste, setPaste] = useState('');
  const [proposed, setProposed] = useState<Assignment[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  const assignedCount = players.filter(hasDistrict).length;
  const pool = useMemo(
    () => (onlyUnassigned ? players.filter((p) => !hasDistrict(p)) : players),
    [players, onlyUnassigned]
  );

  const pasteResult = useMemo(
    () => (mode === 'paste' && paste.trim() !== '' ? parseDistrictPaste(paste, players) : null),
    [mode, paste, players]
  );

  const randomResult = useMemo(
    () => (mode === 'random' ? assignRandomDistricts(pool, size) : null),
    // A fresh shuffle on every roll is the point of the Re-roll button below; `proposed`
    // is what gets written, so this memo only seeds it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mode, pool, size]
  );

  const current = proposed
    ?? (mode === 'random' ? randomResult?.assignments ?? [] : pasteResult?.assignments ?? []);
  const errors = mode === 'paste' ? pasteResult?.errors ?? [] : [];
  const warnings = mode === 'paste'
    ? pasteResult?.warnings ?? []
    : randomResult?.warning ? [randomResult.warning] : [];

  const byDistrict = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const a of current) {
      const k = a.district ?? '—';
      m.set(k, [...(m.get(k) ?? []), a.displayName]);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
  }, [current]);

  async function apply(assignments: Assignment[]) {
    setBusy(true);
    try {
      setDone(await setMemberDistricts(
        gameId,
        assignments.map((a) => ({ userId: a.userId, district: a.district }))
      ));
    } catch (err) {
      window.alert(friendlyError(err));
      setBusy(false);
    }
  }

  async function clearAll() {
    if (!window.confirm(`Clear the district on all ${assignedCount} assigned player(s)?`)) return;
    await apply(players.filter(hasDistrict).map((p) => ({
      userId: p.userId, displayName: p.displayName, district: null,
    })));
  }

  if (done != null) {
    return (
      <Modal title="Districts updated" onClose={onClose} maxWidth={480}>
        <div style={{ fontSize: 14 }}>
          Updated <strong>{done}</strong> player{done === 1 ? '' : 's'}.
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Tributes who share a district are paired — a trap is withheld when both arrive at a site
          together.
        </div>
        <button className="btn" style={{ justifyContent: 'center' }} onClick={onClose}>Done</button>
      </Modal>
    );
  }

  return (
    <Modal title="Districts" onClose={onClose} maxWidth={620}>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
        {players.length} player{players.length === 1 ? '' : 's'} · {assignedCount} already assigned.
        Tributes sharing a district are paired for the #5 trap rule.
      </div>

      <div role="tablist" style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)' }}>
        {([['random', 'Assign randomly'], ['paste', 'Paste a list']] as const).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={mode === key}
            onClick={() => { setMode(key); setProposed(null); }}
            style={{
              appearance: 'none', background: 'none', cursor: 'pointer', padding: '8px 12px',
              fontSize: 13, fontWeight: 700, marginBottom: -1, border: 'none',
              color: mode === key ? 'var(--primary)' : 'var(--text-secondary)',
              borderBottom: `2px solid ${mode === key ? 'var(--primary)' : 'transparent'}`,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'random' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            Players per district
            <input
              type="number"
              min={1}
              max={Math.max(1, players.length)}
              value={size}
              onChange={(e) => { setSize(Math.max(1, Number(e.target.value) || 1)); setProposed(null); }}
              style={{ width: 72 }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={onlyUnassigned}
              onChange={(e) => { setOnlyUnassigned(e.target.checked); setProposed(null); }}
              disabled={assignedCount === 0}
            />
            Only players without a district ({players.length - assignedCount})
          </label>
          <button
            className="btn btn--ghost"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setProposed(assignRandomDistricts(pool, size).assignments)}
            disabled={pool.length === 0}
          >
            🎲 Re-roll
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <textarea
            value={paste}
            onChange={(e) => { setPaste(e.target.value); setProposed(null); }}
            rows={7}
            placeholder={'Aaron\t1\nPayne\t1\nTappan\t2\nKurt\t2'}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
          />
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            One player per line, name first. Paste a two-column selection straight out of the
            workbook — tabs, commas and colons all work as the separator.
          </div>
        </div>
      )}

      {errors.length > 0 && (
        <div style={{ border: '1px solid var(--danger)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ color: 'var(--danger)', fontSize: 13 }}>
            Nothing will be assigned — fix {errors.length === 1 ? 'this' : 'these'} first:
          </strong>
          {errors.map((e, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {e}</div>
          ))}
        </div>
      )}

      {warnings.map((w, i) => (
        <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
          {w}
        </div>
      ))}

      {current.length > 0 && (
        <>
          <div style={{ fontSize: 13, fontWeight: 700 }}>{summarizeDistricts(current)}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 220, overflowY: 'auto' }}>
            {byDistrict.map(([district, names]) => (
              <div
                key={district}
                className="card"
                style={{ padding: '8px 10px', minWidth: 140, display: 'flex', flexDirection: 'column', gap: 2 }}
              >
                <strong style={{ fontSize: 12 }}>District {district}</strong>
                {names.map((n) => (
                  <span key={n} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{n}</span>
                ))}
              </div>
            ))}
          </div>
        </>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <button
          className="btn btn--ghost"
          style={{ flex: 1 }}
          onClick={clearAll}
          disabled={busy || assignedCount === 0}
        >
          Clear all
        </button>
        <button
          className="btn"
          style={{ flex: 2 }}
          onClick={() => apply(current)}
          disabled={busy || errors.length > 0 || current.length === 0}
        >
          {busy ? 'Assigning…' : `Assign ${current.length}`}
        </button>
      </div>
    </Modal>
  );
}
