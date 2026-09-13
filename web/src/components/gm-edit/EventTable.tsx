import { Fragment } from 'react';
import type { CSSProperties } from 'react';
import { KIND_META, ordinalLabel } from '@/services/checkpointKinds';
import {
  entrySpan, fmtElapsed, tint, type StorylineGroup,
} from '@/services/storylines';
import { COL, EFFECT_COLOR, columnLabel, warnBadge } from './styles';
import type { Issue } from '@shared/common/storylineChecks';
import type { Checkpoint, EntryTrip, RunbookEntry } from '@shared/types';

/**
 * The 7a table (ROADMAP #117) — every event at once, grouped under collapsible storyline
 * headers, with no time axis.
 *
 * The timeline answers "does the chronology hold together"; this answers "what is in the
 * game", which is the question a GM has while authoring. Clicking a row expands the complete
 * edit flow **inside the table** — the expanded row is rendered by the caller so it can own
 * the draft state that has to survive a tab switch.
 */

export type SortKey = 'storyline' | 'time' | 'site' | 'kind';

/** Fixed columns + gaps + padding + a readable EVENT column. Below this the table scrolls. */
const MIN_TABLE_W =
  COL.disclosure + COL.icon + COL.site + COL.when + COL.who + COL.effect + COL.priority +
  COL.lastRun + 8 * 10 + 28 + 120;

