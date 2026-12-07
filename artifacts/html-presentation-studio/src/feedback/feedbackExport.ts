/**
 * The feedback bundle's two text files: feedback.json (structured) and feedback.md (ready to paste into a prompt).
 *
 * Pure functions over plain data: no React, no DOM, no canvas. Feedback Markup calls them for images, and the PDF
 * Tool can call the same functions for its notes and highlights, so both tools hand an agent the same bundle.
 * The Markdown is built from the JSON object, so the two can never disagree.
 *
 * The JSON shape is a public contract (documented on the /feedback page and in seo/feedback.html). Fields may be
 * added; never rename or remove one without raising FEEDBACK_VERSION.
 */
import {
  MARK_TYPES, TYPE_MEANINGS, anchorDescription, markBox, normalizeBox, normalizePoint, simplifyTo, unitFor,
  type Box, type FeedbackDoc, type MarkKind, type MarkType, type PageSize, type Point,
} from './feedbackModel';

export const FEEDBACK_VERSION = 1;
/** A freehand stroke is exported with at most this many points. */
export const MAX_EXPORT_POINTS = 48;

export type { Box, MarkKind, MarkType, Point };
export type FeedbackSourceKind = 'image' | 'pdf';

/** One page of the thing being commented on. Boxes and points of its marks use the same units as width and height. */
export type FeedbackPage = {
  /** Page number, from 1. Marks refer to it. */
  index: number;
  width: number;
  height: number;
  /** The file the page came from, when pages come from different files. */
  name?: string;
  /** File name of the page's annotated picture in the bundle, if there is one. */
  annotated?: string;
  /** The unit of width, height and every box on the page. Pixels unless stated (a PDF may use points). */
  unit?: 'px' | 'pt';
};

/** A mark to export. Give `points`, or just a `box` for anything that is only a rectangle. */
export type FeedbackMarkInput = {
  /** `index` of the page the mark is on. */
  page: number;
  kind: MarkKind;
  type: MarkType;
  /** The instruction to the agent. For a `text` mark this is also what is written on the page. */
  comment: string;
  /** pin: [point]. rect and text: [top-left, bottom-right]. arrow: [tail, head]. stroke: the line, in order. */
  points?: Point[];
  /** Alternative to `points` for pin (zero size), rect and text: x, y of the top-left corner, width, height. */
  box?: Box;
};

/** Everything the builders need. A mark's number is its position in `marks`, from 1. */
export type FeedbackInput = {
  source: { name: string; kind: FeedbackSourceKind };
  pages: FeedbackPage[];
  marks: FeedbackMarkInput[];
  generalComment: string;
};

export type FeedbackJsonMark = {
  n: number; page: number; kind: MarkKind; type: MarkType; comment: string; anchor: string;
  box: Box; boxNormalized: Box; points?: Point[]; pointsNormalized?: Point[];
};
export type FeedbackJson = {
  version: number;
  source: { name: string; kind: FeedbackSourceKind; pages: FeedbackPage[] };
  generalComment: string;
  marks: FeedbackJsonMark[];
};

/** File name of a page's annotated PNG; `pageNumber` counts from 1. */
export const annotatedFileName = (pageNumber: number) => `page-${pageNumber}-annotated.png`;

const roundPoint = (point: Point): Point => ({ x: Math.round(point.x), y: Math.round(point.y) });

function pointsOf(mark: FeedbackMarkInput): Point[] {
  if (mark.points?.length) return mark.points;
  const box = mark.box ?? { x: 0, y: 0, width: 0, height: 0 };
  return mark.kind === 'pin' ? [{ x: box.x, y: box.y }] : [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }];
}

/**
 * Builds feedback.json. `n` is the mark's position in `input.marks` (from 1), which is the number on its badge.
 * `box` is rounded to whole units of the page; `boxNormalized` is the same box as 0–1 fractions of the page's width
 * and height, measured from the top-left corner. A mark on a page that isn't listed is left out.
 */
