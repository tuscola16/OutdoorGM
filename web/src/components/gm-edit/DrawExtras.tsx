import type { CadenceGap, SiblingRow } from '@/services/cadence';
import { fmtElapsed } from '@/services/storylines';
import { sectionLabel } from './styles';

/**
 * The two right-rail panels that make drawing an event (ROADMAP #117, option 6a) worth more
 * than a form.
 */

/**
 * `FITS THE CADENCE` — the reveal-before-open check, run at the moment the window is drawn.
 *
 * The chronology strip finds this gap after the fact; here it is offered while the GM still
 * has the bar under the cursor: tighten the window toward its announcement, or keep it.
 */
export function FitsTheCadence({
  gap, onTighten, onKeep,
}: {
  gap: CadenceGap;
  onTighten: () => void;
  onKeep: () => void;
}) {
  return (
    <div
      style={{
        border: '1px solid rgba(212,137,63,.45)',
        borderRadius: 8,
        padding: '9px 10px',
        background: 'rgba(212,137,63,.06)',
        display: 'flex',
        flexDirection: 'column',
        gap: 7,
      }}
    >
      <div style={{ ...sectionLabel, color: 'var(--accent)' }}>Fits the cadence</div>
      <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
        “{gap.announcedBy}” announces this site at {fmtElapsed(gap.announcedAt)}, and it now opens
        at {fmtElapsed(gap.opensAt)} — a <strong>{Math.round(gap.lead)} minute</strong> walk-up to a
        site doing nothing yet.
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" onClick={onTighten} style={pill(true)}>
          Tighten to {fmtElapsed(gap.tightenTo)}
        </button>
        <button type="button" onClick={onKeep} style={pill(false)}>
          Keep {fmtElapsed(gap.opensAt)}
        </button>
      </div>
    </div>
  );
}

/**
 * `DO THE SAME FOR THE OTHERS` — the drawn window, replicated across the storyline's sites.
 *
 * Drawing one event and repeating it along the set is the actual gesture; the single event
 * is the degenerate case. Sites that already open, or whose slot falls off the clock, are
 * shown but cannot be ticked.
 */
export function DoTheSame({
  rows, checked, onToggle,
}: {
  rows: SiblingRow[];
  checked: Set<string>;
  onToggle: (checkpointId: string) => void;
}) {
  return (
    <div
      style={{
        border: '1px solid var(--border)',
        borderRadius: 8,
        padding: '9px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
      }}
    >
      <div style={{ ...sectionLabel, marginBottom: 3 }}>Do the same for the others</div>
      {rows.map((r) => {
        const disabled = r.status !== 'ok';
        const on = !disabled && checked.has(r.checkpointId);
        return (
          <label
            key={r.checkpointId}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 11.5,
              padding: '3px 0',
              color: disabled ? 'var(--text-muted)' : 'var(--text)',
              cursor: disabled ? 'default' : 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={on}
              disabled={disabled}
              onChange={() => onToggle(r.checkpointId)}
            />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {r.name}
            </span>
            <span style={{ font: '500 10.5px var(--mono)', color: disabled ? 'var(--text-muted)' : 'var(--accent)', whiteSpace: 'nowrap' }}>
              {r.status === 'already-open'
                ? 'already opens'
                : r.status === 'no-fit'
                  ? 'off the clock'
                  : `${fmtElapsed(r.start)} → ${fmtElapsed(r.end)}`}
            </span>
          </label>
        );
      })}
    </div>
  );
}

function pill(primary: boolean) {
  return {
    flex: 1,
    padding: '5px 8px',
    borderRadius: 6,
    border: `1px solid ${primary ? 'var(--accent)' : 'var(--border)'}`,
    background: primary ? 'rgba(212,137,63,.16)' : 'transparent',
    color: primary ? 'var(--accent)' : 'var(--text-secondary)',
    font: '600 11px var(--mono)',
    cursor: 'pointer',
  } as const;
}
