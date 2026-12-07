import {
  BlendMode,
  PDFArray,
  PDFBool,
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFStream,
  PDFString,
  PDFTextField,
  StandardFonts,
  degrees,
  rgb,
  type PDFField,
  type PDFFont,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib';
import type { MarkType } from '../feedback/feedbackModel';

export type Rotation = 0 | 90 | 180 | 270;

// Note geometry is stored as fractions (0..1) of the page as it is displayed at its own /Rotate, y downward.
// User rotation is applied on top, so notes turn with their page like any other page content.
// `markType` is for "Export comments for an agent" only (pdfFeedback.ts) and is never written into the saved PDF. A
// highlight's `comment` goes to the agent export too, and the saved PDF carries it as a real comment (see
// highlightComment below).
export type HighlightNote = { id: string; kind: 'highlight'; x: number; y: number; w: number; h: number; color: string; markType?: MarkType; comment?: string };
export type TextNote = { id: string; kind: 'text'; x: number; y: number; text: string; size: number; color: string; markType?: MarkType };
/** A placed image such as a signature: `src` is a PNG data URL, `aspect` its height / width in pixels. */
export type ImageNote = { id: string; kind: 'image'; x: number; y: number; w: number; h: number; src: string; aspect: number };
/** A word replaced in place: the original area (x, y, w, h) is covered with `background` and `text` is written over it
 *  at the original baseline (`baseline`, a fraction of h from the top). The cover widens if the new text is longer. */
export type TextEditNote = {
  id: string; kind: 'edit'; x: number; y: number; w: number; h: number; baseline: number;
  original: string; text: string; size: number; color: string; background: string;
};
export type Note = HighlightNote | TextNote | ImageNote | TextEditNote;

export type PageEntry = { key: string; docId: string; index: number; rotation: Rotation; notes: Note[] };

export type FieldValue = string | boolean | string[];
export type FormFieldKind = 'text' | 'checkbox' | 'dropdown' | 'radio' | 'optionList';
export type FormField = {
  docId: string;
  name: string;
  kind: FormFieldKind;
  value: FieldValue;
  options: string[];
  multiline: boolean;
  readOnly: boolean;
  maxLength?: number;
};
export type FieldValues = Record<string, FieldValue>;
export type SourceBytes = { id: string; bytes: Uint8Array };
export type Box = { x: number; y: number; width: number; height: number };

/** Distance from the top of a text note's box to its first baseline, as a multiple of the font size. */
export const TEXT_BASELINE = 0.97;
export const TEXT_LINE_HEIGHT = 1.25;

export class PdfToolError extends Error {}

export const fieldKey = (docId: string, name: string) => `${docId}\u0000${name}`;
export const normalizeRotation = (angle: number) => ((((Math.round(angle / 90) * 90) % 360) + 360) % 360) as Rotation;

/** Maps a point given as fractions of the displayed page (at rotation `rotation`) to PDF user space. */
export function toPdfPoint(u: number, v: number, box: Box, rotation: number) {
  const { x, y, width: w, height: h } = box;
  switch (normalizeRotation(rotation)) {
    case 90: return { x: x + v * w, y: y + u * h };
    case 180: return { x: x + (1 - u) * w, y: y + v * h };
    case 270: return { x: x + (1 - v) * w, y: y + h - u * h };
    default: return { x: x + u * w, y: y + h - v * h };
  }
}

const normalizeBox = (box: Box): Box => ({
  x: Math.min(box.x, box.x + box.width), y: Math.min(box.y, box.y + box.height), width: Math.abs(box.width), height: Math.abs(box.height),
});

/** The page area the preview shows: like pdf.js, the CropBox clipped to the MediaBox, with corners given in any order. */
export function visibleBox(mediaBox: Box, cropBox: Box): Box {
  const media = normalizeBox(mediaBox), crop = normalizeBox(cropBox);
  const x = Math.max(media.x, crop.x), y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : media;
}

/** Size of the page as displayed at `rotation`, in points. */
export function displaySize(box: Box, rotation: number) {
  const turned = normalizeRotation(rotation) % 180 !== 0;
  return turned ? { width: box.height, height: box.width } : { width: box.width, height: box.height };
}

export function hexToRgb(hex: string) {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const value = match ? parseInt(match[1], 16) : 0;
  return rgb(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}

// ---- Highlight comments ----------------------------------------------------------------------------------------

const COMMENT_SIZE = 8;
const COMMENT_LINE = COMMENT_SIZE * 1.25;
const COMMENT_PAD = 4;
const COMMENT_MAX_WIDTH = 170;
const COMMENT_MAX_LINES = 14;
const COMMENT_FILL = '1 0.976 0.84';
const COMMENT_FILL_OPACITY = 0.75;
const HIGHLIGHT_OPACITY = 0.38;
const fmt = (value: number) => String(Math.round(value * 1000) / 1000);

/** Greedy wrap by the font's real widths. A word wider than the line is split, so nothing runs out of the box. */
export function wrapToWidth(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/ +/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= width) { line = candidate; continue; }
      if (line) lines.push(line);
      line = '';
      let rest = word;
      while (measure(rest) > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && measure(rest.slice(0, cut)) > width) cut--;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

/**
 * A highlight with a comment, written as real PDF comments instead of a painted rectangle:
 * - a Highlight annotation whose /Contents is the comment, which Acrobat, Edge, Firefox and Preview list as a comment;
 * - a FreeText box beside it showing the comment, because Chrome's viewer draws annotations but opens no pop-ups.
 * Both carry their own appearance, so every viewer draws them the same way, and both can still be moved or deleted
 * in a PDF editor. The box sits right of the highlight, else left, else below (or above), always on the page.
 */
function highlightComment(doc: PDFDocument, page: PDFPage, font: PDFFont, note: HighlightNote, box: Box, rotation: Rotation, writable: (text: string) => string) {
  const context = doc.context;
  const comment = (note.comment ?? '').trim();
  const { red, green, blue } = hexToRgb(note.color);
  const color = `${fmt(red)} ${fmt(green)} ${fmt(blue)}`;
  const shown = displaySize(box, rotation);
  const at = (x: number, y: number) => toPdfPoint(x / shown.width, y / shown.height, box, rotation);
  const bounds = (points: { x: number; y: number }[]) => {
    const xs = points.map(point => point.x), ys = points.map(point => point.y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const stamp = { T: PDFHexString.fromText('Comment'), M: PDFString.fromDate(new Date()), F: 4, Contents: PDFHexString.fromText(comment) };

  // The highlight: QuadPoints run top-left, top-right, bottom-left, bottom-right of the area as displayed.
  const hx = note.x * shown.width, hy = note.y * shown.height, hw = note.w * shown.width, hh = note.h * shown.height;
  const quad = [at(hx, hy), at(hx + hw, hy), at(hx, hy + hh), at(hx + hw, hy + hh)];
  const rect = bounds(quad);
  const highlightLook = context.register(context.stream(
    `/GS gs ${color} rg ${fmt(rect[0])} ${fmt(rect[1])} ${fmt(rect[2] - rect[0])} ${fmt(rect[3] - rect[1])} re f`,
    { Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: { ExtGState: { GS: { Type: 'ExtGState', BM: 'Multiply', ca: HIGHLIGHT_OPACITY } } } },
  ));
  page.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'Highlight', Rect: rect, QuadPoints: quad.flatMap(point => [point.x, point.y]), C: [red, green, blue], ...stamp,
    AP: { N: highlightLook },
  })));

  // The visible comment box, laid out in display space and turned with the page's own /Rotate by its /Matrix.
  const width = Math.min(COMMENT_MAX_WIDTH, shown.width * 0.4);
  const measure = (text: string) => font.widthOfTextAtSize(text, COMMENT_SIZE);
  let lines = wrapToWidth(writable(comment), width - 2 * COMMENT_PAD, measure);
  if (lines.length > COMMENT_MAX_LINES) {
    let last = lines[COMMENT_MAX_LINES - 1];
    while (last && measure(`${last}…`) > width - 2 * COMMENT_PAD) last = last.slice(0, -1);
    lines = [...lines.slice(0, COMMENT_MAX_LINES - 1), `${last}…`];
  }
  const height = 2 * COMMENT_PAD + lines.length * COMMENT_LINE;
  const gap = 4, margin = 4;
  let x: number, y = hy;
  if (hx + hw + gap + width <= shown.width - margin) x = hx + hw + gap;
  else if (hx - gap - width >= margin) x = hx - gap - width;
  else {
    x = Math.min(Math.max(hx, margin), shown.width - margin - width);
    y = hy + hh + gap + height <= shown.height - margin ? hy + hh + gap : hy - gap - height;
  }
  y = Math.min(Math.max(y, margin), Math.max(margin, shown.height - margin - height));
  const text = lines.map((line, i) => `${i ? `0 ${fmt(-COMMENT_LINE)} Td ` : ''}${font.encodeText(line).toString()} Tj`).join(' ');
  const angle = (rotation * Math.PI) / 180, cos = Math.round(Math.cos(angle)), sin = Math.round(Math.sin(angle));
  const boxLook = context.register(context.stream(
    // A see-through fill, so the page stays readable under the box; the border and text stay solid.
    `q /Fill gs ${COMMENT_FILL} rg 0 0 ${fmt(width)} ${fmt(height)} re f Q `
    + `q ${color} RG 0.75 w 0.375 0.375 ${fmt(width - 0.75)} ${fmt(height - 0.75)} re S Q `
    + `BT /Helv ${COMMENT_SIZE} Tf 0.12 0.1 0.14 rg ${COMMENT_PAD} ${fmt(height - COMMENT_PAD - COMMENT_SIZE * 0.8)} Td ${text} ET`,
    {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height], Matrix: [cos, sin, -sin, cos, 0, 0],
      Resources: { Font: { Helv: font.ref }, ExtGState: { Fill: { Type: 'ExtGState', ca: COMMENT_FILL_OPACITY } } },
    },
  ));
  page.node.addAnnot(context.register(context.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: bounds([at(x, y), at(x + width, y), at(x, y + height), at(x + width, y + height)]), ...stamp,
    DA: PDFString.of(`/Helv ${COMMENT_SIZE} Tf 0 g`), C: [1, 0.976, 0.84], AP: { N: boxLook },
  })));
}

