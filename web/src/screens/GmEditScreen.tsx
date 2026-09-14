import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useGame } from '@/context/GameContext';
import {
  addRunbookEntries, addStoryline, deleteStoryline, gameConfig, setEntryStorylines,
  updateRunbookEntries, updateRunbookEntry, updateStoryline,
} from '@/services/gameService';
import { friendlyError } from '@/services/errorUtils';
import {
  boundMinutes, groupBySite, groupByStoryline, nextColor, readCollapsed, silentCheckpoints,
  toMillis, writeCollapsed,
} from '@/services/storylines';
import { buildEntryPayload, forCreate, formFromEntry, type EntryForm } from '@/services/runbookWrite';
import { announcementGap, renameSite, retimeData, shiftUpdates, siblingPlan } from '@/services/cadence';
import { DoTheSame, FitsTheCadence } from '@/components/gm-edit/DrawExtras';
import { CadenceBuilder } from '@/components/gm-edit/CadenceBuilder';
import { ScheduledAnnouncementsModal } from '@/screens/RunbookScreen';
import type { DrawResult } from '@/components/gm-edit/useLaneDrag';
import { storylineIssues, type Issue } from '@shared/common/storylineChecks';
import { EventTable, type SortKey } from '@/components/gm-edit/EventTable';
import { ExpandedRow } from '@/components/gm-edit/ExpandedRow';
import { StorylineBar } from '@/components/gm-edit/StorylineBar';
import { Timeline } from '@/components/gm-edit/Timeline';
import { CheckStrip } from '@/components/gm-edit/CheckStrip';
import { columnLabel, ghostBtn, primaryBtn, segmentedItem, segmentedWrap } from '@/components/gm-edit/styles';
import { RunbookImportModal } from '@/components/RunbookImportModal';
import { PresetModal } from '@/components/PresetModal';
import { SponsorModal } from '@/components/SponsorModal';
import { runbookToCsv } from '@/services/runbookCsv';
import { downloadCsv } from '@/services/csv';
import type { RunbookEntry } from '@shared/types';

/**
 * The GM edit view (ROADMAP #117) — one screen replacing the split between the setup
 * screen's checkpoint modal and the separate `/runbook` page.
 *
 * Two tabs over the same data: **Timeline** (5a) lays the game out against the clock;
 * **Table** (7a) authors and audits it without one. `selectedEntryId` and the collapsed set
 * live here rather than inside either view, because switching tabs with a row open has to
 * land on that same event in the other view.
 *
 * Reached via `?ui=next`; `?ui=legacy` keeps the old runbook. See `services/uiVersion.ts`.
 */
type View = 'timeline' | 'table' | 'map' | 'sites';

