import type { CSSProperties } from 'react';

/**
 * Shared style constants for the GM edit views (ROADMAP #117).
 *
 * The handoff's metrics are final, so they live here once rather than being retyped per
 * component — the two views have to agree on the label-gutter width and the row heights or
 * the timeline's lanes stop lining up with its ruler.
 */

/** The fixed label gutter every timeline row starts with. */
export const GUTTER = 236;

export const ROW_H = {
  auto: 34,
  storyline: 38,
  event: 30,
  nav: 36,
} as const;

/** Section labels: mono, uppercase, tracked out. Used in both views. */
export const sectionLabel: CSSProperties = {
  font: "700 9.5px var(--mono)",
  letterSpacing: '.8px',
  color: 'var(--text-secondary)',
  textTransform: 'uppercase',
};

/** Column headers — same idea, a touch tighter. */
export const columnLabel: CSSProperties = {
  font: "700 9.5px var(--mono)",
  letterSpacing: '.7px',
  color: '#666',
  textTransform: 'uppercase',
};

export const mono = (size: number, weight = 500): CSSProperties => ({
  font: `${weight} ${size}px var(--mono)`,
});

/** Column widths for the 7a table. EVENT is the flexible one. */
export const COL = {
  disclosure: 16,
  icon: 22,
  site: 150,
  when: 118,
  who: 104,
  effect: 78,
  priority: 34,
  lastRun: 72,
} as const;

export const segmentedWrap: CSSProperties = {
  display: 'flex',
  gap: 2,
  padding: 3,
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 9,
};

export function segmentedItem(active: boolean): CSSProperties {
  return {
    padding: '5px 12px',
    fontSize: 11.5,
    fontWeight: 700,
    borderRadius: 6,
    border: 'none',
    cursor: 'pointer',
    background: active ? 'var(--surface-elevated)' : 'transparent',
    color: active ? 'var(--text)' : 'var(--text-secondary)',
  };
}

/** A small outline button, the toolbar's default weight. */
export const ghostBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 11px',
  borderRadius: 7,
  border: '1px solid var(--border)',
  background: 'transparent',
  color: 'var(--text-secondary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

export const primaryBtn: CSSProperties = {
  ...ghostBtn,
  background: 'var(--moss)',
  border: '1px solid var(--moss)',
  color: '#fff',
  fontWeight: 700,
};

/** The inline warning badge that sits after an event name. */
export const warnBadge: CSSProperties = {
  font: "700 9px var(--mono)",
  color: 'var(--hazard)',
  border: '1px solid rgba(232,64,42,.6)',
  borderRadius: 4,
  padding: '1px 5px',
  marginLeft: 5,
  whiteSpace: 'nowrap',
};

/** Effect colors, matching `checkpointKinds.KIND_META` (already the design's values). */
export const EFFECT_COLOR: Record<string, string> = {
  hazard: 'var(--hazard)',
  boon: 'var(--moss)',
  notify: 'var(--sky)',
  'gm-notify': 'var(--text-secondary)',
};
