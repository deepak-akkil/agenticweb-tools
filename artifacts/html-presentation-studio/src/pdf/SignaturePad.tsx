import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Eraser, LockKeyhole, PenLine, Type, Undo2, X } from 'lucide-react';

/** Ballpoint blue. */
export const SIGNATURE_INK = '#1c3fae';
/** A signature as a tightly cropped, transparent PNG; `aspect` is height / width. */
export type Signature = { src: string; aspect: number };

type Point = { x: number; y: number };
const PAD_HEIGHT = 200;
const LINE_WIDTH = 2.6;
const EXPORT_SCALE = 3;
const FONT = 'Mrs Saint Delafield';
const FONT_URL = 'https://fonts.googleapis.com/css2?family=Mrs+Saint+Delafield&display=swap';

// The handwriting font is only fetched when someone opens the Type tab. Resolves to whether it can be used: asking
// document.fonts before the stylesheet has arrived answers "nothing to load", so the stylesheet is awaited first.
function loadSignatureFont(): Promise<boolean> {
  let link = document.querySelector<HTMLLinkElement>('link[data-signature-font]');
  let sheet = Promise.resolve();
  if (!link) {
    link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = FONT_URL;
    link.dataset.signatureFont = '';
    document.head.appendChild(link);
  }
  if (!link.sheet) {
    const pending = link;
    sheet = new Promise(resolve => {
      pending.addEventListener('load', () => resolve(), { once: true });
      pending.addEventListener('error', () => resolve(), { once: true });
    });
  }
  return sheet.then(() => document.fonts.load(`64px "${FONT}"`)).then(faces => faces.length > 0, () => false);
}

