import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Minus, Plus } from 'lucide-react';
import {
  MAX_MARKS, addMark, anchorDescription, badgeCenter, badgeRadius, clamp, clampPoint, defaultPoints, handlesOf, hitHandle, hitMark, hitTest, markBox, markNumber, moveMark,
  rectFromDrag, removeMark, resizeMark, simplifyPoints, textStyle, unitFor, updateMark,
  type FeedbackDoc, type Handle, type Mark, type MarkKind, type MarkType, type Point,
} from './feedbackModel';
import { MARK_FONT, TYPE_STYLES, markShapes } from './feedbackShapes';
import { WORK_MAX_PIXELS, measureMarkText, releaseCanvas, renderPage, uid, type PageInfo } from './feedbackRender';

export type Tool = 'select' | MarkKind;
export type CreatedBy = 'mouse' | 'touch' | 'pen' | 'keyboard';
export const KIND_LABELS: Record<MarkKind, string> = { pin: 'Pin', rect: 'Box', ellipse: 'Circle', arrow: 'Arrow', stroke: 'Freehand', text: 'Text note' };
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 8;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
/** Space kept clear around the page inside the scrolling stage (matches the padding in feedback.css). */
const STAGE_PAD = 16;

/** What a screen reader hears for a mark, on the image and in the list. */
export function describeMark(mark: Mark, n: number, page: PageInfo) {
  return `Mark ${n}, ${TYPE_STYLES[mark.type].label}, ${KIND_LABELS[mark.kind].toLowerCase()}, ${anchorDescription(mark, page)}${mark.comment.trim() ? `: ${mark.comment.trim()}` : ', no comment yet'}`;
}

type Gesture =
  // Drawing a box, arrow or freehand line that was created on pointer down.
  | { kind: 'draw'; pointerId: number; id: string; mark: MarkKind; start: Point; points: Point[]; before: FeedbackDoc; moved: boolean; x: number; y: number }
  // Dragging a mark. `created` is a pin or note placed by this very press, which the drag lets the person adjust.
  | { kind: 'move'; pointerId: number; id: string; start: Point; original: Mark; before: FeedbackDoc; created: boolean }
  | { kind: 'resize'; pointerId: number; id: string; handle: Handle; original: Mark; before: FeedbackDoc }
  // Mouse only: dragging empty space scrolls the zoomed page. Fingers scroll it natively.
  | { kind: 'pan'; pointerId: number; x: number; y: number; left: number; top: number };

type StageProps = {
  page: PageInfo;
  pageNumber: number;
  pageCount: number;
  doc: FeedbackDoc;
  tool: Tool;
  /** The type a new mark starts with (the last one the person chose). */
  nextType: MarkType;
  labels: boolean;
  /** Write each comment beside its number, as the exported image does. */
  comments: boolean;
  selected: string | null;
  /** Ask the stage to move keyboard focus to a mark; `tick` makes repeated requests for the same mark count. */
  focusRequest: { id: string; tick: number } | null;
  zoom: number;
  onZoom: (zoom: number) => void;
  onSelect: (id: string | null) => void;
  onTool: (tool: Tool) => void;
  commit: (update: (doc: FeedbackDoc) => FeedbackDoc) => void;
  replace: (update: (doc: FeedbackDoc) => FeedbackDoc) => void;
  push: (before: FeedbackDoc) => void;
  onCreated: (id: string, by: CreatedBy) => void;
  onEditComment: (id: string) => void;
  onLimit: () => void;
};

/**
 * The page being marked up: its pixels on a canvas, the marks in an SVG overlay drawn from the same shape list the
 * export uses, and all pointer and keyboard handling. Marks are hit-tested with the pure geometry in feedbackModel,
 * so the SVG takes no pointer events itself; its groups exist to be focused and announced.
 */
