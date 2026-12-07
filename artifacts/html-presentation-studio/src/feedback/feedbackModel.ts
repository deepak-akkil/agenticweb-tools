/**
 * Feedback Markup: the pure part. Marks, their geometry, numbering and undo history.
 * Nothing here touches the DOM, so tests/feedback-*.test.cjs load this file directly.
 *
 * Every coordinate is in page pixels: the pixels of the original image. The origin is the top-left corner; x runs
 * right and y runs down. (The geometry itself doesn't care about the unit: feedbackExport.ts reuses it for PDF pages.)
 */

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; width: number; height: number };
export type PageSize = { width: number; height: number };
export type MarkKind = 'pin' | 'rect' | 'ellipse' | 'arrow' | 'stroke' | 'text';
export type MarkType = 'fix' | 'question' | 'remove' | 'keep';
/** Compass handles resize a box; `start` and `end` move the two ends of an arrow. */
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'start' | 'end';

export const MARK_KINDS: MarkKind[] = ['pin', 'rect', 'ellipse', 'arrow', 'stroke', 'text'];
export const MARK_TYPES: MarkType[] = ['fix', 'question', 'remove', 'keep'];
/** What each type asks the agent to do. Shown in the tool and written into the header of feedback.md. */
export const TYPE_MEANINGS: Record<MarkType, string> = {
  fix: 'Change this as described.',
  question: 'Answer this before changing anything.',
  remove: 'Delete this.',
  keep: 'Leave this exactly as it is.',
};

/**
 * One mark. `points` means, by kind:
 *   pin    [the point]
 *   rect   [top-left, bottom-right]
 *   text   [top-left, bottom-right] (the height follows the wrapped comment, see fitTextMark)
 *   arrow  [tail, head]: the arrow points at the head
 *   stroke every point of the freehand line, in drawing order
 * A mark has no stored number: its number is its place in `FeedbackDoc.marks`, so reordering renumbers.
 */
export type Mark = { id: string; pageId: string; kind: MarkKind; type: MarkType; comment: string; points: Point[] };
/** Everything undo and redo cover. Page pixels and files live outside, keyed by page id. */
export type FeedbackDoc = { pages: string[]; marks: Mark[]; generalComment: string };

export const EMPTY_DOC: FeedbackDoc = { pages: [], marks: [], generalComment: '' };
export const MAX_MARKS = 200;
export const MAX_COMMENT = 2000;
export const MAX_GENERAL_COMMENT = 4000;

export const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));
export const clampPoint = (point: Point, page: PageSize): Point => ({ x: clamp(point.x, 0, page.width), y: clamp(point.y, 0, page.height) });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Marks are drawn in page pixels, so their size follows the page: a badge stays readable on a 4000px screenshot
 *  scaled down to fit a chat window, and never drops below a legible size on a small image. */
export const unitFor = (page: PageSize) => Math.max(0.8, Math.max(page.width, page.height) / 900);
export const badgeRadius = (page: PageSize) => 13 * unitFor(page);

