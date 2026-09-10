import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { KIND_META } from '@/services/checkpointKinds';
import { useNow } from '@/hooks/useNow';
import {
  entrySpan, fmtElapsed, timelineShape, tint, tripMinutes, type StorylineGroup,
} from '@/services/storylines';
import { GUTTER, ROW_H, columnLabel } from './styles';
import type { Issue } from '@shared/common/storylineChecks';
import type { Checkpoint, EntryTrip, GamePhase, RunbookEntry } from '@shared/types';

/**
 * The 5a timeline (ROADMAP #117) — the whole game against the clock.
 *
 * Rows are storylines; collapsed, one roll-up bar, expanded, a row per member event. Read
 * before the game it says whether a design's chronology holds together; read after it, the
 * **hollow rings** say what actually happened, which is the comparison no other screen makes.
 *
 * Three layout rules here are not stylistic and will break the view if dropped — see
 * `Bar` and `NowGutter` below.
 */
export function Timeline({
  groups, collapsed, selectedId, checkpoints, silent, trips, durationMinutes, startedAtMs,
  phase, issuesByEntry, onToggleGroup, onSelect,
}: {
  groups: StorylineGroup[];
  collapsed: Set<string>;
  selectedId: string | null;
  checkpoints: Checkpoint[];
  silent: Checkpoint[];
  trips: readonly EntryTrip[];
  durationMinutes: number;
  startedAtMs: number | null;
  phase: GamePhase;
  issuesByEntry: Map<string, Issue[]>;
  onToggleGroup: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const now = useNow(30000);

  /**
   * The pixel width of the bar track, measured.
   *
   * The "is this bar wide enough for its label" decision **cannot** be a percentage. A
   * 30-minute window in a 3.5-hour game is 14% either way, but that is 162px on the 1400px
   * design frame and 43px on a 13" laptop pane — and 43px renders "The st". Measuring is the
   * only way to honour the handoff's first layout rule at every width.
   */
  const trackRef = useRef<HTMLDivElement>(null);
  const [trackPx, setTrackPx] = useState(0);
  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setTrackPx(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cpName = (id?: string) =>
    !id ? 'Not placed yet' : checkpoints.find((c) => c.id === id)?.name ?? 'Unknown site';

  const tripsByEntry = useMemo(() => {
    const m = new Map<string, EntryTrip[]>();
    for (const t of trips) {
      const list = m.get(t.entryId) ?? [];
      list.push(t);
      m.set(t.entryId, list);
    }
    return m;
  }, [trips]);

  // Ticks every 30 min. The last cell has no right border so the track doesn't double up
  // against the panel edge.
  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let m = 0; m <= durationMinutes; m += 30) out.push(m);
    return out;
  }, [durationMinutes]);

  // The playhead only means anything once the game has started. In `setup`/`lobby` there is
  // no `startedAt`, so there is no NOW and no fires — the view is purely the plan.
  const nowPct =
    startedAtMs && phase === 'play'
      ? Math.min(100, Math.max(0, ((now - startedAtMs) / 60000 / durationMinutes) * 100))
      : null;

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* Ruler */}
      <div style={{ display: 'flex', flexShrink: 0, borderBottom: '1px solid var(--rule-tick)' }}>
        <div
          style={{
            width: GUTTER,
            flexShrink: 0,
            borderRight: '1px solid var(--rule-soft)',
            padding: '6px 12px',
            ...columnLabel,
          }}
        >
          Storyline / Event
        </div>
        <div ref={trackRef} style={{ flex: 1, display: 'flex' }}>
          {ticks.map((m, i) => (
            <div
              key={m}
              style={{
                flex: 1,
                borderRight: i === ticks.length - 1 ? 'none' : '1px solid var(--rule-tick)',
                padding: '5px 0 0 6px',
                font: '500 10px var(--mono)',
                color: '#666',
              }}
            >
              {fmtElapsed(m)}
            </div>
          ))}
        </div>
      </div>

      {/* NOW gutter — its own 18px row. Absolutely positioning the badge over the first lane
          overlaps that lane's content, which is trap #3 from building the mock. */}
      <NowGutter pct={nowPct} />

      {/* Lanes */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', position: 'relative' }}>
        {nowPct !== null && (
          <div
            style={{
              position: 'absolute',
              left: `calc(${GUTTER}px + ${nowPct}% * (100% - ${GUTTER}px) / 100%)`,
              top: 0,
              bottom: 0,
              width: 1,
              background: 'var(--hazard)',
              opacity: 0.55,
              pointerEvents: 'none',
              zIndex: 3,
            }}
          />
        )}

        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.id);
          return (
            <Fragment key={g.id}>
              {/* Storyline header row */}
              <LaneRow
                height={ROW_H.storyline}
                hex={g.hex}
                tintAlpha={0.08}
                onClick={() => onToggleGroup(g.id)}
                gutter={
                  <>
                    <span style={{ fontSize: 10, color: g.hex }}>{isCollapsed ? '▸' : '▾'}</span>
                    <span style={{ fontSize: 11.5, fontWeight: 800 }}>{g.name}</span>
                    <span style={{ marginLeft: 'auto', font: '500 9.5px var(--mono)', color: g.hex }}>
                      {g.count}
                    </span>
                  </>
                }
              >
                {g.span && (
                  <RollUp
                    group={g}
                    collapsed={isCollapsed}
                    durationMinutes={durationMinutes}
                  />
                )}
                {!g.span && (
                  <span
                    style={{
                      position: 'absolute',
                      left: 8,
                      top: 11,
                      font: '500 9.5px var(--mono)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    {g.count} event{g.count === 1 ? '' : 's'} · nothing on the clock
                  </span>
                )}
              </LaneRow>

              {/* Member rows */}
              {!isCollapsed &&
                // Sorted by when they happen. A timeline whose rows are in document order
                // is just a list with a picture next to it — the whole reason to look at
                // this view is to read left-to-right down the page.
                [...g.entries]
                  .sort(
                    (a, b) =>
                      (entrySpan(a, durationMinutes)?.start ?? Number.POSITIVE_INFINITY) -
                        (entrySpan(b, durationMinutes)?.start ?? Number.POSITIVE_INFINITY) ||
                      (b.priority ?? 0) - (a.priority ?? 0)
                  )
                  .map((e) => (
                  <EventLane
                    key={e.id}
                    entry={e}
                    hex={g.hex}
                    selected={e.id === selectedId}
                    siteName={cpName(e.checkpointId)}
                    durationMinutes={durationMinutes}
                    trips={tripsByEntry.get(e.id) ?? []}
                    startedAtMs={startedAtMs}
                    issues={issuesByEntry.get(e.id) ?? []}
                    onClick={() => onSelect(e.id)}
                    trackPx={trackPx}
                  />
                ))}
            </Fragment>
          );
        })}

        {/* Silent sites, rolled up. At Stonedam density 19 of 31 sites had no behavior, and
            one row each is what makes the lane stack unreadable. */}
        {silent.length > 0 && (
          <LaneRow
            height={ROW_H.nav}
            hex="#555"
            tintAlpha={0}
            gutter={
              <>
                <span style={{ fontSize: 10, color: '#555' }}>▸</span>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Navigation only
                </span>
                <span style={{ marginLeft: 'auto', font: '500 9.5px var(--mono)', color: '#555' }}>
                  {silent.length} site{silent.length === 1 ? '' : 's'}
                </span>
              </>
            }
          >
            <span
              style={{
                position: 'absolute',
                inset: '6px 8px',
                display: 'flex',
                alignItems: 'center',
                borderRadius: 5,
                padding: '0 9px',
                font: '500 9.5px var(--mono)',
                color: '#b9c4b2',
                background:
                  'repeating-linear-gradient(45deg, rgba(255,255,255,.03) 0 6px, transparent 6px 12px)',
                overflow: 'hidden',
                whiteSpace: 'nowrap',
                textOverflow: 'ellipsis',
              }}
            >
              {silent.slice(0, 5).map((c) => c.name).join(' · ')}
              {silent.length > 5 ? ` · +${silent.length - 5}` : ''} — placed, no behavior
            </span>
          </LaneRow>
        )}

        {groups.length === 0 && (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
            Nothing to lay out yet.
          </div>
        )}
      </div>
    </div>
  );
}

