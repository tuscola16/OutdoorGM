import { useState } from 'react';
import { storylineHex, tint, type StorylineGroup } from '@/services/storylines';
import { columnLabel, segmentedItem, segmentedWrap } from './styles';
import type { Storyline } from '@shared/types';

/**
 * The storyline bar (ROADMAP #117) — one pill per storyline, plus the group-by control.
 *
 * Clicking a pill collapses or expands that storyline in **both** views at once, which is
 * what makes a 38-entry runbook navigable: a GM who has finished designing the voucher
 * cadence folds it away and stops seeing twelve rows of it.
 */
export function StorylineBar({
  storylines, groups, collapsed, groupBy, onGroupBy, onToggle, onCreate, onRename, onDelete,
}: {
  storylines: Storyline[];
  groups: StorylineGroup[];
  collapsed: Set<string>;
  groupBy: 'storyline' | 'site';
  onGroupBy: (g: 'storyline' | 'site') => void;
  onToggle: (id: string) => void;
  onCreate: (name: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');

  function commit() {
    const name = draft.trim();
    if (name) onCreate(name);
    setDraft('');
    setAdding(false);
  }

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        flexWrap: 'wrap',
        padding: '7px 12px',
        background: 'var(--surface-toolbar)',
        borderBottom: '1px solid var(--rule-soft)',
        flexShrink: 0,
      }}
    >
      <span style={{ ...columnLabel, marginRight: 2 }}>Group rows by</span>
      <div style={segmentedWrap}>
        <button type="button" style={segmentedItem(groupBy === 'storyline')} onClick={() => onGroupBy('storyline')}>
          Storyline
        </button>
        <button type="button" style={segmentedItem(groupBy === 'site')} onClick={() => onGroupBy('site')}>
          Site
        </button>
      </div>

      <span style={{ width: 1, height: 20, background: 'var(--border)', margin: '0 3px' }} />

      {storylines.map((s) => {
        const g = groups.find((x) => x.id === s.id);
        const hex = storylineHex(s);
        const off = collapsed.has(s.id);
        return (
          <span
            key={s.id}
            onClick={() => onToggle(s.id)}
            onDoubleClick={() => {
              const name = window.prompt('Rename this storyline', s.name);
              if (name && name.trim()) onRename(s.id, name.trim());
            }}
            title={`${off ? 'Expand' : 'Collapse'} · double-click to rename`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '3px 10px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              color: off ? 'var(--text-secondary)' : hex,
              background: off ? 'transparent' : tint(hex, 0.14),
              border: `1px solid ${off ? 'var(--border)' : tint(hex, 0.55)}`,
            }}
          >
            <span style={{ width: 7, height: 7, borderRadius: 999, background: hex, opacity: off ? 0.5 : 1 }} />
            {s.name}
            <span style={{ font: '500 9.5px var(--mono)', opacity: 0.75 }}>{g?.count ?? 0}</span>
            <button
              type="button"
              title="Delete this storyline (the events stay)"
              onClick={(e) => {
                e.stopPropagation();
                if (window.confirm(
                  `Delete the storyline “${s.name}”?\n\nThe ${g?.count ?? 0} event(s) in it are NOT deleted — they just lose this tag.`
                )) onDelete(s.id);
              }}
              style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0, fontSize: 10, opacity: 0.7 }}
            >
              ✕
            </button>
          </span>
        );
      })}

      {adding ? (
        <input
          autoFocus
          value={draft}
          placeholder="Name it — e.g. Voucher station cadence"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') { setDraft(''); setAdding(false); }
          }}
          style={{
            width: 230,
            padding: '4px 10px',
            borderRadius: 999,
            border: '1px solid var(--accent)',
            background: 'var(--surface-elevated)',
            color: 'var(--text)',
            fontSize: 11.5,
            fontFamily: 'inherit',
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          style={{
            padding: '3px 10px',
            borderRadius: 999,
            border: '1px dashed var(--border)',
            background: 'transparent',
            color: 'var(--text-secondary)',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          + New storyline
        </button>
      )}

      <span style={{ flex: 1 }} />
      <span style={{ font: '500 9.5px var(--mono)', color: 'var(--text-muted)' }}>
        ◇ hollow = actually fired
      </span>
    </div>
  );
}