/** The smallest box around a mark's points. A pin is a zero-size box at its point. */
export function markBox(mark: Pick<Mark, 'points'>): Box {
  if (!mark.points.length) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = mark.points.map(point => point.x), ys = mark.points.map(point => point.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;
const fraction = (value: number, size: number) => round4(clamp(size > 0 ? value / size : 0, 0, 1));

/** A point as 0–1 fractions of the page. */
export const normalizePoint = (point: Point, page: PageSize): Point => ({ x: fraction(point.x, page.width), y: fraction(point.y, page.height) });

/** A pixel box as 0–1 fractions of the page (4 decimals), so it survives the image being resized. */
export function normalizeBox(box: Box, page: PageSize): Box {
  const x = fraction(box.x, page.width), y = fraction(box.y, page.height);
  return { x, y, width: round4(fraction(box.x + box.width, page.width) - x), height: round4(fraction(box.y + box.height, page.height) - y) };
}

/** Where the numbered badge sits. A pin's badge stands off from its point (up and right, flipped near an edge) so
 *  it doesn't cover what is being pointed at; a circle carries it on its outline at the upper left; every other mark
 *  on its first point. Always inside the page. */
export function badgeCenter(mark: Pick<Mark, 'kind' | 'points'>, page: PageSize): Point {
  const r = badgeRadius(page);
  const first = mark.points[0] ?? { x: 0, y: 0 };
  let center = first;
  if (mark.kind === 'pin') {
    const offset = r * 1.9;
    center = {
      x: first.x + (first.x + offset + r > page.width ? -offset : offset),
      y: first.y + (first.y - offset - r < 0 ? offset : -offset),
    };
  } else if (mark.kind === 'ellipse' && mark.points[1]) {
    const box = markBox(mark), rx = box.width / 2, ry = box.height / 2;
    center = { x: box.x + rx - rx * Math.SQRT1_2, y: box.y + ry - ry * Math.SQRT1_2 };
  }
  return { x: clamp(center.x, r, page.width - r), y: clamp(center.y, r, page.height - r) };
}

export function distanceToSegment(point: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 ? clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / length2, 0, 1) : 0;
  return distance(point, { x: a.x + t * dx, y: a.y + t * dy });
}

const insideBox = (point: Point, box: Box, grow = 0) =>
  point.x >= box.x - grow && point.x <= box.x + box.width + grow && point.y >= box.y - grow && point.y <= box.y + box.height + grow;

/**
 * Whether a point (page pixels) touches a mark. `tolerance` is the slack in page pixels, larger for fingers.
 * 'exact' means the visible ink (badge, line, border, note); 'inside' means the empty middle of a rectangle, which
 * only wins when nothing else is under the pointer, so a pin inside a big box can still be picked.
 */
export function hitMark(mark: Mark, point: Point, page: PageSize, tolerance: number): 'exact' | 'inside' | null {
  const center = badgeCenter(mark, page);
  if (distance(point, center) <= badgeRadius(page) + tolerance / 2) return 'exact';
  const box = markBox(mark);
  switch (mark.kind) {
    case 'pin':
      return distanceToSegment(point, mark.points[0], center) <= tolerance ? 'exact' : null;
    case 'arrow':
      return distanceToSegment(point, mark.points[0], mark.points[1]) <= tolerance ? 'exact' : null;
    case 'stroke':
      if (mark.points.length === 1) return distance(point, mark.points[0]) <= tolerance ? 'exact' : null;
      return mark.points.some((from, i) => i > 0 && distanceToSegment(point, mark.points[i - 1], from) <= tolerance) ? 'exact' : null;
    case 'text':
      return insideBox(point, box, tolerance / 2) ? 'exact' : null;
    case 'ellipse': {
      // How far out the point is, as a multiple of the radius in its direction: 1 is the outline.
      const rx = box.width / 2, ry = box.height / 2;
      if (rx <= 0 || ry <= 0) return insideBox(point, box, tolerance) ? 'exact' : null;
      const dx = point.x - (box.x + rx), dy = point.y - (box.y + ry);
      const along = Math.hypot(dx / rx, dy / ry);
      const radius = along > 0 ? Math.hypot(dx, dy) / along : Math.min(rx, ry);
      const off = Math.abs(along - 1) * radius;
      return off <= tolerance ? 'exact' : along < 1 ? 'inside' : null;
    }
    case 'rect': {
      if (!insideBox(point, box, tolerance)) return null;
      const inner = { x: box.x + tolerance, y: box.y + tolerance, width: box.width - 2 * tolerance, height: box.height - 2 * tolerance };
      return inner.width > 0 && inner.height > 0 && insideBox(point, inner) ? 'inside' : 'exact';
    }
  }
}

/** The mark under a point on one page: the topmost one whose ink is hit, otherwise the smallest rectangle around it. */
export function hitTest(marks: Mark[], point: Point, page: PageSize, tolerance: number): Mark | null {
  let around: Mark | null = null;
  let aroundArea = Infinity;
  for (let i = marks.length - 1; i >= 0; i--) {
    const hit = hitMark(marks[i], point, page, tolerance);
    if (hit === 'exact') return marks[i];
    if (hit === 'inside') {
      const box = markBox(marks[i]);
      if (box.width * box.height < aroundArea) { around = marks[i]; aroundArea = box.width * box.height; }
    }
  }
  return around;
}

/** Moves a mark by (dx, dy), stopping at the page edges so no part of it leaves the page. */
export function moveMark(mark: Mark, dx: number, dy: number, page: PageSize): Mark {
  const box = markBox(mark);
  const x = clamp(dx, -box.x, page.width - box.x - box.width);
  const y = clamp(dy, -box.y, page.height - box.y - box.height);
  if (!x && !y) return mark;
  return { ...mark, points: mark.points.map(point => ({ x: point.x + x, y: point.y + y })) };
}

/** The drag handles of a selected mark. A pin has none (it only moves); a text note only changes width. */
export function handlesOf(mark: Mark): { handle: Handle; x: number; y: number }[] {
  if (mark.kind === 'pin') return [];
  if (mark.kind === 'arrow') return [{ handle: 'start', ...mark.points[0] }, { handle: 'end', ...mark.points[1] }];
  const { x, y, width, height } = markBox(mark);
  const right = x + width, bottom = y + height, midX = x + width / 2, midY = y + height / 2;
  if (mark.kind === 'text') return [{ handle: 'w', x, y: midY }, { handle: 'e', x: right, y: midY }];
  const corners: { handle: Handle; x: number; y: number }[] = [
    { handle: 'nw', x, y }, { handle: 'ne', x: right, y }, { handle: 'se', x: right, y: bottom }, { handle: 'sw', x, y: bottom },
  ];
  if (mark.kind === 'stroke') return corners;
  return [...corners, { handle: 'n', x: midX, y }, { handle: 'e', x: right, y: midY }, { handle: 's', x: midX, y: bottom }, { handle: 'w', x, y: midY }];
}

/** The handle of a mark within `tolerance` of a point, nearest first. */
export function hitHandle(mark: Mark, point: Point, tolerance: number): Handle | null {
  let best: Handle | null = null;
  let bestDistance = tolerance;
  for (const handle of handlesOf(mark)) {
    const d = distance(point, handle);
    if (d <= bestDistance) { best = handle.handle; bestDistance = d; }
  }
  return best;
}

const WEST: Handle[] = ['nw', 'w', 'sw'], EAST: Handle[] = ['ne', 'e', 'se'], NORTH: Handle[] = ['nw', 'n', 'ne'], SOUTH: Handle[] = ['sw', 's', 'se'];

/**
 * Drags one handle of a mark to a point. The point is clamped to the page; a box never flips and never gets smaller
 * than `minSize`. A stroke scales with its bounding box.
 */
export function resizeMark(mark: Mark, handle: Handle, to: Point, page: PageSize, minSize: number): Mark {
  const point = clampPoint(to, page);
  if (mark.kind === 'pin') return mark;
  if (mark.kind === 'arrow') {
    if (handle !== 'start' && handle !== 'end') return mark;
    return { ...mark, points: handle === 'start' ? [point, mark.points[1]] : [mark.points[0], point] };
  }
  const box = markBox(mark);
  let left = box.x, top = box.y, right = box.x + box.width, bottom = box.y + box.height;
  if (WEST.includes(handle)) left = Math.max(0, Math.min(point.x, right - minSize));
  if (EAST.includes(handle)) right = Math.min(page.width, Math.max(point.x, left + minSize));
  if (NORTH.includes(handle)) top = Math.max(0, Math.min(point.y, bottom - minSize));
  if (SOUTH.includes(handle)) bottom = Math.min(page.height, Math.max(point.y, top + minSize));
  if (mark.kind === 'stroke') {
    // A perfectly straight stroke has no width (or height) to scale, so that axis is left alone.
    const sx = box.width > 0 ? (right - left) / box.width : 1, sy = box.height > 0 ? (bottom - top) / box.height : 1;
    const ox = box.width > 0 ? left : box.x, oy = box.height > 0 ? top : box.y;
    return { ...mark, points: mark.points.map(p => ({ x: ox + (p.x - box.x) * sx, y: oy + (p.y - box.y) * sy })) };
  }
  return { ...mark, points: [{ x: left, y: top }, { x: right, y: bottom }] };
}

/** The two corners of a rectangle dragged from `a` to `b`, in top-left, bottom-right order and inside the page. */
export function rectFromDrag(a: Point, b: Point, page: PageSize): Point[] {
  const p = clampPoint(a, page), q = clampPoint(b, page);
  return [{ x: Math.min(p.x, q.x), y: Math.min(p.y, q.y) }, { x: Math.max(p.x, q.x), y: Math.max(p.y, q.y) }];
}

// --- Text notes -----------------------------------------------------------------------------------------------

/** Width of a run of text at a font size. The browser passes a canvas measurement; the default is a fair guess. */
export type Measure = (text: string, fontSize: number, bold?: boolean) => number;
export const estimateWidth: Measure = (text, fontSize, bold) => text.length * fontSize * (bold ? 0.66 : 0.56);

export const TEXT_PLACEHOLDER = 'Text note';

export function textStyle(page: PageSize) {
  const unit = unitFor(page);
  const size = 15 * unit;
  // The left padding clears the badge, which sits on the note's top-left corner.
  return { size, lineHeight: size * 1.3, padTop: 7 * unit, padLeft: badgeRadius(page) + 5 * unit, padRight: 8 * unit, minWidth: 90 * unit, defaultWidth: Math.min(page.width, 250 * unit) };
}

/** Greedy word wrap. Words wider than the line are split, so a pasted URL can't run off the note. */
export function wrapText(text: string, maxWidth: number, fontSize: number, measure: Measure = estimateWidth): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const joined = line ? `${line} ${word}` : word;
      if (measure(joined, fontSize) <= maxWidth) { line = joined; continue; }
      if (line) lines.push(line);
      line = word;
      while (line.length > 1 && measure(line, fontSize) > maxWidth) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut), fontSize) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}

