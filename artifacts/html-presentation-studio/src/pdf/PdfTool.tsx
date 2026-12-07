import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import {
  ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, FilePlus2, FileText, GripVertical, Highlighter,
  Copy, LockKeyhole, MessageSquareText, Minus, MousePointer2, PenLine, Plus, TextCursorInput, Redo2, RotateCcw, RotateCw, Trash2, Type, Undo2, Upload, X,
} from 'lucide-react';
import {
  buildPdf, fieldKey, normalizeRotation, readFormFields, PdfToolError, TEXT_LINE_HEIGHT,
  type FieldValue, type FieldValues, type FormField, type Note, type PageEntry,
} from './pdfExport';
import { inkColors, openPdf, PdfCanvas, PdfTextLayer, sampleAreaColors, useNearViewport, type PageSize, type PDFDocumentProxy } from './pdfRender';
import { editInstruction, pdfFeedbackInput, withNumberBadges, type FeedbackDocs } from './pdfFeedback';
import { carriesFiles } from '@/studio/fileDrag';
import { buildFeedbackJson, buildFeedbackMarkdown } from '@/feedback/feedbackExport';
import { MAX_COMMENT } from '@/feedback/feedbackModel';
import { buildZip, downloadBlob } from '@/feedback/feedbackRender';
import { copyText } from '@/site/created';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { SupportLink } from '@/site/SupportLink';
import { LogoMark } from '@/site/LogoMark';
import { SignaturePad, type Signature } from './SignaturePad';
import './pdfTool.css';

type SourceDoc = { id: string; name: string; bytes: Uint8Array; proxy: PDFDocumentProxy; sizes: PageSize[]; fields: FormField[] };
type EditorState = { pages: PageEntry[]; values: FieldValues };
type Tool = 'select' | 'edit' | 'text' | 'highlight' | 'sign';
type Notice = { kind: 'info' | 'error'; text: string } | null;
type Confirm = { title: string; body: string; action: string; run: () => void } | null;
type Drag =
  | { kind: 'move'; noteId: string; start: { u: number; v: number }; origin: { x: number; y: number }; before: EditorState }
  | { kind: 'resize'; noteId: string; start: { u: number; v: number }; origin: { w: number; h: number }; before: EditorState }
  | { kind: 'draw'; noteId: string; start: { u: number; v: number }; before: EditorState };

const EMPTY: EditorState = { pages: [], values: {} };
const HIGHLIGHTS = ['#ffd84d', '#9be38b', '#ff9ec7', '#8fd3ff'];
const INKS = ['#1f2533', '#c0392b', '#2453c9', '#1e7d4f'];
const ZOOMS = [50, 67, 80, 100, 125, 150, 200, 300];
/** Zoom is relative to fitting the whole page; documents open a little larger so body text is comfortable to edit,
 *  except on narrow screens, where a page wider than the screen is the first thing in the way. */
const DEFAULT_ZOOM = 150;
const defaultZoom = () => (window.matchMedia('(max-width:900px)').matches ? 100 : DEFAULT_ZOOM);
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const uid = () => Math.random().toString(36).slice(2, 10);
const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
/** A field with its own text undo, as opposed to a checkbox or a select. */
const isTextEntry = (target: EventTarget | null) => target instanceof HTMLElement
  && (target.isContentEditable || target.tagName === 'TEXTAREA' || (target instanceof HTMLInputElement && !/^(checkbox|radio|range|button|file|color)$/.test(target.type)));

function useHistory() {
  const [history, setHistory] = useState({ past: [] as EditorState[], present: EMPTY, future: [] as EditorState[] });
  const editStart = useRef<EditorState | null>(null);
  const push = useCallback((before: EditorState) => setHistory(h => (h.present === before ? h : { past: [...h.past.slice(-99), before], present: h.present, future: [] })), []);
  return {
    state: history.present,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    /** A discrete edit: one undo step. */
    commit: useCallback((update: (state: EditorState) => EditorState) => setHistory(h => {
      const next = update(h.present);
      return next === h.present ? h : { past: [...h.past.slice(-99), h.present], present: next, future: [] };
    }), []),
    /** A live edit (drag, typing) with no undo step of its own; pair with `push(before)` when it ends. */
    replace: useCallback((update: (state: EditorState) => EditorState) => setHistory(h => ({ ...h, present: update(h.present) })), []),
    push,
    beginEdit: useCallback(() => setHistory(h => { editStart.current = h.present; return h; }), []),
    endEdit: useCallback(() => { if (editStart.current) push(editStart.current); editStart.current = null; }, [push]),
    undo: useCallback(() => setHistory(h => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h)), []),
    redo: useCallback(() => setHistory(h => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h)), []),
    reset: useCallback((state: EditorState) => setHistory({ past: [], present: state, future: [] }), []),
  };
}

type Area = { x: number; y: number; w: number; h: number };

/** Word edits are saved in Helvetica; Arial is its on-screen stand-in with near-identical widths. */
const EDIT_FONT = 'Helvetica, Arial, sans-serif';
let measureContext: CanvasRenderingContext2D | null = null;
const textWidth = (text: string, fontPx: number) => {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return text.length * fontPx * 0.55;
  measureContext.font = `${fontPx}px ${EDIT_FONT}`;
  return measureContext.measureText(text).width;
};

/** Joins the per-span rectangles of a text selection into one highlight per line (all values are page fractions). */
function mergeLineRects(rects: Area[]): Area[] {
  const lines: Area[] = [];
  for (const rect of rects.filter(r => r.w > 0.002 && r.h > 0.002).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const line = lines[lines.length - 1];
    const sameLine = line && Math.abs(line.y + line.h / 2 - (rect.y + rect.h / 2)) < Math.min(line.h, rect.h) / 2;
    if (sameLine && rect.x <= line.x + line.w + Math.max(line.h, rect.h)) {
      const x = Math.min(line.x, rect.x), y = Math.min(line.y, rect.y);
      line.w = Math.max(line.x + line.w, rect.x + rect.w) - x;
      line.h = Math.max(line.y + line.h, rect.y + rect.h) - y;
      line.x = x;
      line.y = y;
    } else {
      lines.push({ ...rect });
    }
  }
  return lines;
}

const updatePage = (state: EditorState, key: string, update: (page: PageEntry) => PageEntry): EditorState =>
  ({ ...state, pages: state.pages.map(page => (page.key === key ? update(page) : page)) });
const updateNote = (state: EditorState, key: string, noteId: string, update: (note: Note) => Note): EditorState =>
  updatePage(state, key, page => ({ ...page, notes: page.notes.map(note => (note.id === noteId ? update(note) : note)) }));

function IconButton({ title, onClick, disabled, children, active, testId }: { title: string; onClick: () => void; disabled?: boolean; children: ReactNode; active?: boolean; testId?: string }) {
  return <button type="button" className={`tool-button icon-only ${active ? 'is-active' : ''}`} title={title} aria-label={title} onClick={onClick} disabled={disabled} data-testid={testId}>{children}</button>;
}

