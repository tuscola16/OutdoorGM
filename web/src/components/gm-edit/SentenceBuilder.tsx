import { useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { KIND_META, ordinalLabel } from '@/services/checkpointKinds';
import { fmtElapsed, parseElapsed } from '@/services/storylines';
import type { EntryForm } from '@/services/runbookWrite';
import type { CheckpointKind, RunbookRevealScope } from '@shared/types';

/**
 * The sentence builder (ROADMAP #117) — plain English with every variable as a dropdown.
 *
 * > When **[audience]** reaches **[site]** between **[start]** and **[end]**, give them a
 * > **[effect]** and **[reveal clause]**.
 *
 * **The sentence *is* the trigger.** There is no trigger-type control anywhere in this
 * editor: changing "between 1:30 and 2:00" to "at any time" is what writes
 * `trigger: 'always-on'` and clears the bounds. This is the direct fix for *"it's not clear
 * which type to choose"* — the standing complaint about the old editor, and the reason
 * `timed` was read as "fires at this time" in the 2026-09-06 game and silently did nothing.
 *
 * The four triggers are still exactly the four the server resolves; they are just no longer
 * a thing the GM picks from a list of nouns.
 */

const dropdownStyle = (color: string): CSSProperties => ({
  borderBottom: `2px solid ${color}`,
  background: `${color}24`,
  borderRadius: 3,
  padding: '1px 3px',
  fontWeight: 700,
  cursor: 'pointer',
  color: 'var(--text)',
  whiteSpace: 'nowrap',
});

/** A phrase in the sentence that opens a menu. */
function Phrase({
  label, color, children, width,
}: {
  label: string;
  color: string;
  children: (close: () => void) => React.ReactNode;
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  return (
    <span ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <span
        role="button"
        tabIndex={0}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); }
        }}
        style={dropdownStyle(color)}
      >
        {label}
      </span>
      {open && (
        <>
          {/* Click-away. Sits under the menu, over everything else. */}
          <span
            onClick={() => setOpen(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 40, cursor: 'default' }}
          />
          <span
            style={{
              position: 'absolute',
              top: '130%',
              left: 0,
              zIndex: 41,
              minWidth: width ?? 210,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              padding: 6,
              background: 'var(--surface-elevated)',
              border: '1px solid var(--border)',
              borderRadius: 9,
              boxShadow: '0 6px 20px rgba(0,0,0,.5)',
              fontSize: 12.5,
              fontWeight: 400,
            }}
          >
            {children(() => setOpen(false))}
          </span>
        </>
      )}
    </span>
  );
}

function MenuItem({
  active, onClick, children,
}: {
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        textAlign: 'left',
        padding: '6px 8px',
        borderRadius: 6,
        border: 'none',
        background: active ? 'rgba(212,137,63,.18)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text)',
        fontSize: 12.5,
        fontWeight: active ? 700 : 500,
        cursor: 'pointer',
      }}
    >
      {children}
    </button>
  );
}

