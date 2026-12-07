import { useEffect, useRef, useState } from 'react';
import { GlobalWorkerOptions, TextLayer, getDocument, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy };
/** Page size in points, as displayed at the page’s own /Rotate. */
export type PageSize = { width: number; height: number };

const MAX_CANVAS_PIXELS = 16_000_000;

// pdf.js loads these on demand from its worker: the JBIG2/CCITT/JPEG 2000 decoders that scanned PDFs need (wasm), the
// character maps for CJK text (cmaps), stand-ins for the 14 standard fonts, and a CMYK colour profile. They are copied
// from pdfjs-dist into the site by scripts/pdfjsAssetsPlugin.ts; absolute URLs, because the worker lives elsewhere.
function pdfjsAssets() {
  const base = new URL(`${import.meta.env.BASE_URL}pdfjs/`, document.baseURI).href;
  return { wasmUrl: `${base}wasm/`, cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`, iccUrl: `${base}iccs/` };
}

export async function openPdf(bytes: Uint8Array) {
  // pdf.js transfers the buffer it is given to its worker, so it gets a copy and the original stays usable for saving.
  const proxy = await getDocument({ data: bytes.slice(), ...pdfjsAssets() }).promise;
  const sizes: PageSize[] = [];
  for (let i = 1; i <= proxy.numPages; i++) {
    const viewport = (await proxy.getPage(i)).getViewport({ scale: 1 });
    sizes.push({ width: viewport.width, height: viewport.height });
  }
  return { proxy, sizes };
}

/** Renders one page at `scale` CSS pixels per point. A fresh canvas per render keeps pdf.js from sharing one.
 *  pdf.js keeps a rendered page's decoded images until told otherwise, which adds up fast on scanned documents, so
 *  they are released when the page goes away, or straight after painting with `release` (thumbnails). */
export function PdfCanvas({ proxy, index, scale, className, release }: { proxy: PDFDocumentProxy; index: number; scale: number; className?: string; release?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    let task: RenderTask | null = null;
    let cleanup = () => {};
    void (async () => {
      const page = await proxy.getPage(index + 1);
      const canvas = ref.current;
      if (cancelled || !canvas) return;
      // A no-op while the page is still rendering somewhere else, and after the document is closed.
      cleanup = () => { try { page.cleanup(); } catch { /* document already destroyed */ } };
      const base = page.getViewport({ scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, base.width * base.height)));
      const viewport = page.getViewport({ scale: scale * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      task = page.render({ canvas, viewport });
      await task.promise;
      if (release) cleanup();
    })().catch(error => {
      if ((error as Error)?.name !== 'RenderingCancelledException') console.error(error);
    });
    return () => { cancelled = true; task?.cancel(); cleanup(); };
  }, [proxy, index, scale, release]);
  return <canvas key={`${index}:${scale}`} ref={ref} className={className} />;
}

// Each text layer's .endOfContent element. Ported from pdf.js's viewer (TextLayerBuilder): when a drag leaves the text
// and crosses empty space, Chromium would extend the selection to everything between it and the end of the layer.
// Moving .endOfContent right next to the edge being dragged caps that jump at the current span.
const textLayers = new Map<HTMLDivElement, HTMLDivElement>();
let previousRange: Range | null = null;

function resetTextLayer(end: HTMLDivElement, layer: HTMLDivElement) {
  layer.append(end);
  end.style.width = '';
  end.style.height = '';
  layer.classList.remove('selecting');
}

let listening = false;
function listenForSelections() {
  if (listening) return;
  listening = true;
  document.addEventListener('pointerup', () => textLayers.forEach(resetTextLayer));
  document.addEventListener('selectionchange', () => {
    const selection = document.getSelection();
    if (!selection?.rangeCount) {
      textLayers.forEach(resetTextLayer);
      return;
    }
    const range = selection.getRangeAt(0);
    for (const [layer, end] of textLayers) {
      if (range.intersectsNode(layer)) layer.classList.add('selecting');
      else resetTextLayer(end, layer);
    }
    const modifyStart = !!previousRange && (range.compareBoundaryPoints(Range.END_TO_END, previousRange) === 0
      || range.compareBoundaryPoints(Range.START_TO_END, previousRange) === 0);
    let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
    if (anchor?.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    const layer = anchor instanceof Element ? anchor.parentElement?.closest<HTMLDivElement>('.textLayer') : null;
    const end = layer ? textLayers.get(layer) : undefined;
    if (layer && end && anchor instanceof Element && anchor.parentElement) {
      end.style.width = layer.style.width;
      end.style.height = layer.style.height;
      anchor.parentElement.insertBefore(end, modifyStart ? anchor : anchor.nextSibling);
    }
    previousRange = range.cloneRange();
  });
}

/** pdf.js's selectable text layer: transparent text laid exactly over the rendered page, so text can be selected and
 *  highlighted. Pages without real text (scans) simply produce an empty layer. */
export function PdfTextLayer({ proxy, index, scale, className }: { proxy: PDFDocumentProxy; index: number; scale: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    let layer: TextLayer | null = null;
    let cancelled = false;
    void (async () => {
      const page = await proxy.getPage(index + 1);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      container.replaceChildren();
      // The text layer sizes its spans from these variables (pdf.js viewer convention).
      container.style.setProperty('--scale-factor', String(viewport.scale));
      container.style.setProperty('--user-unit', String(viewport.userUnit ?? 1));
      container.style.setProperty('--total-scale-factor', String(viewport.scale * (viewport.userUnit ?? 1)));
      // pdf.js sizes the layer with round(…, var(--scale-round-x)); unset, that size is invalid and a page with its own
      // /Rotate (laid out unrotated, then turned by the [data-main-rotation] rules in pdfTool.css) ends up misplaced.
      container.style.setProperty('--scale-round-x', '1px');
      container.style.setProperty('--scale-round-y', '1px');
      layer = new TextLayer({ textContentSource: page.streamTextContent(), container, viewport });
      await layer.render();
      if (cancelled) return;
      const end = document.createElement('div');
      end.className = 'endOfContent';
      container.append(end);
      textLayers.set(container, end);
      listenForSelections();
    })().catch(error => {
      if ((error as Error)?.name !== 'AbortException') console.error(error);
    });
    return () => { cancelled = true; layer?.cancel(); textLayers.delete(container); };
  }, [proxy, index, scale]);
  return <div ref={ref} className={`textLayer ${className ?? ''}`} />;
}

/** Background (most common exact colour) and ink (mean of the glyph-core pixels) of some rendered pixels. */
export function inkColors(data: Uint8ClampedArray) {
  const fallback = { background: '#ffffff', color: '#1f2533' };
  const lum = (i: number) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  const counts = new Map<number, number>();
  let minLum = Infinity;
  for (let i = 0; i < data.length; i += 4) {
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
    minLum = Math.min(minLum, lum(i));
  }
  if (!counts.size) return fallback;
  const bgKey = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const bg = [(bgKey >> 16) & 255, (bgKey >> 8) & 255, bgKey & 255];
  const bgLum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
  const cutoff = minLum + (bgLum - minLum) * 0.25;
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (lum(i) > cutoff) continue;
    sum[0] += data[i]; sum[1] += data[i + 1]; sum[2] += data[i + 2]; n++;
  }
  const hex = (c: number[]) => `#${c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  return { background: hex(bg), color: n && bgLum - minLum > 40 ? hex(sum.map(v => v / n)) : fallback.color };
}

/** Renders just an area of a page (fractions of the page at its own rotation) at high resolution and samples its
 *  colours. Small text on screen is too anti-aliased to show its true colour; at ~48px per line it does. */
export async function sampleAreaColors(proxy: PDFDocumentProxy, index: number, area: { x: number; y: number; w: number; h: number }) {
  const page = await proxy.getPage(index + 1);
  const unit = page.getViewport({ scale: 1 });
  const scale = Math.min(12, Math.max(2, 48 / Math.max(1, area.h * unit.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(area.w * viewport.width));
  canvas.height = Math.max(1, Math.ceil(area.h * viewport.height));
  await page.render({ canvas, viewport, transform: [1, 0, 0, 1, -area.x * viewport.width, -area.y * viewport.height] }).promise;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return inkColors(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
}

/** True while the element is within a few screens of the visible part of its scroll container (`scroller`, a selector
 *  for an ancestor), so long documents render only the thumbnails around the ones in view and drop the rest. */
export function useNearViewport<T extends Element>(scroller: string) {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(entries => setNear(entries[entries.length - 1].isIntersecting), { root: element.closest(scroller), rootMargin: '800px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);
  return [ref, near] as const;
}
