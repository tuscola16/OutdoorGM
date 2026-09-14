import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { KIND_META } from '@/services/checkpointKinds';
import { addRunbookEntry, deleteRunbookEntry, updateRunbookEntry } from '@/services/gameService';
import { friendlyError } from '@/services/errorUtils';
import {
  buildEntryPayload, forCreate, formFromEntry, type EntryForm,
} from '@/services/runbookWrite';
import { entrySpan, fmtElapsed, storylineHex, tint } from '@/services/storylines';
import { SentenceBuilder } from './SentenceBuilder';
import { Popover } from './Popover';
import { sectionLabel } from './styles';
import type { Issue } from '@shared/common/storylineChecks';
import type { Checkpoint, RunbookEntry, Storyline } from '@shared/types';

/**
 * The expanded table row (ROADMAP #117, option 7a) — **the complete edit flow, inline**.
 *
 * No modal and no navigation: the row the GM clicked becomes the editor, in place, and only
 * one is ever open. That is the whole point of the redesign — the old flow put authoring
 * behind a modal on top of a map, or on a separate page, and neither let a GM see the row in
 * the context of the rows around it while editing it.
 */
export function ExpandedRow({
  gameId, entry, form, setForm, storylines, checkpoints, players, durationMinutes,
  allEntries, issues, onCollapse, onSaved, onDeleted, rightRailExtra, onCreate, createLabel,
}: {
  gameId: string;
  entry: RunbookEntry | null;
  /** The whole runbook — the clash panel needs the neighbours, not just this row. */
  allEntries: readonly RunbookEntry[];
  form: EntryForm;
  setForm: (f: EntryForm) => void;
  storylines: Storyline[];
  checkpoints: Checkpoint[];
  players: { userId: string; displayName: string }[];
  durationMinutes: number;
  issues: Issue[];
  onCollapse: () => void;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  /** Phase 4 (6a): extra right-rail panels — "fits the cadence", "do the same for the others". */
  rightRailExtra?: React.ReactNode;
  /**
   * Phase 4 (6a): replaces the single create for a new entry — a drawn event can write itself
   * and its siblings in one go. Resolve with the id to keep open, or nothing to collapse.
   */
  onCreate?: (form: EntryForm) => Promise<string | void>;
  createLabel?: string;
}) {
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const patch = (p: Partial<EntryForm>) => setForm({ ...form, ...p });

  // Bring the editor into view on open. The table body is short and the form is tall, so
  // without this the row expands mostly below the fold and the sentence — the thing the GM
  // came to read — is the part that's off-screen.
  useEffect(() => {
    rootRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [entry?.id]);
  const kindMeta = KIND_META[form.effect.kind];

  const dirty = useMemo(() => {
    const base = formFromEntry(entry, form.checkpointId);
    return JSON.stringify(base) !== JSON.stringify(form);
  }, [entry, form]);

  // Esc cancels and collapses; Cmd/Ctrl+S saves. Both are what the handoff specifies, and
  // both are what anyone editing 38 rows in a sitting will reach for.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.preventDefault(); onCollapse(); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function save() {
    if (!form.checkpointId) { window.alert('Pick a site.'); return; }
    if (!form.name.trim()) { window.alert('Name this event.'); return; }
    if (!entry && onCreate) {
      setBusy(true);
      try {
        const id = await onCreate(form);
        if (id) onSaved(id); else onCollapse();
      } catch (err) {
        window.alert(friendlyError(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    const payload = buildEntryPayload(form, entry);
    setBusy(true);
    try {
      if (entry) {
        await updateRunbookEntry(gameId, entry.id, payload);
        onSaved(entry.id);
      } else {
        const id = await addRunbookEntry(
          gameId,
          forCreate(payload) as unknown as Omit<RunbookEntry, 'id' | 'createdAt'>
        );
        onSaved(id);
      }
    } catch (err) {
      window.alert(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!entry) { onCollapse(); return; }
    if (!window.confirm(`Delete “${entry.name}”? This can't be undone.`)) return;
    setBusy(true);
    try {
      await deleteRunbookEntry(gameId, entry.id);
      onDeleted();
    } catch (err) {
      window.alert(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  const tagged = storylines.filter((s) => (form.storylineIds ?? []).includes(s.id));
  const untagged = storylines.filter((s) => !(form.storylineIds ?? []).includes(s.id));

  // A clash is another entry at the same site whose window overlaps this one — the geofence
  // will deliver only the higher priority, so say which one wins before it happens.
  const clash = useClash(entry, form, allEntries, durationMinutes);

  return (
    <div
      ref={rootRef}
      style={{
        borderTop: '2px solid var(--accent)',
        borderBottom: '2px solid var(--accent)',
        background: 'var(--surface-expanded)',
      }}
    >
      {/* Title bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          height: 34,
          padding: '0 14px',
          background: 'rgba(212,137,63,.13)',
        }}
      >
        <span style={{ width: 16, fontSize: 10, color: 'var(--accent)' }}>▾</span>
        <span style={{ fontSize: 13 }}>{kindMeta.emoji}</span>
        <span style={{ fontSize: 12.5, fontWeight: 800 }}>
          {form.name.trim() || (entry ? entry.name : 'New event')}
        </span>
        {dirty && (
          <span style={{ font: '500 10px var(--mono)', color: 'var(--accent-dim)' }}>
            unsaved changes
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button
          type="button"
          onClick={onCollapse}
          style={{ ...linkBtn, color: 'var(--text-secondary)' }}
        >
          collapse ▴
        </button>
      </div>

      {/* Body: the 40px left inset aligns the form with the EVENT column above it. */}
      <div style={{ display: 'flex', gap: 14, padding: '13px 14px 13px 40px' }}>
        {/* Left */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <div style={{ ...sectionLabel, marginBottom: 6 }}>What this does</div>
            <SentenceBuilder
              form={form}
              onChange={patch}
              checkpoints={checkpoints}
              players={players}
              durationMinutes={durationMinutes}
            />
          </div>

          <div>
            <div style={{ ...sectionLabel, marginBottom: 6 }}>Name it (for your run sheet)</div>
            <input
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder="e.g. Third station opens — Top of Stonedam"
              style={fieldStyle}
            />
          </div>

          {form.effect.kind !== 'gm-notify' && (
            <div>
              <div style={{ ...sectionLabel, marginBottom: 6 }}>Message to the player</div>
              <textarea
                value={form.effect.message ?? ''}
                onChange={(e) => patch({ effect: { ...form.effect, message: e.target.value } })}
                placeholder={kindMeta.placeholder}
                rows={3}
                style={{ ...fieldStyle, resize: 'vertical', lineHeight: 1.5 }}
              />
            </div>
          )}

          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...sectionLabel, marginBottom: 6 }}>Storyline</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                {tagged.map((s) => (
                  <span
                    key={s.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '3px 9px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 700,
                      color: storylineHex(s),
                      background: tint(storylineHex(s), 0.16),
                      border: `1px solid ${tint(storylineHex(s), 0.5)}`,
                    }}
                  >
                    {s.name}
                    <button
                      type="button"
                      onClick={() => patch({
                        storylineIds: (form.storylineIds ?? []).filter((id) => id !== s.id),
                      })}
                      style={{ ...linkBtn, color: 'inherit', fontSize: 11 }}
                      title="Remove this tag"
                    >
                      ✕
                    </button>
                  </span>
                ))}
                {untagged.length > 0 && (
                  <TagPicker
                    options={untagged}
                    onPick={(id) => patch({ storylineIds: [...(form.storylineIds ?? []), id] })}
                  />
                )}
                {storylines.length === 0 && (
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    No storylines yet — make one in the bar above.
                  </span>
                )}
              </div>
            </div>

            <div style={{ width: 110 }}>
              <div style={{ ...sectionLabel, marginBottom: 6 }}>Priority</div>
              <input
                type="number"
                value={form.priority}
                onChange={(e) => patch({ priority: Number(e.target.value) || 0 })}
                title="Higher wins when two entries match the same crossing."
                style={{ ...fieldStyle, font: '500 11.5px var(--mono)' }}
              />
            </div>
          </div>
        </div>

        {/* Right rail */}
        <div style={{ width: 296, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {issues.length > 0 && (
            <div
              style={{
                border: '1px solid rgba(232,64,42,.45)',
                borderRadius: 8,
                padding: '9px 10px',
                background: 'rgba(232,64,42,.06)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ ...sectionLabel, color: 'var(--hazard)' }}>Worth a look</div>
              {issues.map((i, n) => (
                <div key={n} style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                  {i.message}
                </div>
              ))}
            </div>
          )}

          {clash && (
            <div
              style={{
                border: '1px solid rgba(232,64,42,.45)',
                borderRadius: 8,
                padding: '9px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ ...sectionLabel, color: 'var(--hazard)' }}>Clash</div>
              <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                {clash}
              </div>
            </div>
          )}

          {rightRailExtra}

          <div>
            <div style={{ ...sectionLabel, marginBottom: 7 }}>Also</div>
            <Toggle
              on={form.revealOnFire !== 'none'}
              label="Reveal the site when this fires"
              onChange={(v) => patch({ revealOnFire: v ? 'triggerer' : 'none' })}
            />
            <Toggle
              on={form.targeted}
              label="Only specific players"
              onChange={(v) => patch({ targeted: v, playerIds: v ? form.playerIds : [] })}
            />
            <Toggle
              on={!!form.trapKitCode}
              label="Needs a trap-kit code"
              onChange={(v) => patch({ trapKitCode: v ? randomKitCode() : null })}
            />
            {form.targeted && form.playerIds.length === 0 && (
              <div style={{ fontSize: 11, color: 'var(--accent-dim)', lineHeight: 1.5, marginTop: 6 }}>
                Targeted with nobody picked — this fires for nobody until you assign someone.
                That is a legitimate way to leave it; you can assign during play.
              </div>
            )}
          </div>

          <div style={{ marginTop: 'auto', display: 'flex', gap: 8, paddingTop: 8 }}>
            <button type="button" onClick={remove} disabled={busy} style={{ ...outlineBtn, color: 'var(--rust)', borderColor: 'var(--rust)' }}>
              Delete
            </button>
            <button type="button" onClick={onCollapse} disabled={busy} style={outlineBtn}>
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={busy}
              style={{
                ...outlineBtn,
                flex: 1.4,
                background: 'var(--accent)',
                borderColor: 'var(--accent)',
                color: '#0d0d0d',
                fontWeight: 700,
              }}
            >
              {busy ? 'Saving…' : entry ? 'Save' : createLabel ?? 'Create'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Another entry at the same site whose live window overlaps this one.
 *
 * The geofence delivers exactly **one** effect per crossing — the highest `priority`, ties
 * broken by `createdAt`. So an overlap is not an error, it is a silent precedence decision,
 * and the only useful thing to do is name which entry wins before the GM finds out in the
 * woods. Never blocks the save.
 */
function useClash(
  entry: RunbookEntry | null,
  form: EntryForm,
  allEntries: readonly RunbookEntry[],
  duration: number
): string | null {
  return useMemo(() => {
    if (!form.checkpointId) return null;
    const mine = entrySpan(
      { trigger: 'timed', startAt: form.startAt, endAt: form.endAt } as RunbookEntry,
      duration
    );
    // An `always-on` entry is live for the whole game, so it clashes with everything at its
    // site; a `timed` one only inside its window. `fixed-order` and `gm-prompted` resolve on
    // a different axis and are left out.
    const mySpan =
      form.trigger === 'always-on' ? { start: 0, end: duration }
      : form.trigger === 'timed' ? mine
      : null;
    if (!mySpan) return null;

    for (const other of allEntries) {
      if (entry && other.id === entry.id) continue;
      if (other.checkpointId !== form.checkpointId) continue;
      const theirs =
        other.trigger === 'always-on' ? { start: 0, end: duration }
        : other.trigger === 'timed' ? entrySpan(other, duration)
        : null;
      if (!theirs) continue;
      if (theirs.start >= mySpan.end || theirs.end <= mySpan.start) continue;

      const mineP = Math.round(Number(form.priority) || 0);
      const theirP = other.priority ?? 0;
      const winner =
        mineP === theirP
          ? 'whichever was created first wins'
          : mineP > theirP
            ? 'this one wins'
            : `“${other.name}” wins`;
      return `“${other.name}” (P${theirP}) is live over ${fmtElapsed(theirs.start)}–${fmtElapsed(theirs.end)} at the same site. Only one fires per crossing — at P${mineP}, ${winner}.`;
    }
    return null;
  }, [entry, form, allEntries, duration]);
}

function TagPicker({
  options, onPick,
}: {
  options: Storyline[];
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);

  // A portalled Popover, not an absolute child. The timeline docks this editor in a
  // `maxHeight: 55%; overflow: auto` panel, and the old absolute menu opened below that
  // panel's clipped edge — the tag picker was there, and invisible.
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{ ...linkBtn, fontSize: 11.5 }}
      >
        + tag
      </button>
      <Popover anchorRef={ref} open={open} onClose={() => setOpen(false)} minWidth={190}>
        {options.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => { onPick(s.id); setOpen(false); }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              padding: '5px 8px',
              borderRadius: 6,
              border: 'none',
              background: 'transparent',
              color: 'var(--text)',
              fontSize: 12,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span style={{ width: 7, height: 7, borderRadius: 999, background: storylineHex(s) }} />
            {s.name}
          </button>
        ))}
      </Popover>
    </>
  );
}

function Toggle({
  on, label, onChange,
}: {
  on: boolean;
  label: string;
  onChange: (v: boolean) => void;
}) {
  return (
    <label
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        padding: '5px 0',
        fontSize: 12,
        cursor: 'pointer',
        color: 'var(--text-secondary)',
      }}
    >
      <span
        onClick={() => onChange(!on)}
        style={{
          width: 29,
          height: 16,
          flexShrink: 0,
          borderRadius: 999,
          background: on ? 'var(--moss)' : '#333',
          position: 'relative',
          transition: 'background .12s ease',
        }}
      >
        <span
          style={{
            position: 'absolute',
            top: 2,
            left: on ? 15 : 2,
            width: 12,
            height: 12,
            borderRadius: 999,
            background: on ? '#fff' : '#777',
            transition: 'left .12s ease',
          }}
        />
      </span>
      {label}
    </label>
  );
}

/** #97: same alphabet as the join codes — no 0/O/1/I/L, because it is read off a card. */
const KIT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomKitCode(): string {
  const bytes = new Uint32Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => KIT_ALPHABET[b % KIT_ALPHABET.length]).join('');
}

const fieldStyle: CSSProperties = {
  width: '100%',
  background: '#1f1f1f',
  border: '1px solid var(--border)',
  borderRadius: 8,
  color: 'var(--text)',
  fontSize: 12.5,
  padding: '8px 10px',
  fontFamily: 'inherit',
};

const outlineBtn: CSSProperties = {
  padding: '7px 12px',
  borderRadius: 7,
  border: '1px solid var(--border)',
  background: 'transparent',
  color: 'var(--text-secondary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const linkBtn: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: 'var(--accent)',
  fontSize: 11.5,
  cursor: 'pointer',
  padding: 0,
};