function NowGutter({ pct }: { pct: number | null }) {
  return (
    <div style={{ display: 'flex', height: 18, flexShrink: 0 }}>
      <div style={{ width: GUTTER, flexShrink: 0, borderRight: '1px solid var(--rule-soft)' }} />
      <div style={{ flex: 1, position: 'relative' }}>
        {pct !== null && (
          <span
            style={{
              position: 'absolute',
              left: `${pct}%`,
              top: 2,
              transform: 'translateX(-50%)',
              font: '700 9px var(--mono)',
              color: '#0d0d0d',
              background: 'var(--hazard)',
              borderRadius: 3,
              padding: '1px 5px',
              whiteSpace: 'nowrap',
            }}
          >
            NOW
          </span>
        )}
      </div>
    </div>
  );
}

/** One row: fixed label gutter + a relative, clipped track. */
function LaneRow({
  height, hex, tintAlpha, gutter, children, onClick, selected,
}: {
  height: number;
  hex: string;
  tintAlpha: number;
  gutter: React.ReactNode;
  children?: React.ReactNode;
  onClick?: () => void;
  selected?: boolean;
}) {
  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex',
        height,
        borderBottom: '1px solid var(--rule-lane)',
        background: selected ? 'rgba(212,137,63,.13)' : tintAlpha ? tint(hex, tintAlpha) : undefined,
        cursor: onClick ? 'pointer' : undefined,
      }}
    >
      <div
        style={{
          width: GUTTER,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          padding: '0 10px',
          borderRight: '1px solid var(--rule-soft)',
          borderLeft: `3px solid ${hex}`,
          overflow: 'hidden',
        }}
      >
        {gutter}
      </div>
      <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>{children}</div>
    </div>
  );
}

