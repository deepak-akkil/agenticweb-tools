import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link } from 'wouter';
import {
  ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Circle, ClipboardPaste, Copy, Download, FileArchive, GripVertical, ImagePlus, LockKeyhole,
  MapPin, MousePointer2, MoveUpRight, Pencil, Redo2, RotateCcw, Square, Trash2, Type, Undo2, Upload, X,
} from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { copyText } from '@/site/created';
import { carriesFiles } from '@/studio/fileDrag';
import {
  EMPTY_DOC, MARK_TYPES, MAX_COMMENT, MAX_GENERAL_COMMENT, MAX_MARKS, addPages, anchorDescription, commitHistory, createHistory, fitTextMark,
  moveMarkTo, pushHistory, redoHistory, removeMark, removePage, reorderMark, replacePresent, undoHistory, updateMark,
  type FeedbackDoc, type MarkType,
} from './feedbackModel';
import { MARK_FONT, TYPE_STYLES, badgePath } from './feedbackShapes';
import { annotatedFileName, buildFeedbackJson, buildFeedbackMarkdown, docToFeedbackInput, uniqueFileNames } from './feedbackExport';
import {
  ACCEPTED_FILES, MAX_PAGES, buildZip, copyPngToClipboard, downloadBlob, isImageFile, isPdfFile, loadImagePage, measureMarkText, readClipboardImages,
  releaseCanvas, renderAnnotated, renderThumbnail, type PageInfo,
} from './feedbackRender';
import { FeedbackStage, KIND_LABELS, describeMark, type CreatedBy, type Tool } from './FeedbackStage';
import { FeedbackDialog } from './FeedbackDialog';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import './feedback.css';

/** `pdf` adds a link to the PDF Tool, where PDFs are commented. */
type Notice = { kind: 'info' | 'error'; text: string; pdf?: boolean } | null;
type Dialog =
  | { kind: 'confirm'; title: string; body: string; action: string; run: () => void }
  // Shown when the clipboard refuses: the text or image is put in front of the person to copy by hand.
  | { kind: 'text'; text: string }
  | { kind: 'image'; url: string; blob: Blob; name: string }
  | null;

const TOOLS: { id: Tool; label: string; key: string; hint: string; icon: ReactNode }[] = [
  { id: 'select', label: 'Select', key: 'V', hint: 'Click a mark to select it, drag it to move it, drag a handle to resize it. Drag empty space or scroll to pan.', icon: <MousePointer2 size={15} /> },
  { id: 'pin', label: 'Pin', key: 'P', hint: 'Click the spot the comment is about. Drag before letting go to adjust.', icon: <MapPin size={15} /> },
  { id: 'rect', label: 'Box', key: 'B', hint: 'Drag a box around the area, or click for a box of a standard size.', icon: <Square size={15} /> },
  { id: 'ellipse', label: 'Circle', key: 'C', hint: 'Drag a circle around the area, or click for a circle of a standard size.', icon: <Circle size={15} /> },
  { id: 'arrow', label: 'Arrow', key: 'A', hint: 'Drag from anywhere towards the thing you mean. The arrow points where you let go.', icon: <MoveUpRight size={15} /> },
  { id: 'stroke', label: 'Freehand', key: 'D', hint: 'Draw around or across the area with the mouse, a finger or a pen.', icon: <Pencil size={15} /> },
  { id: 'text', label: 'Text note', key: 'T', hint: 'Click where the note should sit, then type it in the list. The text is drawn on the image.', icon: <Type size={15} /> },
];

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
/** True when the side panel sits next to the image rather than under it (see the 900px breakpoint in feedback.css). */
const sideBySide = () => window.matchMedia('(min-width: 901px)').matches;
const fileStem = (name: string) => name.replace(/\.[a-z0-9]+$/i, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'feedback';

/** Undo and redo over the pure history in feedbackModel. `fit` runs on every new state (it sizes text notes). */
function useFeedbackHistory(fit: (doc: FeedbackDoc) => FeedbackDoc) {
  const [history, setHistory] = useState(() => createHistory(EMPTY_DOC));
  const present = useRef(history.present);
  present.current = history.present;
  const editStart = useRef<FeedbackDoc | null>(null);
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const push = useCallback((before: FeedbackDoc) => setHistory(h => pushHistory(h, before)), []);
  return {
    doc: history.present,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    /** A discrete edit: one undo step. */
    commit: useCallback((update: (doc: FeedbackDoc) => FeedbackDoc) => setHistory(h => commitHistory(h, fitRef.current(update(h.present)))), []),
    /** A live edit (a drag, typing) with no undo step of its own; pair with `push(before)` when it ends. */
    replace: useCallback((update: (doc: FeedbackDoc) => FeedbackDoc) => setHistory(h => replacePresent(h, fitRef.current(update(h.present)))), []),
    push,
    beginEdit: useCallback(() => { editStart.current = present.current; }, []),
    endEdit: useCallback(() => { if (editStart.current) push(editStart.current); editStart.current = null; }, [push]),
    undo: useCallback(() => setHistory(undoHistory), []),
    redo: useCallback(() => setHistory(redoHistory), []),
    /** New pages. The very first ones are the starting point rather than something to undo back out of. */
    addPages: useCallback((ids: string[]) => setHistory(h => (!h.past.length && !h.future.length && !h.present.pages.length && !h.present.marks.length
      ? createHistory({ ...h.present, pages: ids })
      : commitHistory(h, addPages(h.present, ids)))), []),
    reset: useCallback(() => setHistory(createHistory(EMPTY_DOC)), []),
  };
}

/** A type's badge shape, optionally with a mark number in it: the same shape that is drawn on the image. */
function TypeGlyph({ type, n, size }: { type: MarkType; n?: number; size: number }) {
  const digits = n === undefined ? '' : String(n);
  const fontSize = digits.length > 2 ? 9 : digits.length === 2 ? 11.5 : 13.5;
  return <svg className="fb-glyph" width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
    <path d={badgePath(type, { x: 15, y: 15 }, 10.5)} fill={TYPE_STYLES[type].color} stroke="#fff" strokeWidth={1.5} strokeLinejoin="round" />
    {digits && <text x={15} y={15 + fontSize * 0.36} fontSize={fontSize} fontWeight={700} fontFamily={MARK_FONT} textAnchor="middle" fill="#fff">{digits}</text>}
  </svg>;
}

/** A small preview of a page, rendered only once it scrolls near the strip's visible part. */
function PageThumb({ page }: { page: PageInfo }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    let alive = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      renderThumbnail(page).then(canvas => {
        if (alive) host.replaceChildren(canvas);
        else releaseCanvas(canvas);
      }, () => undefined);
    }, { rootMargin: '200px' });
    observer.observe(host);
    return () => {
      alive = false;
      observer.disconnect();
      releaseCanvas(host.querySelector('canvas'));
      host.replaceChildren();
    };
  }, [page]);
  return <span ref={ref} className="fb-thumb" style={{ aspectRatio: `${page.width} / ${page.height}` }} aria-hidden="true" />;
}

