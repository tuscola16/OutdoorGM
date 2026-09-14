import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useGame } from '@/context/GameContext';
import {
  addScheduledEvent, updateScheduledEvent, deleteScheduledEvent,
} from '@/services/gameService';
import { KIND_META, KIND_ORDER, TRIGGER_META, TRIGGER_ORDER } from '@/services/checkpointKinds';
import { Modal } from '@/components/Modal';
import { RunbookImportModal } from '@/components/RunbookImportModal';
import { PresetModal } from '@/components/PresetModal';
import { SponsorModal } from '@/components/SponsorModal';
import { runbookToCsv } from '@/services/runbookCsv';
import { downloadCsv } from '@/services/csv';
import { EntryEditor } from '@/components/EntryEditor';
import { friendlyError } from '@/services/errorUtils';
import { requirePositiveInt } from '@shared/common/gameConfigValidation';
import { isInertEntry as isInert } from '@shared/common/runbook';
import type {
  RunbookEntry, TimedBound, ScheduledEvent, ScheduledActionType, Checkpoint,
  CheckpointKind, RunbookTriggerType,
} from '@shared/types';

// Standalone full-page runbook editor (ROADMAP #60). Left sidebar lists entries in two
// groups — Always-on and Timed — sorted by priority (timed then by start time); the right
// pane edits the selected entry.

const labelStyle = { fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: 0.5 } as const;

/** Sort key for a timed entry's start, in minutes after game start (game-start = 0). */
function startMinutes(e: RunbookEntry): number {
  const b = e.startAt;
  if (!b || b.kind === 'game-start') return 0;
  if (b.kind === 'game-end') return Number.POSITIVE_INFINITY;
  return b.atMinute ?? 0;
}