export function GmEditScreen() {
  const { gameId } = useParams<{ gameId: string }>();
  const navigate = useNavigate();
  const {
    game, phase, checkpoints, runbookEntries, storylines, members, entryTrips, scheduledEvents,
    loadGame, clearGame,
  } = useGame();

  useEffect(() => {
    if (gameId) loadGame(gameId, 'gm');
    return () => clearGame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);

  const players = useMemo(
    () => members.filter((m) => m.role === 'player').map((m) => ({ userId: m.userId, displayName: m.displayName })),
    [members]
  );

  const [view, setView] = useState<View>('table');
  const [sortKey, setSortKey] = useState<SortKey>('storyline');
  const [groupBy, setGroupBy] = useState<'storyline' | 'site'>('storyline');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Which group the selection was opened from, so a multi-tagged entry's editor opens where
  // it was clicked rather than in the first group that happens to hold it.
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [draft, setDraft] = useState<EntryForm | null>(null);
  // Phase 4 (6a): the span the GM drew, while its new event is open. `siblingChecked` null
  // means "the default" — every sibling that fits is ticked.
  const [drawn, setDrawn] = useState<DrawResult | null>(null);
  const [siblingChecked, setSiblingChecked] = useState<Set<string> | null>(null);
  const [gapKept, setGapKept] = useState(false);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);

  // Modals ported wholesale from RunbookScreen — the "no modals" rule in the handoff is
  // about *editing*, and these are import wizards, not editors.
  const [csvFile, setCsvFile] = useState<{ name: string; text: string } | null>(null);
  const [showPresets, setShowPresets] = useState(false);
  const [showSponsor, setShowSponsor] = useState(false);
  // #61, ported from the legacy runbook: clock-fired rows (broadcasts, player count, gear
  // drops, GM reminders). The first build of this screen left it out, so a GM who switched
  // to `?ui=next` had no way to author a run-sheet row at all.
  const [showScheduled, setShowScheduled] = useState(false);
  // Phase 4 (6b): the cadence builder replaces the body while it is open.
  const [building, setBuilding] = useState(false);

  // Collapse is per tab (session storage) — two GMs share the game doc, and a shared flag
  // would fold a storyline under a colleague's cursor. See `storylines.ts`.
  // Adjusted during render rather than in an effect: reading session storage in an effect
  // would render one frame with everything expanded before folding it, which is a visible
  // flash on a runbook with a dozen storylines.
  const [collapsedState, setCollapsedState] = useState(() => ({
    gameId: gameId ?? '',
    ids: gameId ? readCollapsed(gameId) : new Set<string>(),
  }));
  if (collapsedState.gameId !== (gameId ?? '')) {
    setCollapsedState({
      gameId: gameId ?? '',
      ids: gameId ? readCollapsed(gameId) : new Set<string>(),
    });
  }
  const collapsed = collapsedState.ids;
  const toggleGroup = useCallback((id: string) => {
    setCollapsedState((prev) => {
      const next = new Set(prev.ids);
      if (next.has(id)) next.delete(id); else next.add(id);
      if (prev.gameId) writeCollapsed(prev.gameId, next);
      return { gameId: prev.gameId, ids: next };
    });
  }, []);

  const durationMinutes = gameConfig(game).durationMinutes;
  const startedAtMs = toMillis(game?.startedAt);
  const isFinished = phase === 'results' || phase === 'cleanup';

  const visibleEntries = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return runbookEntries;
    const cpName = (id?: string) => checkpoints.find((c) => c.id === id)?.name?.toLowerCase() ?? '';
    return runbookEntries.filter(
      (e) =>
        e.name?.toLowerCase().includes(q) ||
        e.effect?.message?.toLowerCase().includes(q) ||
        cpName(e.checkpointId).includes(q)
    );
  }, [runbookEntries, filter, checkpoints]);

  const groups = useMemo(
    () =>
      groupBy === 'site'
        ? groupBySite(visibleEntries, storylines, checkpoints, entryTrips, durationMinutes)
        : groupByStoryline(visibleEntries, storylines, entryTrips, durationMinutes),
    [groupBy, visibleEntries, storylines, checkpoints, entryTrips, durationMinutes]
  );

  // Checks run per storyline, so an issue is attributable to the design it belongs to
  // rather than to the runbook as an undifferentiated pile.
  const { issuesByGroup, issuesByEntry, issueCount } = useMemo(() => {
    const byGroup = new Map<string, Issue[]>();
    const byEntry = new Map<string, Issue[]>();
    let count = 0;
    for (const g of groups) {
      const issues = storylineIssues(g.entries, {
        entries: runbookEntries,
        checkpoints,
        trips: entryTrips,
        durationMinutes,
        isFinished,
      });
      byGroup.set(g.id, issues);
      count += issues.filter((i) => i.severity === 'warn').length;
      for (const i of issues) {
        for (const id of i.entryIds) {
          const list = byEntry.get(id) ?? [];
          list.push(i);
          byEntry.set(id, list);
        }
      }
    }
    return { issuesByGroup: byGroup, issuesByEntry: byEntry, issueCount: count };
  }, [groups, runbookEntries, checkpoints, entryTrips, durationMinutes, isFinished]);

  const silent = useMemo(
    () => silentCheckpoints(checkpoints, runbookEntries),
    [checkpoints, runbookEntries]
  );

  // --- selection ---------------------------------------------------------
  // Opening a row seeds the draft from it; the draft is what the editor mutates, so an
  // abandoned edit never touches the entry. Both survive the tab switch.
  const selectEntry = useCallback((id: string | null, groupId?: string) => {
    // A re-select of the same entry with no group — the save round-trip — keeps the editor
    // in the group it is already open in, instead of jumping to the first one that holds it.
    setSelectedGroupId((prev) =>
      groupId !== undefined ? groupId : id !== null && id === selectedId ? prev : null
    );
    setSelectedId(id);
    if (id === null) { setDraft(null); setDrawn(null); return; }
    const entry = runbookEntries.find((e) => e.id === id) ?? null;
    setDraft(formFromEntry(entry, checkpoints[0]?.id ?? ''));
  }, [runbookEntries, checkpoints, selectedId]);

  const addTo = useCallback((storylineId: string | null) => {
    if (checkpoints.length === 0) {
      window.alert('Add a checkpoint on the map first — an event has to happen somewhere.');
      return;
    }
    // Pre-fill from the storyline's most recent member, which is the one creation behaviour
    // the handoff specifies outright (6a/6b are the drag layer, held for a later phase).
    const group = groups.find((g) => g.storyline?.id === storylineId);
    const recent = group?.entries[group.entries.length - 1] ?? null;
    const seed = formFromEntry(recent, checkpoints[0].id, storylineId ? [storylineId] : []);
    setSelectedId('__new__');
    setSelectedGroupId(null);
    setDrawn(null);
    setDraft({
      ...seed,
      name: '',
      storylineIds: storylineId ? [storylineId] : [],
      effect: { ...seed.effect, message: '' },
    });
  }, [checkpoints, groups]);

  async function createStoryline(name: string) {
    if (!gameId) return;
    setBusy(true);
    try {
      await addStoryline(gameId, name, storylines.length, nextColor(storylines));
    } catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  async function renameStoryline(id: string, name: string) {
    if (!gameId) return;
    try { await updateStoryline(gameId, id, { name }); }
    catch (err) { window.alert(friendlyError(err)); }
  }

  async function removeStoryline(id: string) {
    if (!gameId) return;
    setBusy(true);
    try { await deleteStoryline(gameId, id, runbookEntries); }
    catch (err) { window.alert(friendlyError(err)); }
    finally { setBusy(false); }
  }

  function exportCsv() {
    const stamp = new Date().toISOString().slice(0, 10);
    const safe = (game?.name ?? 'game').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    downloadCsv(`runbook-${safe}-${stamp}.csv`, runbookToCsv(runbookEntries, checkpoints));
  }

  async function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try { setCsvFile({ name: file.name, text: await file.text() }); }
    catch (err) { window.alert(friendlyError(err)); }
  }

  // --- Phase 4: authoring on the timeline --------------------------------
  async function retime(entryId: string, start: number, end: number) {
    if (!gameId) return;
    try { await updateRunbookEntry(gameId, entryId, retimeData(start, end)); }
    catch (err) { window.alert(friendlyError(err)); }
  }

  /** Every timed member moves together, in one batch, so the gaps between them survive. */
  async function shift(groupId: string, delta: number) {
    const g = groups.find((x) => x.id === groupId);
    if (!gameId || !g) return;
    const updates = shiftUpdates(g.entries, delta, durationMinutes);
    if (updates.length === 0) return;
    try { await updateRunbookEntries(gameId, updates); }
    catch (err) { window.alert(friendlyError(err)); }
  }

  /**
   * Dropping a lane on a storyline header moves it there: the tag it was dragged *from* is
   * swapped for the one it landed on, and any other tags it carries are kept. From Untagged,
   * it simply gains the tag.
   */
  async function retag(entryId: string, fromGroupId: string, toGroupId: string) {
    const e = runbookEntries.find((x) => x.id === entryId);
    if (!gameId || !e) return;
    const known = new Set(storylines.map((sl) => sl.id));
    const kept = (e.storylineIds ?? []).filter((id) => known.has(id) && id !== fromGroupId);
    const next = kept.includes(toGroupId) ? kept : [...kept, toGroupId];
    try { await setEntryStorylines(gameId, entryId, next); }
    catch (err) { window.alert(friendlyError(err)); }
  }

  /** A span drawn on a lane opens a new timed event, seeded from the storyline's latest member. */
  function draw(d: DrawResult) {
    if (checkpoints.length === 0) {
      window.alert('Add a checkpoint on the map first — an event has to happen somewhere.');
      return;
    }
    const group = groups.find((g) => g.id === d.groupId);
    const recent = group?.entries[group.entries.length - 1] ?? null;
    const checkpointId = d.checkpointId ?? recent?.checkpointId ?? checkpoints[0].id;
    const seed = formFromEntry(recent, checkpointId, d.storylineId ? [d.storylineId] : []);
    setDrawn(d);
    setSiblingChecked(null);
    setGapKept(false);
    setSelectedId('__new__');
    setSelectedGroupId(null);
    setDraft({
      ...seed,
      checkpointId,
      name: '',
      trigger: 'timed',
      startAt: { kind: 'time', atMinute: d.start },
      endAt: { kind: 'time', atMinute: d.end },
      storylineIds: d.storylineId ? [d.storylineId] : [],
      slots: [],
      defaultNone: false,
      targeted: false,
      playerIds: [],
      trapKitCode: null,
    });
  }

  // The plan for the open drawn event, from the draft's *current* window — the GM may retype
  // the times in the sentence after drawing, and the panels follow.
  const drawPlan = useMemo(() => {
    if (selectedId !== '__new__' || !drawn || !draft || draft.trigger !== 'timed') return null;
    const start = boundMinutes(draft.startAt, durationMinutes) ?? drawn.start;
    const end = boundMinutes(draft.endAt, durationMinutes) ?? drawn.end;
    const group = drawn.storylineId ? groups.find((g) => g.storyline?.id === drawn.storylineId) : null;
    return {
      start,
      end,
      siblings: group
        ? siblingPlan({ checkpointId: draft.checkpointId, start, end }, group.entries, runbookEntries, checkpoints, durationMinutes)
        : [],
      gap: announcementGap(draft.checkpointId, start, runbookEntries, scheduledEvents, durationMinutes),
    };
  }, [selectedId, drawn, draft, durationMinutes, groups, runbookEntries, checkpoints, scheduledEvents]);

  const checkedSiblings = drawPlan
    ? siblingChecked ?? new Set(drawPlan.siblings.filter((r) => r.status === 'ok').map((r) => r.checkpointId))
    : new Set<string>();
  const siblingsToWrite = drawPlan?.siblings.filter((r) => r.status === 'ok' && checkedSiblings.has(r.checkpointId)) ?? [];

  /** Writes the drawn event and every ticked sibling in one batch. */
  async function createDrawn(form: EntryForm): Promise<void> {
    if (!gameId) return;
    const siteName = checkpoints.find((c) => c.id === form.checkpointId)?.name ?? '';
    const forms: EntryForm[] = [
      form,
      ...siblingsToWrite.map((r) => ({
        ...form,
        checkpointId: r.checkpointId,
        name: renameSite(form.name, siteName, r.name),
        startAt: { kind: 'time' as const, atMinute: r.start },
        endAt: { kind: 'time' as const, atMinute: r.end },
        effect: { ...form.effect, message: renameSite(form.effect.message ?? '', siteName, r.name) },
      })),
    ];
    const rows = forms.map((f) => forCreate(buildEntryPayload(f, null)));
    await addRunbookEntries(gameId, rows as unknown as Omit<RunbookEntry, 'id' | 'createdAt'>[]);
    setDrawn(null);
  }

  const drawExtras = drawPlan ? (
    <>
      {drawPlan.gap && !gapKept && (
        <FitsTheCadence
          gap={drawPlan.gap}
          onTighten={() => {
            const len = drawPlan.end - drawPlan.start;
            const to = drawPlan.gap!.tightenTo;
            setDraft((d) => d && {
              ...d,
              startAt: { kind: 'time', atMinute: to },
              endAt: { kind: 'time', atMinute: Math.min(durationMinutes, to + len) },
            });
          }}
          onKeep={() => setGapKept(true)}
        />
      )}
      {drawPlan.siblings.length > 0 && (
        <DoTheSame
          rows={drawPlan.siblings}
          checked={checkedSiblings}
          onToggle={(id) => {
            const next = new Set(checkedSiblings);
            if (next.has(id)) next.delete(id); else next.add(id);
            setSiblingChecked(next);
          }}
        />
      )}
    </>
  ) : undefined;

  // Timed checkpoint reveals are authored on the checkpoint itself, so the legacy pane
  // excluded them; the same split holds here.
  const announcements = scheduledEvents.filter((e) => e.type !== 'reveal-checkpoint');
  const crew = members
    .filter((m) => m.role === 'crew')
    .map((m) => ({ userId: m.userId, displayName: m.displayName }));

  /** After a cadence is created: show it on the timeline, expanded. */
  function cadenceCommitted(storylineId: string) {
    setBuilding(false);
    setView('timeline');
    setCollapsedState((prev) => {
      const next = new Set(prev.ids);
      next.delete(storylineId);
      if (prev.gameId) writeCollapsed(prev.gameId, next);
      return { gameId: prev.gameId, ids: next };
    });
  }

  const selectedEntry = selectedId && selectedId !== '__new__'
    ? runbookEntries.find((e) => e.id === selectedId) ?? null
    : null;

  const renderExpanded = (entry: RunbookEntry | null) =>
    draft ? (
      <ExpandedRow
        gameId={gameId!}
        entry={entry}
        allEntries={runbookEntries}
        form={draft}
        setForm={setDraft}
        storylines={storylines}
        checkpoints={checkpoints}
        players={players}
        durationMinutes={durationMinutes}
        issues={entry ? issuesByEntry.get(entry.id) ?? [] : []}
        onCollapse={() => selectEntry(null)}
        onSaved={(id) => selectEntry(id)}
        onDeleted={() => selectEntry(null)}
        rightRailExtra={entry ? undefined : drawExtras}
        onCreate={!entry && drawPlan ? createDrawn : undefined}
        createLabel={
          !entry && drawPlan
            ? `Create ${1 + siblingsToWrite.length} event${siblingsToWrite.length ? 's' : ''}`
            : undefined
        }
      />
    ) : null;

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>
      {/* Header */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          padding: '10px 16px',
          borderBottom: '1px solid var(--border)',
          flexShrink: 0,
        }}
      >
        <button style={{ ...ghostBtn, padding: '5px 11px' }} onClick={() => navigate(`/games/${gameId}`)}>
          ← Game
        </button>
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: 17,
              fontWeight: 800,
              letterSpacing: '-.2px',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {game?.name ?? '…'}
          </div>
          <div style={{ font: '400 10px var(--mono)', color: 'var(--text-muted)', marginTop: 3, whiteSpace: 'nowrap' }}>
            {checkpoints.length} checkpoints · {runbookEntries.length} events ·{' '}
            {players.length} tributes · {phase}
          </div>
        </div>
        <span style={{ flex: 1, minWidth: 12 }} />
        <div style={{ ...segmentedWrap, flexShrink: 0 }}>
          {(['timeline', 'table'] as View[]).map((v) => (
            <button key={v} type="button" style={segmentedItem(view === v)} onClick={() => setView(v)}>
              {v === 'timeline' ? 'Timeline' : 'Table'}
            </button>
          ))}
          {(['map', 'sites'] as View[]).map((v) => (
            <button
              key={v}
              type="button"
              disabled
              title="Not designed yet — checkpoint placement still lives on the game screen."
              style={{ ...segmentedItem(false), opacity: 0.4, cursor: 'not-allowed' }}
            >
              {v === 'map' ? 'Map' : 'Sites'}
            </button>
          ))}
        </div>
      </header>

      {!building && <StorylineBar
        storylines={storylines}
        groups={groups}
        collapsed={collapsed}
        groupBy={groupBy}
        onGroupBy={setGroupBy}
        onToggle={toggleGroup}
        onCreate={createStoryline}
        onRename={renameStoryline}
        onDelete={removeStoryline}
      />}

      {!building && (
      <>
      {/* Toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 9,
          padding: '7px 14px',
          background: 'var(--surface-toolbar)',
          borderBottom: '1px solid var(--rule-soft)',
          flexShrink: 0,
          flexWrap: 'wrap',
        }}
      >
        <button type="button" style={primaryBtn} disabled={busy} onClick={() => addTo(null)}>
          + New event
        </button>
        <button type="button" style={ghostBtn} onClick={exportCsv} disabled={runbookEntries.length === 0}>
          ⬇ Export CSV
        </button>
        <label style={{ ...ghostBtn, cursor: checkpoints.length ? 'pointer' : 'not-allowed', opacity: checkpoints.length ? 1 : 0.5 }}>
          ⬆ Import CSV
          <input type="file" accept=".csv,text/csv" style={{ display: 'none' }} disabled={!checkpoints.length} onChange={handleCsvFile} />
        </label>
        <button type="button" style={ghostBtn} onClick={() => setShowPresets(true)} disabled={!checkpoints.length}>
          ✨ Preset
        </button>
        <button type="button" style={ghostBtn} onClick={() => setShowSponsor(true)} disabled={!checkpoints.length}>
          🎁 Sponsor gear
        </button>
        <button type="button" style={ghostBtn} onClick={() => setShowScheduled(true)}>
          ⏰ Scheduled{announcements.length ? ` (${announcements.length})` : ''}
        </button>
        <button
          type="button"
          style={ghostBtn}
          disabled={!checkpoints.length}
          title="Author a repeated set — announce, reveal, open, last call — across several sites at once"
          onClick={() => { selectEntry(null); setBuilding(true); }}
        >
          ✦ Cadence builder
        </button>

        <span style={{ width: 1, height: 20, background: 'var(--border)' }} />

        <span style={columnLabel}>Sort</span>
        <div style={segmentedWrap}>
          {(['storyline', 'time', 'site', 'kind'] as SortKey[]).map((k) => (
            <button key={k} type="button" style={segmentedItem(sortKey === k)} onClick={() => setSortKey(k)}>
              {k[0].toUpperCase() + k.slice(1)}
            </button>
          ))}
        </div>

        {issueCount > 0 && (
          <span
            style={{
              padding: '3px 10px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 700,
              color: 'var(--hazard)',
              background: 'rgba(232,64,42,.1)',
              border: '1px solid rgba(232,64,42,.5)',
            }}
          >
            {issueCount} need{issueCount === 1 ? 's' : ''} attention
          </span>
        )}

        <span style={{ flex: 1 }} />
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="🔍 Filter…"
          style={{
            width: 190,
            padding: '5px 10px',
            borderRadius: 7,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--text)',
            fontSize: 12,
            fontFamily: 'inherit',
          }}
        />
      </div>

      </>
      )}

      {/* Body */}
      {building ? (
        <CadenceBuilder
          gameId={gameId!}
          checkpoints={checkpoints}
          storylines={storylines}
          entries={runbookEntries}
          durationMinutes={durationMinutes}
          onClose={() => setBuilding(false)}
          onCommitted={cadenceCommitted}
        />
      ) : view === 'table' ? (
        <EventTable
          groups={groups}
          sortKey={sortKey}
          groupBy={groupBy}
          collapsed={collapsed}
          selectedId={selectedId}
          selectedGroupId={selectedGroupId}
          checkpoints={checkpoints}
          trips={entryTrips}
          durationMinutes={durationMinutes}
          issuesByEntry={issuesByEntry}
          onToggleGroup={toggleGroup}
          onSelect={selectEntry}
          onAddTo={addTo}
          renderExpanded={(e) => renderExpanded(e)}
        />
      ) : (
        <Timeline
          groups={groups}
          collapsed={collapsed}
          selectedId={selectedId}
          checkpoints={checkpoints}
          silent={silent}
          trips={entryTrips}
          durationMinutes={durationMinutes}
          startedAtMs={startedAtMs}
          phase={phase}
          issuesByEntry={issuesByEntry}
          onToggleGroup={toggleGroup}
          onSelect={selectEntry}
          groupBy={groupBy}
          onRetime={retime}
          onDraw={draw}
          onRetag={retag}
          onShift={shift}
        />
      )}

      {/*
        The editor docks under the body in the two cases that have no row to expand into: a
        brand-new event, and any selection made on the timeline (whose lanes are bars, not
        table rows). Without this, clicking a bar set the selection and nothing opened.
        Capped so the editor can never push the lanes off screen entirely.
      */}
      {!building && draft && (view === 'timeline' || selectedId === '__new__') && (
        <div style={{ flexShrink: 0, maxHeight: '55%', overflowY: 'auto' }}>
          {renderExpanded(selectedEntry)}
        </div>
      )}

      {!building && (
        <CheckStrip
          groups={groups}
          issuesByGroup={issuesByGroup}
          onSelect={selectEntry}
        />
      )}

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
          gameId={gameId!}
          events={announcements}
          checkpoints={checkpoints}
          crew={crew}
          onClose={() => setShowScheduled(false)}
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
    </div>
  );
}