async function loadPdf(bytes: Uint8Array) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    if (/encrypt/i.test(String((error as Error)?.message))) {
      throw new PdfToolError('This PDF is password-protected or encrypted, so it can’t be edited here.');
    }
    throw new PdfToolError('This file couldn’t be read as a PDF.');
  }
}

/** Reads the fillable fields of a PDF. Also rejects files pdf-lib can’t edit (encrypted or broken). */
export async function readFormFields(docId: string, bytes: Uint8Array): Promise<FormField[]> {
  const doc = await loadPdf(bytes);
  const fields: FormField[] = [];
  if (!doc.catalog.getAcroForm()) return fields;
  for (const field of doc.getForm().getFields()) {
    // A field pdf-lib can’t read (rich text, a broken entry) is left out and stays in the file untouched.
    try {
      const base = { docId, name: field.getName(), readOnly: field.isReadOnly(), multiline: false, options: [] as string[] };
      if (field instanceof PDFTextField) {
        fields.push({ ...base, kind: 'text', value: field.getText() ?? '', multiline: field.isMultiline(), maxLength: field.getMaxLength() });
      } else if (field instanceof PDFCheckBox) {
        fields.push({ ...base, kind: 'checkbox', value: field.isChecked() });
      } else if (field instanceof PDFDropdown) {
        fields.push({ ...base, kind: 'dropdown', value: field.getSelected()[0] ?? '', options: field.getOptions() });
      } else if (field instanceof PDFRadioGroup) {
        fields.push({ ...base, kind: 'radio', value: field.getSelected() ?? '', options: field.getOptions() });
      } else if (field instanceof PDFOptionList) {
        fields.push({ ...base, kind: 'optionList', value: field.getSelected(), options: field.getOptions() });
      }
    } catch { /* skip this field */ }
  }
  return fields;
}

