import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { pxToMinutes, snap } from '@/services/cadence';

/**
 * The timeline's one interaction substrate (ROADMAP #117, phase 4.1).
 *
 * Moving a bar, resizing it, drawing a new span on a lane and dragging a lane onto a
 * storyline header are all the same gesture — press, travel, release — so they share one
 * state machine rather than four sets of listeners that could disagree about what a drag is.
 *
 * - A press that travels less than `THRESHOLD_PX` is a **click**, and falls through to the
 *   lane's existing select/toggle behaviour untouched.
 * - A press that travels further is a drag, and the click the browser fires on release is
 *   swallowed — otherwise every drag would also select or collapse whatever it ended on.
 * - Everything snaps to whole minutes, and Esc abandons the drag without writing.
 *
 * Track geometry is read from the lane's own `[data-track]` element at press time, not from
 * the ruler: the lane stack scrolls vertically, and its scrollbar makes the lane tracks a few
 * pixels narrower than the ruler above them.
 */

export type LaneDrag =
  | {
      kind: 'move' | 'resize-start' | 'resize-end';
      entryId: string;
      trackLeft: number;
      trackWidth: number;
      originX: number;
      start: number;
      end: number;
      curStart: number;
      curEnd: number;
      moved: boolean;
    }
  | {
      kind: 'draw';
      /** Which lane the draw started on, so the ghost renders on that lane only. */
      laneId: string;
      groupId: string;
      storylineId: string | null;
      checkpointId: string | null;
      trackLeft: number;
      trackWidth: number;
      originX: number;
      anchor: number;
      cur: number;
      moved: boolean;
    }
  | {
      kind: 'retag';
      entryId: string;
      entryName: string;
      fromGroupId: string;
      originX: number;
      originY: number;
      x: number;
      y: number;
      overGroupId: string | null;
      moved: boolean;
    };

export interface DrawResult {
  groupId: string;
  storylineId: string | null;
  checkpointId: string | null;
  start: number;
  end: number;
}

const THRESHOLD_PX = 4;
const MIN_LEN = 1;

