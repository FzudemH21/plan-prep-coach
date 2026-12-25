/**
 * useTileDrag — dragging tiles of a grid into order with mouse, pen or finger. The other tiles slide
 * aside while dragging, a copy of the tile follows the pointer, and letting go keeps the order shown;
 * between tiles or after the last one the nearest place counts. (The
 * browser's own drag & drop loses the drop when the button is released quickly.)
 *
 * Tiles carry data-tile={id} and are children of `grid` (position: relative). Fields and buttons inside a tile keep working: a drag never starts on them,
 * except on data-drag-ok ones (a click on those still works). With a finger only data-drag-handle
 * elements start a drag — everywhere else the page scrolls. Escape cancels.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/** Moved less than this it is a click */
const START_DISTANCE = 5;
/** This close to the edge of the scrolling area it scrolls along */
const SCROLL_EDGE = 60;
const CONTROLS = 'input, textarea, select, button, a, [role="combobox"]';

export interface TileDrag {
  id: string;
  /** The tiles in the order shown while dragging */
  order: string[];
  width: number;
  height: number;
}

export function moveTile(order: string[], id: string, to: string): string[] {
  const from = order.indexOf(id);
  const target = order.indexOf(to);
  if (from < 0 || target < 0 || from === target) return order;
  const next = [...order];
  next.splice(from, 1);
  next.splice(target, 0, id);
  return next;
}

const tilesOf = (grid: HTMLElement | null) => [...(grid?.querySelectorAll<HTMLElement>(':scope > [data-tile]') ?? [])];

/** The tile at a point, else the nearest — by the places in the grid, not where a sliding tile is just now */
function nearestTile(grid: HTMLElement | null, x: number, y: number): string | null {
  if (!grid) return null;
  const { left, top } = grid.getBoundingClientRect();
  let best: { id: string; distance: number } | null = null;
  for (const el of tilesOf(grid)) {
    const dx = Math.max(left + el.offsetLeft - x, 0, x - (left + el.offsetLeft + el.offsetWidth));
    const dy = Math.max(top + el.offsetTop - y, 0, y - (top + el.offsetTop + el.offsetHeight));
    const distance = dy * 10_000 + dx; // the row first: beside the last tile is the end, not the tile above
    if (!best || distance < best.distance) best = { id: el.dataset.tile!, distance };
  }
  return best?.id ?? null;
}

export function useTileDrag({ ids, grid, scroller, onDrop }: {
  ids: string[];
  grid: RefObject<HTMLElement>;
  scroller: RefObject<HTMLElement>;
  onDrop: (order: string[]) => void;
}) {
  const [drag, setDrag] = useState<TileDrag | null>(null);
  /** The copy that follows the pointer (positioned directly, without a new render per movement) */
  const ghost = useRef<HTMLDivElement>(null);
  const position = useRef({ x: 0, y: 0 });
  const stop = useRef<(() => void) | null>(null);
  const latest = useRef({ ids, onDrop });
  latest.current = { ids, onDrop };
  useEffect(() => () => stop.current?.(), []);

  // Tiles slide to their new place
  const places = useRef(new Map<string, { x: number; y: number }>());
  const dragId = drag?.id;
  const orderKey = drag?.order.join('\n');
  useLayoutEffect(() => {
    const before = places.current;
    places.current = new Map();
    if (orderKey === undefined) return; // not dragging
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const el of tilesOf(grid.current)) {
      const now = { x: el.offsetLeft, y: el.offsetTop };
      places.current.set(el.dataset.tile!, now);
      const old = before.get(el.dataset.tile!);
      if (!old || still || el.dataset.tile === dragId || (old.x === now.x && old.y === now.y)) continue;
      el.animate([{ transform: `translate(${old.x - now.x}px, ${old.y - now.y}px)` }, { transform: 'none' }], { duration: 220, easing: 'ease-out' });
    }
  }, [orderKey, dragId, grid]);

  const place = useCallback(() => {
    if (ghost.current) ghost.current.style.transform = `translate(${position.current.x}px, ${position.current.y}px)`;
  }, []);
  /** For the copy: at the pointer from its first moment on */
  const ghostRef = useCallback((el: HTMLDivElement | null) => {
    (ghost as { current: HTMLDivElement | null }).current = el;
    place();
  }, [place]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || !e.isPrimary || stop.current) return;
    const target = e.target as Element;
    // e.g. the list of a select: a React child of the tile, but not inside it on the page
    if (!e.currentTarget.contains(target)) return;
    const onHandle = !!target.closest('[data-drag-handle]');
    if (!onHandle && (e.pointerType === 'touch' || target.closest(CONTROLS)?.matches(':not([data-drag-ok])'))) return;

    const pointerId = e.pointerId;
    const start = { x: e.clientX, y: e.clientY };
    const box = e.currentTarget.getBoundingClientRect();
    const grip = { x: start.x - box.left, y: start.y - box.top };
    let at = start;
    let order: string[] | null = null; // set once it is a drag
    let over: string | null = null;
    let frame = 0;

    const reorder = () => {
      if (!order) return;
      const tile = nearestTile(grid.current, at.x, at.y);
      if (tile === over) return; // tiles of different heights: no jumping back and forth
      over = tile;
      if (!tile || tile === id) return;
      order = moveTile(order, id, tile);
      const next = order;
      setDrag(d => (d ? { ...d, order: next } : d));
    };
    const scroll = () => {
      const area = scroller.current;
      if (area) {
        const { top, bottom } = area.getBoundingClientRect();
        const by = at.y < top + SCROLL_EDGE ? -12 : at.y > bottom - SCROLL_EDGE ? 12 : 0;
        if (by) {
          const before = area.scrollTop;
          area.scrollTop += by;
          if (area.scrollTop !== before) reorder();
        }
      }
      frame = requestAnimationFrame(scroll);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      at = { x: ev.clientX, y: ev.clientY };
      position.current = { x: at.x - grip.x, y: at.y - grip.y };
      if (!order) {
        if (Math.hypot(at.x - start.x, at.y - start.y) < START_DISTANCE) return;
        order = latest.current.ids;
        window.getSelection()?.removeAllRanges();
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
        setDrag({ id, order, width: box.width, height: box.height });
        frame = requestAnimationFrame(scroll);
      }
      place();
      reorder();
    };
    const end = (keep: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      cancelAnimationFrame(frame);
      stop.current = null;
      if (!order) return;
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      setDrag(null);
      if (keep && order.join('\n') !== latest.current.ids.join('\n')) latest.current.onDrop(order);
      // Letting go must not also click what is under the pointer
      const noClick = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', noClick, true);
      setTimeout(() => window.removeEventListener('click', noClick, true), 0);
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) { move(ev); end(true); } };
    const cancel = (ev: PointerEvent) => { if (ev.pointerId === pointerId) end(false); };
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && order) { ev.stopPropagation(); end(false); } };
    stop.current = () => end(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  }, [place, scroller, grid]);

  return { drag, ghostRef, onPointerDown };
}
