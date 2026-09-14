import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';

/**
 * A dropdown menu that no scroll container can clip (ROADMAP #117).
 *
 * The first build rendered every menu as `position: absolute` inside its trigger. That works
 * until the trigger sits in a box with `overflow` set — and in the GM edit view almost
 * everything does: the timeline docks the editor in a `maxHeight: 55%; overflow: auto`
 * panel, and the table body scrolls. An absolutely positioned child of an overflow box is
 * clipped to it, so the tag picker opened *inside* the docked editor's bottom edge and could
 * not be seen at all.
 *
 * So the menu is portalled to `document.body` and placed with `position: fixed` from the
 * trigger's viewport rect. It flips above the trigger when there is no room below, clamps to
 * the viewport horizontally, and follows the trigger when anything scrolls.
 */
export function Popover({
  anchorRef, open, onClose, children, minWidth = 210,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  minWidth?: number;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Measured before paint, so the menu never flashes at the wrong place.
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const anchor = anchorRef.current;
      const menu = menuRef.current;
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const h = menu?.offsetHeight ?? 0;
      const w = Math.max(minWidth, menu?.offsetWidth ?? minWidth);
      const gap = 6;
      const margin = 8;
      const below = r.bottom + gap;
      const fitsBelow = below + h <= window.innerHeight - margin;
      const above = r.top - gap - h;
      const top = fitsBelow || above < margin ? below : above;
      const left = Math.min(Math.max(margin, r.left), window.innerWidth - w - margin);
      setPos({ top, left });
    }
    place();
    // Capture phase: the editor's own scroll box scrolls, not the window, and a bubbling
    // `scroll` listener on window never hears it.
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, anchorRef, minWidth]);

  // Esc closes the menu, and **only** the menu. The editor listens for Esc on window to
  // collapse itself; a capture-phase listener that stops the event keeps one keypress from
  // closing the menu and throwing away the whole unsaved row.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <>
      {/* Click-away. Covers the viewport under the menu. */}
      <div
        onMouseDown={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 1000, cursor: 'default' }}
      />
      <div
        ref={menuRef}
        role="menu"
        style={{
          position: 'fixed',
          top: pos?.top ?? -9999,
          left: pos?.left ?? -9999,
          zIndex: 1001,
          minWidth,
          maxHeight: 'min(360px, 60vh)',
          overflowY: 'auto',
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
          color: 'var(--text)',
          visibility: pos ? 'visible' : 'hidden',
        }}
      >
        {children}
      </div>
    </>,
    document.body
  );
}