/** The lines a text note shows: its comment wrapped to the note's width, cut with an ellipsis if it would be taller
 *  than the page (the full comment is always in the exported JSON and Markdown). */
export function textLines(mark: Mark, page: PageSize, measure: Measure = estimateWidth): string[] {
  const style = textStyle(page);
  const width = markBox(mark).width - style.padLeft - style.padRight;
  const lines = wrapText(mark.comment.trim() || TEXT_PLACEHOLDER, Math.max(style.size, width), style.size, measure);
  const most = Math.max(1, Math.floor((page.height - 2 * style.padTop) / style.lineHeight));
  if (lines.length <= most) return lines;
  return [...lines.slice(0, most - 1), `${lines[most - 1].replace(/.$/, '')}…`];
}

/** Gives a text note the height its wrapped comment needs and keeps it inside the page. Returns the same object
 *  when nothing changes, so it is safe to run on every edit. */
export function fitTextMark(mark: Mark, page: PageSize, measure: Measure = estimateWidth): Mark {
  if (mark.kind !== 'text') return mark;
  const style = textStyle(page);
  const box = markBox(mark);
  const width = clamp(box.width, Math.min(style.minWidth, page.width), page.width);
  const lines = textLines({ ...mark, points: [{ x: 0, y: 0 }, { x: width, y: 0 }] }, page, measure);
  const height = Math.min(page.height, lines.length * style.lineHeight + 2 * style.padTop);
  const x = clamp(box.x, 0, page.width - width), y = clamp(box.y, 0, page.height - height);
  const same = mark.points.length === 2 && Math.abs(x - box.x) < 0.01 && Math.abs(y - box.y) < 0.01
    && Math.abs(width - box.width) < 0.01 && Math.abs(height - box.height) < 0.01;
  return same ? mark : { ...mark, points: [{ x, y }, { x: x + width, y: y + height }] };
}

