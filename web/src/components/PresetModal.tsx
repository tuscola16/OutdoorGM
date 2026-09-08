import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { friendlyError } from '@/services/errorUtils';
import { addRunbookEntries } from '@/services/gameService';
import {
  ENTRY_PRESETS, buildPresetEntries, interpolate, type EntryPreset,
} from '@/services/entryPresets';
import { KIND_META } from '@/services/checkpointKinds';
import type { Checkpoint, RunbookEntry } from '@shared/types';

/**
 * Bulk-author a runbook preset across several checkpoints (ROADMAP #107).
 *
 * The preview is the point, not the picker. Applying one template to twelve sites is worth
 * doing only if the GM can see the twelve entries it will make — the failure this replaces
 * was not slow typing, it was twelve hand-typed siblings drifting apart without anyone
 * noticing until a player walked into the one that fired silently.
 */
export function PresetModal({
  gameId, checkpoints, existing, onClose,
}: {
  gameId: string;
  checkpoints: Checkpoint[];
  existing: RunbookEntry[];
  onClose: () => void;
}) {
  const [presetId, setPresetId] = useState<string | null>(null);
  const preset = ENTRY_PRESETS.find((p) => p.id === presetId) ?? null;

  if (!preset) {
    return (
      <Modal title="Apply a preset" onClose={onClose} maxWidth={560}>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          A preset writes ordinary runbook entries — you can open and edit any of them
          afterwards.
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {ENTRY_PRESETS.map((p) => (
            <button
              key={p.id}
              className="btn btn--ghost"
              style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4, padding: '10px 12px', textAlign: 'left' }}
              onClick={() => setPresetId(p.id)}
            >
              <strong style={{ fontSize: 13 }}>{p.label}</strong>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 400, whiteSpace: 'normal' }}>
                {p.blurb}
              </span>
            </button>
          ))}
        </div>
      </Modal>
    );
  }

  return (
    <PresetApply
      gameId={gameId}
      preset={preset}
      checkpoints={checkpoints}
      existing={existing}
      onBack={() => setPresetId(null)}
      onClose={onClose}
    />
  );
}

function PresetApply({
  gameId, preset, checkpoints, existing, onBack, onClose,
}: {
  gameId: string;
  preset: EntryPreset;
  checkpoints: Checkpoint[];
  existing: RunbookEntry[];
  onBack: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [message, setMessage] = useState(preset.defaults.message ?? '');
  const [slot, setSlot] = useState(preset.defaults.slot ?? 1);
  const [priority, setPriority] = useState(preset.defaults.priority ?? 1);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  const sites = useMemo(
    () => checkpoints.filter((c) => picked.has(c.id)).map((c) => ({ id: c.id, name: c.name })),
    [checkpoints, picked]
  );

  const result = useMemo(
    () => buildPresetEntries(preset, sites, { message, slot, priority }, existing),
    [preset, sites, message, slot, priority, existing]
  );

  const wants = (key: 'message' | 'slot' | 'priority') => preset.fields.some((f) => f.key === key);
  const blocked = result.errors.length > 0;

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function apply() {
    setBusy(true);
    try {
      setDone(await addRunbookEntries(gameId, result.entries.map((e) => e.entry)));
    } catch (err) {
      window.alert(friendlyError(err));
      setBusy(false);
    }
  }

  if (done != null) {
    return (
      <Modal title="Entries created" onClose={onClose} maxWidth={480}>
        <div style={{ fontSize: 14 }}>
          Wrote <strong>{done}</strong> {done === 1 ? 'entry' : 'entries'}.
        </div>
        {preset.id === 'gear-drop' && (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            These are targeted with nobody assigned, so they fire for nobody yet — pick their
            players in the editor before you start.
          </div>
        )}
        <button className="btn" style={{ justifyContent: 'center' }} onClick={onClose}>Done</button>
      </Modal>
    );
  }

  return (
    <Modal title={preset.label} onClose={onClose} maxWidth={680}>
      <button className="btn btn--ghost" style={{ alignSelf: 'flex-start', padding: '4px 10px', fontSize: 12 }} onClick={onBack}>
        ← All presets
      </button>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{preset.blurb}</div>

      <div>
        <div style={labelStyle}>Checkpoints ({picked.size} of {checkpoints.length})</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, maxHeight: 160, overflowY: 'auto' }}>
          {checkpoints.map((c) => {
            const on = picked.has(c.id);
            return (
              <button
                key={c.id}
                onClick={() => toggle(c.id)}
                style={{
                  fontSize: 12, padding: '4px 10px', borderRadius: 999, cursor: 'pointer',
                  border: `1px solid ${on ? 'var(--primary)' : 'var(--border)'}`,
                  background: on ? 'rgba(212,137,63,0.15)' : 'transparent',
                  color: on ? undefined : 'var(--text-secondary)',
                  fontWeight: on ? 700 : 400,
                }}
              >
                {c.name}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
          <button className="btn btn--ghost" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setPicked(new Set(checkpoints.map((c) => c.id)))}>
            Select all
          </button>
          <button className="btn btn--ghost" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setPicked(new Set())} disabled={picked.size === 0}>
            Clear
          </button>
        </div>
      </div>

      {wants('message') && (
        <div>
          <div style={labelStyle}>{preset.fields.find((f) => f.key === 'message')?.label}</div>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={3}
            style={{ width: '100%', marginTop: 6 }}
            placeholder={KIND_META.boon.placeholder}
          />
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {preset.fields.find((f) => f.key === 'message')?.hint ?? 'Use {site} for the checkpoint name.'}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 16 }}>
        {wants('slot') && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            {preset.fields.find((f) => f.key === 'slot')?.label}
            <input type="number" min={1} value={slot} onChange={(e) => setSlot(Number(e.target.value) || 1)} style={{ width: 72 }} />
          </label>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          Priority
          <input type="number" min={0} value={priority} onChange={(e) => setPriority(Number(e.target.value) || 0)} style={{ width: 72 }} />
        </label>
      </div>

      {blocked && (
        <div style={{ border: '1px solid var(--danger)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <strong style={{ color: 'var(--danger)', fontSize: 13 }}>
            Nothing will be written — fix {result.errors.length === 1 ? 'this' : 'these'} first:
          </strong>
          {result.errors.map((e, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)' }}>• {e}</div>
          ))}
        </div>
      )}

      {result.warnings.map((w, i) => (
        <div key={i} style={{ fontSize: 12, color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px' }}>
          {w}
        </div>
      ))}

      {result.entries.length > 0 && (
        <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {result.entries.map((p) => {
            // Show the text the player will actually see, per site — `{site}` is the whole
            // reason twelve rows aren't identical, so a preview that hid it would be lying.
            const delivered = p.entry.queueSlots?.find(Boolean)?.message ?? p.entry.effect.message;
            return (
              <div key={p.checkpointId} className="card" style={{ padding: '6px 10px', fontSize: 12 }}>
                <strong>{p.entry.name}</strong>
                {delivered && (
                  <div style={{ color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>
                    {interpolate(delivered, p.site)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn btn--ghost" style={{ flex: 1 }} onClick={onClose} disabled={busy}>Cancel</button>
        <button
          className="btn"
          style={{ flex: 2 }}
          onClick={apply}
          disabled={busy || blocked || result.entries.length === 0}
        >
          {busy ? 'Writing…' : `Create ${result.entries.length} ${result.entries.length === 1 ? 'entry' : 'entries'}`}
        </button>
      </div>
    </Modal>
  );
}

const labelStyle = { fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: 0.5 } as const;