export function buildFeedbackJson(input: FeedbackInput): FeedbackJson {
  const pageByIndex = new Map(input.pages.map(page => [page.index, page]));
  const marks: FeedbackJsonMark[] = [];
  input.marks.forEach((mark, i) => {
    const page: PageSize | undefined = pageByIndex.get(mark.page);
    if (!page) return;
    const shape = { kind: mark.kind, points: pointsOf(mark) };
    const box = markBox(shape);
    const left = Math.round(box.x), top = Math.round(box.y);
    const entry: FeedbackJsonMark = {
      n: i + 1, page: mark.page, kind: mark.kind, type: mark.type, comment: mark.comment.trim(),
      anchor: anchorDescription(shape, page),
      box: { x: left, y: top, width: Math.round(box.x + box.width) - left, height: Math.round(box.y + box.height) - top },
      boxNormalized: normalizeBox(box, page),
    };
    if (mark.kind === 'arrow' || mark.kind === 'stroke') {
      const points = mark.kind === 'stroke' ? simplifyTo(shape.points, 1.5 * unitFor(page), MAX_EXPORT_POINTS) : shape.points;
      entry.points = points.map(roundPoint);
      entry.pointsNormalized = points.map(point => normalizePoint(point, page));
    }
    marks.push(entry);
  });
  return {
    version: FEEDBACK_VERSION,
    source: {
      name: input.source.name,
      kind: input.source.kind,
      pages: input.pages.map(page => ({
        index: page.index, width: Math.round(page.width), height: Math.round(page.height),
        ...(page.name ? { name: page.name } : {}),
        ...(page.annotated ? { annotated: page.annotated } : {}),
        ...(page.unit && page.unit !== 'px' ? { unit: page.unit } : {}),
      })),
    },
    generalComment: input.generalComment.trim(),
    marks,
  };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A mark's position as text: percentages across (x) and down (y) the page. */
export function markLocation(mark: FeedbackJsonMark): string {
  const box = mark.boxNormalized;
  if (mark.kind === 'pin') return `point at ${percent(box.x)} across, ${percent(box.y)} down`;
  if (mark.kind === 'arrow' && mark.pointsNormalized?.length === 2) {
    const [tail, head] = mark.pointsNormalized;
    return `arrow pointing at ${percent(head.x)} across, ${percent(head.y)} down (drawn from ${percent(tail.x)} across, ${percent(tail.y)} down)`;
  }
  const what = mark.kind === 'stroke' ? 'freehand line within' : mark.kind === 'text' ? 'note at' : mark.kind === 'ellipse' ? 'circle around' : 'box at';
  return `${what} ${percent(box.x)}-${percent(box.x + box.width)} across, ${percent(box.y)}-${percent(box.y + box.height)} down`;
}

/** One instruction line, e.g. "1. [fix] Upper left, box at 12%-34% across, 8%-15% down (page 1): The title is misspelled." */
export function markLine(mark: FeedbackJsonMark): string {
  // A comment with several lines stays inside its list item: continuation lines are indented under the number.
  const comment = (mark.comment || '(no comment)').split('\n').map(line => line.trimEnd()).join('\n   ');
  return `${mark.n}. [${mark.type}] ${capitalize(mark.anchor)}, ${markLocation(mark)} (page ${mark.page}): ${comment}`;
}

/** Builds feedback.md: a short header that explains the conventions, then one line per mark in number order. */
export function buildFeedbackMarkdown(json: FeedbackJson): string {
  const { pages } = json.source;
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const annotated = pages.map(page => page.annotated).filter((name): name is string => !!name);
  const where = annotated.length !== pages.length || !pages.length ? 'the annotated copy'
    : annotated.length === 1 ? `the annotated image (${annotated[0]})`
      : `the annotated images (${annotated[0]} to ${annotated[annotated.length - 1]})`;
  const lines = [
    `# Feedback on ${json.source.name || (json.source.kind === 'pdf' ? 'the attached PDF' : 'the attached image')}`,
    '',
    `${count(json.marks.length, 'numbered mark')} on ${count(pages.length, 'page')}. Each number matches the badge with the same number drawn on ${where}.`,
    '',
    'How to read each line: `number. [type] where (page): what to do`.',
    '- Coordinates are percentages of the page, measured from its top-left corner: "across" runs left to right, "down" runs top to bottom. Exact boxes are in feedback.json.',
    `- Types: ${MARK_TYPES.map(type => `[${type}] ${TYPE_MEANINGS[type].replace(/\.$/, '').toLowerCase()}`).join('; ')}.`,
    '',
    '## Pages',
    ...pages.map(page => `- Page ${page.index}: ${page.name ? `${page.name}, ` : ''}${page.width} x ${page.height} ${page.unit ?? 'px'}`),
  ];
  if (json.generalComment) lines.push('', '## General comment', json.generalComment);
  lines.push('', '## Marks', ...(json.marks.length ? json.marks.map(markLine) : ['(none)']));
  return `${lines.join('\n')}\n`;
}

/** Feedback Markup's own document as builder input: pages and marks numbered in the order shown in the tool. */
export function docToFeedbackInput(doc: FeedbackDoc, pageInfo: Record<string, PageSize & { name: string }>): FeedbackInput {
  const ids = doc.pages.filter(id => pageInfo[id]);
  const pageNumber = new Map(ids.map((id, i) => [id, i + 1]));
  const names = [...new Set(ids.map(id => pageInfo[id].name))];
  return {
    source: { name: names.length <= 1 ? names[0] ?? '' : `${names[0]} and ${names.length - 1} more file${names.length === 2 ? '' : 's'}`, kind: 'image' },
    pages: ids.map((id, i) => ({ index: i + 1, width: pageInfo[id].width, height: pageInfo[id].height, name: pageInfo[id].name, annotated: annotatedFileName(i + 1) })),
    // A mark whose page is gone keeps its place (page 0 is never listed, so the builder leaves it out) and the
    // numbers of the others still match their badges.
    marks: doc.marks.map(mark => ({ page: pageNumber.get(mark.pageId) ?? 0, kind: mark.kind, type: mark.type, comment: mark.comment, points: mark.points })),
    generalComment: doc.generalComment,
  };
}

/** Names for the original files inside the ZIP: path separators removed, duplicates numbered. */
export function uniqueFileNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map(raw => {
    const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '').trim() || 'file';
    const dot = clean.lastIndexOf('.');
    const stem = dot > 0 ? clean.slice(0, dot) : clean, extension = dot > 0 ? clean.slice(dot) : '';
    let name = clean;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${stem}-${i}${extension}`;
    used.add(name.toLowerCase());
    return name;
  });
}
