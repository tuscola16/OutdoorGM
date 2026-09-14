import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  addRunbookEntries, addScheduledEvents, addStoryline,
} from '@/services/gameService';
import { friendlyError } from '@/services/errorUtils';
import { buildEntryPayload, forCreate, formFromEntry } from '@/services/runbookWrite';
import {
  clashesFor, ordinalWord, planCadence, type CadenceInput, type PlannedRow, type Spacing,
} from '@/services/cadence';
import { fmtElapsed, nextColor, parseElapsed } from '@/services/storylines';
import { KIND_META } from '@/services/checkpointKinds';
import { ghostBtn, primaryBtn, sectionLabel, segmentedItem, segmentedWrap } from './styles';
import type { Checkpoint, CheckpointKind, RunbookEntry, Storyline } from '@shared/types';

/**
 * The cadence builder (ROADMAP #117, option 6b) — author a whole repeated set at once.
 *
 * One shape across several sites: announce, reveal, open, last call. Set it once on the
 * left; the right is **exactly** what will be written, with clashes against the existing
 * runbook named before anything is saved. Nothing is written until Create.
 *
 * **Where the rows go is the part that matters.** Only the open window is a runbook entry —
 * a runbook entry fires when a player crosses its site. The announcement, the reveal and the
 * last call must reach players by the clock, so they are run-sheet rows. Writing all four as
 * runbook entries (which the design's preview implies) would reproduce the 6 Sept defect
 * where "timed" was read as "fires at this time" and nothing happened.
 */

const DEFAULTS = {
  announceTemplate: 'The {nth} station opens at {site} in {lead} minutes.',
  openTemplate: 'The {nth} station is open at {site}. Hand in your voucher for a ration credit.',
  lastCallTemplate: 'Last call — {site} closes in {lead} minutes.',
};

type SpacingMode = Spacing['mode'];