export function EventTable({
  groups, sortKey, groupBy, collapsed, selectedId, selectedGroupId, checkpoints, trips,
  durationMinutes, issuesByEntry, onToggleGroup, onSelect, onAddTo, renderExpanded,
}: {
  groups: StorylineGroup[];
  sortKey: SortKey;
  /** Which axis the headers represent — the add-button's wording follows it. */
  groupBy: 'storyline' | 'site';
  collapsed: Set<string>;
  selectedId: string | null;
  /** The group the selection was opened from, when it was opened from a group row. */
  selectedGroupId: string | null;
  checkpoints: Checkpoint[];
  trips: readonly EntryTrip[];
  durationMinutes: number;
  issuesByEntry: Map<string, Issue[]>;
  onToggleGroup: (id: string) => void;
  onSelect: (id: string | null, groupId?: string) => void;
  onAddTo: (storylineId: string | null) => void;
  renderExpanded: (entry: RunbookEntry) => React.ReactNode;
}) {
  const cpName = (id: string | undefined) =>
    // #97: an unarmed trap kit genuinely has no site yet — say so rather than rendering a
    // broken reference to a checkpoint that was never chosen.
    !id ? 'Not placed yet' : checkpoints.find((c) => c.id === id)?.name ?? 'Unknown site';

  const tripsByEntry = new Map<string, EntryTrip[]>();
  for (const t of trips) {
    const list = tripsByEntry.get(t.entryId) ?? [];
    list.push(t);
    tripsByEntry.set(t.entryId, list);
  }

  // Sorting by anything other than Storyline drops the group headers and shows the storyline
  // as a per-row chip instead (the handoff's 7b layout).
  const flat = sortKey !== 'storyline';

  const rows: RunbookEntry[] = flat
    ? sortEntries(groups.flatMap((g) => g.entries), sortKey, durationMinutes, cpName)
    : [];
  // A row tagged twice appears under both groups; flattened, it should appear once.
  const seen = new Set<string>();
  const uniqueFlat = rows.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));

  // A multi-tagged entry appears under every group it carries, but it is edited in exactly
  // one place. Rendering the editor at every occurrence (the first build did) mounted two
  // editors on one draft: the window Ctrl+S listener registered twice, so one keypress saved
  // twice, and scroll-into-view landed on whichever mounted last instead of where the GM
  // clicked. The editor opens in the group it was clicked from, else the first visible group
  // that holds the entry (a selection from the timeline or the check strip has no group).
  const editorGroupId = (() => {
    if (flat || !selectedId) return null;
    const holds = (g: StorylineGroup) =>
      !collapsed.has(g.id) && g.entries.some((e) => e.id === selectedId);
    const clicked = groups.find((g) => g.id === selectedGroupId);
    if (clicked && holds(clicked)) return clicked.id;
    return groups.find(holds)?.id ?? null;
  })();

  return (
    // The table never crushes its columns: below MIN_TABLE_W the whole thing scrolls
    // sideways as one block, so the header stays aligned with the rows under it.
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflowX: 'auto' }}>
      {/* Column header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '6px 14px',
          borderBottom: '1px solid var(--rule-soft)',
          flexShrink: 0,
          minWidth: MIN_TABLE_W,
          ...columnLabel,
        }}
      >
        <span style={{ width: COL.disclosure, flexShrink: 0 }} />
        <span style={{ width: COL.icon, flexShrink: 0 }} />
        <span style={{ flex: 1, minWidth: 120 }}>Event</span>
        <span style={{ width: COL.site, flexShrink: 0 }}>Site</span>
        <span style={{ width: COL.when, flexShrink: 0 }}>When</span>
        <span style={{ width: COL.who, flexShrink: 0 }}>Who</span>
        <span style={{ width: COL.effect, flexShrink: 0 }}>Effect</span>
        <span style={{ width: COL.priority, flexShrink: 0 }}>P</span>
        <span style={{ width: COL.lastRun, flexShrink: 0 }}>Last run</span>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', minWidth: MIN_TABLE_W }}>
        {flat
          ? uniqueFlat.map((e) => (
              <Fragment key={e.id}>
                {e.id === selectedId
                  ? renderExpanded(e)
                  : (
                    <Row
                      entry={e}
                      cpName={cpName}
                      durationMinutes={durationMinutes}
                      trips={tripsByEntry.get(e.id) ?? []}
                      issues={issuesByEntry.get(e.id) ?? []}
                      onClick={() => onSelect(e.id)}
                      groupHex={groupHexFor(groups, e)}
                      groupName={groupNameFor(groups, e)}
                    />
                  )}
              </Fragment>
            ))
          : groups.map((g) => {
              const isCollapsed = collapsed.has(g.id);
              return (
                <Fragment key={g.id}>
                  <GroupHeader
                    group={g}
                    collapsed={isCollapsed}
                    onToggle={() => onToggleGroup(g.id)}
                    onAdd={() => onAddTo(g.storyline?.id ?? null)}
                    addLabel={groupBy === 'site' ? '+ add an event here' : '+ add to this storyline'}
                  />
                  {!isCollapsed &&
                    sortEntries(g.entries, 'time', durationMinutes, cpName).map((e) =>
                      e.id === selectedId && g.id === editorGroupId ? (
                        <Fragment key={e.id}>{renderExpanded(e)}</Fragment>
                      ) : (
                        <Row
                          key={e.id}
                          entry={e}
                          cpName={cpName}
                          durationMinutes={durationMinutes}
                          trips={tripsByEntry.get(e.id) ?? []}
                          issues={issuesByEntry.get(e.id) ?? []}
                          onClick={() => onSelect(e.id, g.id)}
                          tintHex={g.hex}
                          editingElsewhere={e.id === selectedId}
                        />
                      )
                    )}
                  {!isCollapsed && g.entries.length === 0 && (
                    <div
                      style={{
                        padding: '9px 14px 9px 52px',
                        fontSize: 11.5,
                        color: 'var(--text-muted)',
                        borderBottom: '1px solid var(--rule-row)',
                      }}
                    >
                      Nothing here yet.
                    </div>
                  )}
                </Fragment>
              );
            })}

        {groups.length === 0 && (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
            No events yet. Add a checkpoint on the map, then create the first event here.
          </div>
        )}
      </div>
    </div>
  );
}

function groupHexFor(groups: StorylineGroup[], e: RunbookEntry): string | undefined {
  return groups.find((g) => g.storyline && g.entries.some((x) => x.id === e.id))?.hex;
}
function groupNameFor(groups: StorylineGroup[], e: RunbookEntry): string | undefined {
  return groups.find((g) => g.storyline && g.entries.some((x) => x.id === e.id))?.name;
}

function GroupHeader({
  group, collapsed, onToggle, onAdd, addLabel,
}: {
  group: StorylineGroup;
  collapsed: boolean;
  onToggle: () => void;
  onAdd: () => void;
  addLabel: string;
}) {
  const summary = group.span
    ? `${group.count} event${group.count === 1 ? '' : 's'} · ${fmtElapsed(group.span.start)} → ${fmtElapsed(group.span.end)}`
    : `${group.count} event${group.count === 1 ? '' : 's'} · no clock`;

  return (
    <div
      onClick={onToggle}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        padding: '5px 14px',
        background: 'var(--surface-row)',
        borderBottom: '1px solid var(--rule-lane)',
        cursor: 'pointer',
      }}
    >
      <span style={{ width: COL.disclosure, fontSize: 10, color: group.hex }}>
        {collapsed ? '▸' : '▾'}
      </span>
      <span style={{ width: 7, height: 7, borderRadius: 999, background: group.hex, flexShrink: 0 }} />
      <span style={{ fontSize: 11, fontWeight: 800 }}>{group.name}</span>
      <span style={{ font: '500 9.5px var(--mono)', color: 'var(--text-muted)' }}>{summary}</span>
      {group.firedCount > 0 && (
        <span style={{ font: '500 9.5px var(--mono)', color: 'var(--moss)' }}>
          {group.firedCount} fired
        </span>
      )}
      <span style={{ flex: 1 }} />
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onAdd(); }}
        style={{
          border: 'none',
          background: 'transparent',
          color: group.hex,
          fontSize: 11,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        {addLabel}
      </button>
    </div>
  );
}

function Row({
  entry, cpName, durationMinutes, trips, issues, onClick, tintHex, groupHex, groupName,
  editingElsewhere,
}: {
  entry: RunbookEntry;
  cpName: (id: string | undefined) => string;
  durationMinutes: number;
  trips: EntryTrip[];
  issues: Issue[];
  onClick: () => void;
  tintHex?: string;
  groupHex?: string;
  groupName?: string;
  /** This entry is open in another group's copy of the row. */
  editingElsewhere?: boolean;
}) {
  const meta = KIND_META[entry.effect?.kind ?? 'gm-notify'];
  const span = entrySpan(entry, durationMinutes);
  const warn = issues.find((i) => i.severity === 'warn');

  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '0 14px',
        height: 30,
        borderBottom: '1px solid var(--rule-row)',
        borderLeft: tintHex ? `3px solid ${tintHex}` : '3px solid transparent',
        background: editingElsewhere
          ? 'rgba(212,137,63,.10)'
          : warn ? 'rgba(232,64,42,.06)' : undefined,
        cursor: 'pointer',
      }}
    >
      <span style={{ width: COL.disclosure, flexShrink: 0 }} />
      <span style={{ width: COL.icon, flexShrink: 0, fontSize: 13 }}>{meta.emoji}</span>

      <span style={{ flex: 1, minWidth: 120, display: 'flex', alignItems: 'center', overflow: 'hidden' }}>
        <span style={ellipsis(12, 'var(--text)')}>{entry.name || '(unnamed)'}</span>
        {warn?.badge && <span style={warnBadge}>{warn.badge}</span>}
        {groupName && groupHex && (
          <span
            style={{
              marginLeft: 6,
              padding: '1px 7px',
              borderRadius: 999,
              fontSize: 9.5,
              fontWeight: 700,
              color: groupHex,
              background: tint(groupHex, 0.16),
              whiteSpace: 'nowrap',
            }}
          >
            {groupName}
          </span>
        )}
      </span>

      <span style={{ width: COL.site, flexShrink: 0, ...ellipsis(11.5, 'var(--text-secondary)') }}>
        {cpName(entry.checkpointId)}
      </span>

      <span
        style={{
          width: COL.when,
          flexShrink: 0,
          font: '500 10.5px var(--mono)',
          color: span ? 'var(--accent)' : 'var(--text-secondary)',
          whiteSpace: 'nowrap',
        }}
      >
        {whenLabel(entry, span)}
      </span>

      <span style={{ width: COL.who, flexShrink: 0, ...ellipsis(11, 'var(--text-secondary)') }}>
        {whoLabel(entry)}
      </span>

      <span
        style={{
          width: COL.effect,
          flexShrink: 0,
          fontSize: 11,
          color: EFFECT_COLOR[entry.effect?.kind ?? 'gm-notify'],
          fontWeight: 600,
        }}
      >
        {meta.label}
      </span>

      <span style={{ width: COL.priority, flexShrink: 0, font: '500 10.5px var(--mono)', color: 'var(--text-muted)' }}>
        {entry.priority ?? 0}
      </span>

      <span
        style={{
          width: COL.lastRun,
          flexShrink: 0,
          font: '500 10.5px var(--mono)',
          color: trips.length > 0 ? 'var(--moss)' : 'var(--text-muted)',
          whiteSpace: 'nowrap',
        }}
      >
        {trips.length > 0 ? `${trips.length} fire${trips.length === 1 ? '' : 's'}` : '◇ 0'}
      </span>
    </div>
  );
}