export default function FeedbackTool() {
  useDocumentMeta({
    // Keep in step with the static head in seo/feedback.html (tests/landing-seo.test.cjs compares them).
    title: 'Free Screenshot Annotation for AI Feedback · AgenticWeb.Tools',
    description: 'Free screenshot annotation tool: mark up an image with numbered pins, boxes and arrows, then export an annotated PNG and instructions an AI agent can follow.',
    canonicalPath: '/feedback',
    image: '/og-feedback.png',
    imageAlt: 'AgenticWeb.Tools Feedback Markup: a screenshot with three numbered marks, and the comments exported as feedback.md, annotated.png and feedback.json.',
    shareTitle: 'Mark up a screenshot free so your AI agent knows exactly what to change',
    shareDescription: 'Pin numbered comments, boxes and arrows on an image, then export an annotated PNG plus instructions an agent can follow. Free, in your browser, no upload.',
  });

  // Every image added in this session, by page id. Kept after a page is removed so that undo can bring it back.
  const [pageInfo, setPageInfo] = useState<Record<string, PageInfo>>({});
  // Read by the history's fit step, which can run before the state above has re-rendered.
  const pageInfoRef = useRef(pageInfo);
  const fitNotes = useCallback((next: FeedbackDoc) => {
    let changed = false;
    const marks = next.marks.map(mark => {
      const page = pageInfoRef.current[mark.pageId];
      const fitted = mark.kind === 'text' && page ? fitTextMark(mark, page, measureMarkText) : mark;
      if (fitted !== mark) changed = true;
      return fitted;
    });
    return changed ? { ...next, marks } : next;
  }, []);
  const history = useFeedbackHistory(fitNotes);
  const { doc, commit, replace, push } = history;

  const [activePage, setActivePage] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // A phone starts on Select, so a finger on the image scrolls the page until a drawing tool is chosen on purpose.
  const [tool, setTool] = useState<Tool>(() => (typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches ? 'pin' : 'select'));
  const [nextType, setNextType] = useState<MarkType>('fix');
  const [labels, setLabels] = useState(true);
  // Each mark's comment written beside its number, on screen and in the exported image, so the picture reads alone.
  const [comments, setComments] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [focusRequest, setFocusRequest] = useState<{ id: string; tick: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [announcement, setAnnouncement] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [dropping, setDropping] = useState(false);
  const [exportedDoc, setExportedDoc] = useState<FeedbackDoc>(EMPTY_DOC);
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; place: 'before' | 'after' } | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const sideRef = useRef<HTMLElement>(null);
  const pasteCount = useRef(0);
  const mounted = useRef(true);
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  const docRef = useRef(doc);
  docRef.current = doc;
  // The button that started an export or a confirmation, so a dialog that opens later can hand focus back to it.
  const trigger = useRef<HTMLElement | null>(null);
  const rememberTrigger = () => { trigger.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null; };
  // After a mark moves up or down the list, focus follows the button that moved it.
  const refocus = useRef<{ id: string; action: 'up' | 'down' } | null>(null);

  const pages = useMemo(() => doc.pages.map(id => pageInfo[id]).filter((page): page is PageInfo => !!page), [doc.pages, pageInfo]);
  const active = pages.find(page => page.id === activePage) ?? pages[0];
  const activeIndex = active ? pages.indexOf(active) : -1;
  const activeId = useRef(active?.id);
  activeId.current = active?.id;
  const selectedMark = doc.marks.find(mark => mark.id === selected && mark.pageId === active?.id);
  const json = useMemo(() => buildFeedbackJson(docToFeedbackInput(doc, pageInfo)), [doc, pageInfo]);
  const markdown = useMemo(() => buildFeedbackMarkdown(json), [json]);
  const dirty = doc.marks.length > 0 && doc !== exportedDoc;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (dialogRef.current?.kind === 'image') URL.revokeObjectURL(dialogRef.current.url);
    };
  }, []);
  // Leaving with marks that haven't been exported asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    // The pointer to the PDF Tool stays until it is dismissed: it carries a link someone may want to follow.
    if (!notice || notice.pdf) return;
    const timer = setTimeout(() => setNotice(null), notice.kind === 'error' ? 8000 : 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  const addFiles = async (incoming: { blob: Blob; name: string }[]) => {
    const named = (file: { blob: Blob; name: string }) => ({ type: file.blob.type, name: file.name });
    const images = incoming.filter(file => isImageFile(named(file)));
    // PDFs are not opened here: the PDF Tool has the page handling they need and exports the same bundle.
    const pdf = incoming.some(file => isPdfFile(named(file)));
    if (!images.length) {
      setNotice(pdf
        ? { kind: 'error', pdf: true, text: 'This tool is for screenshots and images. PDFs are commented in the PDF Tool, which exports the same feedback bundle.' }
        : { kind: 'error', text: 'That file type isn’t supported. Add a PNG, JPEG, WebP or GIF image.' });
      return;
    }
    const room = Math.max(0, MAX_PAGES - docRef.current.pages.length);
    setBusy(images.length > 1 ? `Opening ${images.length} images…` : `Opening ${images[0].name}…`);
    const loaded: PageInfo[] = [];
    const problems: string[] = [];
    for (const file of images.slice(0, room)) {
      try {
        loaded.push(await loadImagePage(file.blob, file.name));
      } catch (error) {
        console.error(error);
        problems.push(`${file.name} couldn’t be opened.`);
      }
    }
    if (!mounted.current) return;
    if (images.length > room) problems.push(`The limit is ${MAX_PAGES} images, so ${images.length - room} ${images.length - room === 1 ? 'was' : 'were'} left out.`);
    setBusy(null);
    if (pdf) setNotice({ kind: 'error', pdf: true, text: `${problems.join(' ')} The PDF was left out: PDFs are commented in the PDF Tool, which exports the same feedback bundle.`.trim() });
    else if (problems.length) setNotice({ kind: 'error', text: problems.join(' ') });
    if (!loaded.length) return;
    const nextInfo = { ...pageInfoRef.current, ...Object.fromEntries(loaded.map(page => [page.id, page])) };
    pageInfoRef.current = nextInfo;
    setPageInfo(nextInfo);
    history.addPages(loaded.map(page => page.id));
    setActivePage(loaded[0].id);
    setSelected(null);
    setZoom(1);
    if (!problems.length && !pdf) setNotice({ kind: 'info', text: `Added ${loaded.length} image${loaded.length === 1 ? '' : 's'}. Nothing was uploaded.` });
  };
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;

  /** Clipboard images arrive nameless (or all called image.png), so each gets its own name. */
  const pastedFiles = (blobs: Blob[]) => blobs.map(blob => {
    const named = blob instanceof File && blob.name && !/^image\.\w+$/i.test(blob.name) ? blob.name : '';
    return { blob, name: named || `pasted-image-${++pasteCount.current}.${blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'}` };
  });

  // Ctrl/Cmd+V anywhere on the page adds an image from the clipboard. Pasting text into a comment is left alone.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (dialogRef.current) return;
      // Text copied from some apps also carries a picture of itself; in a comment field the text is what's wanted.
      if (isTyping(event.target) && event.clipboardData?.types.includes('text/plain')) return;
      const files = Array.from(event.clipboardData?.files ?? []).filter(file => isImageFile(file));
      if (!files.length) return;
      event.preventDefault();
      void addFilesRef.current(pastedFiles(files));
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const pasteFromButton = async () => {
    const blobs = await readClipboardImages();
    if (blobs?.length) void addFiles(pastedFiles(blobs));
    else setNotice({ kind: 'error', text: blobs ? 'There is no image on the clipboard. Copy a screenshot first.' : 'This browser didn’t let the page read the clipboard. Press Ctrl+V (⌘V on a Mac) instead, or open a file.' });
  };
  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDropping(false);
    void addFiles(Array.from(event.dataTransfer.files).map(file => ({ blob: file, name: file.name })));
  };

  const goToPage = (id: string) => {
    if (id === active?.id) return;
    setActivePage(id);
    setSelected(null);
    setZoom(1);
  };
  const selectMark = useCallback((id: string | null) => {
    setSelected(id);
    const mark = id ? docRef.current.marks.find(item => item.id === id) : undefined;
    // Picking a mark on another page (from the list) goes to that page.
    if (mark && mark.pageId !== activeId.current) {
      setActivePage(mark.pageId);
      setZoom(1);
    }
  }, []);
  const selectOnImage = (id: string) => {
    selectMark(id);
    setFocusRequest(current => ({ id, tick: (current?.tick ?? 0) + 1 }));
  };
  /** Scrolls the side panel, and only the side panel, until a mark's list item is in view. Scrolling the window
   *  instead would move the image out from under the pointer in the middle of marking it up. */
  const revealInList = (id: string) => {
    const side = sideRef.current, item = listRef.current?.querySelector(`li[data-mark-id="${id}"]`);
    if (!side || !item) return;
    const row = item.getBoundingClientRect(), box = side.getBoundingClientRect();
    if (row.top < box.top) side.scrollTop -= box.top - row.top + 8;
    else if (row.bottom > box.bottom) side.scrollTop += Math.min(row.bottom - box.bottom + 8, row.top - box.top);
  };
  const focusComment = (id: string) => {
    const field = listRef.current?.querySelector<HTMLTextAreaElement>(`li[data-mark-id="${id}"] textarea`);
    if (!field) return;
    if (sideBySide()) {
      field.focus({ preventScroll: true });
      revealInList(id);
    } else {
      // Under the image on a narrow screen: going to the field is the point, so the page scrolls to it.
      field.focus();
      field.scrollIntoView({ block: 'nearest' });
    }
  };
  const onCreated = (id: string, by: CreatedBy) => {
    const n = docRef.current.marks.length;
    setAnnouncement(`Mark ${n} added.`);
    // With a mouse next to the list, typing the comment is the obvious next step. On a phone the list is below the
    // image, so focus stays put and the bar under the image offers "Comment" instead.
    if (by === 'mouse' && sideBySide()) requestAnimationFrame(() => focusComment(id));
    else setFocusRequest(current => ({ id, tick: (current?.tick ?? 0) + 1 }));
  };
  const deleteMark = (id: string) => {
    const n = doc.marks.findIndex(mark => mark.id === id) + 1;
    commit(current => removeMark(current, id));
    if (selected === id) setSelected(null);
    setAnnouncement(`Mark ${n} deleted. ${doc.marks.length - 1} left.`);
  };
  const moveInList = (id: string, offset: -1 | 1) => {
    const from = doc.marks.findIndex(mark => mark.id === id);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= doc.marks.length) return;
    refocus.current = { id, action: offset < 0 ? 'up' : 'down' };
    commit(current => moveMarkTo(current, from, to));
    setAnnouncement(`Mark ${from + 1} is now mark ${to + 1}.`);
  };
  useEffect(() => {
    const target = refocus.current;
    refocus.current = null;
    if (!target) return;
    const item = listRef.current?.querySelector(`li[data-mark-id="${target.id}"]`);
    const button = item?.querySelector<HTMLButtonElement>(`button[data-action="${target.action}"]:not(:disabled)`) ?? item?.querySelector<HTMLButtonElement>('button[data-action]:not(:disabled)');
    button?.focus();
  }, [doc.marks]);
  // A mark picked on the image is brought into view in the list, when the list is beside the image.
  useEffect(() => {
    if (selected && sideBySide()) revealInList(selected);
  }, [selected]);

  const removeActivePage = () => {
    if (!active) return;
    const count = doc.marks.filter(mark => mark.pageId === active.id).length;
    const neighbour = pages[activeIndex + 1] ?? pages[activeIndex - 1];
    commit(current => removePage(current, active.id));
    setActivePage(neighbour?.id ?? null);
    setSelected(null);
    setZoom(1);
    setNotice({ kind: 'info', text: `Removed page ${activeIndex + 1}${count ? ` and its ${count} mark${count === 1 ? '' : 's'}` : ''}. Undo brings it back.` });
  };
  const startOver = () => {
    rememberTrigger();
    const run = () => {
      pageInfoRef.current = {};
      setPageInfo({});
      history.reset();
      setExportedDoc(EMPTY_DOC);
      setActivePage(null);
      setSelected(null);
      setZoom(1);
    };
    if (!doc.marks.length && !doc.generalComment.trim()) run();
    else setDialog({ kind: 'confirm', title: 'Start over?', body: 'This removes every page, mark and comment. Export first if you want to keep them.', action: 'Remove everything', run });
  };

  // Undo and redo for the marks. Inside a text field the browser's own undo for typing is left alone.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || dialogRef.current || isTyping(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === 'z') { event.preventDefault(); if (event.shiftKey) history.redo(); else history.undo(); }
      else if (key === 'y') { event.preventDefault(); history.redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history.undo, history.redo]);

  // --- Export -------------------------------------------------------------------------------------------------

  const annotatedPng = (page: PageInfo) => {
    const marks = doc.marks.map((mark, i) => ({ mark, n: i + 1 })).filter(item => item.mark.pageId === page.id);
    return renderAnnotated(page, marks, labels, comments);
  };
  const exportName = fileStem(pages[0]?.name ?? 'feedback');
  const run = async (label: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    try {
      await work();
    } catch (error) {
      console.error(error);
      setNotice({ kind: 'error', text: 'That export didn’t work. A very large image can run out of memory: try a smaller one, or export the JSON and Markdown on their own.' });
    } finally {
      if (mounted.current) setBusy(null);
    }
  };
  const downloadZip = () => run('Building the ZIP…', async () => {
    const entries: { name: string; data: Blob | string }[] = [
      { name: 'feedback.md', data: markdown },
      { name: 'feedback.json', data: `${JSON.stringify(json, null, 2)}\n` },
    ];
    // One page at a time, so only one full-resolution canvas exists at any moment.
    for (let i = 0; i < pages.length; i++) entries.push({ name: annotatedFileName(i + 1), data: await annotatedPng(pages[i]) });
    uniqueFileNames(pages.map(page => page.name)).forEach((name, i) => entries.push({ name: `original/${name}`, data: pages[i].blob }));
    downloadBlob(await buildZip(entries), `feedback-${exportName}.zip`);
    setExportedDoc(doc);
    setNotice({ kind: 'info', text: `Saved the ZIP: instructions, JSON, ${pages.length} annotated image${pages.length === 1 ? '' : 's'} and the original${pages.length === 1 ? '' : 's'}.` });
  });
  const downloadPng = () => active && run('Drawing the annotated image…', async () => {
    downloadBlob(await annotatedPng(active), pages.length === 1 ? `${exportName}-annotated.png` : `${exportName}-${annotatedFileName(activeIndex + 1)}`);
  });
  const downloadText = (which: 'json' | 'md') => downloadBlob(
    new Blob([which === 'json' ? `${JSON.stringify(json, null, 2)}\n` : markdown], { type: which === 'json' ? 'application/json' : 'text/markdown;charset=utf-8' }),
    which === 'json' ? 'feedback.json' : 'feedback.md',
  );
  const copyInstructions = async () => {
    rememberTrigger();
    const copied = await copyText(markdown);
    // The copy fallback selects text in a temporary field, which takes focus away from the button: give it back.
    if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true });
    if (copied) setNotice({ kind: 'info', text: 'Copied the instructions. Paste them into your agent’s chat with the annotated image.' });
    else setDialog({ kind: 'text', text: markdown });
  };
  const copyImage = () => {
    if (!active || busy) return;
    rememberTrigger();
    // Started synchronously inside the click, which is what Safari requires for a clipboard write.
    const png = annotatedPng(active);
    png.catch(() => undefined);
    setBusy('Copying the annotated image…');
    copyPngToClipboard(png).then(
      () => setNotice({ kind: 'info', text: `Copied the annotated image${pages.length > 1 ? ` of page ${activeIndex + 1}` : ''}.` }),
      async () => {
        try {
          const blob = await png;
          if (mounted.current) setDialog({ kind: 'image', url: URL.createObjectURL(blob), blob, name: `${exportName}-annotated.png` });
        } catch (error) {
          console.error(error);
          setNotice({ kind: 'error', text: 'The annotated image couldn’t be created. Try a smaller image.' });
        }
      },
    ).finally(() => { if (mounted.current) setBusy(null); });
  };
  const closeDialog = () => {
    if (dialog?.kind === 'image') URL.revokeObjectURL(dialog.url);
    setDialog(null);
  };

  // --- Reordering marks by dragging their grip (the arrow buttons do the same from the keyboard) -----------------

  const draggedRef = useRef<string | null>(null);
  const endMarkDrag = () => { draggedRef.current = null; setDragged(null); setDropTarget(null); };
  const dropPlace = (event: DragEvent<HTMLOListElement>) => {
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('li[data-mark-id]'));
    const row = rows.find(item => event.clientY <= item.getBoundingClientRect().bottom) ?? rows[rows.length - 1];
    if (!row) return null;
    const rect = row.getBoundingClientRect();
    return { id: row.dataset.markId!, place: event.clientY < rect.top + rect.height / 2 ? 'before' as const : 'after' as const };
  };
  const onListDragOver = (event: DragEvent<HTMLOListElement>) => {
    const target = draggedRef.current ? dropPlace(event) : null;
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget(target.id === draggedRef.current ? null : target);
  };
  const onListDrop = (event: DragEvent<HTMLOListElement>) => {
    const source = draggedRef.current;
    const target = source ? dropPlace(event) : null;
    if (!source || !target) return;
    event.preventDefault();
    event.stopPropagation();
    commit(current => reorderMark(current, source, target.id, target.place));
    endMarkDrag();
  };

  const toolHint = TOOLS.find(item => item.id === tool)!.hint;
  const pageNumberOf = (pageId: string) => pages.findIndex(page => page.id === pageId) + 1;

  return <main className="tools-home feedback-home" aria-labelledby="feedback-title">
    <SiteHeader edition="Tools for Humans · 005" />
    <section className="tools-home-content">
      <div className="tools-home-intro fb-intro">
        <span className="tools-home-kicker"><span /> TOOL FOR HUMANS 005 · BROWSER-ONLY · NO UPLOAD</span>
        <h1 id="feedback-title">Show your agent <em>exactly what to change.</em></h1>
        <p>Paste a screenshot or an image your agent produced. Put numbered marks on it, say what you want at each one, and export an annotated image with instructions the agent can follow precisely: where each mark is, and what to do there.</p>
      </div>

      <section className={`fb-tool ${dropping ? 'is-dropping' : ''}`} aria-label="Feedback Markup"
        onDragOver={event => { if (carriesFiles(event.dataTransfer) && !draggedRef.current) { event.preventDefault(); setDropping(true); } }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false); }}
        onDrop={onDrop}>
        <input ref={fileInput} type="file" accept={ACCEPTED_FILES} multiple className="hidden-input" data-testid="input-feedback-files"
          onChange={event => {
            const files = Array.from(event.target.files ?? []).map(file => ({ blob: file as Blob, name: file.name }));
            event.target.value = '';
            if (files.length) void addFiles(files);
          }} />

        {!active ? <div className="fb-empty">
          <span className="fb-empty-icon"><ImagePlus size={22} /></span>
          <h2>Add what the agent made</h2>
          <p>Press <kbd>Ctrl</kbd>+<kbd>V</kbd> (<kbd>⌘</kbd>+<kbd>V</kbd> on a Mac) to paste a screenshot, drop images here, or open them. PNG, JPEG, WebP and GIF work, and several images become separate pages. Have a PDF? <Link href="/pdf">Comment on it in the PDF Tool</Link>, which exports the same bundle.</p>
          <div className="fb-empty-actions">
            <button type="button" className="site-button" onClick={() => fileInput.current?.click()} data-testid="button-feedback-open"><Upload size={15} /> Open images</button>
            <button type="button" className="site-button secondary" onClick={() => void pasteFromButton()} data-testid="button-feedback-paste"><ClipboardPaste size={15} /> Paste from clipboard</button>
          </div>
          {history.canUndo && <button type="button" className="fb-link-button" onClick={history.undo}><Undo2 size={13} /> Undo</button>}
          <p className="fb-private"><LockKeyhole size={13} /> Nothing is uploaded. Files are opened, marked up and exported inside this browser tab.</p>
        </div> : <div className="fb-workspace">
          <div className="fb-main">
            <div className="fb-toolbar" role="group" aria-label="Markup tools">
              {TOOLS.map(item => <button key={item.id} type="button" className={`fb-tool-button ${tool === item.id ? 'is-active' : ''}`} aria-pressed={tool === item.id}
                title={`${item.label} (${item.key})`} onClick={() => setTool(item.id)} data-testid={`feedback-tool-${item.id}`}>{item.icon}<span>{item.label}</span></button>)}
              <span className="fb-rule" aria-hidden="true" />
              <button type="button" className="fb-tool-button icon-only" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!history.canUndo} onClick={history.undo} data-testid="feedback-undo"><Undo2 size={15} /></button>
              <button type="button" className="fb-tool-button icon-only" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!history.canRedo} onClick={history.redo} data-testid="feedback-redo"><Redo2 size={15} /></button>
            </div>

            <FeedbackStage page={active} pageNumber={activeIndex + 1} pageCount={pages.length} doc={doc}
              tool={tool} nextType={nextType} labels={labels} comments={comments} selected={selectedMark?.id ?? null} focusRequest={focusRequest}
              zoom={zoom} onZoom={setZoom} onSelect={selectMark} onTool={setTool} commit={commit} replace={replace} push={push}
              onCreated={onCreated} onEditComment={focusComment}
              onLimit={() => setNotice({ kind: 'error', text: `That is the limit of ${MAX_MARKS} marks. Delete one to add another.` })} />

            {selectedMark ? <div className="fb-selected-bar" data-testid="feedback-selected-bar">
              <TypeGlyph type={selectedMark.type} n={doc.marks.indexOf(selectedMark) + 1} size={24} />
              <span className="fb-selected-text"><b>{KIND_LABELS[selectedMark.kind]} · {TYPE_STYLES[selectedMark.type].label}</b> {selectedMark.comment.trim() || 'No comment yet'}</span>
              <button type="button" className="fb-small-button" onClick={() => focusComment(selectedMark.id)}>Comment</button>
              <button type="button" className="fb-small-button" onClick={() => deleteMark(selectedMark.id)}><Trash2 size={13} /> Delete</button>
              <button type="button" className="fb-icon-button" aria-label="Deselect" onClick={() => setSelected(null)}><X size={15} /></button>
            </div> : <p className="fb-hint">{toolHint}{tool !== 'select' && <span className="fb-hint-touch"> On a touch screen, switch to Select to scroll over the image.</span>}</p>}

            <div className="fb-pages">
              <div className="fb-page-nav">
                <button type="button" className="fb-icon-button" aria-label="Previous page" disabled={activeIndex <= 0} onClick={() => goToPage(pages[activeIndex - 1].id)}><ChevronLeft size={16} /></button>
                <span className="fb-page-count" data-testid="feedback-page-count">Page {activeIndex + 1} / {pages.length}</span>
                <button type="button" className="fb-icon-button" aria-label="Next page" disabled={activeIndex >= pages.length - 1} onClick={() => goToPage(pages[activeIndex + 1].id)}><ChevronRight size={16} /></button>
                <span className="fb-page-name" title={active.name}>{active.name} · {active.width} × {active.height} px</span>
              </div>
              <div className="fb-page-actions">
                <button type="button" className="fb-small-button" onClick={() => fileInput.current?.click()} data-testid="button-feedback-add"><ImagePlus size={13} /> Add image</button>
                <button type="button" className="fb-small-button" onClick={removeActivePage} data-testid="button-feedback-remove-page"><Trash2 size={13} /> Remove page</button>
                <button type="button" className="fb-small-button" onClick={startOver}><RotateCcw size={13} /> Start over</button>
              </div>
              {pages.length > 1 && <ol className="fb-strip" aria-label="Pages">
                {pages.map((page, index) => {
                  const count = doc.marks.filter(mark => mark.pageId === page.id).length;
                  return <li key={page.id}>
                    <button type="button" className={`fb-strip-page ${page.id === active.id ? 'is-active' : ''}`} aria-current={page.id === active.id ? 'page' : undefined}
                      aria-label={`Page ${index + 1}, ${page.name}, ${count} mark${count === 1 ? '' : 's'}`} title={page.name} onClick={() => goToPage(page.id)}>
                      <PageThumb page={page} />
                      <span className="fb-strip-number">{index + 1}</span>
                      {count > 0 && <span className="fb-strip-count">{count}</span>}
                    </button>
                  </li>;
                })}
              </ol>}
            </div>
          </div>

          <aside ref={sideRef} className="fb-side" aria-label="Marks and export">
            <section className="fb-panel">
              <label className="fb-label" htmlFor="fb-general">General comment <em>for the whole thing, optional</em></label>
              <textarea id="fb-general" className="fb-textarea" rows={2} maxLength={MAX_GENERAL_COMMENT} value={doc.generalComment} placeholder="Overall: what works, what doesn’t, what to keep in mind."
                onFocus={history.beginEdit} onBlur={history.endEdit}
                onChange={event => replace(current => ({ ...current, generalComment: event.target.value }))} data-testid="input-feedback-general" />
            </section>

            <section className="fb-panel" aria-labelledby="fb-marks-title">
              <div className="fb-panel-head">
                <h2 id="fb-marks-title">Marks</h2>
                <span className="fb-count" aria-label={`${doc.marks.length} marks`}>{String(doc.marks.length).padStart(2, '0')}</span>
              </div>
              {!doc.marks.length ? <p className="fb-muted">No marks yet. Choose Pin, Box, Circle, Arrow, Freehand or Text note above the image and click or drag on it. Each mark gets the next number.</p>
                : <ol ref={listRef} className="fb-mark-list" onDragOver={onListDragOver} onDrop={onListDrop}
                  onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropTarget(null); }}>
                  {doc.marks.map((mark, index) => {
                    const n = index + 1;
                    const page = pageInfo[mark.pageId];
                    if (!page) return null;
                    const isSelected = mark.id === selectedMark?.id;
                    return <li key={mark.id} data-mark-id={mark.id} data-testid={`feedback-mark-${n}`}
                      className={`fb-mark ${isSelected ? 'is-selected' : ''} ${dragged === mark.id ? 'is-dragging' : ''} ${dropTarget?.id === mark.id ? `drop-${dropTarget.place}` : ''}`}
                      onFocus={() => { if (!isSelected) selectMark(mark.id); }}>
                      <div className="fb-mark-head">
                        <span className="fb-grip" draggable title="Drag to renumber" aria-hidden="true"
                          onDragStart={event => {
                            draggedRef.current = mark.id;
                            setDragged(mark.id);
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData('text/plain', `Mark ${n}`);
                            const row = event.currentTarget.closest('li');
                            if (row) event.dataTransfer.setDragImage(row, 12, 12);
                          }}
                          onDragEnd={endMarkDrag}><GripVertical size={14} /></span>
                        <button type="button" className="fb-mark-number" aria-pressed={isSelected} aria-label={`Select mark ${n} on the image: ${describeMark(mark, n, page)}`}
                          title="Select on the image, then move it with the arrow keys" onClick={() => selectOnImage(mark.id)}><TypeGlyph type={mark.type} n={n} size={30} /></button>
                        <span className="fb-mark-meta">{KIND_LABELS[mark.kind]} · {anchorDescription(mark, page)}{pages.length > 1 ? ` · page ${pageNumberOf(mark.pageId)}` : ''}</span>
                        <span className="fb-mark-actions">
                          <button type="button" className="fb-icon-button" data-action="up" aria-label={`Move mark ${n} up to number ${n - 1}`} title="Move up" disabled={index === 0} onClick={() => moveInList(mark.id, -1)}><ArrowUp size={14} /></button>
                          <button type="button" className="fb-icon-button" data-action="down" aria-label={`Move mark ${n} down to number ${n + 1}`} title="Move down" disabled={index === doc.marks.length - 1} onClick={() => moveInList(mark.id, 1)}><ArrowDown size={14} /></button>
                          <button type="button" className="fb-icon-button" aria-label={`Delete mark ${n}`} title="Delete" onClick={() => deleteMark(mark.id)}><Trash2 size={14} /></button>
                        </span>
                      </div>
                      <div className="fb-types" role="radiogroup" aria-label={`Type of mark ${n}`}>
                        {MARK_TYPES.map(type => <label key={type} className={`fb-type ${mark.type === type ? 'is-on' : ''}`} title={`${TYPE_STYLES[type].meaning} Drawn with a ${TYPE_STYLES[type].pattern}.`}>
                          <input type="radio" name={`fb-type-${mark.id}`} checked={mark.type === type}
                            onChange={() => { commit(current => updateMark(current, mark.id, item => ({ ...item, type }))); setNextType(type); }} />
                          <TypeGlyph type={type} size={15} /><span>{TYPE_STYLES[type].label}</span>
                        </label>)}
                      </div>
                      <textarea className="fb-textarea" rows={2} maxLength={MAX_COMMENT} value={mark.comment} aria-label={`Comment for mark ${n}`}
                        placeholder={mark.kind === 'text' ? 'The note to write on the image' : 'What should the agent do here?'}
                        onFocus={history.beginEdit} onBlur={history.endEdit}
                        onChange={event => replace(current => updateMark(current, mark.id, item => ({ ...item, comment: event.target.value })))} />
                    </li>;
                  })}
                </ol>}
            </section>

            <section className="fb-panel fb-export" aria-labelledby="fb-export-title">
              <div className="fb-panel-head"><h2 id="fb-export-title">Give it to your agent</h2></div>
              {/* While an export runs these are aria-disabled, not disabled: a disabled button would drop keyboard focus. */}
              <div className="fb-export-main">
                <button type="button" className="site-button" aria-disabled={!!busy} onClick={() => { if (!busy) void copyInstructions(); }} data-testid="button-feedback-copy-md"><Copy size={14} /> Copy instructions</button>
                <button type="button" className="site-button secondary" aria-disabled={!!busy} onClick={copyImage} data-testid="button-feedback-copy-image"><Copy size={14} /> Copy annotated image</button>
                <button type="button" className="site-button secondary" aria-disabled={!!busy} onClick={() => void downloadZip()} data-testid="button-feedback-zip"><FileArchive size={14} /> Download everything (ZIP)</button>
              </div>
              <div className="fb-export-more">
                <button type="button" className="fb-small-button" aria-disabled={!!busy} onClick={() => void downloadPng()} data-testid="button-feedback-png"><Download size={13} /> Annotated PNG{pages.length > 1 ? ` (page ${activeIndex + 1})` : ''}</button>
                <button type="button" className="fb-small-button" onClick={() => downloadText('md')} data-testid="button-feedback-md"><Download size={13} /> feedback.md</button>
                <button type="button" className="fb-small-button" onClick={() => downloadText('json')} data-testid="button-feedback-json"><Download size={13} /> feedback.json</button>
              </div>
              <label className="fb-check"><input type="checkbox" checked={labels} onChange={event => setLabels(event.target.checked)} /><span>Write the type next to each number on the image</span></label>
              <label className="fb-check"><input type="checkbox" checked={comments} onChange={event => setComments(event.target.checked)} data-testid="checkbox-feedback-comments" /><span>Write each comment next to its number (long ones are shortened)</span></label>
              <p className="fb-muted">The ZIP holds the instructions, the JSON, an annotated PNG of every page and the original image{pages.length === 1 ? '' : 's'}.</p>
            </section>
          </aside>
        </div>}

        {dropping && <div className="fb-drop" aria-hidden="true"><div><Upload size={22} /><strong>Drop to add</strong><span>PNG, JPEG, WebP or GIF. Nothing is uploaded.</span></div></div>}
      </section>

      <FeedbackDocs />
      <SiteFooter />
    </section>

    <div className="fb-sr-only" role="status" aria-live="polite">{announcement}</div>
    {busy && <div className="fb-toast is-busy" role="status"><span className="fb-spinner" aria-hidden="true" /> {busy}</div>}
    {notice && !busy && <div className={`fb-toast ${notice.kind === 'error' ? 'is-error' : ''}`} role={notice.kind === 'error' ? 'alert' : 'status'} data-testid="feedback-notice">
      <span>{notice.text}{notice.pdf && <> <Link href="/pdf" data-testid="link-feedback-pdf-tool">Open the PDF Tool</Link></>}</span><button type="button" className="fb-icon-button" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={14} /></button>
    </div>}

    {dialog?.kind === 'confirm' && <FeedbackDialog title={dialog.title} onClose={closeDialog} alert returnFocus={trigger.current}>
      <p>{dialog.body}</p>
      <div className="fb-dialog-actions">
        <button type="button" className="site-button secondary" data-autofocus onClick={closeDialog}>Cancel</button>
        <button type="button" className="site-button" onClick={() => { const action = dialog.run; closeDialog(); action(); }}>{dialog.action}</button>
      </div>
    </FeedbackDialog>}
    {dialog?.kind === 'text' && <FeedbackDialog title="Copy the instructions by hand" onClose={closeDialog} wide returnFocus={trigger.current}>
      <p>This browser didn’t let the page write to the clipboard. The text below is selected: press <kbd>Ctrl</kbd>+<kbd>C</kbd> (<kbd>⌘</kbd>+<kbd>C</kbd> on a Mac), or download it as a file.</p>
      <textarea className="fb-textarea fb-copy-text" readOnly rows={12} value={dialog.text} aria-label="Instructions for the agent" data-autofocus
        onFocus={event => event.currentTarget.select()} data-testid="feedback-copy-fallback" />
      <div className="fb-dialog-actions">
        <button type="button" className="site-button secondary" onClick={() => downloadText('md')}><Download size={14} /> Download feedback.md</button>
        <button type="button" className="site-button" onClick={closeDialog}>Done</button>
      </div>
    </FeedbackDialog>}
    {dialog?.kind === 'image' && <FeedbackDialog title="Copy the annotated image by hand" onClose={closeDialog} wide returnFocus={trigger.current}>
      <p>This browser didn’t let the page put an image on the clipboard. Right-click the image (or press and hold it on a touch screen) and choose “Copy image”, or download it.</p>
      <div className="fb-copy-image"><img src={dialog.url} alt="The page with its numbered marks" data-testid="feedback-image-fallback" /></div>
      <div className="fb-dialog-actions">
        <button type="button" className="site-button secondary" data-autofocus onClick={() => downloadBlob(dialog.blob, dialog.name)}><Download size={14} /> Download PNG</button>
        <button type="button" className="site-button" onClick={closeDialog}>Done</button>
      </div>
    </FeedbackDialog>}
  </main>;
}