export function CadenceBuilder({
  gameId, checkpoints, storylines, entries, durationMinutes, onClose, onCommitted,
}: {
  gameId: string;
  checkpoints: Checkpoint[];
  storylines: Storyline[];
  entries: RunbookEntry[];
  durationMinutes: number;
  onClose: () => void;
  onCommitted: (storylineId: string) => void;
}) {
  const [name, setName] = useState('Voucher station cadence');
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [announce, setAnnounce] = useState({ on: true, leadMin: 15, template: DEFAULTS.announceTemplate });
  const [reveal, setReveal] = useState({ on: true });
  const [open, setOpen] = useState({ on: true, lengthMin: 30, template: DEFAULTS.openTemplate, kind: 'boon' as CheckpointKind });
  const [lastCall, setLastCall] = useState({ on: false, leadMin: 5, template: DEFAULTS.lastCallTemplate });
  const [mode, setMode] = useState<SpacingMode>('every');
  const [everyMin, setEveryMin] = useState(30);
  const [paceKmh, setPaceKmh] = useState(3);
  const [fromMin, setFromMin] = useState(30);
  const [toMin, setToMin] = useState(Math.min(180, durationMinutes));
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const sites = useMemo(
    () => siteIds.map((id) => checkpoints.find((c) => c.id === id)).filter((c): c is Checkpoint => !!c),
    [siteIds, checkpoints]
  );

  const spacing: Spacing =
    mode === 'every' ? { mode, everyMin } : mode === 'walk' ? { mode, paceKmh } : { mode: 'spread' };

  const input: CadenceInput = {
    sites,
    announce,
    reveal,
    open,
    lastCall,
    spacing,
    fromMin,
    toMin,
    overrides,
  };
  const planned = planCadence(input, durationMinutes);

  // Reveal rows follow the existing voucher-preset convention: a run-sheet reveal only means
  // something for a site set to "reveal later". A site that is already shown needs none, and
  // is listed as skipped rather than silently dropped.
  const revealSkipped = (cpId: string) =>
    checkpoints.find((c) => c.id === cpId)?.visibility !== 'shown-on-trigger';
  const rows = planned.filter((r) => !(r.kind === 'reveal' && revealSkipped(r.checkpointId)));

  const existing = storylines.find((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase());
  const togglesOn = [announce.on, reveal.on, open.on, lastCall.on].filter(Boolean).length;
  const span = rows.length ? { a: Math.min(...rows.map((r) => r.at)), b: Math.max(...rows.map((r) => r.end ?? r.at)) } : null;
  const offClock = rows.some((r) => (r.end ?? r.at) > durationMinutes);

  const errors: string[] = [];
  if (!name.trim()) errors.push('Name the storyline.');
  if (sites.length === 0) errors.push('Pick at least one site.');
  if (togglesOn === 0) errors.push('Turn on at least one thing each station gets.');
  if (!open.on && lastCall.on) errors.push('A last call needs an open window to close.');
  if (offClock) errors.push('Some rows run past the end of the game.');

  async function commit() {
    if (errors.length) return;
    setBusy(true);
    try {
      const storylineId = existing?.id
        ?? await addStoryline(gameId, name.trim(), storylines.length, nextColor(storylines));
      const opens = rows.filter((r) => r.kind === 'open');
      if (opens.length) {
        const docs = opens.map((r) => forCreate(buildEntryPayload({
          ...formFromEntry(null, r.checkpointId, [storylineId]),
          name: `${capitalize(ordinalWord(r.nth))} station opens — ${r.siteName}`,
          trigger: 'timed',
          startAt: { kind: 'time', atMinute: r.at },
          endAt: { kind: 'time', atMinute: r.end ?? r.at },
          effect: { kind: open.kind, message: r.message },
          storylineIds: [storylineId],
        }, null)));
        await addRunbookEntries(gameId, docs as unknown as Omit<RunbookEntry, 'id' | 'createdAt'>[]);
      }
      const clockRows = rows.filter((r) => r.kind !== 'open');
      if (clockRows.length) {
        await addScheduledEvents(gameId, clockRows.map((r) =>
          r.kind === 'reveal'
            ? { type: 'reveal-checkpoint' as const, offsetMinutes: r.at, checkpointId: r.checkpointId, storylineIds: [storylineId] }
            : { type: 'broadcast' as const, offsetMinutes: r.at, message: r.message, storylineIds: [storylineId] }
        ));
      }
      onCommitted(storylineId);
    } catch (err) {
      window.alert(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  function moveSite(from: number, to: number) {
    if (from === to) return;
    setSiteIds((ids) => {
      const next = [...ids];
      const [x] = next.splice(from, 1);
      next.splice(to, 0, x);
      return next;
    });
  }

  const available = checkpoints.filter((c) => !siteIds.includes(c.id));

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 16px', borderBottom: '1px solid var(--rule-soft)', background: 'var(--surface-toolbar)', flexShrink: 0 }}>
        <button type="button" style={ghostBtn} onClick={onClose} disabled={busy}>← Plan</button>
        <div>
          <div style={{ fontSize: 14, fontWeight: 800 }}>New storyline — cadence</div>
          <div style={{ font: '400 10px var(--mono)', color: 'var(--text-muted)' }}>
            nothing is saved until you create
          </div>
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" style={ghostBtn} onClick={onClose} disabled={busy}>Cancel</button>
        <button
          type="button"
          style={{ ...primaryBtn, opacity: errors.length ? 0.5 : 1 }}
          onClick={commit}
          disabled={busy || errors.length > 0}
          title={errors.join(' ')}
        >
          {busy ? 'Creating…' : `Create ${rows.length} event${rows.length === 1 ? '' : 's'}`}
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        {/* ---------------- The pattern ---------------- */}
        <div style={{ width: 380, flexShrink: 0, overflowY: 'auto', padding: 14, borderRight: '1px solid var(--rule-soft)', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            A cadence is one shape repeated across several sites. Set it once here; the rows on
            the right are what actually gets written.
          </div>

          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} style={input_} />
            {existing && (
              <div style={{ fontSize: 11, color: 'var(--accent-dim)', marginTop: 4 }}>
                Adds to the existing “{existing.name}” storyline.
              </div>
            )}
          </Field>

          <Field label="Sites, in order">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {sites.map((c, i) => (
                <div
                  key={c.id}
                  draggable
                  onDragStart={() => setDragIdx(i)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => { if (dragIdx !== null) moveSite(dragIdx, i); setDragIdx(null); }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 7,
                    border: '1px solid var(--border)', background: dragIdx === i ? 'var(--surface-elevated)' : 'var(--surface)',
                    fontSize: 12, cursor: 'grab',
                  }}
                >
                  <span style={{ font: '700 10px var(--mono)', color: 'var(--accent)', width: 14 }}>{i + 1}</span>
                  <span style={{ color: 'var(--text-muted)' }}>⋮⋮</span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                  <span style={{ font: '500 10px var(--mono)', color: 'var(--text-muted)' }}>r {c.radius} m</span>
                  <button type="button" onClick={() => setSiteIds((ids) => ids.filter((x) => x !== c.id))} style={{ border: 'none', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }} title="Remove">✕</button>
                </div>
              ))}
              {available.length > 0 && (
                <select
                  value=""
                  onChange={(e) => e.target.value && setSiteIds((ids) => [...ids, e.target.value])}
                  style={{ ...input_, color: 'var(--text-secondary)' }}
                >
                  <option value="">+ add a site…</option>
                  {available.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
            </div>
          </Field>

          <Field label="Each station gets">
            <Line on={announce.on} onToggle={(on) => setAnnounce({ ...announce, on })} icon="📢" text="An announcement, ahead of opening">
              <Num value={announce.leadMin} onChange={(v) => setAnnounce({ ...announce, leadMin: v })} suffix="min before" />
            </Line>
            <Line on={reveal.on} onToggle={(on) => setReveal({ on })} icon="👁" text="A reveal on the player map, at the announcement" />
            <Line on={open.on} onToggle={(on) => setOpen({ ...open, on })} icon={KIND_META[open.kind].emoji} text="An open window">
              <Num value={open.lengthMin} onChange={(v) => setOpen({ ...open, lengthMin: Math.max(1, v) })} suffix="min long" />
            </Line>
            <Line on={lastCall.on} onToggle={(on) => setLastCall({ ...lastCall, on })} icon="⏳" text="A last call before it shuts">
              <Num value={lastCall.leadMin} onChange={(v) => setLastCall({ ...lastCall, leadMin: v })} suffix="min before" />
            </Line>
            <div style={{ font: '500 10.5px var(--mono)', color: 'var(--text-secondary)', marginTop: 6 }}>
              {togglesOn} of 4 on → {rows.length} events across {sites.length} site{sites.length === 1 ? '' : 's'}
            </div>
          </Field>

          <Field label="Spacing">
            <div style={segmentedWrap}>
              {(['every', 'spread', 'walk'] as SpacingMode[]).map((m) => (
                <button key={m} type="button" style={segmentedItem(mode === m)} onClick={() => setMode(m)}>
                  {m === 'every' ? 'Every N min' : m === 'spread' ? 'Spread evenly' : 'By walk time'}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 12, flexWrap: 'wrap' }}>
              {mode === 'every' && <Num value={everyMin} onChange={(v) => setEveryMin(Math.max(1, v))} prefix="every" suffix="min" />}
              {mode === 'walk' && <Num value={paceKmh} onChange={(v) => setPaceKmh(Math.max(0.5, v))} prefix="at" suffix="km/h" />}
              <span>from</span>
              <Clock value={fromMin} onChange={setFromMin} />
              <span>→</span>
              <Clock value={toMin} onChange={setToMin} />
            </div>
            {mode === 'walk' && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.5 }}>
                Estimated from straight-line distance between consecutive sites — no routing call.
                In a small arena that is close; nudge any station on the right.
              </div>
            )}
          </Field>

          <Field label="Open window">
            <select value={open.kind} onChange={(e) => setOpen({ ...open, kind: e.target.value as CheckpointKind })} style={input_}>
              {(['boon', 'notify', 'hazard'] as CheckpointKind[]).map((k) => (
                <option key={k} value={k}>{KIND_META[k].emoji} {KIND_META[k].label}</option>
              ))}
            </select>
          </Field>

          <Field label="Message templates">
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
              <code>{'{nth}'}</code>, <code>{'{site}'}</code> and <code>{'{lead}'}</code> are filled per site. Edit any one row afterwards without breaking the set.
            </div>
            {open.on && <Tpl label="Open" value={open.template} onChange={(t) => setOpen({ ...open, template: t })} />}
            {announce.on && <Tpl label="Announcement" value={announce.template} onChange={(t) => setAnnounce({ ...announce, template: t })} />}
            {lastCall.on && <Tpl label="Last call" value={lastCall.template} onChange={(t) => setLastCall({ ...lastCall, template: t })} />}
          </Field>
        </div>

        {/* ---------------- What will be written ---------------- */}
        <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <div style={sectionLabel}>What will be written</div>
            <div style={{ font: '500 10.5px var(--mono)', color: 'var(--text-secondary)' }}>
              {rows.length} events · {sites.length} sites{span ? ` · ${fmtElapsed(span.a)} → ${fmtElapsed(span.b)}` : ''}
            </div>
          </div>

          {errors.length > 0 && (
            <div style={{ fontSize: 12, color: 'var(--hazard)' }}>{errors.join(' ')}</div>
          )}

          {sites.length === 0 && (
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', padding: '30px 0' }}>
              Add sites on the left and the rows appear here.
            </div>
          )}

          {sites.map((site, i) => {
            const siteRows = planned.filter((r) => r.checkpointId === site.id);
            const openRow = siteRows.find((r) => r.kind === 'open');
            const clashes = openRow ? clashesFor(site.id, openRow.at, openRow.end ?? openRow.at, entries, durationMinutes) : [];
            return (
              <div key={site.id} style={{ border: '1px solid var(--border)', borderRadius: 9, padding: '9px 11px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <span style={{ font: '700 11px var(--mono)', color: 'var(--accent)' }}>{i + 1}</span>
                  <span style={{ fontSize: 12.5, fontWeight: 800 }}>{site.name}</span>
                  <span style={{ font: '500 10px var(--mono)', color: 'var(--text-muted)' }}>
                    {siteRows.filter((r) => !(r.kind === 'reveal' && revealSkipped(r.checkpointId))).length} new
                    {clashes.length ? ` · ${clashes.length} existing kept` : ''}
                  </span>
                </div>
                {siteRows.map((r) => (
                  <PreviewRow
                    key={r.key}
                    row={r}
                    skipped={r.kind === 'reveal' && revealSkipped(r.checkpointId)}
                    openKind={open.kind}
                    onOverride={r.kind === 'open' ? (m) => setOverrides((o) => ({ ...o, [site.id]: m })) : undefined}
                  />
                ))}
                {clashes.map((c) => (
                  <div key={c.entry.id} style={{ marginTop: 6, padding: '6px 8px', borderRadius: 7, border: '1px solid rgba(232,64,42,.45)', background: 'rgba(232,64,42,.06)', fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    <strong style={{ color: 'var(--hazard)' }}>Clash:</strong> existing “{c.entry.name}” is live {fmtElapsed(c.start)}–{fmtElapsed(c.end)} and overlaps this window by {Math.round(c.overlapMin)} min. Only one fires per crossing.
                    {openRow && c.start - open.lengthMin >= 0 && (
                      <button
                        type="button"
                        onClick={() => setOverrides((o) => ({ ...o, [site.id]: c.start - open.lengthMin }))}
                        style={{ ...ghostBtn, padding: '2px 8px', marginLeft: 8, fontSize: 11 }}
                      >
                        Push to {fmtElapsed(c.start - open.lengthMin)}
                      </button>
                    )}
                    <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--text-muted)' }}>or keep both</span>
                  </div>
                ))}
              </div>
            );
          })}

          {sites.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.6, borderTop: '1px solid var(--rule-soft)', paddingTop: 10 }}>
              <strong style={{ color: 'var(--text-secondary)' }}>Where these go.</strong> Open windows become runbook entries in the
              storyline — they fire when a player reaches the site. Announcements, reveals and last calls become run-sheet rows,
              because they have to fire on the clock, which a runbook entry never does. Collapse the storyline afterwards and the
              whole cadence is one bar.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PreviewRow({
  row, skipped, openKind, onOverride,
}: {
  row: PlannedRow;
  skipped: boolean;
  openKind: CheckpointKind;
  onOverride?: (minute: number) => void;
}) {
  const icon = row.kind === 'announce' ? '📢' : row.kind === 'reveal' ? '👁' : row.kind === 'last-call' ? '⏳' : KIND_META[openKind].emoji;
  const where = row.kind === 'open' ? 'runbook' : 'run sheet';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 12, opacity: skipped ? 0.5 : 1 }}>
      <span style={{ width: 18 }}>{icon}</span>
      {onOverride ? (
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Clock value={row.at} onChange={onOverride} />
          <span style={{ font: '500 11px var(--mono)', color: 'var(--accent)' }}>→ {fmtElapsed(row.end ?? row.at)}</span>
        </span>
      ) : (
        <span style={{ font: '500 11px var(--mono)', color: 'var(--text-secondary)', width: 44 }}>{fmtElapsed(row.at)}</span>
      )}
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: skipped ? 'var(--text-muted)' : 'var(--text)' }}>
        {skipped ? 'reveal skipped — this site is not set to "reveal later"' : row.kind === 'reveal' ? 'site appears on the player map' : row.message}
      </span>
      <span style={{ font: '500 9.5px var(--mono)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{skipped ? '' : where}</span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ ...sectionLabel, marginBottom: 6 }}>{label}</div>
      {children}
    </div>
  );
}

function Line({
  on, onToggle, icon, text, children,
}: {
  on: boolean;
  onToggle: (on: boolean) => void;
  icon: string;
  text: string;
  children?: React.ReactNode;
}) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 12, color: on ? 'var(--text)' : 'var(--text-muted)', flexWrap: 'wrap' }}>
      <input type="checkbox" checked={on} onChange={(e) => onToggle(e.target.checked)} />
      <span>{icon}</span>
      <span style={{ flex: 1, minWidth: 140 }}>{text}</span>
      {on && children}
    </label>
  );
}

function Num({
  value, onChange, prefix, suffix,
}: {
  value: number;
  onChange: (v: number) => void;
  prefix?: string;
  suffix?: string;
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)' }}>
      {prefix}
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(Number(e.target.value) || 0)}
        style={{ ...input_, width: 58, padding: '3px 6px', font: '500 11.5px var(--mono)' }}
      />
      {suffix}
    </span>
  );
}

/** An `h:mm` field that commits on blur or Enter. */
function Clock({ value, onChange }: { value: number; onChange: (m: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? fmtElapsed(value);
  return (
    <input
      value={shown}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => { const m = parseElapsed(shown); if (m !== null) onChange(m); setText(null); }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      style={{ ...input_, width: 54, padding: '3px 6px', textAlign: 'center', font: '700 11.5px var(--mono)', color: 'var(--accent)' }}
    />
  );
}

function Tpl({ label, value, onChange }: { label: string; value: string; onChange: (t: string) => void }) {
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 3 }}>{label}</div>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={2} style={{ ...input_, resize: 'vertical', lineHeight: 1.45 }} />
    </div>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const input_: CSSProperties = {
  width: '100%',
  background: '#1f1f1f',
  border: '1px solid var(--border)',
  borderRadius: 7,
  color: 'var(--text)',
  fontSize: 12.5,
  padding: '6px 9px',
  fontFamily: 'inherit',
};
