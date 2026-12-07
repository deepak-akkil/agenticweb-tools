import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react';
import { Eraser, FileCode2, FileDown, FileText, ImagePlus, LockKeyhole, Maximize2, Minimize2, PanelLeft, Printer, SlidersHorizontal, Upload, X } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { carriesFiles } from '@/studio/fileDrag';
import { buildDocx, imagesToRasterize, type DocxImage } from './markdownDocx';
import { buildHtmlDocument } from './markdownHtml';
import { fileBaseName, imageKey, listImages, parseMarkdown, safeDataImage, type MarkdownDocument } from './markdownModel';
import { DEFAULT_OPTIONS, FONTS, FONT_SIZES, MARGINS, PAGE_SIZES, STYLE_IDS, normalizeColor, normalizeOptions, type ExportOptions } from './markdownOptions';
import { STYLES } from './markdownStyles';
import { SAMPLE_MARKDOWN } from './sample';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import './markdown.css';

// Markdown to Word, PDF and HTML, entirely in this tab. Nothing is read from the URL and nothing is sent anywhere:
// there is no fetch in this tool, the preview frame can't make one either, and remote images stay links unless
// the person asks for them to be loaded.

type AttachedImage = { key: string; name: string; src: string; bytes: number };
type Notice = { kind: 'info' | 'error'; text: string } | null;

