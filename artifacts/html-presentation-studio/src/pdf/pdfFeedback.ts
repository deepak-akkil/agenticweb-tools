/**
 * "Export comments for an agent": the PDF Tool's notes as the feedback bundle Feedback Markup produces, so an agent
 * gets the same feedback.json and feedback.md whichever tool the comments were made in.
 *
 * Pure: no React, no DOM. A text note becomes a `text` mark, a highlight a `rect` mark, and a changed word a `rect`
 * mark over the original word. Signatures and form values are not comments and are left out.
 */
import { TEXT_LINE_HEIGHT, type Note, type PageEntry, type Rotation, type TextEditNote } from './pdfExport';
import type { FeedbackInput, FeedbackMarkInput, MarkType } from '../feedback/feedbackExport';
import { TYPE_STYLES } from '../feedback/feedbackShapes';

/** What the mapping needs to know about each open file, by its doc id. `sizes` are its pages in points, each as
 *  displayed at the page’s own /Rotate. */
export type FeedbackDocs = Record<string, { name: string; sizes: { width: number; height: number }[] }>;
/** Width in points of one line of a text note. */
export type MeasureText = (text: string, size: number) => number;
/** `input.marks[i]` is the note `marks[i]`; its number is i + 1. */
export type PdfFeedback = { input: FeedbackInput; marks: { noteId: string; pageKey: string }[] };

/** Helvetica averages about half its size per character: close enough where no canvas is at hand. */
const estimateWidth: MeasureText = (text, size) => text.length * size * 0.5;

/** A point given as fractions of a page at its own /Rotate, as fractions of that page after the user’s turn
 *  (clockwise, as shown on screen). Both measure from the top-left corner, y downward. */
export function turnPoint(u: number, v: number, rotation: Rotation) {
  switch (rotation) {
    case 90: return { u: 1 - v, v: u };
    case 180: return { u: 1 - u, v: 1 - v };
    case 270: return { u: v, v: 1 - u };
    default: return { u, v };
  }
}

/** How a word edit reads as an instruction; null when the word was not actually changed. */
export function editInstruction(note: TextEditNote): { type: MarkType; comment: string } | null {
  const text = note.text.trim();
  if (text === note.original.trim()) return null;
  return text
    ? { type: 'fix', comment: `Replace “${note.original}” with “${text}”` }
    : { type: 'remove', comment: `Delete “${note.original}”` };
}

/** What a note asks for and the area it covers (fractions of the page at its own /Rotate); null if it is not a comment. */
function describe(note: Note, page: { width: number; height: number }, measure: MeasureText) {
  if (note.kind === 'highlight') {
    return { kind: 'rect' as const, type: note.markType ?? 'fix', comment: note.comment ?? '', x: note.x, y: note.y, w: note.w, h: note.h };
  }
  if (note.kind === 'edit') {
    const instruction = editInstruction(note);
    return instruction && { kind: 'rect' as const, ...instruction, x: note.x, y: note.y, w: note.w, h: note.h };
  }
  if (note.kind !== 'text' || !note.text.trim()) return null;
  const lines = note.text.split('\n');
  return {
    kind: 'text' as const, type: note.markType ?? 'fix', comment: note.text, x: note.x, y: note.y,
    w: Math.max(...lines.map(line => measure(line, note.size))) / page.width,
    h: (lines.length * note.size * TEXT_LINE_HEIGHT) / page.height,
  };
}

/**
 * The notes of the pages as arranged now (after reordering, deleting and merging), as builder input. Marks are
 * numbered page by page, then top to bottom, then left to right. Boxes are in points from the top-left corner of the
 * page as a person sees it: its own /Rotate and the user’s rotation both applied. Every page is listed, marked or not.
 */
export function pdfFeedbackInput(pages: PageEntry[], docs: FeedbackDocs, measure: MeasureText = estimateWidth): PdfFeedback {
  const names = [...new Set(pages.map(entry => docs[entry.docId]?.name ?? ''))];
  const input: FeedbackInput = {
    source: { name: names.length <= 1 ? names[0] ?? '' : `${names[0]} and ${names.length - 1} more file${names.length === 2 ? '' : 's'}`, kind: 'pdf' },
    pages: [],
    marks: [],
    generalComment: '',
  };
  const marks: PdfFeedback['marks'] = [];
  pages.forEach((entry, i) => {
    const own = docs[entry.docId]?.sizes[entry.index] ?? { width: 0, height: 0 };
    const turned = entry.rotation % 180 !== 0;
    const width = turned ? own.height : own.width, height = turned ? own.width : own.height;
    input.pages.push({ index: i + 1, width, height, unit: 'pt', ...(names.length > 1 ? { name: docs[entry.docId]?.name } : {}) });

    const onPage: { noteId: string; mark: FeedbackMarkInput }[] = [];
    for (const note of entry.notes) {
      const found = describe(note, own, measure);
      if (!found) continue;
      const a = turnPoint(found.x, found.y, entry.rotation), b = turnPoint(found.x + found.w, found.y + found.h, entry.rotation);
      const within = (value: number, size: number) => Math.min(size, Math.max(0, value * size));
      const left = within(Math.min(a.u, b.u), width), top = within(Math.min(a.v, b.v), height);
      onPage.push({ noteId: note.id, mark: {
        page: i + 1, kind: found.kind, type: found.type, comment: found.comment,
        box: { x: left, y: top, width: within(Math.max(a.u, b.u), width) - left, height: within(Math.max(a.v, b.v), height) - top },
      } });
    }
    // Whole points, so two highlights on one line of text read left to right even when one sits a hair lower.
    onPage.sort((p, q) => Math.round(p.mark.box!.y) - Math.round(q.mark.box!.y) || p.mark.box!.x - q.mark.box!.x);
    for (const { noteId, mark } of onPage) {
      input.marks.push(mark);
      marks.push({ noteId, pageKey: entry.key });
    }
  });
  return { input, marks };
}

const BADGE_SIZE = 8;
const BADGE_HEIGHT = 10;

/**
 * The pages with each mark’s number drawn beside it, for the annotated copy that goes into the bundle: feedback.md
 * tells the agent that every number matches a badge on that copy. A badge is a small box in the type’s colour, placed
 * above and to the left of its mark where there is room. The pages passed in are not changed.
 */
export function withNumberBadges(pages: PageEntry[], feedback: PdfFeedback, docs: FeedbackDocs): PageEntry[] {
  const numbered = new Map(feedback.marks.map((mark, i) => [mark.noteId, { n: i + 1, type: feedback.input.marks[i].type }]));
  return pages.map(entry => {
    const page = docs[entry.docId]?.sizes[entry.index];
    if (!page?.width || !page.height) return entry;
    const badges: Note[] = [];
    for (const note of entry.notes) {
      const mark = numbered.get(note.id);
      if (!mark) continue;
      // Helvetica digits are 0.556 of the font size wide; buildPdf pads the box by a point on every side.
      const w = (String(mark.n).length * BADGE_SIZE * 0.556) / page.width, h = BADGE_HEIGHT / page.height;
      badges.push({
        id: `badge-${note.id}`, kind: 'edit', original: '', text: String(mark.n), size: BADGE_SIZE, baseline: 0.8,
        x: Math.max(1 / page.width, note.x - w - 2 / page.width), y: Math.max(1 / page.height, note.y - h - 2 / page.height), w, h,
        color: '#ffffff', background: TYPE_STYLES[mark.type].color,
      });
    }
    return badges.length ? { ...entry, notes: [...entry.notes, ...badges] } : entry;
  });
}
