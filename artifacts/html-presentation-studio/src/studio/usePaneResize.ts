import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';

export const PANE_DEFAULTS = { left: 242, right: 280, design: 360 };
export const PANE_LIMITS = { left: { min: 180, max: 460 }, right: { min: 240, max: 520 } };
const CANVAS_MIN = 360;
type Side = 'left' | 'right';
type Sizes = typeof PANE_DEFAULTS;
const bounded = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function fitPaneWidths(left: number, right: number, available: number) {
  left = bounded(left, PANE_LIMITS.left.min, PANE_LIMITS.left.max);
  right = bounded(right, PANE_LIMITS.right.min, PANE_LIMITS.right.max);
  const budget = Math.max(PANE_LIMITS.left.min + PANE_LIMITS.right.min, available - CANVAS_MIN);
  if (left + right > budget) {
    const extraLeft = left - PANE_LIMITS.left.min, extraRight = right - PANE_LIMITS.right.min;
    const factor = (budget - PANE_LIMITS.left.min - PANE_LIMITS.right.min) / (extraLeft + extraRight);
    left = PANE_LIMITS.left.min + extraLeft * factor;
    right = PANE_LIMITS.right.min + extraRight * factor;
  }
  return { left: Math.round(left), right: Math.round(right) };
}

export function readPaneSizes(raw: string | null): Sizes {
  try {
    const saved = JSON.parse(raw || '{}');
    const size = (key: keyof Sizes, side: Side) => typeof saved?.[key] === 'number' && Number.isFinite(saved[key])
      ? bounded(saved[key], PANE_LIMITS[side].min, PANE_LIMITS[side].max) : PANE_DEFAULTS[key];
    return { left: size('left', 'left'), right: size('right', 'right'), design: size('design', 'right') };
  } catch { return { ...PANE_DEFAULTS }; }
}

export function usePaneResize(design: boolean) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Sizes>(() => {
    try { return readPaneSizes(localStorage.getItem('studio-pane-widths')); } catch { return { ...PANE_DEFAULTS }; }
  });
  const [available, setAvailable] = useState(() => window.innerWidth);
  const [dragging, setDragging] = useState<Side | null>(null);
  const drag = useRef<{ side: Side; x: number; width: number; other: number; key: keyof Sizes } | null>(null);
  const widths = fitPaneWidths(sizes.left, design ? sizes.design : sizes.right, available);

  useEffect(() => {
    try { localStorage.setItem('studio-pane-widths', JSON.stringify(sizes)); } catch { /* Storage can be disabled. */ }
  }, [sizes]);
  useEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const measure = () => setAvailable(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => { drag.current = null; }, []);

  const keyFor = (side: Side): keyof Sizes => side === 'left' ? 'left' : design ? 'design' : 'right';
  const limit = (side: Side, other: number) => Math.max(PANE_LIMITS[side].min, Math.min(PANE_LIMITS[side].max, available - CANVAS_MIN - other));
  const setWidth = (key: keyof Sizes, side: Side, value: number, other: number) =>
    setSizes(previous => ({ ...previous, [key]: bounded(value, PANE_LIMITS[side].min, limit(side, other)) }));
  const stop = () => { drag.current = null; setDragging(null); };
  const handle = (side: Side) => ({
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { side, x: event.clientX, width: widths[side], other: widths[side === 'left' ? 'right' : 'left'], key: keyFor(side) };
      setDragging(side);
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const active = drag.current;
      if (!active || active.side !== side) return;
      const delta = (event.clientX - active.x) * (side === 'left' ? 1 : -1);
      setWidth(active.key, side, active.width + delta, active.other);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onLostPointerCapture: stop,
    onDoubleClick: () => setSizes(previous => ({ ...previous, [keyFor(side)]: PANE_DEFAULTS[keyFor(side)] })),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const other = widths[side === 'left' ? 'right' : 'left'];
      const step = event.shiftKey ? 40 : 10;
      const value = event.key === 'Home' ? PANE_LIMITS[side].min : event.key === 'End' ? limit(side, other)
        : widths[side] + (event.key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1) * step;
      setWidth(keyFor(side), side, value, other);
    },
  });
  return {
    workspaceRef, dragging, widths, handle,
    style: { '--studio-left-width': `${widths.left}px`, '--studio-right-width': `${widths.right}px` } as CSSProperties,
  };
}