function whenLabel(e: RunbookEntry, span: { start: number; end: number } | null): string {
  if (span) return `${fmtElapsed(span.start)} → ${fmtElapsed(span.end)}`;
  if (e.trigger === 'gm-prompted') return 'you fire it';
  if (e.trigger === 'fixed-order') return 'by arrival';
  return 'on arrival';
}

function whoLabel(e: RunbookEntry): string {
  if (e.trigger === 'fixed-order') {
    const n = (e.queueSlots ?? []).findIndex((s) => s !== null);
    return n < 0 ? 'in order' : ordinalLabel(n);
  }
  if (e.targeted === true || (e.playerIds ?? []).length > 0) {
    const n = (e.playerIds ?? []).length;
    return n === 0 ? 'nobody yet' : `${n} player${n === 1 ? '' : 's'}`;
  }
  return 'whoever arrives';
}

function ellipsis(size: number, color: string): CSSProperties {
  return {
    fontSize: size,
    color,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };
}

function sortEntries(
  entries: RunbookEntry[],
  key: SortKey,
  duration: number,
  cpName: (id: string | undefined) => string
): RunbookEntry[] {
  const start = (e: RunbookEntry) => entrySpan(e, duration)?.start ?? Number.POSITIVE_INFINITY;
  const copy = [...entries];
  switch (key) {
    case 'time':
      // Untimed entries have no place on a clock, so they sort last rather than to 0:00 —
      // sorting them to the top would imply they happen at the start, which is exactly the
      // misreading that made "timed" mean "fires at this time" in the field.
      return copy.sort((a, b) => start(a) - start(b) || (b.priority ?? 0) - (a.priority ?? 0));
    case 'site':
      return copy.sort(
        (a, b) => cpName(a.checkpointId).localeCompare(cpName(b.checkpointId)) || start(a) - start(b)
      );
    case 'kind':
      return copy.sort(
        (a, b) =>
          (a.effect?.kind ?? '').localeCompare(b.effect?.kind ?? '') || start(a) - start(b)
      );
    default:
      return copy.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || start(a) - start(b));
  }
}