export function SentenceBuilder({
  form, onChange, checkpoints, players, durationMinutes,
}: {
  form: EntryForm;
  onChange: (patch: Partial<EntryForm>) => void;
  checkpoints: { id: string; name: string }[];
  players: { userId: string; displayName: string }[];
  durationMinutes: number;
}) {
  const site = checkpoints.find((c) => c.id === form.checkpointId);
  const kindMeta = KIND_META[form.effect.kind];

  // --- audience -----------------------------------------------------------
  // #96: `targeted` with an empty list is the INERT state, and the sentence says so out
  // loud rather than letting it read as "anyone".
  const audienceLabel = (() => {
    if (form.trigger === 'fixed-order') {
      const n = form.slots.findIndex((s) => s !== null);
      return `the ${ordinalLabel(n < 0 ? 0 : n).replace(' arriver', '')} arriver`;
    }
    if (!form.targeted) return 'anyone';
    if (form.playerIds.length === 0) return 'nobody yet';
    if (form.playerIds.length === 1) {
      return players.find((p) => p.userId === form.playerIds[0])?.displayName ?? '1 player';
    }
    return `${form.playerIds.length} players`;
  })();

  // --- window -------------------------------------------------------------
  const timed = form.trigger === 'timed';
  const startLabel = timed
    ? boundLabel(form.startAt, 0, durationMinutes)
    : form.trigger === 'gm-prompted' ? 'you fire it' : 'any time';
  const endLabel = timed ? boundLabel(form.endAt, durationMinutes, durationMinutes) : '';

  const revealLabel: Record<RunbookRevealScope, string> = {
    none: 'leave the site hidden',
    triggerer: 'put the site on their map',
    targeted: "put the site on the targets' maps",
    all: 'put the site on everyone’s map',
  };

  return (
    <div
      style={{
        background: 'var(--bg)',
        border: '1px solid var(--border)',
        borderRadius: 9,
        padding: '11px 12px',
        fontSize: 13.5,
        lineHeight: 1.8,
      }}
    >
      When{' '}
      <Phrase label={audienceLabel} color="#4fc3f7" width={240}>
        {(close) => (
          <>
            <MenuItem
              active={!form.targeted && form.trigger !== 'fixed-order'}
              onClick={() => { onChange({ targeted: false, playerIds: [], trigger: form.trigger === 'fixed-order' ? 'always-on' : form.trigger }); close(); }}
            >
              anyone who arrives
            </MenuItem>
            <MenuItem
              active={form.trigger === 'fixed-order'}
              onClick={() => { onChange({ trigger: 'fixed-order', targeted: false, playerIds: [] }); close(); }}
            >
              the Nth arriver (a queue)
            </MenuItem>
            <div style={{ ...miniLabel, marginTop: 4 }}>only these players</div>
            {players.length === 0 && (
              <span style={{ padding: '4px 8px', fontSize: 11.5, color: 'var(--text-muted)' }}>
                Nobody has joined yet — pick them later.
              </span>
            )}
            {players.map((p) => (
              <MenuItem
                key={p.userId}
                active={form.targeted && form.playerIds.includes(p.userId)}
                onClick={() => {
                  const has = form.playerIds.includes(p.userId);
                  onChange({
                    targeted: true,
                    trigger: form.trigger === 'fixed-order' ? 'always-on' : form.trigger,
                    playerIds: has
                      ? form.playerIds.filter((id) => id !== p.userId)
                      : [...form.playerIds, p.userId],
                  });
                }}
              >
                {form.targeted && form.playerIds.includes(p.userId) ? '✓ ' : ''}{p.displayName}
              </MenuItem>
            ))}
          </>
        )}
      </Phrase>{' '}
      reaches{' '}
      <Phrase label={site?.name ?? 'a site'} color="#d4893f" width={240}>
        {(close) => (
          <>
            {checkpoints.map((c) => (
              <MenuItem
                key={c.id}
                active={c.id === form.checkpointId}
                onClick={() => { onChange({ checkpointId: c.id }); close(); }}
              >
                {c.name}
              </MenuItem>
            ))}
          </>
        )}
      </Phrase>{' '}
      <Phrase label={timed ? 'between' : startLabel} color="#a8804f" width={230}>
        {(close) => (
          <>
            <MenuItem
              active={form.trigger === 'always-on'}
              onClick={() => { onChange({ trigger: 'always-on' }); close(); }}
            >
              at any time — all game
            </MenuItem>
            <MenuItem
              active={timed}
              onClick={() => { onChange({ trigger: 'timed' }); close(); }}
            >
              only inside a time window
            </MenuItem>
            <MenuItem
              active={form.trigger === 'gm-prompted'}
              onClick={() => { onChange({ trigger: 'gm-prompted' }); close(); }}
            >
              never on its own — you fire it by hand
            </MenuItem>
            <span style={{ padding: '4px 8px', fontSize: 11, lineHeight: 1.45, color: 'var(--text-muted)' }}>
              A window only <em>gates</em> a crossing. A player still has to reach the site
              while it is open, or nothing happens.
            </span>
          </>
        )}
      </Phrase>
      {timed && (
        <>
          {' '}
          <TimeField
            value={form.startAt.kind === 'time' ? (form.startAt.atMinute ?? 0) : form.startAt.kind === 'game-end' ? durationMinutes : 0}
            anchor={form.startAt.kind}
            onChange={(m) => onChange({ startAt: { kind: 'time', atMinute: m } })}
          />{' '}
          and{' '}
          <TimeField
            value={form.endAt.kind === 'time' ? (form.endAt.atMinute ?? durationMinutes) : form.endAt.kind === 'game-start' ? 0 : durationMinutes}
            anchor={form.endAt.kind}
            onChange={(m) => onChange({ endAt: { kind: 'time', atMinute: m } })}
          />
          {endLabel === '' ? null : null}
        </>
      )}
      , give them a{' '}
      <Phrase label={`${kindMeta.emoji} ${kindMeta.label.toLowerCase()}`} color={kindMeta.color} width={220}>
        {(close) => (
          <>
            {(['hazard', 'boon', 'notify', 'gm-notify'] as CheckpointKind[]).map((k) => (
              <MenuItem
                key={k}
                active={k === form.effect.kind}
                onClick={() => { onChange({ effect: { ...form.effect, kind: k } }); close(); }}
              >
                {KIND_META[k].emoji} {KIND_META[k].label}
              </MenuItem>
            ))}
            {form.effect.kind === 'notify' && (
              <>
                <div style={{ ...miniLabel, marginTop: 4 }}>who hears it</div>
                <MenuItem
                  active={form.effect.audience !== 'all-players'}
                  onClick={() => { onChange({ effect: { ...form.effect, audience: undefined } }); close(); }}
                >
                  just the player who crossed
                </MenuItem>
                <MenuItem
                  active={form.effect.audience === 'all-players'}
                  onClick={() => { onChange({ effect: { ...form.effect, audience: 'all-players' } }); close(); }}
                >
                  everyone still playing
                </MenuItem>
              </>
            )}
          </>
        )}
      </Phrase>{' '}
      and{' '}
      <Phrase label={revealLabel[form.revealOnFire]} color="#5a7e4e" width={250}>
        {(close) => (
          <>
            {(Object.keys(revealLabel) as RunbookRevealScope[]).map((r) => (
              <MenuItem
                key={r}
                active={r === form.revealOnFire}
                onClick={() => { onChange({ revealOnFire: r }); close(); }}
              >
                {revealLabel[r]}
              </MenuItem>
            ))}
          </>
        )}
      </Phrase>
      .
      <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>
        Every underlined phrase is a dropdown. There is no trigger type to choose — the
        sentence is the trigger.
      </div>
    </div>
  );
}