function applyFieldValue(field: PDFField, value: FieldValue) {
  if (field instanceof PDFTextField) {
    field.setText(String(value ?? ''));
  } else if (field instanceof PDFCheckBox) {
    if (value === true) field.check(); else field.uncheck();
  } else if (field instanceof PDFDropdown || field instanceof PDFRadioGroup) {
    const selected = String(value ?? '');
    if (selected) field.select(selected); else field.clear();
  } else if (field instanceof PDFOptionList) {
    const selected = (Array.isArray(value) ? value : [String(value)]).filter(Boolean);
    if (selected.length) field.select(selected); else field.clear();
  }
}

export type FormReport = {
  /** Fields left out of a flattened form because there was nothing to draw for them (an empty signature box, say). */
  skippedFields: string[];
  /** Fields whose value was saved but can’t be drawn with the built-in font; viewers draw them with their own. */
  unrenderedFields: string[];
};

const isEncodingError = (error: unknown) => /WinAnsi|cannot encode/i.test(String((error as Error)?.message));

/** Removes a field and its widgets without drawing anything. `form.removeField` needs each widget’s appearance, so it
 *  throws on exactly the fields this is for. */
function dropField(doc: PDFDocument, field: PDFField) {
  const refs = [field.ref, ...field.acroField.getWidgets().map(widget => doc.context.getObjectRef(widget.dict))];
  for (const page of doc.getPages()) {
    for (const ref of refs) if (ref && page.node.Annots()?.indexOf(ref) !== undefined) page.node.removeAnnot(ref);
  }
  try { doc.getForm().acroForm.removeField(field.acroField); } catch { /* already detached */ }
}

