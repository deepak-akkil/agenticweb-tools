/**
 * How a mark looks, as a flat list of paths and text in page pixels. The on-screen SVG overlay and the exported PNG
 * both paint this same list, so what a person sees is exactly what the agent gets. Pure: no DOM.
 */
import {
  TYPE_MEANINGS, badgeCenter, badgeRadius, estimateWidth, markBox, textLines, textStyle, unitFor,
  type Mark, type MarkType, type Measure, type PageSize, type Point,
} from './feedbackModel';

export type Shape =
  | { kind: 'path'; d: string; fill?: string; stroke?: string; width?: number; dash?: number[] }
  | { kind: 'text'; x: number; y: number; text: string; size: number; fill: string; bold: boolean; align: 'start' | 'middle' };

/** One family for everything drawn on the image, so screen and export measure and render text the same way. */
export const MARK_FONT = 'Arial, Helvetica, sans-serif';

/**
 * A type is never told apart by colour alone: each has its own badge shape, its own line pattern and a written
 * label. `dash` is in mark units (see unitFor); an empty list is a solid line.
 */
export const TYPE_STYLES: Record<MarkType, { label: string; meaning: string; color: string; badge: 'circle' | 'diamond' | 'square' | 'hexagon'; dash: number[]; pattern: string }> = {
  fix: { label: 'Fix', meaning: TYPE_MEANINGS.fix, color: '#c8321c', badge: 'circle', dash: [], pattern: 'solid line, round badge' },
  question: { label: 'Question', meaning: TYPE_MEANINGS.question, color: '#1d4fd0', badge: 'diamond', dash: [9, 6], pattern: 'dashed line, diamond badge' },
  remove: { label: 'Remove', meaning: TYPE_MEANINGS.remove, color: '#6b21a8', badge: 'square', dash: [2, 6], pattern: 'dotted line, square badge' },
  keep: { label: 'Keep', meaning: TYPE_MEANINGS.keep, color: '#0f6b3c', badge: 'hexagon', dash: [16, 5, 3, 5], pattern: 'dash-dot line, hexagon badge' },
};

const n2 = (value: number) => String(Math.round(value * 100) / 100);
const polygon = (points: Point[]) => `M${points.map(point => `${n2(point.x)} ${n2(point.y)}`).join('L')}Z`;
const circle = (center: Point, r: number) =>
  `M${n2(center.x - r)} ${n2(center.y)}a${n2(r)} ${n2(r)} 0 1 0 ${n2(2 * r)} 0a${n2(r)} ${n2(r)} 0 1 0 ${n2(-2 * r)} 0Z`;

/** The outline of a type's badge around a centre. Each shape is sized to hold a two-digit number. */
export function badgePath(type: MarkType, center: Point, r: number): string {
  const { x, y } = center;
  switch (TYPE_STYLES[type].badge) {
    case 'circle': return circle(center, r);
    case 'diamond': { const d = r * 1.32; return polygon([{ x, y: y - d }, { x: x + d, y }, { x, y: y + d }, { x: x - d, y }]); }
    case 'square': { const h = r * 0.96; return polygon([{ x: x - h, y: y - h }, { x: x + h, y: y - h }, { x: x + h, y: y + h }, { x: x - h, y: y + h }]); }
    case 'hexagon': { const d = r * 1.2; return polygon([0, 1, 2, 3, 4, 5].map(i => ({ x: x + d * Math.cos((i * Math.PI) / 3), y: y + d * Math.sin((i * Math.PI) / 3) }))); }
  }
}

function roundedRect(x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  return `M${n2(x + r)} ${n2(y)}h${n2(width - 2 * r)}a${n2(r)} ${n2(r)} 0 0 1 ${n2(r)} ${n2(r)}v${n2(height - 2 * r)}a${n2(r)} ${n2(r)} 0 0 1 ${n2(-r)} ${n2(r)}h${n2(2 * r - width)}a${n2(r)} ${n2(r)} 0 0 1 ${n2(-r)} ${n2(-r)}v${n2(2 * r - height)}a${n2(r)} ${n2(r)} 0 0 1 ${n2(r)} ${n2(-r)}Z`;
}