export function RunbookScreen() {
  const { gameId } = useParams<{ gameId: string }>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { game, checkpoints, runbookEntries, members, scheduledEvents, loadGame, clearGame } = useGame();
  const players = members.filter((m) => m.role === 'player');
  const [showScheduled, setShowScheduled] = useState(false);

  // #98a: sidebar filters. An empty set means "no constraint on this axis", not "match
  // nothing". Deliberately not persisted — they reset with every visit.
  const [cpFilter, setCpFilter] = useState<string>('all');
  const [kindFilter, setKindFilter] = useState<Set<CheckpointKind>>(() => new Set());
  const [triggerFilter, setTriggerFilter] = useState<Set<RunbookTriggerType>>(() => new Set());
  // #96: find the inert entries again at start time. An entry authored during setup, before
  // anyone had joined, sits targeted-but-unassigned and fires for nobody until someone is
  // picked — which is a legitimate state to start a game in, and therefore one a GM needs to
  // be able to *find* rather than stumble over.
  const [needsPlayersOnly, setNeedsPlayersOnly] = useState(false);
  const filtersActive =
    cpFilter !== 'all' || kindFilter.size > 0 || triggerFilter.size > 0 || needsPlayersOnly;
  function clearFilters() {
    setCpFilter('all');
    setKindFilter(new Set());
    setTriggerFilter(new Set());
    setNeedsPlayersOnly(false);
  }

  // #61: clock-triggered announcements (broadcasts, player-count, gear drops, GM reminders).
  // Timed checkpoint *reveals* live on the checkpoint editor (stored as `reveal-checkpoint`
  // scheduled events), so exclude them here.
  const announcements = scheduledEvents.filter((e) => e.type !== 'reveal-checkpoint');

  useEffect(() => {
    if (gameId) loadGame(gameId, 'gm');
    return () => clearGame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  // `new:<checkpointId>` while authoring a fresh entry, or an existing entry id.
  const [selected, setSelected] = useState<string | null>(null);

  // Deep-link from the checkpoint modal: ?cp=<id> starts a new entry on that checkpoint.
  useEffect(() => {
    const cp = params.get('cp');
    if (cp && selected == null) setSelected(`new:${cp}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  // #97: an unarmed trap kit has no site yet — the arming player chooses it by standing
  // there. Say so, rather than showing it as a broken reference to a missing checkpoint.
  const cpName = (id: string | undefined) =>
    !id ? 'Not placed yet' : checkpoints.find((c) => c.id === id)?.name ?? 'Unknown checkpoint';

  const { alwaysOn, timed, shown } = useMemo(() => {
    const byPriority = (a: RunbookEntry, b: RunbookEntry) => (b.priority ?? 0) - (a.priority ?? 0);
    // #98a: all filtering happens here, before the two groups are split out, so the
    // groups, their counts and their empty states all follow for free.
    const visible = runbookEntries.filter((e) =>
      (cpFilter === 'all' || e.checkpointId === cpFilter)
      && (kindFilter.size === 0 || kindFilter.has(e.effect?.kind ?? 'gm-notify'))
      && (triggerFilter.size === 0 || triggerFilter.has(e.trigger))
      && (!needsPlayersOnly || isInert(e))
    );
    const timed = visible
      .filter((e) => e.trigger === 'timed')
      .sort((a, b) => byPriority(a, b) || startMinutes(a) - startMinutes(b));
    const alwaysOn = visible.filter((e) => e.trigger !== 'timed').sort(byPriority);
    return { alwaysOn, timed, shown: visible.length };
  }, [runbookEntries, cpFilter, kindFilter, triggerFilter, needsPlayersOnly]);

  const editing = selected && !selected.startsWith('new:')
    ? runbookEntries.find((e) => e.id === selected) ?? null
    : null;
  const newCheckpointId = selected?.startsWith('new:') ? selected.slice(4) : null;

  // #103: CSV round trip. Export is the safe half and ships first — it is also how a GM
  // gets last year's runbook into a spreadsheet to edit for the next game.
  const [csvFile, setCsvFile] = useState<{ name: string; text: string } | null>(null);
  // #107: bulk-author one template across a multi-select of checkpoints.
  const [showPresets, setShowPresets] = useState(false);
  // #108: the workbook's gear tabs, as targeted drops.
  const [showSponsor, setShowSponsor] = useState(false);

  function exportCsv() {
    const stamp = new Date().toISOString().slice(0, 10);
    const safeName = (game?.name ?? 'game').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    downloadCsv(`runbook-${safeName}-${stamp}.csv`, runbookToCsv(runbookEntries, checkpoints));
  }

  async function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // let the same file be picked again after a fix
    if (!file) return;
    try {
      setCsvFile({ name: file.name, text: await file.text() });
    } catch (err) {
      window.alert(friendlyError(err));
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '12px 20px', borderBottom: '1px solid var(--border)' }}>
        <button className="btn btn--ghost" style={{ padding: '6px 12px' }} onClick={() => navigate(`/games/${gameId}`)}>← Game</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 18, fontWeight: 800 }}>Runbook</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{game?.name ?? '…'} · {runbookEntries.length} entr{runbookEntries.length === 1 ? 'y' : 'ies'}</div>
        </div>
        <button
          className="btn btn--ghost"
          style={{ padding: '8px 12px' }}
          onClick={exportCsv}
          disabled={runbookEntries.length === 0}
          title="Download this runbook as a spreadsheet"
        >
          ⬇ Export CSV
        </button>
        <label
          className="btn btn--ghost"
          style={{ padding: '8px 12px', cursor: checkpoints.length === 0 ? 'not-allowed' : 'pointer', opacity: checkpoints.length === 0 ? 0.5 : 1 }}
          title={checkpoints.length === 0 ? 'Add checkpoints first — entries attach to one' : 'Import entries from a spreadsheet'}
        >
          ⬆ Import CSV
          <input
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            disabled={checkpoints.length === 0}
            onChange={handleCsvFile}
          />
        </label>
        <button className="btn btn--ghost" style={{ padding: '8px 12px' }} onClick={() => setShowScheduled(true)}>
          ⏰ Scheduled{announcements.length ? ` (${announcements.length})` : ''}
        </button>
      </header>

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {/* Sidebar */}
        <aside style={{ width: 320, borderRight: '1px solid var(--border)', padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {checkpoints.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
              Add a checkpoint on the map first — runbook entries attach to a checkpoint.
            </p>
          ) : (
            <>
              <NewEntryButton checkpoints={checkpoints} onPick={(cpId) => setSelected(`new:${cpId}`)} />
              {/* #107: the same entry twelve times is what Day 1 typed by hand. */}
              <button className="btn btn--ghost btn--block" onClick={() => setShowPresets(true)}>
                ✨ Apply a preset
              </button>
              {/* #108: rule 34 wants drops marked with a name; the workbook already has
                  the table. This is #103's parser plus #107's templating. */}
              <button className="btn btn--ghost btn--block" onClick={() => setShowSponsor(true)}>
                🎁 Sponsor gear
              </button>
            </>
          )}

          {runbookEntries.length > 0 && (
            <FilterBar
              checkpoints={checkpoints}
              cpFilter={cpFilter}
              onCpFilter={setCpFilter}
              kindFilter={kindFilter}
              onKindFilter={setKindFilter}
              triggerFilter={triggerFilter}
              onTriggerFilter={setTriggerFilter}
              needsPlayersOnly={needsPlayersOnly}
              onNeedsPlayersOnly={setNeedsPlayersOnly}
              active={filtersActive}
              onClear={clearFilters}
              shown={shown}
              total={runbookEntries.length}
            />
          )}

          <Group title="Always on" entries={alwaysOn} cpName={cpName} selectedId={editing?.id ?? null} onSelect={setSelected} />
          <Group title="Time window" entries={timed} cpName={cpName} selectedId={editing?.id ?? null} onSelect={setSelected} timed />
        </aside>

        {/* Editor */}
        <main style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: 24 }}>
          {editing || newCheckpointId ? (
            <EntryEditor
              key={editing?.id ?? `new:${newCheckpointId}`}
              gameId={gameId!}
              entry={editing}
              newCheckpointId={newCheckpointId}
              checkpoints={checkpoints}
              players={players}
              onSaved={(id) => setSelected(id)}
              onDeleted={() => setSelected(null)}
              onOpenScheduled={() => setShowScheduled(true)}
            />
          ) : (
            <div style={{ height: '100%', display: 'grid', placeItems: 'center', color: 'var(--text-muted)' }}>
              Select an entry, or add a new one.
            </div>
          )}
        </main>
      </div>

      {csvFile && (
        <RunbookImportModal
          gameId={gameId!}
          fileName={csvFile.name}
          text={csvFile.text}
          checkpoints={checkpoints}
          existing={runbookEntries}
          onClose={() => setCsvFile(null)}
        />
      )}

      {showSponsor && (
        <SponsorModal
          gameId={gameId!}
          members={members}
          checkpoints={checkpoints}
          onClose={() => setShowSponsor(false)}
        />
      )}

      {showPresets && (
        <PresetModal
          gameId={gameId!}
          checkpoints={checkpoints}
          existing={runbookEntries}
          onClose={() => setShowPresets(false)}
        />
      )}

      {showScheduled && (
        <ScheduledAnnouncementsModal
          crew={members
            .filter((m) => m.role === 'crew')
            .map((m) => ({ userId: m.userId, displayName: m.displayName }))}
          gameId={gameId!}
          events={announcements}
          checkpoints={checkpoints}
          onClose={() => setShowScheduled(false)}
        />
      )}
    </div>
  );
}

// --- Scheduled announcements (#61) ---

/** UI rows; `player-count` is a templated `broadcast`, so the authoring key is richer than
 * the stored `type`. Mirrors the mobile run-sheet's authoring affordances. */
type ScheduledKey = 'broadcast' | 'player-count' | 'gear-drop' | 'gm-reminder';

const SCHEDULED_ACTIONS: {
  key: ScheduledKey;
  type: ScheduledActionType;
  template?: 'player-count';
  label: string;
  emoji: string;
  needsMessage: boolean;
  hint: string;
}[] = [
  { key: 'broadcast', type: 'broadcast', label: 'Announcement', emoji: '📢', needsMessage: true, hint: 'A free-text message pushed to all players.' },
  { key: 'player-count', type: 'broadcast', template: 'player-count', label: 'Player count', emoji: '👥', needsMessage: false, hint: 'Auto-fills the living-tribute count (e.g. “7 tributes remain”) and pushes it to all players.' },
  { key: 'gear-drop', type: 'gear-drop', label: 'Gear drop', emoji: '🎁', needsMessage: true, hint: 'Announce a supply-drop location to all players.' },
  { key: 'gm-reminder', type: 'gm-reminder', label: 'GM reminder', emoji: '⏰', needsMessage: true, hint: 'Only you (the GM) are notified — players see nothing.' },
];

const scheduledActionFor = (key: ScheduledKey) => SCHEDULED_ACTIONS.find((a) => a.key === key)!;
const keyForScheduled = (ev: ScheduledEvent): ScheduledKey =>
  ev.template === 'player-count' ? 'player-count' : (ev.type as ScheduledKey);

export function ScheduledAnnouncementsModal({
  gameId, events, checkpoints, crew, onClose,
}: {
  gameId: string;
  events: ScheduledEvent[];
  checkpoints: Checkpoint[];
  /** #109: crew who can be made responsible for a row and tick it off. */
  crew: { userId: string; displayName: string }[];
  onClose: () => void;
}) {
  const [editId, setEditId] = useState<string | null>(null);
  const [actionKey, setActionKey] = useState<ScheduledKey>('broadcast');
  const [offset, setOffset] = useState('5');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  // #44 Voucher-site preset.
  const [showVoucher, setShowVoucher] = useState(false);
  const [voucherCpId, setVoucherCpId] = useState<string>(checkpoints[0]?.id ?? '');
  const [voucherOpen, setVoucherOpen] = useState('60');
  const [voucherClose, setVoucherClose] = useState('120');

  /**
   * #109: make a crew member responsible for a row.
   *
   * This is the workbook's "Responsible Party" column, and it is what turns its separate
   * "Gus-only Cadence" tab into a filter rather than a second document to keep in step.
   * Only the assignee may tick the row off (firestore.rules).
   */
  async function assign(ev: ScheduledEvent, userId: string) {
    const member = crew.find((c) => c.userId === userId);
    try {
      await updateScheduledEvent(gameId, ev.id, {
        assigneeId: member?.userId ?? null,
        assigneeName: member?.displayName ?? null,
      });
    } catch (err) {
      window.alert(friendlyError(err));
    }
  }

  /** #44: scaffold open/close/announce rows for a time-windowed voucher checkpoint (paper/
   * in-person — the app mints nothing). Ordinary, editable run-sheet rows over addScheduledEvent. */
  async function scaffoldVoucher() {
    const cp = checkpoints.find((c) => c.id === voucherCpId);
    if (!cp) { window.alert('Pick a checkpoint for the voucher site.'); return; }
    const openMin = Math.round(Number(voucherOpen));
    const closeMin = Math.round(Number(voucherClose));
    const openErr = requirePositiveInt(openMin, 'Open time');
    if (openErr && openMin !== 0) { window.alert(openErr); return; }
    if (!(closeMin > openMin)) { window.alert('Close time must be after the open time.'); return; }
    const name = cp.name;
    const preClose = Math.max(openMin, closeMin - 5);
    const warnMin = closeMin - preClose;
    setBusy(true);
    try {
      const ops: Promise<void>[] = [];
      if (cp.visibility === 'shown-on-trigger') {
        ops.push(addScheduledEvent(gameId, { type: 'reveal-checkpoint', checkpointId: cp.id, offsetMinutes: openMin }));
      }
      ops.push(addScheduledEvent(gameId, { type: 'broadcast', offsetMinutes: openMin, message: `🎟️ Voucher site ${name} is open` }));
      if (warnMin > 0) {
        ops.push(addScheduledEvent(gameId, { type: 'broadcast', offsetMinutes: preClose, message: `⏳ ${name} voucher site closes in ${warnMin} min` }));
      }
      ops.push(addScheduledEvent(gameId, { type: 'broadcast', offsetMinutes: closeMin, message: `🚫 ${name} voucher site is now closed` }));
      await Promise.all(ops);
      setShowVoucher(false);
    } catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  const action = scheduledActionFor(actionKey);
  const sorted = [...events].sort((a, b) => (a.offsetMinutes ?? Infinity) - (b.offsetMinutes ?? Infinity));

  function reset() {
    setEditId(null);
    setActionKey('broadcast');
    setOffset('5');
    setMessage('');
  }

  function editExisting(ev: ScheduledEvent) {
    setEditId(ev.id);
    setActionKey(keyForScheduled(ev));
    setOffset(ev.offsetMinutes != null ? String(ev.offsetMinutes) : '5');
    setMessage(ev.message ?? '');
  }

  async function save() {
    const offsetMinutes = Math.round(Number(offset));
    // #63: reuse the shared positive-int validator instead of silently clamping.
    const offsetErr = requirePositiveInt(offsetMinutes, 'Minutes after start');
    if (offsetErr) { window.alert(offsetErr); return; }
    if (action.needsMessage && !message.trim()) { window.alert('Enter a message for this announcement.'); return; }

    const data = {
      type: action.type,
      offsetMinutes,
      template: action.template ?? null,
      message: action.needsMessage ? message.trim() : '',
    };
    setBusy(true);
    try {
      if (editId) await updateScheduledEvent(gameId, editId, data);
      else await addScheduledEvent(gameId, data);
      reset();
    } catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  async function remove(ev: ScheduledEvent) {
    if (!window.confirm('Delete this scheduled announcement?')) return;
    try {
      await deleteScheduledEvent(gameId, ev.id);
      if (editId === ev.id) reset();
    } catch (err) { window.alert(friendlyError(err)); }
  }

  function summary(ev: ScheduledEvent): string {
    const a = scheduledActionFor(keyForScheduled(ev));
    if (a.key === 'player-count') return 'Pushes the living-tribute count to all players';
    return ev.message || a.label;
  }

  return (
    <Modal title="Scheduled announcements" onClose={onClose}>
      <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>
        Clock-triggered actions, measured from when you Start the game. They fire automatically
        while the game is in play — no checkpoint crossing needed.
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {sorted.length === 0 && <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>None yet. Add one below.</p>}
        {sorted.map((ev) => {
          const a = scheduledActionFor(keyForScheduled(ev));
          const fired = ev.firedAt != null;
          return (
            <div key={ev.id} className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', opacity: fired ? 0.6 : 1 }}>
              <span style={{ fontSize: 16 }}>{a.emoji}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}>
                  +{ev.offsetMinutes ?? 0} min · {a.label}{fired ? ' · fired' : ''}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary(ev)}</div>
                {/*
                  #109: `fired` and `done` are different facts, so they are shown apart.
                  The run sheet fires on its own and nobody confirms the physical action
                  happened — Day 1's voucher sites 3, 4 and 5 "opened" here and never
                  opened in the woods.
                */}
                {ev.doneAt && (
                  <div style={{ fontSize: 12, color: 'var(--success)' }}>
                    ✅ done by {ev.doneByName ?? 'crew'}
                  </div>
                )}
              </div>
              {crew.length > 0 && (
                <select
                  className="input"
                  style={{ width: 130, padding: '4px 6px', fontSize: 12 }}
                  value={ev.assigneeId ?? ''}
                  title="Who is responsible for this row"
                  onChange={(e) => assign(ev, e.target.value)}
                >
                  <option value="">Unassigned</option>
                  {crew.map((c) => (
                    <option key={c.userId} value={c.userId}>{c.displayName}</option>
                  ))}
                </select>
              )}
              <button className="btn btn--ghost" style={{ padding: '4px 8px', fontSize: 12 }} onClick={() => editExisting(ev)}>Edit</button>
              <button className="btn btn--ghost" style={{ padding: '4px 8px', fontSize: 12, color: 'var(--danger)' }} onClick={() => remove(ev)}>Delete</button>
            </div>
          );
        })}
      </div>

      {/* #44 Voucher-site preset */}
      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {!showVoucher ? (
          <button className="btn btn--ghost" style={{ justifyContent: 'center' }} onClick={() => setShowVoucher(true)} disabled={checkpoints.length === 0}>
            🎟️ Voucher site preset
          </button>
        ) : (
          <>
            <span style={labelStyle}>Voucher site preset</span>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Scaffolds the open/close/announce rows for a time-windowed voucher checkpoint
              (vouchers are paper/in-person). Edit or delete any row afterward.
            </span>
            <div className="field">
              <label>Checkpoint</label>
              <select className="input" value={voucherCpId} onChange={(e) => setVoucherCpId(e.target.value)}>
                {checkpoints.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <div className="field" style={{ flex: 1 }}>
                <label>Opens (+min)</label>
                <input className="input" type="number" value={voucherOpen} onChange={(e) => setVoucherOpen(e.target.value)} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Closes (+min)</label>
                <input className="input" type="number" value={voucherClose} onChange={(e) => setVoucherClose(e.target.value)} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button className="btn btn--ghost" style={{ flex: 1 }} onClick={() => setShowVoucher(false)} disabled={busy}>Cancel</button>
              <button className="btn" style={{ flex: 1 }} onClick={scaffoldVoucher} disabled={busy}>Scaffold rows</button>
            </div>
          </>
        )}
      </div>

      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span style={labelStyle}>{editId ? 'Edit announcement' : 'New announcement'}</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {SCHEDULED_ACTIONS.map((a) => (
            <button key={a.key} type="button" className={a.key === actionKey ? 'btn' : 'btn btn--ghost'} style={{ padding: '6px 12px', fontSize: 13 }} onClick={() => setActionKey(a.key)}>
              {a.emoji} {a.label}
            </button>
          ))}
        </div>
        <div className="field">
          <label>Minutes after start</label>
          <input className="input" type="number" value={offset} onChange={(e) => setOffset(e.target.value)} placeholder="e.g. 30" />
        </div>
        {action.needsMessage ? (
          <div className="field">
            <label>Message</label>
            <textarea className="input" rows={2} value={message} onChange={(e) => setMessage(e.target.value)}
              placeholder={action.key === 'gm-reminder' ? 'e.g. Send Aaron to The Dock now' : action.key === 'gear-drop' ? 'e.g. A supply drop is at Trestle Bridge' : 'e.g. The storm is closing in — head for high ground'}
              style={{ resize: 'vertical' }} />
          </div>
        ) : (
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{action.hint}</span>
        )}
        <div style={{ display: 'flex', gap: 12 }}>
          {editId && <button className="btn btn--ghost" style={{ flex: 1 }} onClick={reset} disabled={busy}>Cancel edit</button>}
          <button className="btn" style={{ flex: 1 }} onClick={save} disabled={busy}>{editId ? 'Save' : 'Add'}</button>
        </div>
      </div>
    </Modal>
  );
}

function NewEntryButton({ checkpoints, onPick }: { checkpoints: { id: string; name: string }[]; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: 'relative' }}>
      <button className="btn btn--block" onClick={() => setOpen((o) => !o)}>+ New entry</button>
      {open && (
        <div className="card" style={{ position: 'absolute', zIndex: 5, top: '110%', left: 0, right: 0, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', padding: '2px 4px' }}>On which checkpoint?</span>
          {checkpoints.map((c) => (
            <button key={c.id} className="btn btn--ghost" style={{ justifyContent: 'flex-start' }} onClick={() => { onPick(c.id); setOpen(false); }}>
              {c.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** #98a: sidebar filters — checkpoint, effect kind and trigger. View state only. */
function FilterBar({
  checkpoints, cpFilter, onCpFilter, kindFilter, onKindFilter,
  triggerFilter, onTriggerFilter, needsPlayersOnly, onNeedsPlayersOnly, active, onClear, shown, total,
}: {
  checkpoints: Checkpoint[];
  cpFilter: string;
  onCpFilter: (v: string) => void;
  kindFilter: Set<CheckpointKind>;
  onKindFilter: (v: Set<CheckpointKind>) => void;
  triggerFilter: Set<RunbookTriggerType>;
  onTriggerFilter: (v: Set<RunbookTriggerType>) => void;
  /** #96: show only inert entries — targeted, but nobody assigned yet. */
  needsPlayersOnly: boolean;
  onNeedsPlayersOnly: (v: boolean) => void;
  active: boolean;
  onClear: () => void;
  shown: number;
  total: number;
}) {
  /** Sets are held in state, so never mutate — swap in a fresh one. */
  function toggled<T>(set: Set<T>, v: T): Set<T> {
    const next = new Set(set);
    if (next.has(v)) next.delete(v); else next.add(v);
    return next;
  }

  const chip = (on: boolean, key: string, label: string, onClick: () => void) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      style={{
        fontSize: 11, padding: '3px 8px', borderRadius: 999, cursor: 'pointer',
        border: `1px solid ${on ? 'var(--primary)' : 'var(--border)'}`,
        background: on ? 'rgba(212,137,63,0.16)' : 'var(--card)',
        color: on ? 'var(--text)' : 'var(--text-secondary)',
      }}
    >
      {label}
    </button>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={labelStyle}>Filter</span>
        {active && (
          <button
            type="button"
            onClick={onClear}
            style={{
              fontSize: 11, padding: '2px 8px', borderRadius: 6, cursor: 'pointer',
              border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--text-secondary)',
            }}
          >
            Clear
          </button>
        )}
      </div>

      <select
        className="input"
        style={{ fontSize: 12, padding: '6px 8px' }}
        value={cpFilter}
        onChange={(e) => onCpFilter(e.target.value)}
      >
        <option value="all">All checkpoints</option>
        {checkpoints.map((c) => (
          <option key={c.id} value={c.id}>{c.name || '(unnamed)'}</option>
        ))}
      </select>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {KIND_ORDER.map((k) =>
          chip(kindFilter.has(k), k, `${KIND_META[k].emoji} ${KIND_META[k].label}`,
            () => onKindFilter(toggled(kindFilter, k))))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {TRIGGER_ORDER.map((t) =>
          chip(triggerFilter.has(t), t, `${TRIGGER_META[t].emoji} ${TRIGGER_META[t].label}`,
            () => onTriggerFilter(toggled(triggerFilter, t))))}
      </div>

      {/* #96: the entries authored during setup that still fire for nobody. This is the
          filter that makes "warn at Start, never block" workable — the warning names them,
          and this is how a GM finds them again. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {chip(needsPlayersOnly, 'needs-players', '🎯? Needs players',
          () => onNeedsPlayersOnly(!needsPlayersOnly))}
      </div>

      {active && (
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {shown} of {total} shown
        </span>
      )}
    </div>
  );
}

function Group({
  title, entries, cpName, selectedId, onSelect, timed,
}: {
  title: string;
  entries: RunbookEntry[];
  cpName: (id: string | undefined) => string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  timed?: boolean;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={labelStyle}>{title} ({entries.length})</span>
      {entries.length === 0 && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>None yet.</span>}
      {entries.map((e) => {
        const meta = KIND_META[e.effect?.kind ?? 'gm-notify'];
        const active = e.id === selectedId;
        return (
          <button
            key={e.id}
            onClick={() => onSelect(e.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
              textAlign: 'left', width: '100%',
              border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`,
              background: active ? 'rgba(212,137,63,0.12)' : 'var(--card)',
            }}
          >
            <span style={{ fontSize: 14 }}>{meta.emoji}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name || '(unnamed)'}</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {cpName(e.checkpointId)} · {TRIGGER_META[e.trigger].label}
                {timed ? ` · ${timedLabel(e.startAt, e.endAt)}` : ''}
              </div>
            </div>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
              {/* #96: an inert entry gets its own badge — "targeted" and "targeted at
                  nobody" are opposite outcomes and must not share a glyph. */}
              {isInert(e)
                ? <span title="Targeted, but nobody assigned yet — fires for nobody">🎯? </span>
                : (e.playerIds?.length ?? 0) > 0 && <span title={`Only ${e.playerIds!.length} player(s)`}>🎯 </span>}
              {/* #97: a trap kit reads differently depending on whether a player has
                  deployed it yet — an unarmed one is a card on a table, an armed one is
                  live in the woods and the GM may want to undo it. */}
              {e.trapKitCode && (e.armedAt
                ? <span title={`Armed by ${e.armedByName ?? 'a player'}`}>🪤 </span>
                : <span title={`Trap kit ${e.trapKitCode} — not armed yet`}>🃏 </span>)}
              {e.revealOnFire && e.revealOnFire !== 'none' && <span title="Reveals the checkpoint when it fires">👁 </span>}
              P{e.priority ?? 0}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function timedLabel(start?: TimedBound, end?: TimedBound): string {
  const lbl = (b: TimedBound | undefined, fb: string) => {
    if (!b) return fb;
    if (b.kind === 'game-start') return 'start';
    if (b.kind === 'game-end') return 'end';
    return `+${b.atMinute ?? 0}m`;
  };
  return `${lbl(start, 'start')}→${lbl(end, 'end')}`;
}