function RollUp({
  group, collapsed, durationMinutes,
}: {
  group: StorylineGroup;
  collapsed: boolean;
  durationMinutes: number;
}) {
  if (!group.span) return null;
  const left = (group.span.start / durationMinutes) * 100;
  const width = Math.max(0.6, ((group.span.end - group.span.start) / durationMinutes) * 100);
  return (
    <>
      <span
        style={{
          position: 'absolute',
          left: `${left}%`,
          width: `${width}%`,
          top: 7,
          height: 22,
          boxSizing: 'border-box',
          minWidth: 34,
          border: `1px ${collapsed ? 'solid' : 'dashed'} ${group.hex}`,
          background: collapsed
            ? `linear-gradient(90deg, ${tint(group.hex, 0.3)}, ${tint(group.hex, 0.14)})`
            : 'transparent',
          borderRadius: 5,
          display: 'flex',
          alignItems: 'center',
          padding: '0 7px',
          font: '500 9.5px var(--mono)',
          color: group.hex,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
        }}
      >
        {width > 12
          ? `${group.count} events · ${fmtElapsed(group.span.start)} → ${fmtElapsed(group.span.end)}`
          : ''}
      </span>
      {width <= 12 && (
        <span
          style={{
            position: 'absolute',
            left: `calc(${left}% + ${Math.max(34, 0)}px + 6px)`,
            top: 12,
            font: '500 9.5px var(--mono)',
            color: group.hex,
            whiteSpace: 'nowrap',
          }}
        >
          {group.count} events · {fmtElapsed(group.span.start)} → {fmtElapsed(group.span.end)}
        </span>
      )}
    </>
  );
}