export type ShapeOptions = {
  /** Write the type next to each badge ("FIX", "KEEP"…). */
  labels: boolean;
  /** Write the comment next to each badge on one line, shortened with "…" (a text note already shows its own). */
  comments?: boolean;
  measure?: Measure;
};

/** A caption never runs past this many characters, nor wider than CAPTION_MAX_WIDTH, whatever the room. */
export const CAPTION_MAX_CHARS = 80;
const CAPTION_MAX_WIDTH = 0.5; // of the page width

/** `text` on one line, cut with "…" so it fits `maxWidth`; empty when not even "…" plus one character fits. */
export function fitLine(text: string, maxWidth: number, size: number, measure: Measure): string {
  let line = text.replace(/\s+/g, ' ').trim();
  if (line.length > CAPTION_MAX_CHARS) line = `${line.slice(0, CAPTION_MAX_CHARS - 1).trimEnd()}…`;
  if (measure(line, size, false) <= maxWidth) return line;
  // Longest prefix that fits with the ellipsis, by halving.
  let low = 0, high = line.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(`${line.slice(0, mid).trimEnd()}…`, size, false) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low ? `${line.slice(0, low).trimEnd()}…` : '';
}

/** Everything to paint for one mark, back to front. `n` is the mark's number. */
export function markShapes(mark: Mark, n: number, page: PageSize, options: ShapeOptions): Shape[] {
  const measure = options.measure ?? estimateWidth;
  const unit = unitFor(page), r = badgeRadius(page);
  const style = TYPE_STYLES[mark.type];
  const line = 3 * unit, halo = line + 3.5 * unit;
  const dash = style.dash.length ? style.dash.map(value => value * unit) : undefined;
  const shapes: Shape[] = [];
  // Every line sits on a wider white one, so it shows on dark and light images alike and its dashes stay readable.
  const stroke = (d: string, dashed = true) => {
    shapes.push({ kind: 'path', d, stroke: '#ffffff', width: halo });
    shapes.push({ kind: 'path', d, stroke: style.color, width: line, dash: dashed ? dash : undefined });
  };
  const center = badgeCenter(mark, page);
  const [a, b] = mark.points;
  const box = markBox(mark);

  if (mark.kind === 'pin') {
    stroke(`M${n2(a.x)} ${n2(a.y)}L${n2(center.x)} ${n2(center.y)}`, false);
    shapes.push({ kind: 'path', d: circle(a, 4.5 * unit), fill: style.color, stroke: '#ffffff', width: 2 * unit });
  } else if (mark.kind === 'rect') {
    stroke(`M${n2(box.x)} ${n2(box.y)}h${n2(box.width)}v${n2(box.height)}h${n2(-box.width)}Z`);
  } else if (mark.kind === 'ellipse') {
    const rx = box.width / 2, ry = box.height / 2;
    stroke(`M${n2(box.x)} ${n2(box.y + ry)}a${n2(rx)} ${n2(ry)} 0 1 0 ${n2(2 * rx)} 0a${n2(rx)} ${n2(ry)} 0 1 0 ${n2(-2 * rx)} 0Z`);
  } else if (mark.kind === 'arrow') {
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const dir = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    const head = Math.min(15 * unit, length);
    const base = { x: b.x - dir.x * head, y: b.y - dir.y * head };
    const side = { x: -dir.y * head * 0.55, y: dir.x * head * 0.55 };
    stroke(`M${n2(a.x)} ${n2(a.y)}L${n2(base.x)} ${n2(base.y)}`);
    shapes.push({ kind: 'path', d: polygon([b, { x: base.x + side.x, y: base.y + side.y }, { x: base.x - side.x, y: base.y - side.y }]), fill: style.color, stroke: '#ffffff', width: 1.5 * unit });
  } else if (mark.kind === 'stroke') {
    if (mark.points.length === 1) shapes.push({ kind: 'path', d: circle(a, line), fill: style.color, stroke: '#ffffff', width: 1.5 * unit });
    else stroke(`M${mark.points.map(point => `${n2(point.x)} ${n2(point.y)}`).join('L')}`);
  } else {
    const text = textStyle(page);
    const d = roundedRect(box.x, box.y, box.width, box.height, 4 * unit);
    shapes.push({ kind: 'path', d, fill: '#fffdf6', stroke: '#ffffff', width: halo });
    shapes.push({ kind: 'path', d, stroke: style.color, width: line * 0.75, dash });
    const empty = !mark.comment.trim();
    textLines(mark, page, measure).forEach((content, i) => shapes.push({
      kind: 'text', text: content, x: box.x + text.padLeft, y: box.y + text.padTop + i * text.lineHeight + text.size,
      size: text.size, fill: empty ? '#8a7f86' : '#1f1a24', bold: false, align: 'start',
    }));
  }

  // Beside the badge, outwards: the written type on a tab that tucks under it, then the comment. Both go to the right,
  // or to the left when only that side has room for them.
  const tagSize = r * 0.8, tagHeight = r * 1.4;
  const label = style.label.toUpperCase();
  const tagWidth = options.labels ? measure(label, tagSize, true) + r * 2 : 0;
  const comment = options.comments && mark.kind !== 'text' ? mark.comment.replace(/\s+/g, ' ').trim() : '';
  const capSize = r * 0.82, capPad = r * 0.5, capGap = r * 0.25;
  const capStart = options.labels ? r * 0.4 + tagWidth + capGap : r * 1.25;
  const wanted = comment ? Math.min(measure(fitLine(comment, Infinity, capSize, measure), capSize, false) + 2 * capPad, page.width * CAPTION_MAX_WIDTH) : 0;
  const reach = comment ? capStart + wanted : r * 0.4 + tagWidth;
  const roomRight = page.width - center.x, roomLeft = center.x;
  const flip = roomRight < reach && (roomLeft >= reach || roomLeft > roomRight);
  const out = (offset: number, width: number) => (flip ? center.x - offset - width : center.x + offset);

  if (options.labels) {
    const x = out(r * 0.4, tagWidth);
    shapes.push({ kind: 'path', d: roundedRect(x, center.y - tagHeight / 2, tagWidth, tagHeight, tagHeight / 2), fill: style.color, stroke: '#ffffff', width: 1.5 * unit });
    shapes.push({ kind: 'text', text: label, x: flip ? x + (tagWidth - r * 1.1) / 2 : x + r * 1.1 + (tagWidth - r * 1.1) / 2, y: center.y + tagSize * 0.36, size: tagSize, fill: '#ffffff', bold: true, align: 'middle' });
  }
  if (comment) {
    // Shortened to the room on its side: a white chip with a thin border in the type's colour, readable on any image.
    const room = Math.min(wanted, (flip ? roomLeft : roomRight) - capStart) - 2 * capPad;
    const text = room > 0 ? fitLine(comment, room, capSize, measure) : '';
    if (text) {
      const width = measure(text, capSize, false) + 2 * capPad;
      const x = out(capStart, width);
      shapes.push({ kind: 'path', d: roundedRect(x, center.y - tagHeight / 2, width, tagHeight, r * 0.35), fill: '#ffffff', stroke: style.color, width: 1.25 * unit });
      shapes.push({ kind: 'text', text, x: x + capPad, y: center.y + capSize * 0.36, size: capSize, fill: '#1f1a24', bold: false, align: 'start' });
    }
  }

  const digits = String(n);
  const size = r * (digits.length === 1 ? 1.2 : digits.length === 2 ? 1.02 : 0.8);
  shapes.push({ kind: 'path', d: badgePath(mark.type, center, r), fill: style.color, stroke: '#ffffff', width: 2 * unit });
  shapes.push({ kind: 'text', text: digits, x: center.x, y: center.y + size * 0.36, size, fill: '#ffffff', bold: true, align: 'middle' });
  return shapes;
}