export function FeedbackStage(props: StageProps) {
  const { page, pageNumber, pageCount, doc, tool, nextType, labels, comments, selected, focusRequest, zoom, onZoom, onSelect, onTool, commit, replace, push, onCreated, onEditComment, onLimit } = props;
  const viewportRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ width: 800, height: 520 });
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [dragging, setDragging] = useState<'mark' | 'pan' | null>(null);
  const gesture = useRef<Gesture | null>(null);
  // The page point that should stay under the pointer (or the middle of the stage) across a zoom change.
  const focal = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  // The document as it was when a run of arrow-key nudges began. The run becomes one undo step when it ends: at the
  // next other key, pointer press, change of selection, or when focus leaves the page.
  const keyMove = useRef<FeedbackDoc | null>(null);
  const endKeyMove = () => {
    if (keyMove.current) push(keyMove.current);
    keyMove.current = null;
  };
  const endKeyMoveRef = useRef(endKeyMove);
  endKeyMoveRef.current = endKeyMove;
  useEffect(() => () => endKeyMoveRef.current(), [selected, page.id]);

  const pageMarks = useMemo(() => doc.marks.filter(mark => mark.pageId === page.id), [doc.marks, page.id]);
  const selectedMark = pageMarks.find(mark => mark.id === selected);
  // "Fit" shows the whole page, but never blows a small screenshot up past one screen pixel per image pixel.
  const fit = Math.max(0.01, Math.min(1, space.width / page.width, space.height / page.height));
  const scale = fit * zoom;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    // The outer size, not the content box: scrollbars appearing must not change what "fit" means.
    const measure = () => setSpace({ width: Math.max(60, viewport.offsetWidth - 2 * STAGE_PAD - 2), height: Math.max(60, viewport.offsetHeight - 2 * STAGE_PAD - 2) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  // The page's pixels: drawn into a fresh canvas capped at WORK_MAX_PIXELS, and freed when the page changes.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    setStatus('loading');
    renderPage(page, WORK_MAX_PIXELS).then(canvas => {
      if (!alive) { releaseCanvas(canvas); return; }
      canvas.className = 'fb-canvas';
      host.replaceChildren(canvas);
      setStatus('ready');
    }, error => {
      if (!alive) return;
      console.error(error);
      setStatus('failed');
    });
    return () => {
      alive = false;
      releaseCanvas(host.querySelector('canvas'));
      host.replaceChildren();
    };
  }, [page]);

  useLayoutEffect(() => {
    const target = focal.current;
    focal.current = null;
    const viewport = viewportRef.current, element = pageRef.current;
    if (!target || !viewport || !element) return;
    const rect = element.getBoundingClientRect();
    viewport.scrollLeft += rect.left + target.x * scale - target.clientX;
    viewport.scrollTop += rect.top + target.y * scale - target.clientY;
  }, [scale]);

  const toPage = (event: { clientX: number; clientY: number }): Point => {
    const rect = pageRef.current!.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) / rect.width) * page.width, y: ((event.clientY - rect.top) / rect.height) * page.height };
  };
  const zoomTo = (next: number, at?: { clientX: number; clientY: number }) => {
    const viewport = viewportRef.current;
    const value = clamp(next, ZOOM_MIN, ZOOM_MAX);
    if (!viewport || !pageRef.current || value === zoomRef.current) return;
    const box = viewport.getBoundingClientRect();
    const point = at ?? { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    focal.current = { ...toPage(point), ...point };
    onZoom(value);
  };
  const zoomToRef = useRef(zoomTo);
  zoomToRef.current = zoomTo;

  useEffect(() => {
    const viewport = viewportRef.current, element = pageRef.current;
    if (!viewport || !element) return;
    // Ctrl/Cmd + wheel (which is also what a trackpad pinch sends) zooms the image instead of the whole browser page.
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomToRef.current(zoomRef.current * Math.exp(-event.deltaY * 0.0025), event);
    };
    // The stage never sets touch-action:none up front, so a finger on the image scrolls the page as usual. Only
    // while a mark is being drawn or dragged is the touch claimed, by cancelling its moves here.
    const onTouchMove = (event: TouchEvent) => { if (gesture.current && event.cancelable) event.preventDefault(); };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => { viewport.removeEventListener('wheel', onWheel); element.removeEventListener('touchmove', onTouchMove); };
  }, []);

  const focusMark = (id: string) => pageRef.current?.querySelector<SVGGElement>(`g[data-mark-id="${id}"]`)?.focus({ preventScroll: true });
  useEffect(() => {
    if (focusRequest && pageMarks.some(mark => mark.id === focusRequest.id)) {
      pageRef.current?.scrollIntoView({ block: 'nearest' });
      focusMark(focusRequest.id);
    }
    // Only a new request (or arriving on the mark's page) moves focus; edits to the marks must not, so they are
    // deliberately left out of the dependencies.
  }, [focusRequest, page.id]);

  const newMark = (kind: MarkKind, points: Point[]): Mark => ({ id: uid(), pageId: page.id, kind, type: nextType, comment: '', points });

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // A second finger during a gesture is ignored; so are right clicks.
    if (gesture.current || status !== 'ready') return;
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    endKeyMove();
    const viewport = viewportRef.current!;
    const point = toPage(event);
    const slack = (event.pointerType === 'mouse' ? 5 : event.pointerType === 'pen' ? 8 : 14) / scale;
    const pan: Gesture = { kind: 'pan', pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
    let next: Gesture | null = null;
    if (event.button === 1) {
      next = pan;
      event.preventDefault();
    } else if (tool === 'select') {
      const handle = selectedMark ? hitHandle(selectedMark, point, slack * 1.8) : null;
      const hit = handle ? null : hitTest(pageMarks, point, page, slack);
      if (selectedMark && handle) {
        next = { kind: 'resize', pointerId: event.pointerId, id: selectedMark.id, handle, original: selectedMark, before: doc };
      } else if (hit) {
        onSelect(hit.id);
        // A finger inside a big box that isn't selected yet only selects it. Starting a drag there would claim the
        // touch, and a box around the whole page would leave nowhere to scroll from.
        const grabs = event.pointerType === 'mouse' || hit.id === selected || hitMark(hit, point, page, slack) === 'exact';
        if (grabs) next = { kind: 'move', pointerId: event.pointerId, id: hit.id, start: point, original: hit, before: doc, created: false };
      } else {
        onSelect(null);
        if (event.pointerType === 'mouse') next = pan;
      }
    } else {
      if (doc.marks.length >= MAX_MARKS) { onLimit(); return; }
      const at = clampPoint(point, page);
      if (tool === 'pin' || tool === 'text') {
        const mark = newMark(tool, defaultPoints(tool, at, page)!);
        replace(current => addMark(current, mark));
        onSelect(mark.id);
        next = { kind: 'move', pointerId: event.pointerId, id: mark.id, start: point, original: mark, before: doc, created: true };
      } else {
        const mark = newMark(tool, tool === 'stroke' ? [at] : [at, at]);
        replace(current => addMark(current, mark));
        onSelect(mark.id);
        next = { kind: 'draw', pointerId: event.pointerId, id: mark.id, mark: tool, start: at, points: [at], before: doc, moved: false, x: event.clientX, y: event.clientY };
      }
    }
    if (!next) return;
    gesture.current = next;
    setDragging(next.kind === 'pan' ? 'pan' : 'mark');
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (current.kind === 'pan') {
      const viewport = viewportRef.current!;
      viewport.scrollLeft = current.left - (event.clientX - current.x);
      viewport.scrollTop = current.top - (event.clientY - current.y);
      return;
    }
    const point = toPage(event);
    if (current.kind === 'move') {
      replace(d => updateMark(d, current.id, () => moveMark(current.original, point.x - current.start.x, point.y - current.start.y, page)));
    } else if (current.kind === 'resize') {
      const minSize = current.original.kind === 'text' ? textStyle(page).minWidth : 12 / scale;
      replace(d => updateMark(d, current.id, () => resizeMark(current.original, current.handle, point, page, minSize)));
    } else {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 4) current.moved = true;
      const at = clampPoint(point, page);
      if (current.mark === 'stroke') {
        const last = current.points[current.points.length - 1];
        if (Math.hypot(at.x - last.x, at.y - last.y) * scale < 1.5) return;
        current.points = [...current.points, at];
      } else {
        current.points = current.mark === 'rect' || current.mark === 'ellipse' ? rectFromDrag(current.start, at, page) : [current.start, at];
      }
      const points = current.points;
      replace(d => updateMark(d, current.id, mark => ({ ...mark, points })));
    }
  };

  const endGesture = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    gesture.current = null;
    setDragging(null);
    if (current.kind === 'pan') return;
    const by: CreatedBy = event.pointerType === 'touch' ? 'touch' : event.pointerType === 'pen' ? 'pen' : 'mouse';
    const created = current.kind === 'draw' || (current.kind === 'move' && current.created);
    if (cancelled) {
      // The browser took the pointer away (a system gesture, a palm): put everything back as it was.
      replace(() => current.before);
      if (created) onSelect(null);
      return;
    }
    if (current.kind === 'draw') {
      // A click without a drag gives a box or arrow of a sensible default size; a freehand line needs a drag.
      const points = current.moved
        ? (current.mark === 'stroke' ? simplifyPoints(current.points, 0.6 * unitFor(page)) : current.points)
        : defaultPoints(current.mark, current.start, page);
      if (!points) {
        replace(() => current.before);
        onSelect(null);
        return;
      }
      replace(d => updateMark(d, current.id, mark => ({ ...mark, points })));
    }
    push(current.before);
    if (created) onCreated(current.id, by);
    else if (current.kind === 'move') focusMark(current.id);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const arrow = arrows[event.key];
    // Any other key ends a run of nudges first (Shift aside, which only changes the step). That includes the Ctrl
    // or Cmd of an undo shortcut, so undo always sees the run as a finished step.
    if (!arrow && event.key !== 'Shift') endKeyMove();
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (arrow && selectedMark) {
      // One screen pixel per press, ten with Shift.
      event.preventDefault();
      const step = Math.max(1, 1 / scale) * (event.shiftKey ? 10 : 1);
      keyMove.current ??= doc;
      replace(d => updateMark(d, selectedMark.id, mark => moveMark(mark, arrow[0] * step, arrow[1] * step, page)));
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedMark) {
      event.preventDefault();
      commit(d => removeMark(d, selectedMark.id));
      onSelect(null);
      pageRef.current?.focus({ preventScroll: true });
      return;
    }
    if (event.key === 'Escape') { onSelect(null); onTool('select'); return; }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (selectedMark) { onEditComment(selectedMark.id); return; }
      if (tool === 'select' || tool === 'stroke') return;
      if (doc.marks.length >= MAX_MARKS) { onLimit(); return; }
      // No pointer: the mark appears in the middle of what is visible, ready to be nudged with the arrow keys.
      const view = viewportRef.current!.getBoundingClientRect(), rect = pageRef.current!.getBoundingClientRect();
      const at = toPage({
        clientX: (Math.max(view.left, rect.left) + Math.min(view.right, rect.right)) / 2,
        clientY: (Math.max(view.top, rect.top) + Math.min(view.bottom, rect.bottom)) / 2,
      });
      const mark = newMark(tool, defaultPoints(tool, at, page)!);
      commit(d => addMark(d, mark));
      onSelect(mark.id);
      onCreated(mark.id, 'keyboard');
      return;
    }
    const shortcut: Record<string, Tool> = { v: 'select', p: 'pin', b: 'rect', c: 'ellipse', a: 'arrow', d: 'stroke', t: 'text' };
    const picked = shortcut[event.key.toLowerCase()];
    if (picked) onTool(picked);
    else if (event.key === '+' || event.key === '=') zoomTo(ZOOM_STEPS.find(step => step > zoom + 0.001) ?? ZOOM_MAX);
    else if (event.key === '-') zoomTo([...ZOOM_STEPS].reverse().find(step => step < zoom - 0.001) ?? ZOOM_MIN);
    else if (event.key === '0') zoomTo(1);
  };

  // The selection frame hugs the mark; for a pin, which is only a point, it takes in the badge as well. Boxes, circles
  // and freehand lines show only their resize handles: a dotted frame around them is clutter.
  const selection = (() => {
    if (!selectedMark || selectedMark.kind === 'rect' || selectedMark.kind === 'ellipse' || selectedMark.kind === 'stroke') return null;
    const box = markBox(selectedMark);
    if (selectedMark.kind !== 'pin') return box;
    const center = badgeCenter(selectedMark, page), r = badgeRadius(page);
    const left = Math.min(box.x, center.x - r), top = Math.min(box.y, center.y - r);
    return { x: left, y: top, width: Math.max(box.x, center.x + r) - left, height: Math.max(box.y, center.y + r) - top };
  })();
  const grow = 5 / scale, knob = 5 / scale;
  // One mark is in the tab order (the selected one, else the first); the rest are reached from the list.
  const tabStop = selectedMark?.id ?? pageMarks[0]?.id;

  return <div className="fb-stage">
    <div ref={viewportRef} className={`fb-viewport ${tool === 'select' ? 'tool-select' : 'tool-draw'} ${dragging ? `is-${dragging}` : ''}`}>
      <div ref={pageRef} className="fb-page" tabIndex={0} role="group"
        aria-label={`Page ${pageNumber} of ${pageCount}: ${page.name}. ${pageMarks.length} mark${pageMarks.length === 1 ? '' : 's'}.`}
        aria-describedby="fb-stage-help"
        style={{ width: page.width * scale, height: page.height * scale }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={event => endGesture(event, false)} onPointerCancel={event => endGesture(event, true)}
        onKeyDown={onKeyDown} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) endKeyMove(); }}
        onAuxClick={event => event.preventDefault()}
        data-testid="feedback-page">
        <div ref={hostRef} className="fb-canvas-host" aria-hidden="true" />
        {status !== 'ready' && <div className="fb-page-status" role="status">{status === 'loading' ? 'Rendering the page…' : 'This image couldn’t be shown. Remove the page and add the file again.'}</div>}
        <svg className="fb-marks" viewBox={`0 0 ${page.width} ${page.height}`} role="group" aria-label="Marks on this page">
          {pageMarks.map(mark => {
            const n = markNumber(doc.marks, mark.id);
            return <g key={mark.id} data-mark-id={mark.id} tabIndex={mark.id === tabStop ? 0 : -1} role="button"
              aria-label={describeMark(mark, n, page)} aria-pressed={mark.id === selected} aria-describedby="fb-mark-help"
              onFocus={() => { if (mark.id !== selected && !gesture.current) onSelect(mark.id); }}>
              {markShapes(mark, n, page, { labels, comments, measure: measureMarkText }).map((shape, i) => (shape.kind === 'path'
                ? <path key={i} d={shape.d} fill={shape.fill ?? 'none'} stroke={shape.stroke ?? 'none'} strokeWidth={shape.width} strokeDasharray={shape.dash?.join(' ')} strokeLinecap="round" strokeLinejoin="round" />
                : <text key={i} x={shape.x} y={shape.y} fontSize={shape.size} fontWeight={shape.bold ? 700 : 400} fontFamily={MARK_FONT} textAnchor={shape.align} fill={shape.fill}>{shape.text}</text>))}
            </g>;
          })}
          {selectedMark && <g className="fb-selection" aria-hidden="true">
            {selection && <>
              <rect className="fb-selection-under" x={selection.x - grow} y={selection.y - grow} width={selection.width + 2 * grow} height={selection.height + 2 * grow} />
              <rect className="fb-selection-box" x={selection.x - grow} y={selection.y - grow} width={selection.width + 2 * grow} height={selection.height + 2 * grow} />
            </>}
            {handlesOf(selectedMark).map(handle => <rect key={handle.handle} className="fb-handle" x={handle.x - knob} y={handle.y - knob} width={2 * knob} height={2 * knob} />)}
          </g>}
        </svg>
      </div>
    </div>
    <div className="fb-zoom" role="group" aria-label="Zoom">
      <button type="button" aria-label="Zoom out" title="Zoom out (-)" disabled={zoom <= ZOOM_MIN} onClick={() => zoomTo([...ZOOM_STEPS].reverse().find(step => step < zoom - 0.001) ?? ZOOM_MIN)} data-testid="feedback-zoom-out"><Minus size={15} /></button>
      <button type="button" className="fb-zoom-label" title="Fit the whole page (0)" aria-label={`Zoom ${Math.round(zoom * 100)}%. Fit the whole page.`} onClick={() => zoomTo(1)}>{Math.abs(zoom - 1) < 0.005 ? 'Fit' : `${Math.round(zoom * 100)}%`}</button>
      <button type="button" aria-label="Zoom in" title="Zoom in (+)" disabled={zoom >= ZOOM_MAX} onClick={() => zoomTo(ZOOM_STEPS.find(step => step > zoom + 0.001) ?? ZOOM_MAX)} data-testid="feedback-zoom-in"><Plus size={15} /></button>
    </div>
    <p id="fb-stage-help" className="fb-sr-only">With a drawing tool chosen, press Enter to add a mark in the middle of the page, then move it with the arrow keys. Keys: V select, P pin, B box, C circle, A arrow, D freehand, T text note, plus and minus to zoom.</p>
    <p id="fb-mark-help" className="fb-sr-only">Arrow keys move this mark, Shift for bigger steps. Delete removes it. Enter edits its comment.</p>
  </div>;
}