function traceStroke(ctx: CanvasRenderingContext2D, stroke: Point[]) {
  if (stroke.length === 1) {
    ctx.beginPath();
    ctx.arc(stroke[0].x, stroke[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  // Quadratic curves through the midpoints smooth out pointer jitter.
  ctx.beginPath();
  ctx.moveTo(stroke[0].x, stroke[0].y);
  for (let i = 1; i < stroke.length - 1; i++) {
    ctx.quadraticCurveTo(stroke[i].x, stroke[i].y, (stroke[i].x + stroke[i + 1].x) / 2, (stroke[i].y + stroke[i + 1].y) / 2);
  }
  const last = stroke[stroke.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function inkContext(canvas: HTMLCanvasElement, scale: number) {
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = LINE_WIDTH;
  ctx.strokeStyle = SIGNATURE_INK;
  ctx.fillStyle = SIGNATURE_INK;
  return ctx;
}

function drawnSignature(strokes: Point[][]): Signature | null {
  const points = strokes.flat();
  if (!points.length) return null;
  const pad = LINE_WIDTH * 2;
  const minX = Math.min(...points.map(p => p.x)) - pad, maxX = Math.max(...points.map(p => p.x)) + pad;
  const minY = Math.min(...points.map(p => p.y)) - pad, maxY = Math.max(...points.map(p => p.y)) + pad;
  const width = Math.max(1, maxX - minX), height = Math.max(1, maxY - minY);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * EXPORT_SCALE);
  canvas.height = Math.ceil(height * EXPORT_SCALE);
  const ctx = inkContext(canvas, EXPORT_SCALE);
  ctx.translate(-minX, -minY);
  for (const stroke of strokes) traceStroke(ctx, stroke);
  return { src: canvas.toDataURL('image/png'), aspect: height / width };
}

function typedSignature(name: string): Signature | null {
  const text = name.trim();
  if (!text) return null;
  const size = 72 * EXPORT_SCALE;
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = `${size}px "${FONT}", cursive`;
  const metrics = measure.measureText(text);
  const pad = size * 0.12;
  const width = Math.ceil(metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight + pad * 2);
  const height = Math.ceil(metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent + pad * 2);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.font = measure.font;
  ctx.fillStyle = SIGNATURE_INK;
  ctx.fillText(text, pad + metrics.actualBoundingBoxLeft, pad + metrics.actualBoundingBoxAscent);
  return { src: canvas.toDataURL('image/png'), aspect: height / width };
}

export function SignaturePad({ onUse, onClose }: { onUse: (signature: Signature) => void; onClose: () => void }) {
  const [mode, setMode] = useState<'draw' | 'type'>('draw');
  const [strokes, setStrokes] = useState<Point[][]>([]);
  const [name, setName] = useState('');
  const [fontState, setFontState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<Point[] | null>(null);
  const drawingPointer = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  useEffect(() => { if (mode === 'type') void loadSignatureFont().then(loaded => setFontState(loaded ? 'ready' : 'unavailable')); }, [mode]);

  // Repaint the pad at device resolution whenever the strokes change.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || mode !== 'draw') return;
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    const width = canvas.clientWidth;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(PAD_HEIGHT * ratio);
    const ctx = inkContext(canvas, ratio);
    ctx.clearRect(0, 0, width, PAD_HEIGHT);
    for (const stroke of strokes) traceStroke(ctx, stroke);
  }, [strokes, mode]);

  const point = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  // One stroke follows one pointer: a second finger or a resting palm is ignored until the first lifts.
  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (drawing.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawingPointer.current = event.pointerId;
    drawing.current = [point(event)];
    setStrokes(current => [...current, drawing.current!]);
  };
  const onMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || event.pointerId !== drawingPointer.current) return;
    const next = point(event);
    const last = drawing.current[drawing.current.length - 1];
    if (Math.hypot(next.x - last.x, next.y - last.y) < 1.2) return;
    drawing.current = [...drawing.current, next];
    const stroke = drawing.current;
    setStrokes(current => [...current.slice(0, -1), stroke]);
  };
  const onUp = (event: ReactPointerEvent<HTMLCanvasElement>) => { if (event.pointerId === drawingPointer.current) drawing.current = null; };

  const ready = mode === 'draw' ? strokes.length > 0 : name.trim().length > 0;
  const use = () => {
    const signature = mode === 'draw' ? drawnSignature(strokes) : typedSignature(name);
    if (signature) onUse(signature);
  };

  return <div className="modal-overlay" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="dialog pdf-sign-dialog" role="dialog" aria-modal="true" aria-labelledby="pdf-sign-title">
      <div className="dialog-head">
        <h2 id="pdf-sign-title">Add your signature</h2>
        <button type="button" className="pdf-close" aria-label="Close" onClick={onClose}><X size={15} /></button>
      </div>
      <div className="segmented pdf-sign-tabs" role="tablist" aria-label="Signature method">
        <button type="button" role="tab" aria-selected={mode === 'draw'} className={mode === 'draw' ? 'active' : ''} onClick={() => setMode('draw')} data-testid="tab-sign-draw"><PenLine size={13} /> Draw</button>
        <button type="button" role="tab" aria-selected={mode === 'type'} className={mode === 'type' ? 'active' : ''} onClick={() => setMode('type')} data-testid="tab-sign-type"><Type size={13} /> Type</button>
      </div>

      {mode === 'draw' ? <div className="pdf-sign-pad">
        <canvas ref={canvasRef} style={{ height: PAD_HEIGHT }} aria-label="Signature pad: draw your signature with a mouse, finger or stylus"
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onLostPointerCapture={onUp} data-testid="signature-pad" />
        <span className="pdf-sign-line" aria-hidden="true" />
        {!strokes.length && <span className="pdf-sign-placeholder" aria-hidden="true">Sign here</span>}
        <div className="pdf-sign-pad-actions">
          <button type="button" className="tool-button" onClick={() => setStrokes(current => current.slice(0, -1))} disabled={!strokes.length}><Undo2 size={13} /> Undo</button>
          <button type="button" className="tool-button" onClick={() => setStrokes([])} disabled={!strokes.length}><Eraser size={13} /> Clear</button>
        </div>
      </div> : <div className="pdf-sign-type">
        <input className="field-input" value={name} maxLength={60} autoFocus placeholder="Type your full name" onChange={event => setName(event.target.value)} data-testid="input-signature-name" />
        <div className="pdf-sign-preview" style={{ fontFamily: `"${FONT}", cursive`, color: SIGNATURE_INK, opacity: fontState === 'loading' ? 0.4 : 1 }}>{name.trim() || 'Your signature'}</div>
        {fontState === 'unavailable' && <p className="pdf-muted" role="status">The handwriting font couldn’t be loaded, so your name is shown in this device’s own script font. Draw your signature instead if that doesn’t look right.</p>}
      </div>}

      <p className="pdf-sign-note"><LockKeyhole size={12} /> Your signature stays in this browser. It’s a visual signature, not a certificate-based digital signature.</p>
      <div className="pdf-dialog-actions">
        <button type="button" className="tool-button" onClick={onClose}>Cancel</button>
        <button type="button" className="export-button" onClick={use} disabled={!ready || (mode === 'type' && fontState === 'loading')} data-testid="button-use-signature"><PenLine size={14} /> Use signature</button>
      </div>
    </div>
  </div>;
}