function Code({ children }: { children: string }) {
  return <pre className="fb-code" tabIndex={0}><code>{children}</code></pre>;
}

// The reference under the tool: how it works and the export formats. Keep in step with seo/feedback.html, which
// crawlers and agents read without JavaScript. The JSON shape documented here is a contract: see feedbackExport.ts.
function FeedbackDocs() {
  return <div className="fb-docs">
    <section aria-labelledby="fb-how-title">
      <div className="fb-docs-head"><span className="category-eyebrow">HOW IT WORKS</span><h2 id="fb-how-title">Three steps, nothing leaves your device.</h2></div>
      <ol className="fb-steps">
        <li><span>01</span><h3>Add the output</h3><p>Paste a screenshot with Ctrl+V, or drop or open PNG, JPEG, WebP or GIF images. Several images become separate pages.</p></li>
        <li><span>02</span><h3>Mark it up</h3><p>Pin, box, circle, arrow, freehand line or a text note. Every mark gets the next number, a comment and a type. Reorder the list to renumber; undo and redo anything.</p></li>
        <li><span>03</span><h3>Hand it over</h3><p>Copy the instructions and the annotated image into your agent’s chat, or download one ZIP with the annotated image, JSON, Markdown and the original image.</p></li>
      </ol>
    </section>

    <section aria-labelledby="fb-types-title">
      <div className="fb-docs-head"><span className="category-eyebrow">MARK TYPES</span><h2 id="fb-types-title">Four types, told apart by shape, line and label.</h2></div>
      <ul className="fb-type-legend">
        {MARK_TYPES.map(type => <li key={type}><TypeGlyph type={type} n={1} size={30} /><div><b><code>{type}</code> · {TYPE_STYLES[type].label}</b><span>{TYPE_STYLES[type].meaning} Drawn with a {TYPE_STYLES[type].pattern}.</span></div></li>)}
      </ul>
    </section>

    <section aria-labelledby="fb-format-title">
      <div className="fb-docs-head"><span className="category-eyebrow">FOR AGENTS / EXPORT FORMAT</span><h2 id="fb-format-title">What the agent receives.</h2></div>
      <div className="fb-format-grid">
        <div>
          <h3>feedback.md: prompt-ready instructions</h3>
          <p>One line per mark in number order, under a short header that explains the conventions. Percentages are measured from the top-left corner of the page: “across” is left to right, “down” is top to bottom.</p>
          <Code>{`# Feedback on homepage.png

2 numbered marks on 1 page. Each number matches the badge
with the same number drawn on the annotated image
(page-1-annotated.png).

## Marks
1. [fix] Upper left, box at 12%-34% across, 8%-15% down (page 1): The title is misspelled.
2. [keep] Lower right, point at 81% across, 77% down (page 1): This chart is right, leave it.`}</Code>
          <h3>page-N-annotated.png</h3>
          <p>Each page at its own resolution with the numbered marks drawn on it. Marks are sized to the image, so the numbers stay readable when a large screenshot is scaled down. Images above 16 megapixels are scaled to fit that limit.</p>
          <h3>The ZIP</h3>
          <p><code>feedback.md</code>, <code>feedback.json</code>, one <code>page-N-annotated.png</code> per page, and the untouched originals under <code>original/</code>.</p>
        </div>
        <div>
          <h3>feedback.json: schema version 1</h3>
          <Code>{`{
  "version": 1,
  "source": {
    "name": "homepage.png",
    "kind": "image",            // "image" here; "pdf" from the PDF Tool
    "pages": [{
      "index": 1,               // page number, from 1
      "width": 1440, "height": 900,   // page pixels
      "name": "homepage.png",   // file the page came from
      "annotated": "page-1-annotated.png"
    }]
  },
  "generalComment": "Overall the layout works.",
  "marks": [{
    "n": 1,                     // the number on the badge
    "page": 1,                  // source.pages[].index
    "kind": "rect",             // pin | rect | ellipse | arrow | stroke | text
    "type": "fix",              // fix | question | remove | keep
    "comment": "The title is misspelled.",
    "anchor": "upper left",
    "box": { "x": 173, "y": 72, "width": 317, "height": 63 },
    "boxNormalized": { "x": 0.12, "y": 0.08, "width": 0.22, "height": 0.07 }
    // arrow and stroke also carry points and pointsNormalized
  }]
}`}</Code>
          <ul className="fb-field-list">
            <li><code>box</code> is in whole pixels of the page, origin at the top-left corner, x to the right and y down. <code>boxNormalized</code> is the same box as 0–1 fractions of the page’s width and height, so it still holds if the image is resized.</li>
            <li>A <code>pin</code> is a zero-size box at its point. For a <code>text</code> note the comment is the text written on the image.</li>
            <li><code>points</code> / <code>pointsNormalized</code>: for an <code>arrow</code>, two points, tail then head (it points at the last one). For a <code>stroke</code>, the freehand line simplified to at most 48 points.</li>
            <li><code>anchor</code> names where the mark is: a cell of a 3 × 3 grid (“upper left”, “centre”, “lower right”…), a band or side when it spans most of the page (“upper band, full width”), or “most of the page”. An arrow is described by its head.</li>
            <li>The <Link href="/pdf">PDF Tool</Link> exports its comments in this same format, with <code>source.kind</code> set to <code>"pdf"</code>. A page may then carry <code>"unit": "pt"</code>, meaning its sizes and boxes are in PDF points rather than pixels; the normalised values read the same either way.</li>
            <li>Fields may be added in later versions; none of these will be renamed or removed without a new <code>version</code>.</li>
          </ul>
        </div>
      </div>
    </section>

    <ToolFaq route="feedback">
      <FaqItem q="How large can the images be?"><p>The on-screen page is capped at 8 megapixels and the annotated PNG at 16. Only the page you are looking at is held as pixels, and up to {MAX_PAGES} images fit in one bundle.</p></FaqItem>
      <FaqItem q="Does an AI model look at my screenshot?"><p>The anchor words and coordinates are computed from the geometry. Nothing is sent to an AI service; you decide which agent gets the result.</p></FaqItem>
    </ToolFaq>
  </div>;
}