/** The points of a mark made by a click (or the keyboard) rather than a drag. A stroke needs a drag, so: null. */
export function defaultPoints(kind: MarkKind, at: Point, page: PageSize): Point[] | null {
  const unit = unitFor(page);
  const point = clampPoint(at, page);
  if (kind === 'pin') return [point];
  if (kind === 'stroke') return null;
  if (kind === 'arrow') {
    // Drawn towards the click from the upper left, or from another side when there is no room there.
    const length = Math.min(90 * unit, page.width / 2, page.height / 2);
    return [{ x: point.x + (point.x - length < 0 ? length : -length), y: point.y + (point.y - length < 0 ? length : -length) }, point];
  }
  if (kind === 'text') {
    const width = textStyle(page).defaultWidth;
    const x = clamp(point.x, 0, page.width - width);
    return [{ x, y: point.y }, { x: x + width, y: point.y }];
  }
  // A box is wider than tall; a circle starts round.
  const width = Math.min(page.width, (kind === 'ellipse' ? 110 : 150) * unit), height = Math.min(page.height, (kind === 'ellipse' ? 110 : 90) * unit);
  const x = clamp(point.x - width / 2, 0, page.width - width), y = clamp(point.y - height / 2, 0, page.height - height);
  return [{ x, y }, { x: x + width, y: y + height }];
}