const DRAFT_KEY = 'ab-markdown-draft';
const OPTIONS_KEY = 'ab-markdown-options';
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGES = 40;
const TEXT_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkd', 'txt'];
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml',
};
const EMPTY_DOCUMENT: MarkdownDocument = { blocks: [], title: '' };
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// Session storage can be blocked or full; the tool works the same without it, the text just isn't kept over a reload.
function readSession(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
function writeSession(key: string, value: string | null) {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch { /* not kept */ }
}
function storedOptions(): ExportOptions {
  try { return normalizeOptions(JSON.parse(readSession(OPTIONS_KEY) ?? 'null')); } catch { return DEFAULT_OPTIONS; }
}

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
const isTextFile = (file: File) => TEXT_EXTENSIONS.includes(extensionOf(file.name)) || file.type === 'text/markdown' || file.type === 'text/plain';
const imageTypeOf = (file: File) => IMAGE_TYPES[extensionOf(file.name)] ?? (Object.values(IMAGE_TYPES).includes(file.type) ? file.type : null);
const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 1024 * 1024 ? 2 : 1)} MB`;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** Hands a file to the browser's downloader. The object URL is revoked once the download has had time to start. */
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Word holds PNG, JPEG, GIF and BMP. Anything else the browser can draw (WebP, AVIF, SVG) is redrawn on a canvas
 * and saved as PNG. An image that can't be drawn is left out of the map, and the Word file gets its alt text.
 * An SVG loaded this way is a picture only: the browser runs no script in it and loads nothing it refers to.
 */
async function rasterizeImages(sources: string[]): Promise<Map<string, DocxImage>> {
  const drawn = new Map<string, DocxImage>();
  for (const src of sources) {
    try {
      const image = new Image();
      image.src = src;
      await image.decode();
      // An SVG with no size of its own reports zero.
      const width = image.naturalWidth || 600, height = image.naturalHeight || 400;
      const scale = Math.min(1, 4000 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (!context) continue;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      if (blob) drawn.set(src, { type: 'png', data: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
    } catch { /* left out */ }
  }
  return drawn;
}

export default function MarkdownTool() {
  const [text, setText] = useState(() => readSession(DRAFT_KEY) ?? '');
  // The preview follows the text a moment later, so typing in a long document stays quick.
  const [previewText, setPreviewText] = useState(text);
  const [options, setOptions] = useState(storedOptions);
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [remoteImages, setRemoteImages] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [dropping, setDropping] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const printFrame = useRef<HTMLIFrameElement | null>(null);
  // Full-screen reading mode: the preview is the page, the editor and the options fold away.
  const [viewer, setViewer] = useState(false);
  const [showEditor, setShowEditor] = useState(true);
  const [showOptions, setShowOptions] = useState(false);
  const bench = useRef<HTMLElement>(null);
  const optionsToggle = useRef<HTMLButtonElement>(null);
  const viewerToggle = useRef<HTMLButtonElement>(null);
  const wasViewer = useRef(false);
  const nativeFullscreen = useRef(false);
  const printing = useRef(false);

  useDocumentMeta({
    // Keep in step with the static head in seo/markdown.html (tests/landing-seo.test.cjs compares them).
    title: 'Free Markdown to Word & PDF Converter · AgenticWeb.Tools',
    description: 'Free Markdown to PDF and Word converter that runs in your browser: paste Markdown from ChatGPT or Claude and download a .docx, PDF or HTML file. No upload.',
    canonicalPath: '/markdown',
    image: '/og-markdown.png',
    imageAlt: 'AgenticWeb.Tools Markdown to Word and PDF: Markdown on the left, the formatted document on the right, and Word, PDF and HTML download buttons.',
    shareTitle: 'Turn Markdown from ChatGPT or Claude into Word or PDF, free',
    shareDescription: 'Paste Markdown and download a styled Word document, a PDF or an HTML file: four document styles, optional contents and page numbers. Free, in your browser.',
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setPreviewText(text);
      writeSession(DRAFT_KEY, text || null);
    }, 250);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => { writeSession(OPTIONS_KEY, JSON.stringify(options)); }, [options]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.kind === 'error' ? 9000 : 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => () => { printFrame.current?.remove(); }, []);

  const exitViewer = () => {
    setViewer(false);
    setShowOptions(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  const enterViewer = () => {
    // Side by side where there is room; on a phone the document comes first and the editor is one tap away.
    setShowEditor(window.matchMedia('(min-width: 900px)').matches);
    setShowOptions(false);
    setViewer(true);
    // The Fullscreen API where the browser has it for elements (iPhones have none). The fixed, full-viewport
    // layout is applied either way, so the mode works the same without it.
    const element = bench.current;
    if (element?.requestFullscreen && document.fullscreenEnabled) void element.requestFullscreen().catch(() => undefined);
  };
  useEffect(() => {
    if (!viewer) return;
    nativeFullscreen.current = !!document.fullscreenElement;
    // Escape in real full screen is handled by the browser, which only tells us through this event. A print
    // dialog also ends full screen in some browsers; that is not the person leaving, so the mode stays on.
    const onFullscreenChange = () => {
      if (document.fullscreenElement) nativeFullscreen.current = true;
      else if (nativeFullscreen.current) {
        nativeFullscreen.current = false;
        if (!printing.current) { setViewer(false); setShowOptions(false); }
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (showOptions) { setShowOptions(false); optionsToggle.current?.focus(); } else exitViewer();
    };
    // The page behind must not scroll while the tool covers it (it is also inert: see the wrappers in the markup).
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('keydown', onKey);
    return () => {
      root.style.overflow = overflow;
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('keydown', onKey);
    };
  }, [viewer, showOptions]);
  // Entering or leaving, by the button, Escape or the browser's own full-screen exit, focus lands on the one
  // control that is there in both states. Without this, leaving while focus is on a viewer-only button drops it.
  useEffect(() => {
    if (viewer !== wasViewer.current) viewerToggle.current?.focus();
    wasViewer.current = viewer;
  }, [viewer]);

  const imageMap = useMemo(() => new Map(images.map(image => [image.key, image.src])), [images]);
  const parse = (markdown: string) => parseMarkdown(markdown, { images: imageMap });
  const preview = useMemo(() => {
    try {
      return { doc: parseMarkdown(previewText, { images: imageMap }), failed: false };
    } catch (error) {
      console.error(error);
      return { doc: EMPTY_DOCUMENT, failed: true };
    }
  }, [previewText, imageMap]);
  const previewHtml = useMemo(() => buildHtmlDocument(preview.doc, options, { mode: 'preview', remoteImages }), [preview.doc, options, remoteImages]);
  const pictures = useMemo(() => listImages(preview.doc), [preview.doc]);
  const remoteCount = pictures.filter(image => image.kind === 'remote').length;
  // Local files the Markdown names that haven't been attached (an unusable address has no name and isn't listed).
  const missing = [...new Set(pictures.filter(image => image.kind === 'missing' && image.src).map(image => image.src))];
  const empty = !text.trim();
  const baseName = fileBaseName(preview.doc.title || options.title);

  const setOption = <K extends keyof ExportOptions>(key: K, value: ExportOptions[K]) => setOptions(current => ({ ...current, [key]: value }));

  const replaceText = (next: string, source: string) => {
    if (text.trim() && text !== next && text !== SAMPLE_MARKDOWN && !window.confirm(`Replace the text in the editor with ${source}?`)) return false;
    setText(next);
    setPreviewText(next);
    return true;
  };

  const addFiles = async (files: File[]) => {
    const problems: string[] = [];
    const textFile = files.find(isTextFile);
    const imageFiles = files.filter(file => !isTextFile(file) && imageTypeOf(file));
    for (const file of files) if (!isTextFile(file) && !imageTypeOf(file)) problems.push(`${file.name} isn’t a Markdown, text or image file.`);

    let nextText: string | null = null;
    if (textFile) {
      if (textFile.size > MAX_TEXT_BYTES) problems.push(`${textFile.name} is larger than ${megabytes(MAX_TEXT_BYTES)}.`);
      else {
        try {
          // File.text() reads UTF-8; a byte-order mark is not part of the document.
          const content = (await textFile.text()).replace(/^\u{feff}/u, '');
          if (replaceText(content, textFile.name)) nextText = content;
        } catch { problems.push(`${textFile.name} couldn’t be read.`); }
      }
    }

    const added: AttachedImage[] = [];
    for (const file of imageFiles) {
      if (images.length + added.length >= MAX_IMAGES) { problems.push(`Only ${MAX_IMAGES} images can be attached.`); break; }
      if (file.size > MAX_IMAGE_BYTES) { problems.push(`${file.name} is larger than ${megabytes(MAX_IMAGE_BYTES)}.`); continue; }
      try {
        const src = safeDataImage(`data:${imageTypeOf(file)};base64,${toBase64(new Uint8Array(await file.arrayBuffer()))}`);
        if (!src) { problems.push(`${file.name} couldn’t be read as an image.`); continue; }
        added.push({ key: imageKey(file.name), name: file.name, src, bytes: file.size });
      } catch { problems.push(`${file.name} couldn’t be read.`); }
    }
    if (added.length) {
      setImages(current => [...current.filter(image => !added.some(item => item.key === image.key)), ...added]);
      // An image the Markdown doesn't mention yet is added at the end, so it shows up straight away.
      const base = nextText ?? text;
      const named = new Set(listImages(parseMarkdown(base)).map(image => imageKey(image.src)));
      const lines = added.filter(image => !named.has(image.key)).map(image => `![${image.name.replace(/\.[a-z0-9]+$/i, '')}](<${image.name.replace(/[<>]/g, '')}>)`);
      if (lines.length) setText(`${base.replace(/\s+$/, '')}${base.trim() ? '\n\n' : ''}${lines.join('\n\n')}\n`);
    }
    if (problems.length) setNotice({ kind: 'error', text: problems.join(' ') });
    else if (added.length) setNotice({ kind: 'info', text: `Attached ${added.length} image${added.length === 1 ? '' : 's'}. They stay in this tab and are embedded in every export.` });
  };

  const onFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length) void addFiles(files);
  };
  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDropping(false);
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length) void addFiles(files);
  };
  // A screenshot pasted into the editor is attached like a dropped file. Pasted text is left to the browser.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files || []).filter(file => imageTypeOf(file));
    if (!files.length) return;
    event.preventDefault();
    const stamp = Date.now().toString(36);
    void addFiles(files.map((file, index) => new File([file], /^image\.[a-z]+$/i.test(file.name) || !file.name ? `pasted-${stamp}${index ? `-${index}` : ''}.${extensionOf(file.name) || 'png'}` : file.name, { type: file.type })));
  };

  const clearAll = () => {
    if (!empty && text !== SAMPLE_MARKDOWN && !window.confirm('Clear the editor and the attached images?')) return;
    setText('');
    setPreviewText('');
    setImages([]);
    writeSession(DRAFT_KEY, null);
    editor.current?.focus();
  };

  const run = async (label: string, work: () => Promise<string>) => {
    if (busy) return;
    setBusy(label);
    try {
      setNotice({ kind: 'info', text: await work() });
    } catch (error) {
      console.error(error);
      setNotice({ kind: 'error', text: 'That export failed. Nothing was sent anywhere; try again, or download the HTML file instead.' });
    } finally {
      setBusy(null);
    }
  };

  const exportWord = () => run('Building the Word document…', async () => {
    const doc = parse(text);
    const redraw = imagesToRasterize(doc);
    const drawn = await rasterizeImages(redraw);
    const bytes = await buildDocx(doc, options, drawn);
    download(new Blob([bytes as BlobPart], { type: DOCX_TYPE }), `${fileBaseName(doc.title || options.title)}.docx`);
    const kinds = listImages(doc);
    const notes = [
      kinds.some(image => image.kind === 'remote') ? 'Remote images became links.' : '',
      redraw.length > drawn.size || kinds.some(image => image.kind === 'missing') ? 'Images that couldn’t be embedded show their alt text.' : '',
    ].filter(Boolean);
    return `Saved the Word document. ${notes.join(' ')}`.trim();
  });

  const exportHtml = () => run('Building the HTML file…', async () => {
    const doc = parse(text);
    download(new Blob([buildHtmlDocument(doc, options, { mode: 'file', remoteImages })], { type: 'text/html;charset=utf-8' }), `${fileBaseName(doc.title || options.title)}.html`);
    return 'Saved the HTML file. It is one self-contained file with the styles inside.';
  });

  const printPdf = () => {
    if (busy) return;
    let doc: MarkdownDocument;
    try {
      doc = parse(text);
    } catch (error) {
      console.error(error);
      setNotice({ kind: 'error', text: 'This Markdown couldn’t be read, so there is nothing to print.' });
      return;
    }
    const name = fileBaseName(doc.title || options.title);
    printFrame.current?.remove();
    const frame = document.createElement('iframe');
    // The print frame holds the same untrusted document as the preview, and it must not run script either.
    //   - no allow-scripts: nothing in the frame can execute, whatever the document contains (its own
    //     Content-Security-Policy forbids script as well, and the markup has no script to begin with).
    //   - allow-modals: without it the browser silently ignores print() for a sandboxed frame.
    //   - allow-same-origin: this page calls frame.contentWindow.print(), and a frame with an opaque origin
    //     refuses that call from outside. With scripts off, sharing the origin gives the document no power:
    //     there is no code in it to read storage, cookies or this page. (The dangerous pair is allow-scripts
    //     together with allow-same-origin, which lets a frame remove its own sandbox.)
    // Nothing else is granted: no forms, no popups, no top navigation, no downloads.
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.title = 'Document being printed';
    frame.className = 'md-print-frame';
    frame.srcdoc = buildHtmlDocument(doc, options, { mode: 'print', remoteImages });
    // Browsers suggest the PDF's file name from a page title: some use the frame's, some this page's. The frame
    // has the right one already; this page borrows it until the dialog closes.
    const pageTitle = document.title;
    let restored = false;
    const restore = () => { if (!restored) { restored = true; printing.current = false; document.title = pageTitle; } };
    printing.current = true;
    frame.onload = () => {
      const target = frame.contentWindow;
      if (!target) return;
      try {
        document.title = name;
        target.addEventListener('afterprint', restore);
        target.focus();
        target.print();
        // print() returns when the dialog closes in desktop browsers; where it returns at once, give the dialog time to open.
        setTimeout(restore, 1500);
      } catch (error) {
        restore();
        console.error(error);
        setNotice({ kind: 'error', text: 'This browser wouldn’t open its print dialog. Download the HTML file, open it, and print that to PDF instead.' });
      }
    };
    printFrame.current = frame;
    document.body.appendChild(frame);
    setNotice({ kind: 'info', text: 'In the print dialog choose “Save as PDF” as the destination. Paper size and margins come from the options here.' });
  };

  return <main className="tools-home md-home" aria-labelledby="md-title">
    {/* While the tool is full screen the rest of the page is inert: Tab stays inside it and screen readers see only it. */}
    <div className="md-outside" inert={viewer}><SiteHeader edition="Tools for Humans · 003" /></div>
    <section className="tools-home-content">
      <div className="tools-home-intro md-intro" inert={viewer}>
        <span className="tools-home-kicker"><span /> TOOL FOR HUMANS 003 · NO UPLOAD</span>
        <h1 id="md-title">Markdown in.<br /><em>Word or PDF</em> out.</h1>
        <p>AI agents write Markdown; the people you send it to want a document. Paste what the agent wrote and download a Word file with real headings, lists, tables and links, a PDF, or a single HTML file. It all happens in this browser tab: nothing is uploaded.</p>
      </div>

      <section ref={bench} className={`md-bench ${dropping ? 'is-dropping' : ''} ${viewer ? 'is-viewer' : ''} ${viewer && showEditor ? 'editor-open' : ''} ${viewer && showOptions ? 'options-open' : ''}`} aria-label="Markdown converter"
        onDragOver={event => { if (carriesFiles(event.dataTransfer)) { event.preventDefault(); setDropping(true); } }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false); }}
        onDrop={onDrop}>
        <input ref={fileInput} type="file" accept=".md,.markdown,.mdown,.mkd,.txt,text/markdown,text/plain" className="hidden-input" tabIndex={-1} aria-hidden="true" onChange={onFileInput} data-testid="input-markdown-file" />
        <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif,image/svg+xml" multiple className="hidden-input" tabIndex={-1} aria-hidden="true" onChange={onFileInput} data-testid="input-markdown-images" />

        <div className="md-toolbar">
          <div className="md-toolbar-group md-input-group" role="group" aria-label="Input">
            <button type="button" className="md-tool" onClick={() => fileInput.current?.click()} data-testid="button-open-markdown"><Upload size={14} aria-hidden="true" /> Open file</button>
            <button type="button" className="md-tool" onClick={() => imageInput.current?.click()} data-testid="button-add-images"><ImagePlus size={14} aria-hidden="true" /> Add images</button>
            <button type="button" className="md-tool" onClick={() => replaceText(SAMPLE_MARKDOWN, 'the sample document')} data-testid="button-load-sample"><FileText size={14} aria-hidden="true" /> Sample</button>
            <button type="button" className="md-tool" onClick={clearAll} disabled={empty && !images.length} data-testid="button-clear-markdown"><Eraser size={14} aria-hidden="true" /> Clear</button>
          </div>
          <div className="md-toolbar-group md-view-group" role="group" aria-label="Look and view">
            <label className="md-style-pick">
              <span>Style</span>
              <select value={options.style} title={STYLES[options.style].blurb} onChange={event => setOption('style', event.target.value as ExportOptions['style'])} data-testid="select-style">
                {STYLE_IDS.map(id => <option key={id} value={id}>{STYLES[id].label}</option>)}
              </select>
            </label>
            {viewer && <button type="button" className="md-tool" aria-pressed={showEditor} onClick={() => setShowEditor(!showEditor)} data-testid="button-toggle-editor"><PanelLeft size={14} aria-hidden="true" /> Editor</button>}
            {viewer && <button type="button" ref={optionsToggle} className="md-tool" aria-pressed={showOptions} aria-controls="md-options" onClick={() => setShowOptions(!showOptions)} data-testid="button-toggle-options"><SlidersHorizontal size={14} aria-hidden="true" /> Options</button>}
            <button type="button" ref={viewerToggle} className="md-tool" aria-pressed={viewer} title={viewer ? 'Leave full screen (Esc)' : 'Read and export in full screen'} onClick={viewer ? exitViewer : enterViewer} data-testid="button-fullscreen">
              {viewer ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />} {viewer ? 'Exit full screen' : 'Full screen'}
            </button>
          </div>
          <div className="md-toolbar-group md-export" role="group" aria-label="Export">
            <button type="button" className="site-button" onClick={() => void exportWord()} disabled={empty || !!busy} data-testid="button-export-docx"><FileDown size={14} aria-hidden="true" /> Word (.docx)</button>
            <button type="button" className="site-button secondary" onClick={printPdf} disabled={empty || !!busy} data-testid="button-export-pdf"><Printer size={14} aria-hidden="true" /> PDF</button>
            <button type="button" className="site-button secondary" onClick={() => void exportHtml()} disabled={empty || !!busy} data-testid="button-export-html"><FileCode2 size={14} aria-hidden="true" /> HTML</button>
          </div>
        </div>

        <div className="md-panes">
          <div className="md-pane md-editor-pane">
            <label className="md-pane-label" htmlFor="md-editor">Markdown <em>paste, type, or drop a .md or .txt file</em></label>
            <textarea id="md-editor" ref={editor} className="md-editor" value={text} spellCheck={false} autoCapitalize="off" autoCorrect="off"
              placeholder={'# Paste the Markdown your agent wrote\n\nOr drop a .md file here. Images can be dropped too.'}
              aria-describedby="md-storage-note" onChange={event => setText(event.target.value)} onPaste={onPaste} data-testid="input-markdown" />
          </div>
          <div className="md-pane md-preview-pane">
            <span className="md-pane-label" id="md-preview-label">Preview <em>links don’t open here</em></span>
            {/* sandbox="" is the strictest setting: no scripts, no forms, no popups, no navigation of this page, and an
                origin of its own, so the agent-written document can show itself and do nothing else. The document also
                carries a Content-Security-Policy with default-src 'none' (see markdownHtml.ts). */}
            <iframe className="md-preview" sandbox="" srcDoc={previewHtml} title="Preview of the converted document" aria-labelledby="md-preview-label" referrerPolicy="no-referrer" data-testid="frame-markdown-preview" />
          </div>
        </div>
        {dropping && <div className="md-drop-hint" aria-hidden="true">Drop a Markdown file to open it, or images to attach them</div>}

        <p className="md-note" id="md-storage-note"><LockKeyhole size={12} aria-hidden="true" /> The text is kept in this tab’s session storage so a reload doesn’t lose it. Closing the tab or pressing Clear removes it. Attached images are held in memory only.</p>

        <div className="md-status" aria-live="polite">
          {busy && <p className="md-message">{busy}</p>}
          {preview.failed && <p className="md-message error" role="alert">This Markdown couldn’t be read. Check for extremely deep nesting, or try a smaller part of it.</p>}
          {notice && <p className={`md-message ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : undefined}>
            <span>{notice.text}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={13} /></button>
          </p>}
          {missing.length > 0 && <p className="md-message">Not attached yet: <b>{missing.slice(0, 6).join(', ')}</b>{missing.length > 6 ? ` and ${missing.length - 6} more` : ''}. Add the image file{missing.length === 1 ? '' : 's'} with the same name to embed {missing.length === 1 ? 'it' : 'them'}.</p>}
          {remoteCount > 0 && !remoteImages && <p className="md-message">{remoteCount} remote image{remoteCount === 1 ? ' is' : 's are'} shown as a link, because loading {remoteCount === 1 ? 'it' : 'them'} would contact another server.</p>}
        </div>

        {images.length > 0 && <ul className="md-images" aria-label="Attached images">
          {images.map(image => <li key={image.key}>
            <img src={image.src} alt="" />
            <span>{image.name}<small>{megabytes(image.bytes)}</small></span>
            <button type="button" aria-label={`Remove ${image.name}`} onClick={() => setImages(current => current.filter(item => item.key !== image.key))}><X size={13} /></button>
          </li>)}
        </ul>}

        <fieldset className="md-options" id="md-options">
          <legend>Document options <em>used by Word, PDF and HTML</em></legend>
          <p className="md-style-blurb"><b>{STYLES[options.style].label}.</b> {STYLES[options.style].blurb}</p>
          <label className="md-field">
            <span>Page size</span>
            <select value={options.pageSize} onChange={event => setOption('pageSize', event.target.value as ExportOptions['pageSize'])} data-testid="select-page-size">
              {Object.entries(PAGE_SIZES).map(([value, size]) => <option key={value} value={value}>{size.label}</option>)}
            </select>
          </label>
          <label className="md-field">
            <span>Margins</span>
            <select value={options.margins} onChange={event => setOption('margins', event.target.value as ExportOptions['margins'])} data-testid="select-margins">
              {Object.entries(MARGINS).map(([value, margin]) => <option key={value} value={value}>{margin.label}</option>)}
            </select>
          </label>
          <label className="md-field">
            <span>Font</span>
            <select value={options.font} onChange={event => setOption('font', event.target.value as ExportOptions['font'])} data-testid="select-font">
              <option value="auto">Style default ({FONTS[STYLES[options.style].font].word})</option>
              {Object.entries(FONTS).map(([value, font]) => <option key={value} value={value}>{font.label}</option>)}
            </select>
          </label>
          <label className="md-field">
            <span>Text size</span>
            <select value={options.fontSize} onChange={event => setOption('fontSize', Number(event.target.value))} data-testid="select-font-size">
              {FONT_SIZES.map(size => <option key={size} value={size}>{size} pt</option>)}
            </select>
          </label>
          <div className="md-field">
            <span id="md-accent-label">Accent colour</span>
            <div className="md-accent">
              <input type="color" aria-labelledby="md-accent-label" value={'#' + (options.accent || STYLES[options.style].accent).toLowerCase()} onChange={event => setOption('accent', normalizeColor(event.target.value))} data-testid="input-accent" />
              <button type="button" className="md-tool" disabled={!options.accent} onClick={() => setOption('accent', '')} data-testid="button-accent-reset">Style colour</button>
            </div>
          </div>
          <label className="md-field md-field-wide">
            <span>Title <em>optional · document properties</em></span>
            <input value={options.title} maxLength={200} placeholder={preview.doc.title || 'Defaults to the first heading'} onChange={event => setOption('title', event.target.value)} data-testid="input-document-title" />
          </label>
          <label className="md-field">
            <span>Author <em>optional</em></span>
            <input value={options.author} maxLength={200} autoComplete="name" onChange={event => setOption('author', event.target.value)} data-testid="input-document-author" />
          </label>
          <label className="md-check">
            <input type="checkbox" checked={options.toc} onChange={event => setOption('toc', event.target.checked)} data-testid="input-toc" />
            <span>Table of contents after the title, when there are three or more section headings. In Word it is a real contents field: “Update field” adds page numbers.</span>
          </label>
          <label className="md-check">
            <input type="checkbox" checked={options.pageNumbers} onChange={event => setOption('pageNumbers', event.target.checked)} data-testid="input-page-numbers" />
            <span>Page numbers at the foot of each page.</span>
          </label>
          <label className="md-check">
            <input type="checkbox" checked={options.headerTitle} onChange={event => setOption('headerTitle', event.target.checked)} data-testid="input-header-title" />
            <span>Document title at the head of each page. Both are real headers and footers in Word; in the PDF they appear in browsers that print page-margin boxes (Chrome and Edge do).</span>
          </label>
          <label className="md-check">
            <input type="checkbox" checked={remoteImages} onChange={event => setRemoteImages(event.target.checked)} data-testid="input-remote-images" />
            <span>Load remote <code>https</code> images in the preview, the PDF and the HTML file. Off, nothing is requested from other servers and they appear as links. Word files always get a link.</span>
          </label>
          <p className="md-filename">Files are named after the first heading: <code>{baseName}.docx</code>, <code>.pdf</code>, <code>.html</code></p>
        </fieldset>
      </section>

      <ToolFaq route="markdown" inert={viewer}>
        <FaqItem q="Can I change how the document looks?"><p>Modern, Report, Technical and Plain dress the same document: headings, a title, tables, quotes and code. One definition drives the preview, the PDF, the HTML file and the Word file, where it becomes real Word styles you can restyle. Pick an accent colour, add a contents list, page numbers and a running title.</p></FaqItem>
        <FaqItem q="Is there a full-screen view?"><p>The Full screen button turns the tool into a document viewer: the page as a sheet of paper, the editor beside it or folded away, the style and the Word, PDF and HTML buttons always at the top. Esc leaves.</p></FaqItem>
        <FaqItem q="Which Markdown features are converted?"><p>Headings, bold, italic, strikethrough, inline code, links, nested ordered and bulleted lists, task lists, blockquotes, fenced code, tables with alignment, rules, line breaks and images.</p></FaqItem>
        <FaqItem q="How do I get a clean PDF?"><p>The PDF button opens the print dialog on the same document; choose “Save as PDF”. Headings stay with the text after them, and table rows and code lines aren’t cut in two. For a clean page, turn off the dialog’s headers and footers.</p></FaqItem>
        <FaqItem q="Is my document private?"><p>No account, no upload, no tracking of what you paste, and no AI model. Converting sends nothing anywhere, and the document styles use fonts already on your device: the tool itself fetches nothing but its own code.</p></FaqItem>
      </ToolFaq>
      <div className="md-outside" inert={viewer}><SiteFooter /></div>
    </section>
  </main>;
}