function EventLane({
  entry, hex, selected, siteName, durationMinutes, trips, startedAtMs, issues, onClick, trackPx,
}: {
  entry: RunbookEntry;
  hex: string;
  selected: boolean;
  siteName: string;
  durationMinutes: number;
  /** Measured track width, for the short-bar decision. */
  trackPx: number;
  trips: EntryTrip[];
  startedAtMs: number | null;
  issues: Issue[];
  onClick: () => void;
}) {
  const meta = KIND_META[entry.effect?.kind ?? 'gm-notify'];
  const shape = timelineShape(entry, durationMinutes);
  const warn = issues.find((i) => i.severity === 'warn');

  return (
    <LaneRow
      height={ROW_H.event}
      hex={hex}
      tintAlpha={0.05}
      selected={selected}
      onClick={onClick}
      gutter={
        <>
          <span style={{ width: 26 }} />
          <span style={{ font: '700 9.5px var(--mono)', color: hex }}>{entry.priority ?? 0}</span>
          <span style={{ fontSize: 10.5 }}>{meta.emoji}</span>
          <span
            style={{
              fontSize: 10.5,
              color: warn ? 'var(--hazard)' : '#ddd',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {entry.name || siteName}
          </span>
        </>
      }
    >
      <Bar shape={shape} entry={entry} durationMinutes={durationMinutes} color={meta.color} trackPx={trackPx} />
      <Fires trips={trips} startedAtMs={startedAtMs} durationMinutes={durationMinutes} />
      {warn && (
        <span
          title={warn.message}
          style={{
            position: 'absolute',
            right: 6,
            top: 7,
            font: '700 9px var(--mono)',
            color: 'var(--hazard)',
            // Its own ground: an "all game" bar runs the full width of the track, so a
            // transparent badge would sit on top of that bar's own label.
            background: '#1a1214',
            border: '1px solid rgba(232,64,42,.6)',
            borderRadius: 4,
            padding: '1px 5px',
            whiteSpace: 'nowrap',
          }}
        >
          ⚠ {warn.badge}
        </span>
      )}
    </LaneRow>
  );
}

/**
 * The bar or chip for one event.
 *
 * Two rules here are load-bearing, both learned from building the mock:
 *
 * 1. **`box-sizing: border-box` and a `min-width` on every bar.** Bars are percentage-width;
 *    without both, a narrow one renders its border outside its box and clips.
 * 2. **Never put text inside a short bar.** A 5-minute window in a 3-hour game is ~2.8% ≈
 *    33px, which cannot hold a label. Short bars render empty and the label goes *outside*,
 *    as a chip past the right edge. This is the single most common way this layout breaks.
 */
function Bar({
  shape, entry, durationMinutes, color, trackPx,
}: {
  shape: ReturnType<typeof timelineShape>;
  entry: RunbookEntry;
  durationMinutes: number;
  color: string;
  trackPx: number;
}) {
  const label = entry.effect?.message?.trim() || entry.name;

  if (shape.kind === 'fires-only') {
    return (
      <span style={{ ...chipStyle(color), left: 8, top: 6 }}>
        by arrival order — no clock
      </span>
    );
  }
  if (shape.kind === 'held') {
    return (
      <span style={{ ...chipStyle(color), left: 8, top: 6 }}>
        ✋ held by you — fires when you tap
      </span>
    );
  }
  if (shape.kind === 'all-game') {
    return (
      <span
        style={{
          position: 'absolute',
          left: 0,
          width: '100%',
          top: 6,
          height: 17,
          boxSizing: 'border-box',
          border: `1px solid ${color}`,
          background: `${color}24`,
          borderRadius: 5,
          display: 'flex',
          alignItems: 'center',
          padding: '0 7px',
          fontSize: 9.5,
          fontWeight: 600,
          color,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
        }}
      >
        all game — {label}
      </span>
    );
  }

  const left = (shape.start / durationMinutes) * 100;
  const widthPct = ((shape.end - shape.start) / durationMinutes) * 100;
  // **Measured, not percentage.** Below ~96px a bar cannot hold a readable message, so the
  // label goes outside as a chip past the right edge. Before the first measurement lands,
  // assume it does not fit — a label briefly outside is fine, a clipped one is not.
  const roomy = trackPx > 0 && (widthPct / 100) * trackPx >= 96;

  return (
    <>
      <span
        style={{
          position: 'absolute',
          left: `${left}%`,
          width: `${widthPct}%`,
          top: 6,
          height: 17,
          boxSizing: 'border-box',
          minWidth: 6,
          border: `1px solid ${color}`,
          background: `${color}26`,
          borderRadius: 5,
          display: 'flex',
          alignItems: 'center',
          padding: roomy ? '0 7px' : 0,
          fontSize: 9.5,
          fontWeight: 600,
          color,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
        }}
      >
        {roomy ? label : ''}
      </span>
      {!roomy && (
        <span
          style={{
            position: 'absolute',
            left: `calc(${left + widthPct}% + 6px)`,
            top: 9,
            fontSize: 9.5,
            fontWeight: 600,
            color,
            whiteSpace: 'nowrap',
          }}
        >
          {Math.round(shape.end - shape.start)} min · {label}
        </span>
      )}
    </>
  );
}

/**
 * Actual fires: 9px hollow rings on a sub-row under the event, at the time each one happened.
 *
 * **Hollow means it happened in the field.** This is the whole plan-versus-reality read, and
 * the reason a GM opens this screen after a game rather than only before one.
 */
function Fires({
  trips, startedAtMs, durationMinutes,
}: {
  trips: EntryTrip[];
  startedAtMs: number | null;
  durationMinutes: number;
}) {
  if (!startedAtMs || trips.length === 0) return null;
  return (
    <>
      {trips.map((t) => {
        const m = tripMinutes(t, startedAtMs);
        if (m === null || m < 0) return null;
        return (
          <span
            key={t.id ?? `${t.playerId}_${t.entryId}`}
            title={`${t.playerName ?? 'a player'} · ${fmtElapsed(m)}`}
            style={{
              position: 'absolute',
              left: `${(m / durationMinutes) * 100}%`,
              top: 20,
              width: 9,
              height: 9,
              boxSizing: 'border-box',
              border: '2px solid #999',
              borderRadius: 999,
              transform: 'translateX(-50%)',
            }}
          />
        );
      })}
    </>
  );
}

function chipStyle(color: string): CSSProperties {
  return {
    position: 'absolute',
    padding: '2px 7px',
    borderRadius: 4,
    borderLeft: `2px solid ${color}`,
    background: `${color}29`,
    fontSize: 9.5,
    fontWeight: 600,
    color,
    whiteSpace: 'nowrap',
  };
}