// --- Freehand strokes -----------------------------------------------------------------------------------------

/** Ramer–Douglas–Peucker: drops the points that sit within `epsilon` of the line between their neighbours. */
export function simplifyPoints(points: Point[], epsilon: number): Point[] {
  if (points.length <= 2) return points.slice();
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop()!;
    let far = -1, farDistance = epsilon;
    for (let i = from + 1; i < to; i++) {
      const d = distanceToSegment(points[i], points[from], points[to]);
      if (d > farDistance) { far = i; farDistance = d; }
    }
    if (far < 0) continue;
    keep[far] = true;
    stack.push([from, far], [far, to]);
  }
  return points.filter((_, i) => keep[i]);
}

/** Simplifies until at most `maxPoints` remain, loosening the tolerance as needed. Used for the exported JSON, so
 *  a long scribble doesn't become thousands of coordinates in an agent's prompt. */
export function simplifyTo(points: Point[], epsilon: number, maxPoints: number): Point[] {
  let result = simplifyPoints(points, epsilon);
  for (let step = 0; result.length > maxPoints && step < 24; step++) result = simplifyPoints(points, epsilon *= 1.6);
  return result.length > maxPoints ? result.filter((_, i) => i % Math.ceil(result.length / maxPoints) === 0 || i === result.length - 1) : result;
}

// --- Position in words ----------------------------------------------------------------------------------------

/**
 * Where a mark is, in words an agent can follow without doing arithmetic: a cell of a 3 × 3 grid ("upper left",
 * "centre", "lower right"), or a band or side when the mark spans most of the page one way. An arrow is described
 * by its head, because that is what it points at.
 */
export function anchorDescription(mark: Pick<Mark, 'kind' | 'points'>, page: PageSize): string {
  const box = normalizeBox(markBox(mark), page);
  const focus = mark.kind === 'arrow' && mark.points[1]
    ? normalizePoint(mark.points[1], page)
    : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const third = (value: number) => (value < 1 / 3 ? 0 : value <= 2 / 3 ? 1 : 2);
  const row = ['upper', 'middle', 'lower'][third(focus.y)], column = ['left', 'centre', 'right'][third(focus.x)];
  if (mark.kind !== 'arrow') {
    const wide = box.width >= 0.67, tall = box.height >= 0.67;
    if (wide && tall) return 'most of the page';
    if (wide) return `${row} band, full width`;
    if (tall) return column === 'centre' ? 'centre column, full height' : `${column} side, full height`;
  }
  return row === 'middle' && column === 'centre' ? 'centre' : `${row} ${column}`;
}

// --- Document edits and numbering -----------------------------------------------------------------------------