/**
 * Writes the entered values into a file’s form. With `flatten` the fields are then drawn into their pages and removed;
 * otherwise the form stays fillable. Returns the number of fields the file still has.
 */
async function writeForm(id: string, doc: PDFDocument, values: FieldValues, flatten: 'no' | 'chosen' | 'merged', report: FormReport) {
  if (!doc.catalog.getAcroForm()) return 0;
  const form = doc.getForm();
  const fields = form.getFields();
  if (!fields.length) return 0;

  const entered = new Set<PDFField>();
  for (const field of fields) {
    const key = fieldKey(id, field.getName());
    if (!(key in values)) continue;
    try {
      applyFieldValue(field, values[key]);
    } catch {
      throw new PdfToolError(`The value entered for the form field “${field.getName()}” isn’t one that field accepts.`);
    }
    entered.add(field);
  }

  // Appearances are updated here, field by field, rather than inside save() or flatten(): one value the built-in
  // font can’t write, or one field with nothing to draw, would otherwise fail the whole save with no way to tell which.
  let font: PDFFont | undefined;
  for (const field of fields) {
    try {
      if (!field.needsAppearancesUpdate()) continue;
      font ??= await doc.embedFont(StandardFonts.Helvetica);
      field.defaultUpdateAppearances(font);
    } catch (error) {
      const name = field.getName();
      if (flatten === 'no') {
        // Keep the value and let the viewer draw it: no stale appearance, and NeedAppearances asks for a fresh one.
        for (const widget of field.acroField.getWidgets()) widget.dict.delete(PDFName.of('AP'));
        form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
        if (entered.has(field)) report.unrenderedFields.push(name);
      } else if (!entered.has(field)) {
        dropField(doc, field);
        report.skippedFields.push(name);
      } else if (isEncodingError(error)) {
        throw new PdfToolError(flatten === 'chosen'
          ? `The form field “${name}” has characters the PDF’s built-in font can’t write, so it can’t be flattened. Change the value, or turn off “Flatten fields when saving”.`
          : `The form field “${name}” has characters the PDF’s built-in font can’t write, and fields from added files are always flattened. Change the value, or move a page of that file to the top so its form stays fillable.`);
      } else {
        throw new PdfToolError(`The form field “${name}” couldn’t be flattened into its page.`);
      }
    }
  }
  if (flatten === 'no') return form.getFields().length;

  const internals = form as unknown as { findWidgetPage(widget: unknown): PDFPage; findWidgetAppearanceRef(field: PDFField, widget: unknown): PDFRef };
  for (const field of form.getFields()) {
    try {
      for (const widget of field.acroField.getWidgets()) {
        internals.findWidgetPage(widget);
        internals.findWidgetAppearanceRef(field, widget);
      }
    } catch {
      dropField(doc, field);
      report.skippedFields.push(field.getName());
    }
  }
  try {
    form.flatten({ updateFieldAppearances: false });
  } catch {
    throw new PdfToolError(flatten === 'chosen'
      ? 'The form fields couldn’t be flattened into their pages. Turn off “Flatten fields when saving” and try again.'
      : 'The form fields of an added file couldn’t be flattened into its pages, so that file can’t be merged in.');
  }
  return 0;
}

const INHERITABLE = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map(name => PDFName.of(name));
const BLANK_PAGE_KEEPS = new Set(['Type', 'Parent', 'MediaBox'].map(name => PDFName.of(name)));

/** Empties a page that is being left out, so nothing that still points at it (a link, a bookmark) carries its content along. */
function blankPage(page: PDFPage) {
  for (const [key] of page.node.entries()) if (!BLANK_PAGE_KEEPS.has(key)) page.node.delete(key);
}