const miniLabel: CSSProperties = {
  padding: '2px 8px',
  font: "700 9px var(--mono)",
  letterSpacing: '.7px',
  color: 'var(--text-muted)',
  textTransform: 'uppercase',
};

function boundLabel(
  b: { kind: string; atMinute?: number },
  fallback: number,
  duration: number
): string {
  if (b.kind === 'game-start') return fmtElapsed(0);
  if (b.kind === 'game-end') return fmtElapsed(duration);
  return fmtElapsed(b.atMinute ?? fallback);
}

/** An inline `h:mm` field. Accepts `1:53` or a bare minute count. */
function TimeField({
  value, anchor, onChange,
}: {
  value: number;
  anchor: string;
  onChange: (minutes: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? fmtElapsed(value);

  return (
    <input
      value={shown}
      title={anchor === 'time' ? 'Minutes after the game starts' : `Anchored to ${anchor}`}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const m = parseElapsed(shown);
        if (m !== null) onChange(m);
        setText(null);
      }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      style={{
        width: 52,
        textAlign: 'center',
        font: "700 12.5px var(--mono)",
        color: 'var(--accent)',
        background: 'rgba(212,137,63,.14)',
        border: 'none',
        borderBottom: '2px solid var(--accent)',
        borderRadius: 3,
        padding: '1px 3px',
      }}
    />
  );
}