/** A mark's number: its place in the list, from 1. 0 when it isn't there. */
export const markNumber = (marks: Mark[], id: string) => marks.findIndex(mark => mark.id === id) + 1;

export const addMark = (doc: FeedbackDoc, mark: Mark): FeedbackDoc => ({ ...doc, marks: [...doc.marks, mark] });
export const removeMark = (doc: FeedbackDoc, id: string): FeedbackDoc =>
  (doc.marks.some(mark => mark.id === id) ? { ...doc, marks: doc.marks.filter(mark => mark.id !== id) } : doc);

export function updateMark(doc: FeedbackDoc, id: string, update: (mark: Mark) => Mark): FeedbackDoc {
  let changed = false;
  const marks = doc.marks.map(mark => {
    if (mark.id !== id) return mark;
    const next = update(mark);
    if (next !== mark) changed = true;
    return next;
  });
  return changed ? { ...doc, marks } : doc;
}

/** Moves the mark at `from` to position `to` (both from 0); every mark in between is renumbered by the move. */
export function moveMarkTo(doc: FeedbackDoc, from: number, to: number): FeedbackDoc {
  const target = clamp(to, 0, doc.marks.length - 1);
  if (from < 0 || from >= doc.marks.length || from === target) return doc;
  const marks = [...doc.marks];
  marks.splice(target, 0, marks.splice(from, 1)[0]);
  return { ...doc, marks };
}

/** Drops one mark just before or after another (drag and drop in the side list). */
export function reorderMark(doc: FeedbackDoc, id: string, targetId: string, place: 'before' | 'after'): FeedbackDoc {
  if (id === targetId) return doc;
  const moving = doc.marks.find(mark => mark.id === id);
  const rest = doc.marks.filter(mark => mark.id !== id);
  const at = rest.findIndex(mark => mark.id === targetId);
  if (!moving || at < 0) return doc;
  rest.splice(at + (place === 'after' ? 1 : 0), 0, moving);
  return rest.every((mark, i) => mark === doc.marks[i]) ? doc : { ...doc, marks: rest };
}

export const addPages = (doc: FeedbackDoc, pageIds: string[]): FeedbackDoc => (pageIds.length ? { ...doc, pages: [...doc.pages, ...pageIds] } : doc);
/** Removes a page together with its marks; the remaining marks close the gap in the numbering. */
export const removePage = (doc: FeedbackDoc, pageId: string): FeedbackDoc =>
  (doc.pages.includes(pageId) ? { ...doc, pages: doc.pages.filter(id => id !== pageId), marks: doc.marks.filter(mark => mark.pageId !== pageId) } : doc);

// --- Undo and redo --------------------------------------------------------------------------------------------

export type History<T> = { past: T[]; present: T; future: T[] };
export const HISTORY_LIMIT = 100;

export const createHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] });

/** A discrete edit: one undo step. Returning the same state is not an edit. */
export function commitHistory<T>(history: History<T>, next: T): History<T> {
  return next === history.present ? history : { past: [...history.past.slice(-(HISTORY_LIMIT - 1)), history.present], present: next, future: [] };
}
/** A live edit (a drag in progress, typing) with no undo step of its own; pair with pushHistory when it ends. */
export const replacePresent = <T>(history: History<T>, next: T): History<T> => (next === history.present ? history : { ...history, present: next });
/** Ends a live edit: `before` (the state when it began) becomes the undo step. Nothing changed, nothing recorded. */
export function pushHistory<T>(history: History<T>, before: T): History<T> {
  return before === history.present ? history : { past: [...history.past.slice(-(HISTORY_LIMIT - 1)), before], present: history.present, future: [] };
}
export function undoHistory<T>(history: History<T>): History<T> {
  if (!history.past.length) return history;
  return { past: history.past.slice(0, -1), present: history.past[history.past.length - 1], future: [history.present, ...history.future] };
}
export function redoHistory<T>(history: History<T>): History<T> {
  if (!history.future.length) return history;
  return { past: [...history.past, history.present], present: history.future[0], future: history.future.slice(1) };
}