/** A number field that can be cleared and retyped: only values in range are applied, and leaving it shows the applied one. */
function SizeField({ value, min, max, step, onBegin, onEnd, onChange }: { value: number; min: number; max: number; step?: number; onBegin: () => void; onEnd: () => void; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="number" className="field-input" min={min} max={max} step={step} value={draft ?? value}
    onFocus={onBegin} onBlur={() => { setDraft(null); onEnd(); }}
    onChange={event => {
      setDraft(event.target.value);
      const next = Number(event.target.value);
      if (event.target.value.trim() && next >= min && next <= max) onChange(next);
    }} />;
}

function PageThumb({ doc, index, rotation }: { doc: SourceDoc; index: number; rotation: number }) {
  const [ref, near] = useNearViewport<HTMLSpanElement>('.side-scroll');
  const size = doc.sizes[index];
  const scale = 76 / Math.max(size.width, size.height);
  const turned = rotation % 180 !== 0;
  const w = size.width * scale, h = size.height * scale;
  return <span ref={ref} className="pdf-thumb" style={{ width: turned ? h : w, height: turned ? w : h }}>
    <span className="pdf-thumb-page" style={{ width: w, height: h, transform: `translate(-50%,-50%) rotate(${rotation}deg)` }}>
      {near && <PdfCanvas proxy={doc.proxy} index={index} scale={scale} release />}
    </span>
  </span>;
}

export default function PdfTool() {
  const [, navigate] = useLocation();
  const [docs, setDocs] = useState<SourceDoc[]>([]);
  const history = useHistory();
  const { state, commit, replace, push } = history;
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [selectedNote, setSelectedNote] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [zoom, setZoom] = useState(defaultZoom);
  const [flatten, setFlatten] = useState(false);
  const [busy, setBusyText] = useState<string | null>(null);
  // Also in a ref: a second Ctrl+S or a second file pick can arrive before the busy state has re-rendered.
  const busyRef = useRef(false);
  const setBusy = (text: string | null) => { busyRef.current = text !== null; setBusyText(text); };
  const [notice, setNotice] = useState<Notice>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [dropping, setDropping] = useState(false);
  const [savedState, setSavedState] = useState<EditorState>(EMPTY);
  const [stageBox, setStageBox] = useState({ width: 800, height: 600 });
  const [draggedPage, setDraggedPage] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ key: string; place: 'before' | 'after' } | null>(null);
  const openInput = useRef<HTMLInputElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const noteText = useRef<HTMLTextAreaElement>(null);
  const editText = useRef<HTMLInputElement>(null);
  // Kept for the session only; never stored or sent anywhere.
  const [signature, setSignature] = useState<Signature | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  // Actions shown above a text selection in Select mode (viewport coordinates of the selection's top centre).
  const [selectionBar, setSelectionBar] = useState<{ x: number; y: number; canEdit: boolean } | null>(null);
  // Comments for an agent: whether the marks' numbers are drawn on the page, and the instructions to copy by hand
  // when the clipboard refuses.
  const [showNumbers, setShowNumbers] = useState(false);
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const pendingNote = useRef<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const dragPointer = useRef<number | null>(null);
  const docsRef = useRef(docs);
  docsRef.current = docs;

  const docById = useMemo(() => new Map(docs.map(doc => [doc.id, doc])), [docs]);
  const pages = state.pages;
  const activeIndex = pages.findIndex(page => page.key === activeKey);
  // Where the active page was, for choosing its neighbour once it is deleted (or undone away).
  const lastActiveIndex = useRef(0);
  if (activeIndex >= 0) lastActiveIndex.current = activeIndex;
  const active = activeIndex >= 0 ? pages[activeIndex] : undefined;
  const activeDoc = active ? docById.get(active.docId) : undefined;
  const note = active?.notes.find(item => item.id === selectedNote);
  const dirty = docs.length > 0 && state !== savedState;
  const usedDocIds = new Set(pages.map(page => page.docId));
  const formDocs = docs.filter(doc => usedDocIds.has(doc.id) && doc.fields.length);
  const multipleFiles = usedDocIds.size > 1;

  useEffect(() => () => { for (const doc of docsRef.current) void doc.proxy.destroy(); }, []);
  useDocumentMeta({
    // Keep in step with the static head in seo/pdf.html (tests/landing-seo.test.cjs compares them).
    title: 'Free PDF Editor: Sign, Fill & Merge Online · AgenticWeb.Tools',
    description: 'Free online PDF editor with no upload: fix text, sign, fill forms, merge, reorder and rotate pages in your browser. Your file never leaves your device.',
    canonicalPath: '/pdf',
    image: '/og-pdf.png',
    imageAlt: 'AgenticWeb.Tools PDF Tool: make final edits to your PDF. Reorder, merge, annotate, sign, fill forms. No upload — your document stays in your browser.',
    shareTitle: 'Edit, sign and fill a PDF free in your browser. Nothing is uploaded',
    shareDescription: 'A free PDF editor that runs on your device: fix a word, sign, fill forms, merge and reorder pages, then save a copy. No account, no upload.',
  });
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (!notice) return;
    // Long enough to read: some notices name form fields or explain what was changed on save.
    const timer = setTimeout(() => setNotice(null), Math.max(notice.kind === 'error' ? 7000 : 4500, notice.text.length * 70));
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (activeKey && !pages.some(page => page.key === activeKey)) setActiveKey(pages[Math.min(lastActiveIndex.current, pages.length - 1)]?.key ?? null);
    else if (!activeKey && pages.length) setActiveKey(pages[0].key);
  }, [pages, activeKey]);
  // Changing page deselects, unless the page was opened to show one of its notes (from the comments list).
  useEffect(() => { setSelectedNote(pendingNote.current); pendingNote.current = null; }, [activeKey]);
  // A field that goes away while focused (its note is deselected or deleted) never fires blur, so close its edit here.
  useEffect(() => {
    history.endEdit();
    // Clicking the page doesn't take focus, so the same field may now be editing the newly selected note.
    if (isTextEntry(document.activeElement)) history.beginEdit();
  }, [selectedNote, activeKey]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    // The stage's outer size less its padding, not its content box: that one shrinks when scrollbars appear, which
    // changes the fit, which can remove the scrollbars again, and so on.
    const measure = () => {
      const style = getComputedStyle(element);
      const width = element.offsetWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = element.offsetHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      setStageBox(box => (box.width === width && box.height === height ? box : { width, height }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [docs.length > 0]);

  const loadFiles = async (files: File[], mode: 'replace' | 'append') => {
    const pdfs = files.filter(isPdf);
    if (!pdfs.length) { setNotice({ kind: 'error', text: 'Choose a PDF file.' }); return; }
    if (busyRef.current) { setNotice({ kind: 'error', text: 'Still working on the last step. Try again in a moment.' }); return; }
    setBusy(pdfs.length > 1 ? `Opening ${pdfs.length} files…` : `Opening ${pdfs[0].name}…`);
    const loaded: SourceDoc[] = [];
    const failures: string[] = [];
    for (const file of pdfs) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const id = uid();
        const fields = await readFormFields(id, bytes);
        const { proxy, sizes } = await openPdf(bytes);
        loaded.push({ id, name: file.name, bytes, proxy, sizes, fields });
      } catch (error) {
        failures.push(`${file.name}: ${error instanceof PdfToolError ? error.message : 'couldn’t be opened.'}`);
      }
    }
    setBusy(null);
    if (failures.length) setNotice({ kind: 'error', text: failures.join(' ') });
    if (!loaded.length) return;
    const newPages = loaded.flatMap(doc => doc.sizes.map((_, index) => ({ key: `${doc.id}:${index}`, docId: doc.id, index, rotation: 0 as const, notes: [] })));
    if (mode === 'replace') {
      for (const doc of docsRef.current) void doc.proxy.destroy();
      const fresh = { pages: newPages, values: {} };
      setDocs(loaded);
      history.reset(fresh);
      setSavedState(fresh);
      setActiveKey(newPages[0]?.key ?? null);
      setZoom(defaultZoom());
      setFlatten(false);
    } else {
      setDocs(current => [...current, ...loaded]);
      commit(current => ({ ...current, pages: [...current.pages, ...newPages] }));
      setActiveKey(newPages[0]?.key ?? null);
      if (!failures.length) setNotice({ kind: 'info', text: `Added ${newPages.length} page${newPages.length === 1 ? '' : 's'} from ${loaded.map(doc => doc.name).join(', ')}.` });
    }
  };

  const askToOpen = () => {
    if (!dirty) { openInput.current?.click(); return; }
    setConfirm({ title: 'Open another PDF?', body: 'Your unsaved changes to the current PDF will be lost. Save it first to keep them.', action: 'Discard and open', run: () => openInput.current?.click() });
  };
  const onFileInput = (event: ChangeEvent<HTMLInputElement>, mode: 'replace' | 'append') => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length) void loadFiles(files, mode);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDropping(false);
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length) void loadFiles(files, docs.length ? 'append' : 'replace');
  };

  const save = async () => {
    if (!pages.length || busyRef.current) return;
    setBusy('Building your PDF…');
    try {
      const { bytes, replacedCharacters, skippedFields, unrenderedFields } = await buildPdf(docs.map(doc => ({ id: doc.id, bytes: doc.bytes })), pages, state.values, { flattenForms: flatten });
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${(docById.get(pages[0].docId)?.name ?? 'document').replace(/\.pdf$/i, '').replace(/-edited$/i, '')}-edited.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSavedState(state);
      const list = (names: string[]) => names.slice(0, 3).map(name => `“${name}”`).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
      const caveats = [
        replacedCharacters && `${replacedCharacters} character${replacedCharacters === 1 ? '' : 's'} in your notes couldn’t be written with the built-in font and became “?”.`,
        unrenderedFields.length && `${list(unrenderedFields)} ${unrenderedFields.length === 1 ? 'has' : 'have'} characters the built-in font can’t draw: the value is saved, but some PDF viewers may show the field empty.`,
        skippedFields.length && `${list(skippedFields)} couldn’t be flattened (for example an empty signature box) and ${skippedFields.length === 1 ? 'was' : 'were'} left out.`,
      ].filter(Boolean);
      setNotice({ kind: 'info', text: caveats.length ? `Saved. ${caveats.join(' ')}` : `Saved ${pages.length} page${pages.length === 1 ? '' : 's'}.` });
    } catch (error) {
      console.error(error);
      setNotice({ kind: 'error', text: error instanceof PdfToolError ? error.message : 'The PDF couldn’t be saved. Try again, or remove the last change.' });
    } finally {
      setBusy(null);
    }
  };

  // Comments for an agent: text notes, highlights and changed words as the bundle Feedback Markup produces.
  const feedbackDocs = useMemo<FeedbackDocs>(() => Object.fromEntries(docs.map(doc => [doc.id, { name: doc.name, sizes: doc.sizes }])), [docs]);
  const feedback = useMemo(() => pdfFeedbackInput(pages, feedbackDocs, textWidth), [pages, feedbackDocs]);
  const markNumbers = useMemo(() => new Map(feedback.marks.map((mark, i) => [mark.noteId, i + 1])), [feedback]);
  const exportComments = async () => {
    if (!feedback.marks.length || busyRef.current) return;
    setBusy('Building the comments bundle…');
    try {
      const json = buildFeedbackJson(feedback.input);
      // The same save path as "Save PDF", plus each mark's number: feedback.md refers to marks by those numbers.
      const { bytes } = await buildPdf(docs.map(doc => ({ id: doc.id, bytes: doc.bytes })), withNumberBadges(pages, feedback, feedbackDocs), state.values, { flattenForms: flatten });
      const stem = (docById.get(pages[0].docId)?.name ?? 'document').replace(/\.pdf$/i, '');
      downloadBlob(await buildZip([
        { name: 'feedback.md', data: buildFeedbackMarkdown(json) },
        { name: 'feedback.json', data: `${JSON.stringify(json, null, 2)}\n` },
        { name: `${stem}-annotated.pdf`, data: new Blob([bytes as BlobPart], { type: 'application/pdf' }) },
      ]), `feedback-${stem}.zip`);
      setNotice({ kind: 'info', text: `Saved the comments as a ZIP: instructions, JSON and the PDF with ${json.marks.length} numbered mark${json.marks.length === 1 ? '' : 's'}. Your PDF itself is not saved by this.` });
    } catch (error) {
      console.error(error);
      setNotice({ kind: 'error', text: error instanceof PdfToolError ? error.message : 'The comments couldn’t be exported. Try again, or copy the instructions instead.' });
    } finally {
      setBusy(null);
    }
  };
  const copyInstructions = async () => {
    if (!feedback.marks.length) return;
    const markdown = buildFeedbackMarkdown(buildFeedbackJson(feedback.input));
    if (await copyText(markdown)) setNotice({ kind: 'info', text: 'Copied the instructions. Paste them into your agent’s chat, with the PDF from the comments ZIP.' });
    else setCopyFallback(markdown);
  };
  const selectAll = useCallback((element: HTMLTextAreaElement | null) => { element?.focus(); element?.select(); }, []);
  const showMark = (noteId: string, pageKey: string) => {
    if (pageKey === activeKey) { setSelectedNote(noteId); return; }
    pendingNote.current = noteId;
    setActiveKey(pageKey);
  };

  const goToPage = (offset: number) => { const next = pages[activeIndex + offset]; if (next) setActiveKey(next.key); };
  const rotatePage = (delta: number) => { if (active) commit(s => updatePage(s, active.key, page => ({ ...page, rotation: normalizeRotation(page.rotation + delta) }))); };
  const movePage = (offset: number) => {
    if (!active) return;
    commit(s => {
      const from = s.pages.findIndex(page => page.key === active.key);
      const to = from + offset;
      if (from < 0 || to < 0 || to >= s.pages.length) return s;
      const next = [...s.pages];
      next.splice(to, 0, next.splice(from, 1)[0]);
      return { ...s, pages: next };
    });
  };
  const deletePage = () => {
    if (!active) return;
    if (pages.length === 1) { setNotice({ kind: 'error', text: 'A PDF needs at least one page. Open another file instead.' }); return; }
    commit(s => ({ ...s, pages: s.pages.filter(page => page.key !== active.key) }));
  };
  const reorderPage = (source: string, target: string, place: 'before' | 'after') => {
    if (source === target) return;
    commit(s => {
      const moving = s.pages.find(page => page.key === source);
      if (!moving) return s;
      const rest = s.pages.filter(page => page.key !== source);
      const at = rest.findIndex(page => page.key === target) + (place === 'after' ? 1 : 0);
      rest.splice(at, 0, moving);
      return { ...s, pages: rest };
    });
  };
  const deleteNote = () => {
    if (!active || !note) return;
    commit(s => updatePage(s, active.key, page => ({ ...page, notes: page.notes.filter(item => item.id !== note.id) })));
    setSelectedNote(null);
  };
  const setFieldValue = (field: FormField, value: FieldValue) => replace(s => ({ ...s, values: { ...s.values, [fieldKey(field.docId, field.name)]: value } }));
  const commitFieldValue = (field: FormField, value: FieldValue) => commit(s => ({ ...s, values: { ...s.values, [fieldKey(field.docId, field.name)]: value } }));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A dialog owns the keyboard while it is open (the signature pad handles its own Escape).
      if (confirm) { if (event.key === 'Escape') setConfirm(null); return; }
      if (copyFallback !== null) { if (event.key === 'Escape') setCopyFallback(null); return; }
      if (signOpen) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 's') { event.preventDefault(); void save(); return; }
      if (mod && (key === 'z' || key === 'y')) {
        // In a text field these undo the typing, as everywhere else; the document's history is for everything outside.
        if (isTextEntry(event.target)) return;
        event.preventDefault();
        if (key === 'y' || event.shiftKey) history.redo(); else history.undo();
        return;
      }
      if (isTyping(event.target)) return;
      if ((event.key === 'Delete' || event.key === 'Backspace') && note) { event.preventDefault(); deleteNote(); }
      else if (event.key === 'Escape') { setSelectedNote(null); setTool('select'); }
      else if (event.key === 'PageDown' || (event.key === 'ArrowRight' && !note)) goToPage(1);
      else if (event.key === 'PageUp' || (event.key === 'ArrowLeft' && !note)) goToPage(-1);
      else if (!mod && event.key === 'v') setTool('select');
      else if (!mod && event.key === 't') setTool('text');
      else if (!mod && event.key === 'h') setTool('highlight');
      else if (!mod && event.key === 'e') setTool('edit');
      else if (!mod && event.key === 's') startSign();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Page geometry: the page box keeps its own orientation; user rotation is a CSS turn of the whole page.
  const size = active && activeDoc ? activeDoc.sizes[active.index] : undefined;
  const turned = !!active && active.rotation % 180 !== 0;
  const fit = size ? Math.max(0.05, Math.min((stageBox.width - 72) / (turned ? size.height : size.width), (stageBox.height - 72) / (turned ? size.width : size.height))) : 1;
  const scale = fit * (zoom / 100);
  const pageW = size ? size.width * scale : 0;
  const pageH = size ? size.height * scale : 0;

  const pointOnPage = (event: { clientX: number; clientY: number }) => {
    const rect = pageRef.current!.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const t = (-(active?.rotation ?? 0) * Math.PI) / 180;
    return { u: (dx * Math.cos(t) - dy * Math.sin(t) + pageW / 2) / pageW, v: (dx * Math.sin(t) + dy * Math.cos(t) + pageH / 2) / pageH };
  };

  function startSign() {
    setTool('sign');
    if (!signature) setSignOpen(true);
  }

  /** Quick colours for a word edit from the on-screen canvas; refined from a high-resolution render right after. */
  const sampleScreenColors = (area: Area) => {
    const canvas = pageRef.current?.querySelector<HTMLCanvasElement>('canvas.pdf-page-canvas');
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (!canvas || !ctx) return inkColors(new Uint8ClampedArray());
    const sx = Math.max(0, Math.floor(area.x * canvas.width)), sy = Math.max(0, Math.floor(area.y * canvas.height));
    const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil(area.w * canvas.width)));
    const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil(area.h * canvas.height)));
    return inkColors(ctx.getImageData(sx, sy, sw, sh).data);
  };
  /** Edit text tool: selects the word under a click (as a double-click would), then edits it. */
  const editWordAt = (clientX: number, clientY: number) => {
    const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
    const caret = doc.caretPositionFromPoint?.(clientX, clientY);
    const legacy = caret ? null : document.caretRangeFromPoint?.(clientX, clientY);
    const node = caret?.offsetNode ?? legacy?.startContainer;
    const offset = caret?.offset ?? legacy?.startOffset ?? 0;
    if (!node || node.nodeType !== Node.TEXT_NODE || !pageRef.current?.querySelector('.textLayer')?.contains(node)) return;
    const text = node.textContent ?? '';
    let start = offset, end = offset;
    while (start > 0 && /\S/.test(text[start - 1])) start--;
    while (end < text.length && /\S/.test(text[end])) end++;
    if (start === end) return;
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    editSelectedWord();
  };

  /** Turns the word the browser selected on double-click into an editable cover-and-replace note. */
  const editSelectedWord = () => {
    const selection = window.getSelection();
    const layer = pageRef.current?.querySelector('.textLayer');
    if (!active || !size || !selection || selection.isCollapsed || !selection.rangeCount || !layer) return;
    const range = selection.getRangeAt(0);
    const original = selection.toString().trim();
    if (!layer.contains(range.commonAncestorContainer) || !original || original.length > 80) return;
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
    if (!rects.length) return;
    const a = pointOnPage({ clientX: Math.min(...rects.map(r => r.left)), clientY: Math.min(...rects.map(r => r.top)) });
    const b = pointOnPage({ clientX: Math.max(...rects.map(r => r.right)), clientY: Math.max(...rects.map(r => r.bottom)) });
    const x = clamp(Math.min(a.u, b.u)), y = clamp(Math.min(a.v, b.v));
    const area = { x, y, w: clamp(Math.max(a.u, b.u)) - x, h: clamp(Math.max(a.v, b.v)) - y };
    // pdf.js stores each span's real font size (PDF points) in --font-height, and lines the span's baseline up with
    // the canvas glyphs. A zero-size inline-block dropped at the word's start sits exactly on that baseline.
    const startNode = range.startContainer;
    const span = (startNode.nodeType === Node.TEXT_NODE ? startNode.parentElement : startNode as Element)?.closest<HTMLElement>('.textLayer span');
    const fontHeight = parseFloat(span?.style.getPropertyValue('--font-height') ?? '');
    // Not a <span>: pdf.js's text-layer CSS positions every span absolutely, which would lift it off the baseline.
    const marker = document.createElement('b');
    marker.style.cssText = 'display:inline-block;width:0;height:0;position:static;transform:none;';
    const at = range.cloneRange();
    at.collapse(true);
    at.insertNode(marker);
    const markerBox = marker.getBoundingClientRect();
    const markerParent = marker.parentNode;
    marker.remove();
    markerParent?.normalize();
    const baselineV = pointOnPage({ clientX: markerBox.left, clientY: markerBox.top }).v;
    const id = uid();
    const note: Note = {
      id, kind: 'edit', ...area, original, text: original,
      baseline: area.h > 0 ? clamp((baselineV - area.y) / area.h, 0.3, 1.2) : 0.8,
      size: Math.max(4, Math.round((Number.isFinite(fontHeight) && fontHeight > 0 ? fontHeight : area.h * size.height) * 4) / 4),
      ...sampleScreenColors(area),
    };
    window.getSelection()?.removeAllRanges();
    commit(s => updatePage(s, active.key, page => ({ ...page, notes: [...page.notes, note] })));
    setSelectedNote(id);
    setTimeout(() => { editText.current?.focus(); editText.current?.select(); }, 0);
    const key = active.key;
    if (activeDoc) void sampleAreaColors(activeDoc.proxy, active.index, area)
      .then(colors => replace(s => updateNote(s, key, id, item => ({ ...item, ...colors }))))
      .catch(() => undefined);
  };

  /** A note's size as fractions of the page, so a move can keep all of it on the page. */
  const noteExtent = (item: Note) => {
    if (item.kind === 'highlight' || item.kind === 'image') return { w: item.w, h: item.h };
    if (!size) return { w: 0, h: 0 };
    if (item.kind === 'edit') return { w: Math.max(item.w, textWidth(item.text, item.size) / size.width), h: item.h };
    const lines = item.text.split('\n');
    return { w: Math.max(...lines.map(line => textWidth(line, item.size))) / size.width, h: (lines.length * item.size * TEXT_LINE_HEIGHT) / size.height };
  };

  const onPagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // One pointer at a time: a second finger or a resting palm must not take over a drag in progress.
    if (!active || event.button !== 0 || !event.isPrimary) return;
    const target = event.target as HTMLElement;
    const noteElement = target.closest<HTMLElement>('[data-note-id]');
    const point = pointOnPage(event);
    if (tool === 'select') {
      if (!noteElement) { setSelectedNote(null); return; }
      const hit = active.notes.find(item => item.id === noteElement.dataset.noteId);
      if (!hit) return;
      setSelectedNote(hit.id);
      drag.current = target.dataset.handle === 'resize' && (hit.kind === 'highlight' || hit.kind === 'image')
        ? { kind: 'resize', noteId: hit.id, start: point, origin: { w: hit.w, h: hit.h }, before: state }
        : { kind: 'move', noteId: hit.id, start: point, origin: { x: hit.x, y: hit.y }, before: state };
    } else if (tool === 'highlight') {
      // Pressing on text starts a native text selection, turned into highlights on release; empty space draws an area.
      if (target.closest('.textLayer span')) return;
      window.getSelection()?.removeAllRanges();
      const id = uid();
      replace(s => updatePage(s, active.key, page => ({ ...page, notes: [...page.notes, { id, kind: 'highlight', x: clamp(point.u), y: clamp(point.v), w: 0, h: 0, color: HIGHLIGHTS[0] }] })));
      setSelectedNote(id);
      drag.current = { kind: 'draw', noteId: id, start: { u: clamp(point.u), v: clamp(point.v) }, before: state };
    } else if (tool === 'edit') {
      const existing = noteElement ? active.notes.find(item => item.id === noteElement.dataset.noteId) : undefined;
      if (existing) {
        setSelectedNote(existing.id);
        drag.current = { kind: 'move', noteId: existing.id, start: point, origin: { x: existing.x, y: existing.y }, before: state };
      } else {
        if (target.closest('.textLayer span')) editWordAt(event.clientX, event.clientY);
        else setSelectedNote(null);
        event.preventDefault();
        return;
      }
    } else if (tool === 'sign') {
      if (!signature) { setSignOpen(true); return; }
      // Centred on the click, 30% of the page wide unless that would make it taller than a quarter of the page.
      const ratio = (pageW / pageH) * signature.aspect;
      let w = 0.3, h = w * ratio;
      if (h > 0.25) { h = 0.25; w = h / ratio; }
      const id = uid();
      const placed: Note = { id, kind: 'image', x: clamp(point.u - w / 2, 0, 1 - w), y: clamp(point.v - h / 2, 0, 1 - h), w, h, src: signature.src, aspect: signature.aspect };
      commit(s => updatePage(s, active.key, page => ({ ...page, notes: [...page.notes, placed] })));
      setSelectedNote(id);
      setTool('select');
      return;
    } else {
      const id = uid();
      commit(s => updatePage(s, active.key, page => ({ ...page, notes: [...page.notes, { id, kind: 'text', x: clamp(point.u, 0, 0.95), y: clamp(point.v, 0, 0.97), text: 'Text', size: 14, color: INKS[0] }] })));
      setSelectedNote(id);
      setTool('select');
      setTimeout(() => { noteText.current?.focus(); noteText.current?.select(); }, 0);
      return;
    }
    dragPointer.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onPagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || !active || event.pointerId !== dragPointer.current) return;
    const point = pointOnPage(event);
    replace(s => updateNote(s, active.key, current.noteId, item => {
      if (current.kind === 'move') {
        const extent = noteExtent(item);
        return { ...item, x: clamp(current.origin.x + point.u - current.start.u, 0, Math.max(0, 1 - extent.w)), y: clamp(current.origin.y + point.v - current.start.v, 0, Math.max(0, 1 - extent.h)) };
      }
      if (current.kind === 'resize' && item.kind === 'highlight') return { ...item, w: clamp(current.origin.w + point.u - current.start.u, 0.005, 1 - item.x), h: clamp(current.origin.h + point.v - current.start.v, 0.005, 1 - item.y) };
      if (current.kind === 'resize' && item.kind === 'image') {
        // Signatures keep their proportions.
        const ratio = (pageW / pageH) * item.aspect;
        let w = clamp(current.origin.w + point.u - current.start.u, 0.03, 1 - item.x), h = w * ratio;
        if (item.y + h > 1) { h = 1 - item.y; w = h / ratio; }
        return { ...item, w, h };
      }
      if (current.kind === 'draw' && item.kind === 'highlight') {
        const u = clamp(point.u), v = clamp(point.v);
        return { ...item, x: Math.min(u, current.start.u), y: Math.min(v, current.start.v), w: Math.abs(u - current.start.u), h: Math.abs(v - current.start.v) };
      }
      return item;
    }));
  };
  const onPagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current && event.pointerId !== dragPointer.current) return;
    drag.current = null;
    if (!current || !active) return;
    if (current.kind === 'draw') {
      const drawn = active.notes.find(item => item.id === current.noteId);
      if (!drawn || drawn.kind !== 'highlight' || drawn.w < 0.006 || drawn.h < 0.004) {
        replace(() => current.before);
        setSelectedNote(null);
        return;
      }
    }
    push(current.before);
  };

  /** The current text selection, if it lies inside this page's text layer. */
  const pageSelection = () => {
    const selection = window.getSelection();
    const layer = pageRef.current?.querySelector('.textLayer');
    if (!selection || selection.isCollapsed || !selection.rangeCount || !layer) return null;
    const range = selection.getRangeAt(0);
    return layer.contains(range.commonAncestorContainer) && selection.toString().trim() ? range : null;
  };

  /** Turns the selected text into one highlight per line. */
  const highlightSelection = () => {
    const range = pageSelection();
    if (!active || !range) return;
    const areas = mergeLineRects(Array.from(range.getClientRects(), rect => {
      const a = pointOnPage({ clientX: rect.left, clientY: rect.top });
      const b = pointOnPage({ clientX: rect.right, clientY: rect.bottom });
      const x = clamp(Math.min(a.u, b.u)), y = clamp(Math.min(a.v, b.v));
      return { x, y, w: clamp(Math.max(a.u, b.u)) - x, h: clamp(Math.max(a.v, b.v)) - y };
    }));
    window.getSelection()?.removeAllRanges();
    setSelectionBar(null);
    if (!areas.length) return;
    const notes: Note[] = areas.map(area => ({ id: uid(), kind: 'highlight', ...area, color: HIGHLIGHTS[0] }));
    commit(s => updatePage(s, active.key, page => ({ ...page, notes: [...page.notes, ...notes] })));
    setSelectedNote(notes[notes.length - 1].id);
  };

  // Releasing a text selection: Highlight mode highlights it straight away; Select mode offers actions next to it.
  useEffect(() => {
    if ((tool !== 'highlight' && tool !== 'select') || !active) return;
    const onUp = () => setTimeout(() => {
      const range = pageSelection();
      if (!range) return;
      if (tool === 'highlight') { highlightSelection(); return; }
      const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
      if (!rects.length) return;
      const top = Math.min(...rects.map(r => r.top));
      const left = Math.min(...rects.map(r => r.left)), right = Math.max(...rects.map(r => r.right));
      const singleLine = rects.every(r => Math.abs(r.top - rects[0].top) < rects[0].height / 2);
      setSelectionBar({ x: (left + right) / 2, y: top, canEdit: singleLine && range.toString().trim().length <= 80 });
    }, 0);
    // Any change that empties the selection (a click elsewhere, Escape, scrolling it away) hides the actions.
    const onChange = () => { if (!pageSelection()) setSelectionBar(null); };
    document.addEventListener('pointerup', onUp);
    document.addEventListener('selectionchange', onChange);
    return () => { document.removeEventListener('pointerup', onUp); document.removeEventListener('selectionchange', onChange); };
  });
  useEffect(() => { setSelectionBar(null); }, [tool, activeKey, zoom]);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const hide = () => setSelectionBar(null);
    scroller.addEventListener('scroll', hide);
    return () => scroller.removeEventListener('scroll', hide);
  }, [docs.length > 0]);

  // Page reordering, as in the presentation studio's slide list: the dragged page lives in a ref because dragover
  // fires before React re-renders, the drop target is the row nearest the pointer (gaps included), and the list
  // scrolls when the pointer nears its top or bottom edge.
  const draggedRef = useRef<string | null>(null);
  const finishPageDrag = () => { draggedRef.current = null; setDraggedPage(null); setDropTarget(null); };
  const nearestRow = (event: DragEvent<HTMLDivElement>) => {
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-page-key]'));
    return rows.find(row => event.clientY <= row.getBoundingClientRect().bottom) ?? rows[rows.length - 1];
  };
  const onPageListDragOver = (event: DragEvent<HTMLDivElement>) => {
    const source = draggedRef.current;
    const row = nearestRow(event);
    if (!source || !row) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const rect = row.getBoundingClientRect();
    const key = row.dataset.pageKey!;
    setDropTarget(source === key ? null : { key, place: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' });
    const scroller = event.currentTarget;
    if (scroller) {
      const bounds = scroller.getBoundingClientRect();
      if (event.clientY < bounds.top + 32) scroller.scrollTop -= 12;
      else if (event.clientY > bounds.bottom - 32) scroller.scrollTop += 12;
    }
  };
  const onPageListDrop = (event: DragEvent<HTMLDivElement>) => {
    const source = draggedRef.current;
    const row = nearestRow(event);
    if (!source || !row) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = row.getBoundingClientRect();
    reorderPage(source, row.dataset.pageKey!, event.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
    finishPageDrag();
  };

  const brand = <Link href="/" className="brand brand-home pdf-brand" aria-label="Back to Tools Studio" title="Back to Tools Studio"
    onClick={event => {
      if (!dirty) return;
      event.preventDefault();
      setConfirm({ title: 'Leave the PDF Tool?', body: 'Your unsaved changes will be lost. Save the PDF first to keep them.', action: 'Discard and leave', run: () => navigate('/') });
    }}>
    <LogoMark size={34} className="brand-logo-mark" /><div className="brand-name">Tools<span> / PDF</span></div>
  </Link>;

  return <div className={`pdf-tool ${dropping ? 'is-dropping' : ''}`}
    onDragOver={event => { if (carriesFiles(event.dataTransfer)) { event.preventDefault(); setDropping(true); } }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false); }}
    onDrop={onDrop}>
    <input ref={openInput} type="file" accept="application/pdf,.pdf" multiple className="hidden-input" onChange={event => onFileInput(event, 'replace')} data-testid="input-open-pdf" />
    <input ref={addInput} type="file" accept="application/pdf,.pdf" multiple className="hidden-input" onChange={event => onFileInput(event, 'append')} data-testid="input-add-pdf" />

    <header className="topbar">
      {brand}
      <div className="top-project"><span className="top-divider" /><span className="project-badge">PDF</span><strong data-testid="text-pdf-name">{docs[0]?.name ?? 'No file open'}</strong>{docs.length > 1 && <span className="pdf-more-files">+{docs.length - 1} more</span>}<span className="top-local"><span /> Local workspace</span></div>
      <div className="top-actions">
        <SupportLink variant="dark" />
        <button type="button" className="top-pill" onClick={askToOpen} disabled={!!busy} data-testid="button-open-pdf"><Upload size={14} /> Open PDF</button>
        <button type="button" className="top-pill" onClick={() => addInput.current?.click()} disabled={!docs.length || !!busy} data-testid="button-add-pdf"><FilePlus2 size={14} /> Add PDF</button>
        <button type="button" className="top-pill" onClick={() => void exportComments()} disabled={!feedback.marks.length || !!busy}
          title={feedback.marks.length ? 'Download your notes, highlights and word changes as instructions for an AI agent (ZIP)' : 'Add a note, a highlight or a word change first'}
          data-testid="button-export-comments"><MessageSquareText size={14} /> Export comments</button>
        <button type="button" className="export-button" onClick={() => void save()} disabled={!pages.length || !!busy} data-testid="button-save-pdf"><Download size={14} /> Save PDF</button>
      </div>
    </header>

    {!docs.length ? <main className="pdf-empty">
      <div className="pdf-empty-card">
        <span className="pdf-empty-icon"><FileText size={22} /></span>
        <span className="eyebrow">HUMAN TOOL 002 · PDF</span>
        <h1>Make final edits to <em>your PDF.</em></h1>
        <p>Reorder, rotate and delete pages, merge files, add text and highlights, fill in form fields, then save a corrected copy, or export your notes and highlights as numbered instructions for an AI agent. The file never leaves this device.</p>
        <button type="button" className="export-button pdf-empty-open" onClick={() => openInput.current?.click()} data-testid="button-open-pdf-empty"><Upload size={15} /> Open a PDF</button>
        <span className="pdf-empty-hint">or drop PDF files anywhere on this page</span>
        <ul className="pdf-empty-list">
          <li><GripVertical size={13} /> Reorder, rotate, delete</li>
          <li><FilePlus2 size={13} /> Merge PDFs</li>
          <li><Type size={13} /> Text notes</li>
          <li><Highlighter size={13} /> Highlight text</li>
          <li><PenLine size={13} /> Sign</li>
          <li><Type size={13} /> Fix typos</li>
          <li><FileText size={13} /> Fill forms</li>
          <li><MessageSquareText size={13} /> Comments for an agent</li>
          <li><LockKeyhole size={13} /> No upload — stays in your browser</li>
        </ul>
      </div>
    </main> : <div className="pdf-workspace">
      <aside className="sidebar pdf-sidebar" aria-label="Pages">
        <div className="side-head"><span className="eyebrow">Pages</span><span className="count">{String(pages.length).padStart(2, '0')}</span></div>
        {/* The whole scrolling list accepts drops, so the space below the last page works too. */}
        <div className="side-scroll" onDragOver={onPageListDragOver} onDrop={onPageListDrop}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropTarget(null); }}>
          <span id="pdf-page-drag-help" className="sr-only">Drag pages to reorder them, or use the Move page up and Move page down buttons.</span>
          <div className="pdf-page-list">
            {pages.map((page, index) => {
              const doc = docById.get(page.docId)!;
              return <div key={page.key} draggable data-page-key={page.key}
                className={`pdf-page-row ${page.key === activeKey ? 'active' : ''} ${draggedPage === page.key ? 'is-dragging' : ''} ${dropTarget?.key === page.key ? `drop-${dropTarget.place}` : ''}`}
                title="Drag to reorder pages"
                onDragStart={event => {
                  event.stopPropagation();
                  draggedRef.current = page.key;
                  setDraggedPage(page.key);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-agentbench-page', page.key);
                }}
                onDragEnd={finishPageDrag}
                data-testid={`pdf-page-${index}`}>
                <span className="pdf-page-grip" aria-hidden="true"><GripVertical size={12} /></span>
                <button type="button" className="pdf-page-select" onClick={() => setActiveKey(page.key)} aria-current={page.key === activeKey ? 'page' : undefined} aria-describedby="pdf-page-drag-help">
                  <span className="page-number">{String(index + 1).padStart(2, '0')}</span>
                  <PageThumb doc={doc} index={page.index} rotation={page.rotation} />
                  <span className="pdf-page-meta">
                    <span className="page-title">{multipleFiles ? doc.name.replace(/\.pdf$/i, '') : `Page ${index + 1}`}</span>
                    <span className="page-index">{multipleFiles ? `P.${page.index + 1}` : `ORIGINAL P.${page.index + 1}`}{page.rotation ? ` · ${page.rotation}°` : ''}{page.notes.length ? ` · ${page.notes.length} NOTE${page.notes.length === 1 ? '' : 'S'}` : ''}</span>
                  </span>
                </button>
              </div>;
            })}
          </div>
          <button type="button" className="side-add" onClick={() => addInput.current?.click()} data-testid="button-add-pdf-side"><Plus size={14} /> Add pages from PDF</button>
          {active && <div className="slide-actions pdf-page-actions">
            <button type="button" className="pdf-icon" title="Rotate left" aria-label="Rotate left" onClick={() => rotatePage(-90)}><RotateCcw size={14} /></button>
            <button type="button" className="pdf-icon" title="Rotate right" aria-label="Rotate right" onClick={() => rotatePage(90)} data-testid="button-rotate-right"><RotateCw size={14} /></button>
            <button type="button" className="pdf-icon" title="Move page up" aria-label="Move page up" disabled={activeIndex <= 0} onClick={() => movePage(-1)} data-testid="button-move-page-up"><ArrowUp size={14} /></button>
            <button type="button" className="pdf-icon" title="Move page down" aria-label="Move page down" disabled={activeIndex >= pages.length - 1} onClick={() => movePage(1)}><ArrowDown size={14} /></button>
            <button type="button" className="pdf-icon" title="Delete page" aria-label="Delete page" onClick={deletePage} data-testid="button-delete-page"><Trash2 size={14} /></button>
          </div>}
        </div>
        <div className="side-foot"><span className="side-foot-icon"><LockKeyhole size={13} /></span><span>YOUR PDF STAYS PRIVATE<br /><b>Nothing is uploaded.</b></span></div>
      </aside>

      <main className="main pdf-main">
        <div className="toolbar">
          <div className="toolbar-left">
            <div className="segmented" role="toolbar" aria-label="Tools">
              <button type="button" className={tool === 'select' ? 'active' : ''} aria-pressed={tool === 'select'} onClick={() => setTool('select')} title="Move, resize or delete what you added; select page text to highlight, edit or copy it (V)" data-testid="tool-select"><MousePointer2 size={13} /> Select</button>
              <button type="button" className={tool === 'edit' ? 'active' : ''} aria-pressed={tool === 'edit'} onClick={() => setTool('edit')} title="Click a word on the page to change it (E)" data-testid="tool-edit"><TextCursorInput size={13} /> Edit text</button>
              <button type="button" className={tool === 'text' ? 'active' : ''} aria-pressed={tool === 'text'} onClick={() => setTool('text')} title="Click the page to add a new text box (T)" data-testid="tool-text"><Type size={13} /> Add text</button>
              <button type="button" className={tool === 'highlight' ? 'active' : ''} aria-pressed={tool === 'highlight'} onClick={() => setTool('highlight')} title="Select text or drag an area to highlight (H)" data-testid="tool-highlight"><Highlighter size={13} /> Highlight</button>
              <button type="button" className={tool === 'sign' ? 'active' : ''} aria-pressed={tool === 'sign'} onClick={startSign} title="Draw or type your signature, then click to place it (S)" data-testid="tool-sign"><PenLine size={13} /> Sign</button>
            </div>
            <span className="pdf-toolbar-rule" />
            <IconButton title="Undo (Ctrl+Z)" onClick={history.undo} disabled={!history.canUndo} testId="button-undo"><Undo2 size={14} /></IconButton>
            <IconButton title="Redo (Ctrl+Shift+Z)" onClick={history.redo} disabled={!history.canRedo} testId="button-redo"><Redo2 size={14} /></IconButton>
          </div>
          <div className="toolbar-right">
            <IconButton title="Previous page" onClick={() => goToPage(-1)} disabled={activeIndex <= 0}><ChevronLeft size={14} /></IconButton>
            <span className="pdf-page-indicator" data-testid="text-page-indicator">{activeIndex + 1} / {pages.length}</span>
            <IconButton title="Next page" onClick={() => goToPage(1)} disabled={activeIndex >= pages.length - 1} testId="button-next-page"><ChevronRight size={14} /></IconButton>
            <span className="pdf-toolbar-rule" />
            <IconButton title="Zoom out" onClick={() => setZoom(z => [...ZOOMS].reverse().find(step => step < z) ?? z)} disabled={zoom <= ZOOMS[0]}><Minus size={14} /></IconButton>
            <button type="button" className="tool-button pdf-zoom-label" onClick={() => setZoom(100)} title="Fit page">{zoom === 100 ? 'Fit' : `${zoom}%`}</button>
            <IconButton title="Zoom in" onClick={() => setZoom(z => ZOOMS.find(step => step > z) ?? z)} disabled={zoom >= ZOOMS[ZOOMS.length - 1]}><Plus size={14} /></IconButton>
          </div>
        </div>
        <div ref={scrollRef} className={`pdf-stage tool-${tool}`}>
          {active && activeDoc && size && <div className="pdf-stage-inner" style={{ width: turned ? pageH : pageW, height: turned ? pageW : pageH }}>
            <div ref={pageRef} className="pdf-page" style={{ width: pageW, height: pageH, transform: `translate(-50%,-50%) rotate(${active.rotation}deg)` }}
              onPointerDown={onPagePointerDown} onPointerMove={onPagePointerMove} onPointerUp={onPagePointerUp} onPointerCancel={onPagePointerUp}
              onDoubleClick={event => {
                const target = event.target as HTMLElement;
                if (target.closest('[data-note-kind=text]')) noteText.current?.focus();
                else if (target.closest('[data-note-kind=edit]')) editText.current?.focus();
                else if (tool === 'select' && target.closest('.textLayer')) editSelectedWord();
              }}
              data-testid="pdf-page-stage">
              <PdfCanvas proxy={activeDoc.proxy} index={active.index} scale={scale} className="pdf-page-canvas" />
              <PdfTextLayer proxy={activeDoc.proxy} index={active.index} scale={scale} />
              <div className="pdf-notes">
                {active.notes.map(item => {
                  const selected = item.id === selectedNote ? 'is-selected' : '';
                  if (item.kind === 'highlight') return <div key={item.id} data-note-id={item.id} data-note-kind="highlight" className={`pdf-note pdf-highlight ${selected}`}
                    style={{ left: `${item.x * 100}%`, top: `${item.y * 100}%`, width: `${item.w * 100}%`, height: `${item.h * 100}%`, background: item.color }}>
                    {selected && <span className="pdf-resize" data-handle="resize" />}
                  </div>;
                  if (item.kind === 'image') return <div key={item.id} data-note-id={item.id} data-note-kind="image" className={`pdf-note pdf-image-note ${selected}`}
                    style={{ left: `${item.x * 100}%`, top: `${item.y * 100}%`, width: `${item.w * 100}%`, height: `${item.h * 100}%` }}>
                    <img src={item.src} alt="Signature" draggable={false} />
                    {selected && <span className="pdf-resize" data-handle="resize" />}
                  </div>;
                  if (item.kind === 'edit') {
                    const fontPx = item.size * scale, height = item.h * pageH;
                    const width = Math.max(item.w * pageW, textWidth(item.text, fontPx) + 2);
                    return <div key={item.id} data-note-id={item.id} data-note-kind="edit" className={`pdf-note pdf-edit-note ${selected}`}
                      title={`Edited from “${item.original}”`}
                      style={{ left: `${item.x * 100}%`, top: `${item.y * 100}%`, width, height, background: item.background }}>
                      <svg width={width} height={height} aria-label={item.text}>
                        <text x={0} y={item.baseline * height} fontSize={fontPx} fill={item.color} fontFamily={EDIT_FONT}>{item.text}</text>
                      </svg>
                    </div>;
                  }
                  return <div key={item.id} data-note-id={item.id} data-note-kind="text" className={`pdf-note pdf-text-note ${selected}`}
                    style={{ left: `${item.x * 100}%`, top: `${item.y * 100}%`, color: item.color, fontSize: item.size * scale, lineHeight: TEXT_LINE_HEIGHT }}>
                    {item.text || ' '}
                  </div>;
                })}
                {/* The numbers feedback.md uses, at each mark's top-left corner and upright however the page is turned. */}
                {showNumbers && active.notes.map(item => {
                  const n = markNumbers.get(item.id);
                  return n ? <span key={`number-${item.id}`} className="pdf-mark-number" aria-hidden="true"
                    style={{ left: `${item.x * 100}%`, top: `${item.y * 100}%`, transform: `translate(-100%,-100%) rotate(${-active.rotation}deg)` }}>{n}</span> : null;
                })}
              </div>
            </div>
          </div>}
        </div>
        <div className="pdf-hint">{tool === 'text' ? 'Click the page where the text should start.' : tool === 'highlight' ? 'Select text to highlight it, or drag on an empty area to highlight a region.' : tool === 'sign' ? 'Click where your signature should go. Esc cancels.' : tool === 'edit' ? 'Click a word to change it, e.g. to fix a typo. Only that word changes.' : note ? (note.kind === 'edit' ? 'Type the replacement in the panel. Remove the edit to restore the original.' : 'Drag to move. Delete removes it.') : 'Select: click what you added to move, resize or delete it. Select text on the page to highlight, edit or copy it. Double-click a word to edit it.'}</div>
      </main>

      <aside className="inspector pdf-inspector" aria-label="Details">
        <div className="inspector-heading"><strong>{note ? ({ text: 'Text note', highlight: 'Highlight', image: 'Signature', edit: 'Text edit' } as const)[note.kind] : tool === 'sign' ? 'Sign' : 'Page'}{note && markNumbers.has(note.id) && <span className="pdf-mark-ref" title="Its number in the comments for an agent"> · comment {markNumbers.get(note.id)}</span>}</strong>{note && <button type="button" className="pdf-close" aria-label="Deselect" onClick={() => setSelectedNote(null)}><X size={14} /></button>}</div>
        <div className="inspector-scroll">
          {note && active && <section className="inspector-section">
            {note.kind === 'text' && <>
              <label className="field"><span className="field-label">Text</span>
                <textarea ref={noteText} className="field-textarea" value={note.text}
                  onFocus={history.beginEdit} onBlur={history.endEdit}
                  onChange={event => replace(s => updateNote(s, active.key, note.id, item => ({ ...item, text: event.target.value })))} data-testid="input-note-text" />
              </label>
              <label className="field"><span className="field-label">Size</span>
                <div className="field-row"><SizeField key={note.id} value={note.size} min={6} max={96} onBegin={history.beginEdit} onEnd={history.endEdit}
                  onChange={value => replace(s => updateNote(s, active.key, note.id, item => ({ ...item, size: value })))} /><span className="pdf-unit">pt</span></div>
              </label>
            </>}
            {note.kind === 'edit' && <>
              <p className="pdf-edit-original">Original: <q>{note.original}</q></p>
              <label className="field"><span className="field-label">Replace with</span>
                <input ref={editText} className="field-input" value={note.text}
                  onFocus={history.beginEdit} onBlur={history.endEdit}
                  onKeyDown={event => { if (event.key === 'Enter') { event.currentTarget.blur(); setSelectedNote(null); } }}
                  onChange={event => replace(s => updateNote(s, active.key, note.id, item => ({ ...item, text: event.target.value })))} data-testid="input-edit-text" />
              </label>
              <label className="field"><span className="field-label">Size</span>
                <div className="field-row"><SizeField key={note.id} value={note.size} min={4} max={96} step={0.5} onBegin={history.beginEdit} onEnd={history.endEdit}
                  onChange={value => replace(s => updateNote(s, active.key, note.id, item => ({ ...item, size: value })))} /><span className="pdf-unit">pt</span></div>
              </label>
              <p className="pdf-muted">Written in a standard font over a patch matching the page, so only this word changes. Longer text widens the patch. The original word stays in the file underneath, so don’t use this to remove sensitive text.</p>
            </>}
            {note.kind === 'image' && <>
              <div className="pdf-signature-preview"><img src={note.src} alt="Your signature" /></div>
              <div className="pdf-inline-actions">
                <button type="button" className="tool-button" onClick={() => setTool('sign')} data-testid="button-place-again"><PenLine size={13} /> Place again</button>
                <button type="button" className="tool-button" onClick={() => setSignOpen(true)}>New signature</button>
              </div>
              <p className="pdf-muted">Drag to move, use the corner handle to resize. A visual signature, not a certificate-based digital signature.</p>
            </>}
            {note.kind !== 'image' && <div className="field"><span className="field-label">Colour</span>
              <div className="pdf-swatches">{(note.kind === 'highlight' ? HIGHLIGHTS : note.kind === 'edit' && !INKS.includes(note.color) ? [note.color, ...INKS] : INKS).map(color => <button key={color} type="button" className={note.color === color ? 'on' : ''} style={{ background: color }} aria-label={`Colour ${color}`}
                onClick={() => commit(s => updateNote(s, active.key, note.id, item => ({ ...item, color })))} />)}</div>
            </div>}
            {note.kind === 'highlight' && <label className="field"><span className="field-label">Comment</span>
              <textarea className="field-textarea" value={note.comment ?? ''} maxLength={MAX_COMMENT} placeholder="Shown beside the highlight in the saved PDF, and sent with Export comments"
                onFocus={history.beginEdit} onBlur={history.endEdit}
                onChange={event => replace(s => updateNote(s, active.key, note.id, item => (item.kind === 'highlight' ? { ...item, comment: event.target.value } : item)))} data-testid="input-highlight-comment" />
            </label>}
            {note.kind === 'edit' && <p className="pdf-muted" data-testid="edit-instruction">{(instruction => (instruction
              ? `In the comments for an agent: [${instruction.type}] ${instruction.comment}`
              : 'Not in the comments for an agent until the word is changed.'))(editInstruction(note))}</p>}
            <button type="button" className="pdf-danger" onClick={deleteNote} data-testid="button-delete-note"><Trash2 size={13} /> {({ text: 'Delete text', highlight: 'Delete highlight', image: 'Delete signature', edit: 'Remove edit (restore original)' } as const)[note.kind]}</button>
          </section>}

          {/* Sign mode: show which signature will be placed and what to do next. */}
          {!note && tool === 'sign' && <section className="inspector-section pdf-sign-panel" data-testid="sign-panel">
            {signature ? <>
              <span className="field-label">Your signature</span>
              <div className="pdf-signature-preview"><img src={signature.src} alt="Your signature" /></div>
              <p className="pdf-sign-step"><PenLine size={13} /> Click on the page where it should go. You can place it on as many pages as you need.</p>
              <div className="pdf-inline-actions">
                <button type="button" className="tool-button" onClick={() => setSignOpen(true)} data-testid="button-new-signature">New signature</button>
                <button type="button" className="tool-button" onClick={() => setTool('select')}>Done</button>
              </div>
            </> : <>
              <p className="pdf-sign-step"><PenLine size={13} /> Draw or type your signature in the signature pad, then click on the page to place it.</p>
              <button type="button" className="tool-button" onClick={() => setSignOpen(true)}>Open signature pad</button>
            </>}
            <p className="pdf-muted">Kept in this browser for this session only. A visual signature, not a certificate-based digital signature.</p>
          </section>}

          {!note && tool !== 'sign' && active && activeDoc && <section className="inspector-section pdf-page-info">
            <dl>
              <div><dt>Position</dt><dd>Page {activeIndex + 1} of {pages.length}</dd></div>
              <div><dt>From</dt><dd title={activeDoc.name}>{activeDoc.name} · p.{active.index + 1}</dd></div>
              <div><dt>Size</dt><dd>{Math.round((size!.width / 72) * 25.4)} × {Math.round((size!.height / 72) * 25.4)} mm</dd></div>
              <div><dt>Notes</dt><dd>{active.notes.length || 'None'}</dd></div>
            </dl>
            <div className="pdf-inline-actions">
              <button type="button" className="tool-button" onClick={() => rotatePage(-90)}><RotateCcw size={13} /> Left</button>
              <button type="button" className="tool-button" onClick={() => rotatePage(90)}><RotateCw size={13} /> Right</button>
              <button type="button" className="tool-button" onClick={deletePage}><Trash2 size={13} /> Delete</button>
            </div>
          </section>}

          <section className="inspector-section pdf-comments" aria-labelledby="pdf-comments-title">
            <div className="pdf-section-title"><strong id="pdf-comments-title">Comments for an agent</strong><span className="count">{String(feedback.marks.length).padStart(2, '0')}</span></div>
            {!feedback.marks.length ? <p className="pdf-muted">Your text notes, highlights and changed words can be exported as numbered instructions for an AI agent. Add one to begin.</p> : <>
              <ol className="pdf-comment-list">
                {feedback.marks.map((mark, i) => {
                  const item = feedback.input.marks[i];
                  return <li key={mark.noteId}><button type="button" className={mark.noteId === selectedNote ? 'on' : ''} onClick={() => showMark(mark.noteId, mark.pageKey)} data-testid={`comment-${i + 1}`}>
                    <span className="pdf-comment-number">{i + 1}</span>
                    <span className="pdf-comment-text">{pages.length > 1 && <b>p.{item.page}</b>} {item.comment.trim() || <em>No comment yet</em>}</span>
                  </button></li>;
                })}
              </ol>
              <label className="pdf-check"><input type="checkbox" checked={showNumbers} onChange={event => setShowNumbers(event.target.checked)} data-testid="check-show-numbers" /><span>Show these numbers on the page</span></label>
              <div className="pdf-inline-actions">
                <button type="button" className="tool-button" onClick={() => void exportComments()} disabled={!!busy} data-testid="button-export-comments-side"><Download size={13} /> Export ZIP</button>
                <button type="button" className="tool-button" onClick={() => void copyInstructions()} data-testid="button-copy-instructions"><Copy size={13} /> Copy instructions</button>
              </div>
              <p className="pdf-muted">The ZIP holds feedback.md (the instructions), feedback.json and a copy of this PDF with each number drawn beside its mark. Signatures and form values get no number. Nothing is uploaded.</p>
            </>}
          </section>

          <section className="inspector-section pdf-fields" aria-labelledby="pdf-fields-title">
            <div className="pdf-section-title"><strong id="pdf-fields-title">Form fields</strong><span className="count">{String(formDocs.reduce((sum, doc) => sum + doc.fields.length, 0)).padStart(2, '0')}</span></div>
            {!formDocs.length ? <p className="pdf-muted">This PDF has no fillable fields.</p> : <>
              {formDocs.map(doc => <div key={doc.id} className="pdf-field-group">
                {formDocs.length > 1 && <span className="pdf-field-doc">{doc.name}</span>}
                {doc.fields.map(field => {
                  const value = state.values[fieldKey(field.docId, field.name)] ?? field.value;
                  const id = `field-${doc.id}-${field.name}`;
                  if (field.kind === 'checkbox') {
                    return <label key={field.name} className="pdf-check"><input type="checkbox" checked={value === true} disabled={field.readOnly} onChange={event => commitFieldValue(field, event.target.checked)} /><span>{field.name}</span></label>;
                  }
                  return <label key={field.name} className="field" htmlFor={id}><span className="field-label">{field.name}{field.readOnly && <em className="pdf-readonly"> · read-only</em>}</span>
                    {field.kind === 'text' && (field.multiline
                      ? <textarea id={id} className="field-textarea" value={String(value)} maxLength={field.maxLength} disabled={field.readOnly} onFocus={history.beginEdit} onBlur={history.endEdit} onChange={event => setFieldValue(field, event.target.value)} />
                      : <input id={id} className="field-input" value={String(value)} maxLength={field.maxLength} disabled={field.readOnly} onFocus={history.beginEdit} onBlur={history.endEdit} onChange={event => setFieldValue(field, event.target.value)} data-testid={`input-field-${field.name}`} />)}
                    {(field.kind === 'dropdown' || field.kind === 'radio') && <select id={id} className="field-select" value={String(value)} disabled={field.readOnly} onChange={event => commitFieldValue(field, event.target.value)}>
                      <option value="">—</option>{field.options.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>}
                    {field.kind === 'optionList' && <select id={id} className="field-select" multiple value={Array.isArray(value) ? value : []} disabled={field.readOnly}
                      onChange={event => commitFieldValue(field, Array.from(event.target.selectedOptions, option => option.value))}>
                      {field.options.map(option => <option key={option} value={option}>{option}</option>)}
                    </select>}
                  </label>;
                })}
              </div>)}
              <label className="pdf-check pdf-flatten"><input type="checkbox" checked={flatten} onChange={event => setFlatten(event.target.checked)} /><span>Flatten fields when saving<small>Locks the values into the page so they can’t be edited again.</small></span></label>
              {multipleFiles && <p className="pdf-muted">Fields from added files are always flattened; only the first page’s file keeps fillable fields.</p>}
              <p className="pdf-muted">Values are written into the PDF when you save; the page preview shows the original form.</p>
            </>}
          </section>
        </div>
        <div className="inspector-foot"><LockKeyhole size={13} /><span>Opened, edited and saved in your browser. No account, no upload.</span></div>
      </aside>
    </div>}

    {selectionBar && <div className="pdf-selection-bar" role="toolbar" aria-label="Selected text" style={{ left: selectionBar.x, top: selectionBar.y }}
      onPointerDown={event => event.preventDefault()} data-testid="selection-bar">
      <button type="button" onClick={highlightSelection} data-testid="selection-highlight"><Highlighter size={13} /> Highlight</button>
      {selectionBar.canEdit && <button type="button" onClick={() => {
        // Snap a drag selection that starts or ends mid-word out to whole words before editing.
        const range = pageSelection();
        if (range) {
          const { startContainer: s, endContainer: e } = range;
          let start = range.startOffset, end = range.endOffset;
          if (s.nodeType === Node.TEXT_NODE) { const text = s.textContent ?? ''; while (start > 0 && /\S/.test(text[start - 1])) start--; range.setStart(s, start); }
          if (e.nodeType === Node.TEXT_NODE) { const text = e.textContent ?? ''; while (end < text.length && /\S/.test(text[end])) end++; range.setEnd(e, end); }
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(range);
        }
        setSelectionBar(null);
        editSelectedWord();
      }} data-testid="selection-edit"><TextCursorInput size={13} /> Edit</button>}
      <button type="button" onClick={() => {
        void navigator.clipboard?.writeText(window.getSelection()?.toString() ?? '').then(() => setNotice({ kind: 'info', text: 'Copied the selected text.' }), () => undefined);
        window.getSelection()?.removeAllRanges();
        setSelectionBar(null);
      }} data-testid="selection-copy"><Copy size={13} /> Copy</button>
    </div>}
    {signOpen && <SignaturePad onClose={() => setSignOpen(false)} onUse={next => {
      setSignature(next);
      setSignOpen(false);
      setTool('sign');
      setNotice({ kind: 'info', text: 'Click on the page where your signature should go.' });
    }} />}
    {dropping && <div className="pdf-drop-overlay"><div><Upload size={22} /><strong>{docs.length ? 'Drop to add pages' : 'Drop to open'}</strong><span>PDF files only</span></div></div>}
    {busy && <div className="pdf-busy" role="status"><span className="pdf-spinner" /> {busy}</div>}
    {notice && <div className={`pdf-notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'} data-testid="pdf-notice"><span>{notice.text}</span><button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={13} /></button></div>}
    {copyFallback !== null && <div className="modal-overlay" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setCopyFallback(null); }}>
      <div className="dialog pdf-copy-dialog" role="dialog" aria-modal="true" aria-labelledby="pdf-copy-title">
        <div className="dialog-head"><h2 id="pdf-copy-title">Copy the instructions</h2></div>
        <p>This browser didn’t let the page write to the clipboard. The text below is selected: press Ctrl+C (⌘C on a Mac), or download it as a file.</p>
        <textarea ref={selectAll} className="field-textarea pdf-copy-text" readOnly value={copyFallback} aria-label="Instructions for the agent" data-testid="copy-fallback-text" />
        <div className="pdf-dialog-actions">
          <button type="button" className="tool-button" onClick={() => downloadBlob(new Blob([copyFallback], { type: 'text/markdown;charset=utf-8' }), 'feedback.md')}><Download size={13} /> Download feedback.md</button>
          <button type="button" className="export-button" onClick={() => setCopyFallback(null)}>Done</button>
        </div>
      </div>
    </div>}
    {confirm && <div className="modal-overlay" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setConfirm(null); }}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="pdf-confirm-title">
        <div className="dialog-head"><h2 id="pdf-confirm-title">{confirm.title}</h2></div>
        <p>{confirm.body}</p>
        <div className="pdf-dialog-actions">
          <button type="button" className="tool-button" autoFocus onClick={() => setConfirm(null)}>Cancel</button>
          <button type="button" className="export-button pdf-danger-button" onClick={() => { const run = confirm.run; setConfirm(null); run(); }}>{confirm.action}</button>
        </div>
      </div>
    </div>}
  </div>;
}
