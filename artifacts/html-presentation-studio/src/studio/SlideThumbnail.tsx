import { useEffect, useMemo, useRef, useState } from 'react';
import { readEmbeddedSlides } from './embeddedSlides';
import { buildPreview, mentionsFile, pageParts, parseHtml, serializeHtml, slideElements, type StudioFile, type StudioFiles } from './preview';
import './mediaTableDesign.css';

type Props = { files: StudioFiles; page: string; width: number; height: number };

function withoutInteractiveBridge(html: string) {
  const doc = parseHtml(html);
  doc.querySelectorAll('script[data-studio-bridge]').forEach(script => script.remove());
  return serializeHtml(doc);
}

/**
 * What a thumbnail is drawn from: its own slide, the rest of its file around the slides, and the other project
 * files. A thumbnail is rebuilt only when one of these changes, so editing one slide of a large deck does not
 * rebuild every other thumbnail (each a frame carrying the deck's media).
 */
type Signature = { slide: string; shell: string; assets: StudioFiles; styles: () => string };

const fileParts = new Map<string, { file: StudioFile; shell: string; slides: string[] }>();
/** A file split into its slides and what surrounds them. Parsed once per version of the file. */
function partsOf(files: StudioFiles, path: string) {
  const file = files[path];
  let parts = fileParts.get(path);
  if (!parts || parts.file !== file) {
    const text = file?.text || '';
    const embedded = readEmbeddedSlides(text);
    if (embedded) parts = { file, shell: '', slides: embedded.slides.map(slide => slide.html) };
    else {
      const doc = parseHtml(text), slides = slideElements(doc);
      const own = slides.map(slide => slide.outerHTML);
      for (const slide of slides) slide.replaceChildren();
      parts = { file, shell: slides.length ? doc.documentElement.outerHTML : text, slides: own };
    }
    for (const known of Array.from(fileParts.keys())) if (!files[known]) fileParts.delete(known);
    fileParts.set(path, parts);
  }
  return parts;
}

const assetLists = new WeakMap<StudioFiles, { assets: StudioFiles; styles: () => string }>();
function assetsOf(files: StudioFiles) {
  let list = assetLists.get(files);
  if (!list) {
    const assets: StudioFiles = {};
    for (const [path, file] of Object.entries(files)) if (!/\.html?$/i.test(path)) assets[path] = file;
    let styles: string | undefined;
    list = { assets, styles: () => styles ??= Object.entries(assets).filter(([path]) => /\.css$/i.test(path)).map(([, file]) => file.text || '').join('') };
    assetLists.set(files, list);
  }
  return list;
}

function signatureOf(files: StudioFiles, page: string): Signature {
  const { path, index } = pageParts(page);
  const parts = partsOf(files, path);
  return { slide: index === null ? '' : parts.slides[index] ?? '', shell: parts.shell, ...assetsOf(files) };
}

function unchanged(before: Signature, after: Signature) {
  if (before.slide !== after.slide || before.shell !== after.shell) return false;
  if (before.assets === after.assets) return true;
  for (const path of new Set([...Object.keys(before.assets), ...Object.keys(after.assets)])) {
    if (before.assets[path] === after.assets[path]) continue;
    // A stylesheet or script can affect any slide; other files only the slides (or stylesheets) that name them.
    if (/\.(?:css|m?js)$/i.test(path) || mentionsFile(after.slide + after.shell + after.styles(), path)) return false;
  }
  return true;
}

export function SlideThumbnail({ files, page, width, height }: Props) {
  const shell = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [scale, setScale] = useState(0);
  const [html, setHtml] = useState('');
  const [error, setError] = useState('');
  const validSize = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
  const signature = useMemo(() => signatureOf(files, page), [files, page]);
  const shown = useRef<Signature | null>(null);

  useEffect(() => {
    const node = shell.current;
    if (!node) return;
    if (!('IntersectionObserver' in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '180px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !validSize) return;
    if (shown.current && unchanged(shown.current, signature)) return;
    let cancelled = false;
    setError('');
    // The first picture is built at once. A later one waits for a pause in editing, and the picture already
    // there stays until its replacement is ready.
    const timer = window.setTimeout(() => {
      buildPreview(files, page, 'edit', null, { thumbnail: true })
        .then(result => {
          if (cancelled) return;
          if (!result) {
            setError('This slide thumbnail is unavailable because its source could not be rendered.');
            return;
          }
          shown.current = signature;
          setHtml(withoutInteractiveBridge(result));
        })
        .catch(reason => {
          if (!cancelled) setError(`This slide thumbnail is unavailable: ${reason instanceof Error ? reason.message : String(reason)}`);
        });
    }, shown.current ? 300 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [signature, visible, validSize]);

  useEffect(() => {
    const node = shell.current;
    if (!node || !validSize) return;
    const fit = () => setScale(node.clientWidth / width);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [width, height, validSize]);

  return <div className="slide-thumbnail-shell" ref={shell} style={{ aspectRatio: validSize ? `${width} / ${height}` : '16 / 9' }}
    data-testid="rendered-slide-thumbnail">
    {!validSize ? <span className="slide-thumbnail-caption">Thumbnail unavailable: invalid slide dimensions.</span>
      : error ? <span className="slide-thumbnail-caption" role="status">{error}</span>
        : !html ? <span className="slide-thumbnail-caption" role="status">{visible ? 'Rendering slide…' : 'Thumbnail loads when visible.'}</span>
          : <iframe
            title={`Rendered thumbnail for ${page}`}
            srcDoc={html}
            // Scripts run only when the stage-fit shim is present; imported scripts and inline handlers are removed.
            sandbox={html.includes('data-studio-stage-fit') ? 'allow-scripts' : ''}
            tabIndex={-1}
            aria-hidden="true"
            style={{
              width: `${width}px`, height: `${height}px`,
              transform: `scale(${scale})`, transformOrigin: 'top left',
            }}
            data-testid="rendered-slide-thumbnail-frame"
          />}
  </div>;
}