/** Deletes every object nothing refers to any more. pdf-lib writes all objects it holds, reachable or not. */
function removeUnreferencedObjects(doc: PDFDocument) {
  const { context } = doc;
  const live = new Set<PDFRef>();
  const queue: (PDFObject | undefined)[] = Object.values(context.trailerInfo);
  while (queue.length) {
    const object = queue.pop();
    if (object instanceof PDFRef) {
      if (live.has(object)) continue;
      live.add(object);
      queue.push(context.lookup(object));
    } else if (object instanceof PDFDict) {
      for (const [, value] of object.entries()) queue.push(value);
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) queue.push(object.get(i));
    } else if (object instanceof PDFStream) {
      queue.push(object.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!live.has(ref)) context.delete(ref);
}

/**
 * Builds the edited PDF. The document that owns the first page is the base, so its form stays fillable unless
 * `flattenForms` is set; pages from other files are copied in with their fields flattened, because pdf-lib can’t
 * merge two AcroForms.
 *
 * Deleted pages must not survive in the saved file. Removing a page only unlinks it, so when pages of the base file
 * are left out the result is either assembled in a new document (nothing but the kept pages is copied) or, when the
 * base form has to stay fillable, the left-out pages are emptied and everything unreferenced is deleted.
 */
export async function buildPdf(
  sources: SourceBytes[],
  pages: PageEntry[],
  values: FieldValues,
  { flattenForms = false }: { flattenForms?: boolean } = {},
): Promise<{ bytes: Uint8Array; replacedCharacters: number } & FormReport> {
  if (!pages.length) throw new PdfToolError('Keep at least one page to save a PDF.');
  const baseId = pages[0].docId;
  const kept = new Map<string, number[]>();
  for (const page of pages) kept.set(page.docId, [...new Set([...(kept.get(page.docId) ?? []), page.index])]);
  const docs = new Map<string, PDFDocument>();
  for (const source of sources) if (kept.has(source.id)) docs.set(source.id, await loadPdf(source.bytes));
  const base = docs.get(baseId);
  if (!base) throw new PdfToolError('The first page’s file is missing.');

  const report: FormReport = { skippedFields: [], unrenderedFields: [] };
  let liveFields = 0;
  for (const [id, doc] of docs) {
    const remaining = await writeForm(id, doc, values, id !== baseId ? 'merged' : flattenForms ? 'chosen' : 'no', report);
    if (id === baseId) liveFields = remaining;
  }

  const dropsBasePages = kept.get(baseId)!.length < base.getPageCount();
  const rebuild = dropsBasePages && !liveFields;
  const target = rebuild ? await PDFDocument.create() : base;
  if (rebuild) {
    for (const [get, set] of [
      [() => base.getTitle(), (value: string) => target.setTitle(value)],
      [() => base.getAuthor(), (value: string) => target.setAuthor(value)],
      [() => base.getSubject(), (value: string) => target.setSubject(value)],
    ] as const) {
      try { const value = get(); if (value) set(value); } catch { /* unreadable metadata is left behind */ }
    }
  }

  const found = new Map<string, PDFPage>();
  for (const [id, doc] of docs) {
    const indexes = kept.get(id)!;
    const all = doc.getPages();
    if (indexes.some(index => !all[index])) throw new PdfToolError('A page could not be found in its source file.');
    if (doc === target) {
      // Re-adding a page below hangs it directly under the root, so what it inherited from its old parents goes with it.
      for (const index of indexes) {
        const leaf = all[index].node;
        for (const key of INHERITABLE) {
          const value = leaf.getInheritableAttribute(key);
          if (value && !leaf.get(key)) leaf.set(key, value);
        }
      }
      if (dropsBasePages) {
        // The form stays fillable here, so fields that only lived on left-out pages go with them, values included.
        const keptRefs = new Set(indexes.map(index => all[index].ref));
        const pageOf = (ref: PDFRef | undefined) => (ref ? all.find(page => page.node.Annots()?.indexOf(ref) !== undefined)?.ref : undefined);
        for (const field of doc.getForm().getFields()) {
          const widgets = field.acroField.getWidgets();
          const onKeptPage = widgets.some(widget => {
            const own = widget.P();
            return keptRefs.has((own && all.some(page => page.ref === own) ? own : pageOf(doc.context.getObjectRef(widget.dict))) as PDFRef);
          });
          if (widgets.length && !onKeptPage) dropField(doc, field);
        }
        // Bookmarks and the tag tree describe the left-out pages too (titles, alternative text).
        for (const name of ['Outlines', 'StructTreeRoot', 'MarkInfo']) doc.catalog.delete(PDFName.of(name));
      }
      all.forEach((page, index) => { if (!indexes.includes(index)) blankPage(page); });
      for (let i = doc.getPageCount() - 1; i >= 0; i--) doc.removePage(i);
      indexes.forEach(index => found.set(`${id}:${index}`, all[index]));
    } else {
      all.forEach((page, index) => { if (!indexes.includes(index)) blankPage(page); });
      const copies = await target.copyPages(doc, indexes);
      indexes.forEach((index, i) => found.set(`${id}:${index}`, copies[i]));
    }
  }
  const placed = pages.map(entry => {
    const page = found.get(`${entry.docId}:${entry.index}`);
    if (!page) throw new PdfToolError('A page could not be found in its source file.');
    return target.addPage(page);
  });
  if (dropsBasePages && !rebuild) removeUnreferencedObjects(target);

  const font = await target.embedFont(StandardFonts.Helvetica);
  // The same signature placed on many pages is embedded once.
  const images = new Map<string, Awaited<ReturnType<typeof target.embedPng>>>();
  const embedImage = async (src: string) => {
    let image = images.get(src);
    if (!image) {
      const base64 = src.slice(src.indexOf(',') + 1);
      image = await target.embedPng(Uint8Array.from(atob(base64), char => char.charCodeAt(0)));
      images.set(src, image);
    }
    return image;
  };
  const supported = new Set(font.getCharacterSet());
  let replacedCharacters = 0;
  const writable = (text: string) => Array.from(text.replace(/\t/g, ' ').replace(/\r\n?/g, '\n'), char => {
    if (char === '\n' || supported.has(char.codePointAt(0)!)) return char;
    replacedCharacters++;
    return '?';
  }).join('');

  for (const [i, entry] of pages.entries()) {
    const page = placed[i];
    const ownRotation = normalizeRotation(page.getRotation().angle);
    const box = visibleBox(page.getMediaBox(), page.getCropBox());
    const shown = displaySize(box, ownRotation);
    for (const note of entry.notes) {
      if (note.kind === 'highlight' && note.comment?.trim()) {
        highlightComment(target, page, font, note, box, ownRotation, writable);
      } else if (note.kind === 'highlight') {
        const a = toPdfPoint(note.x, note.y, box, ownRotation);
        const b = toPdfPoint(note.x + note.w, note.y + note.h, box, ownRotation);
        page.drawRectangle({
          x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y),
          color: hexToRgb(note.color), opacity: 0.38, blendMode: BlendMode.Multiply,
        });
      } else if (note.kind === 'edit') {
        const text = writable(note.text);
        const textWidth = font.widthOfTextAtSize(text, note.size) / shown.width;
        const padU = 1 / shown.width, padV = 1 / shown.height;
        const a = toPdfPoint(note.x - padU, note.y - padV, box, ownRotation);
        const b = toPdfPoint(note.x + Math.max(note.w, textWidth) + padU, note.y + note.h + padV, box, ownRotation);
        page.drawRectangle({
          x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y),
          color: hexToRgb(note.background),
        });
        const origin = toPdfPoint(note.x, note.y + note.h * note.baseline, box, ownRotation);
        if (text.trim()) page.drawText(text, { x: origin.x, y: origin.y, size: note.size, font, color: hexToRgb(note.color), rotate: degrees(ownRotation) });
      } else if (note.kind === 'image') {
        // Anchored at its displayed bottom-left corner and turned with the page's own /Rotate, so it reads upright.
        const origin = toPdfPoint(note.x, note.y + note.h, box, ownRotation);
        page.drawImage(await embedImage(note.src), {
          x: origin.x, y: origin.y, width: note.w * shown.width, height: note.h * shown.height, rotate: degrees(ownRotation),
        });
      } else {
        const text = writable(note.text);
        if (!text.trim()) continue;
        const origin = toPdfPoint(note.x, note.y + (note.size * TEXT_BASELINE) / shown.height, box, ownRotation);
        page.drawText(text, {
          x: origin.x, y: origin.y, size: note.size, font, color: hexToRgb(note.color),
          lineHeight: note.size * TEXT_LINE_HEIGHT, rotate: degrees(ownRotation),
        });
      }
    }
    if (entry.rotation) page.setRotation(degrees(normalizeRotation(ownRotation + entry.rotation)));
  }

  // Field appearances were already updated in writeForm.
  return { bytes: await target.save({ updateFieldAppearances: false }), replacedCharacters, ...report };
}
