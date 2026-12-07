/**
 * Feedback Markup: everything that needs the browser. Opening images, rendering a page to a canvas, painting marks
 * for the annotated PNG, and the ZIP, download and clipboard plumbing. Nothing here makes a network request: files
 * are read from memory and written back to the person's device.
 */
import type { Mark, Measure } from './feedbackModel';
import { MARK_FONT, markShapes, type Shape } from './feedbackShapes';

/** One image the person added: a page to mark up. Width and height are the image's own pixels, which every mark
 *  coordinate uses. The original blob is kept untouched for the ZIP. */
export type PageInfo = { id: string; name: string; width: number; height: number; blob: Blob };

/** The on-screen canvas of the page being marked up. Small enough for a phone; zooming in past it only blurs. */
export const WORK_MAX_PIXELS = 8_000_000;
/** The annotated PNG. 16 million pixels is the same cap the PDF Tool renders with, and what iOS Safari allows. */
export const EXPORT_MAX_PIXELS = 16_000_000;
const THUMB_MAX_PIXELS = 30_000;
export const MAX_PAGES = 50;

export const uid = () => Math.random().toString(36).slice(2, 10);
export const isPdfFile = (file: { type: string; name: string }) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
export const isImageFile = (file: { type: string; name: string }) => /^image\/(png|jpeg|webp|gif)$/.test(file.type) || (!file.type && /\.(png|jpe?g|webp|gif)$/i.test(file.name));
export const ACCEPTED_FILES = 'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif';

type Decoded = { image: CanvasImageSource; width: number; height: number; release: () => void };

/** Decodes an image blob. createImageBitmap is used where it exists (it can be closed to free memory right away);
 *  an <img> on an object URL is the fallback, and that URL is revoked as soon as the pixels have been used. */
async function decodeImage(blob: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch { /* some browsers refuse certain GIF or WebP files here; the <img> path below handles them */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The image could not be decoded.'));
      image.src = url;
    });
    return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** Opens one image as a page. It is decoded here only to learn its size; the pixels are decoded again, at a capped
 *  size, when the page is shown or exported, so a stack of large screenshots doesn't sit in memory. */
export async function loadImagePage(blob: Blob, name: string): Promise<PageInfo> {
  const decoded = await decodeImage(blob);
  const { width, height } = decoded;
  decoded.release();
  if (!width || !height) throw new Error('The image is empty.');
  return { id: uid(), name, width, height, blob };
}

/** Gives a canvas's pixel memory back straight away instead of waiting for garbage collection. */
export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/** Renders a page into a new canvas holding at most `maxPixels` pixels: larger images are scaled down by the square
 *  root of the excess, the same way the PDF Tool caps its page canvases. */
export async function renderPage(page: PageInfo, maxPixels: number): Promise<HTMLCanvasElement> {
  const fit = Math.min(1, Math.sqrt(maxPixels / Math.max(1, page.width * page.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(page.width * fit));
  canvas.height = Math.max(1, Math.round(page.height * fit));
  try {
    const decoded = await decodeImage(page.blob);
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('This browser could not create a canvas of that size.');
      ctx.drawImage(decoded.image, 0, 0, canvas.width, canvas.height);
    } finally {
      decoded.release();
    }
    return canvas;
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  }
}

export const renderThumbnail = (page: PageInfo) => renderPage(page, THUMB_MAX_PIXELS);

let measureContext: CanvasRenderingContext2D | null = null;
/** Text width in the font the marks are drawn in, for wrapping notes and sizing labels. */
export const measureMarkText: Measure = (text, fontSize, bold) => {
  measureContext ??= document.createElement('canvas').getContext('2d');
  if (!measureContext) return text.length * fontSize * (bold ? 0.66 : 0.56);
  measureContext.font = `${bold ? 700 : 400} ${fontSize}px ${MARK_FONT}`;
  return measureContext.measureText(text).width;
};

/** Paints a mark's shapes on a canvas whose coordinate system is page pixels. Mirrors the SVG overlay exactly. */
export function paintShapes(ctx: CanvasRenderingContext2D, shapes: Shape[]) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const shape of shapes) {
    if (shape.kind === 'text') {
      ctx.font = `${shape.bold ? 700 : 400} ${shape.size}px ${MARK_FONT}`;
      ctx.textAlign = shape.align === 'middle' ? 'center' : 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = shape.fill;
      ctx.fillText(shape.text, shape.x, shape.y);
      continue;
    }
    const path = new Path2D(shape.d);
    if (shape.fill) {
      ctx.fillStyle = shape.fill;
      ctx.fill(path);
    }
    if (shape.stroke && shape.width) {
      ctx.strokeStyle = shape.stroke;
      ctx.lineWidth = shape.width;
      ctx.setLineDash(shape.dash ?? []);
      ctx.stroke(path);
    }
  }
  ctx.setLineDash([]);
}

const canvasToPng = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('The annotated image could not be created.'))), 'image/png'));

/**
 * The annotated PNG of one page: the image at its own resolution (scaled down only above EXPORT_MAX_PIXELS) with
 * its marks painted on top. The marks are drawn in page pixels under a scale transform, so they land in the same
 * place whatever size the canvas ends up.
 */
export async function renderAnnotated(page: PageInfo, marks: { mark: Mark; n: number }[], labels: boolean, comments = false): Promise<Blob> {
  const canvas = await renderPage(page, EXPORT_MAX_PIXELS);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser could not create a canvas of that size.');
    ctx.setTransform(canvas.width / page.width, 0, 0, canvas.height / page.height, 0, 0);
    for (const { mark, n } of marks) paintShapes(ctx, markShapes(mark, n, page, { labels, comments, measure: measureMarkText }));
    return await canvasToPng(canvas);
  } finally {
    releaseCanvas(canvas);
  }
}

/** Packs the exports into one ZIP. JSZip is only downloaded when a ZIP is asked for. */
export async function buildZip(entries: { name: string; data: Blob | string }[]): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const entry of entries) zip.file(entry.name, entry.data);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

/** Saves a blob as a file. The object URL is released once the browser has had time to start the download. */
export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const canCopyImages = () => typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function';

/**
 * Puts a PNG on the clipboard. Must be called straight from a click: Safari only allows the write when the
 * ClipboardItem is created inside the gesture, so it is handed the promise of the blob rather than the blob.
 * Browsers without promise support get a second try with the finished blob. Throws when neither works.
 */
export async function copyPngToClipboard(png: Promise<Blob>) {
  if (!canCopyImages()) throw new Error('Clipboard images are not supported here.');
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await png })]);
  }
}

/** Reads images from the clipboard for the "Paste" button (keyboards get the paste event instead). Resolves to
 *  null when the browser has no clipboard-read API or the person declines the permission. */
export async function readClipboardImages(): Promise<Blob[] | null> {
  if (typeof navigator.clipboard?.read !== 'function') return null;
  try {
    const blobs: Blob[] = [];
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(candidate => /^image\/(png|jpeg|webp|gif)$/.test(candidate));
      if (type) blobs.push(await item.getType(type));
    }
    return blobs;
  } catch {
    return null;
  }
}