export function useLaneDrag(opts: {
  durationMinutes: number;
  enabled: boolean;
  onRetime: (entryId: string, start: number, end: number) => void;
  onDraw: (d: DrawResult) => void;
  onRetag: (entryId: string, fromGroupId: string, toGroupId: string) => void;
  /**
   * The scrolling lane stack. While a lane is dragged near its top or bottom edge the stack
   * scrolls, so a storyline header that is out of view can still be dropped on. Without this,
   * re-tagging on a long runbook only worked between storylines that fit on one screen.
   */
  getScrollEl?: () => HTMLElement | null;
}) {
  const [drag, setDragState] = useState<LaneDrag | null>(null);
  const dragRef = useRef<LaneDrag | null>(null);
  const suppressClick = useRef(false);
  // The latest callbacks, without re-subscribing the window listeners on every render.
  const latest = useRef(opts);
  useEffect(() => { latest.current = opts; });

  function setDrag(d: LaneDrag | null) {
    dragRef.current = d;
    setDragState(d);
  }

  function trackOf(el: Element): { left: number; width: number } | null {
    const track = el.closest('[data-track]') as HTMLElement | null;
    if (!track) return null;
    const r = track.getBoundingClientRect();
    return { left: r.left, width: r.width };
  }

  /** Press on a bar body (`move`) or one of its edge handles. */
  function beginBar(
    e: ReactPointerEvent,
    kind: 'move' | 'resize-start' | 'resize-end',
    entryId: string,
    start: number,
    end: number
  ) {
    if (!opts.enabled || e.button !== 0) return;
    const t = trackOf(e.currentTarget);
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    setDrag({ kind, entryId, trackLeft: t.left, trackWidth: t.width, originX: e.clientX, start, end, curStart: start, curEnd: end, moved: false });
  }

  /** Press on an empty stretch of a lane's track. Presses on a bar never reach here. */
  function beginDraw(e: ReactPointerEvent, laneId: string, groupId: string, storylineId: string | null, checkpointId: string | null) {
    if (!opts.enabled || e.button !== 0 || e.target !== e.currentTarget) return;
    const t = trackOf(e.currentTarget);
    if (!t) return;
    const m = snap(pxToMinutes(e.clientX, t.left, t.width, opts.durationMinutes), opts.durationMinutes);
    e.preventDefault();
    setDrag({ kind: 'draw', laneId, groupId, storylineId, checkpointId, trackLeft: t.left, trackWidth: t.width, originX: e.clientX, anchor: m, cur: m, moved: false });
  }

  /** Press on an event lane's label gutter — the handle for re-tagging. */
  function beginRetag(e: ReactPointerEvent, entryId: string, entryName: string, fromGroupId: string) {
    if (!opts.enabled || e.button !== 0) return;
    e.preventDefault();
    setDrag({ kind: 'retag', entryId, entryName, fromGroupId, originX: e.clientX, originY: e.clientY, x: e.clientX, y: e.clientY, overGroupId: null, moved: false });
  }

  /** Lanes call this from their onClick; true means "this click ended a drag — ignore it". */
  function consumeClick(): boolean {
    return suppressClick.current;
  }

  const active = drag !== null;
  useEffect(() => {
    if (!active) return;

    // Where the pointer last was: the edge scroll keeps running while it is held still.
    let last: { x: number; y: number } | null = null;
    let raf = 0;
    const EDGE_PX = 40;
    const MAX_STEP = 24;
    function edgeScroll() {
      const d = dragRef.current;
      const el = latest.current.getScrollEl?.();
      if (d && d.kind === 'retag' && d.moved && el && last) {
        const r = el.getBoundingClientRect();
        let step = 0;
        if (last.y < r.top + EDGE_PX) step = -Math.ceil((r.top + EDGE_PX - last.y) / 3);
        else if (last.y > r.bottom - EDGE_PX) step = Math.ceil((last.y - (r.bottom - EDGE_PX)) / 3);
        step = Math.max(-MAX_STEP, Math.min(MAX_STEP, step));
        if (step !== 0) {
          el.scrollTop += step;
          // The lanes moved under a still pointer, so what it is over may have changed.
          const header = document.elementFromPoint(last.x, last.y)?.closest('[data-group-header]') as HTMLElement | null;
          const over = header?.dataset.groupId ?? null;
          if (over !== d.overGroupId) setDrag({ ...d, overGroupId: over });
        }
      }
      raf = requestAnimationFrame(edgeScroll);
    }
    raf = requestAnimationFrame(edgeScroll);

    function onMove(ev: PointerEvent) {
      const d = dragRef.current;
      if (!d) return;
      last = { x: ev.clientX, y: ev.clientY };
      const { durationMinutes } = latest.current;
      const dx = ev.clientX - d.originX;

      if (d.kind === 'retag') {
        const moved = d.moved || Math.hypot(dx, ev.clientY - d.originY) >= THRESHOLD_PX;
        const header = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-group-header]') as HTMLElement | null;
        setDrag({ ...d, x: ev.clientX, y: ev.clientY, moved, overGroupId: header?.dataset.groupId ?? null });
        return;
      }

      const moved = d.moved || Math.abs(dx) >= THRESHOLD_PX;
      const dm = (dx / d.trackWidth) * durationMinutes;

      if (d.kind === 'draw') {
        setDrag({ ...d, moved, cur: snap(d.anchor + dm, durationMinutes) });
      } else if (d.kind === 'move') {
        const len = d.end - d.start;
        const s = Math.min(Math.max(0, Math.round(d.start + dm)), durationMinutes - len);
        setDrag({ ...d, moved, curStart: s, curEnd: s + len });
      } else if (d.kind === 'resize-start') {
        setDrag({ ...d, moved, curStart: Math.min(snap(d.start + dm, durationMinutes), d.end - MIN_LEN) });
      } else {
        setDrag({ ...d, moved, curEnd: Math.max(snap(d.end + dm, durationMinutes), d.start + MIN_LEN) });
      }
    }

    function onUp() {
      const d = dragRef.current;
      setDrag(null);
      if (!d || !d.moved) return;
      // The browser fires `click` right after this `pointerup`; swallow exactly that one.
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);

      const cb = latest.current;
      if (d.kind === 'retag') {
        if (d.overGroupId && d.overGroupId !== d.fromGroupId) cb.onRetag(d.entryId, d.fromGroupId, d.overGroupId);
      } else if (d.kind === 'draw') {
        const start = Math.min(d.anchor, d.cur);
        const end = Math.max(d.anchor, d.cur);
        if (end - start >= MIN_LEN) cb.onDraw({ groupId: d.groupId, storylineId: d.storylineId, checkpointId: d.checkpointId, start, end });
      } else if (d.curStart !== d.start || d.curEnd !== d.end) {
        cb.onRetime(d.entryId, d.curStart, d.curEnd);
      }
    }

    // Esc abandons the drag, and stops there — the docked editor also listens for Esc.
    function onKey(ev: KeyboardEvent) {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      setDrag(null);
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [active]);

  return { drag, beginBar, beginDraw, beginRetag, consumeClick };
}
