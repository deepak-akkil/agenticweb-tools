import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { fitPreviewWidth } from './usePreviewAspectRatio';
import { usePreviewFrames } from './usePreviewFrames';

type Props = {
  html: string;
  version: number;
  previewRef: RefObject<HTMLIFrameElement | null>;
  onLoad: (version: number) => void;
  refreshing: boolean;
  viewport: { width: number; height: number };
  zoom: number;
  presenting: boolean;
  onStage?: (stage: unknown) => void;
  onNavigated?: () => void;
};

export function SlidePreview({ html, version, previewRef, onLoad, refreshing, viewport, zoom, presenting, onStage, onNavigated }: Props) {
  const shellRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const [fittedWidth, setFittedWidth] = useState(0);
  const displayZoom = presenting ? 1 : zoom / 100;
  const frames = usePreviewFrames(html, version, previewRef, onLoad, onStage, onNavigated);
  const busy = refreshing || !frames.ready || frames.current.version !== version;

  useLayoutEffect(() => {
    const canvas = shellRef.current?.parentElement;
    if (!canvas) return;
    const intro = canvas.querySelector<HTMLElement>('.canvas-intro');
    const caption = canvas.querySelector<HTMLElement>('.canvas-caption');
    const outerHeight = (element: HTMLElement | null) => {
      if (!element || !element.offsetHeight) return 0;
      const styles = getComputedStyle(element);
      return element.offsetHeight + parseFloat(styles.marginTop) + parseFloat(styles.marginBottom);
    };
    const fit = () => {
      const styles = getComputedStyle(canvas);
      const width = canvas.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
      const height = canvas.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom)
        - outerHeight(intro) - outerHeight(caption);
      setFittedWidth(fitPreviewWidth(viewport, width, height, presenting ? Infinity : 980));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    if (intro) observer.observe(intro);
    if (caption) observer.observe(caption);
    return () => observer.disconnect();
  }, [viewport.width, viewport.height, presenting]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const fit = (width: number, height: number) => {
      setScale(Math.min(width / viewport.width, height / viewport.height));
    };
    fit(frame.clientWidth, frame.clientHeight);
    // Layout dimensions exclude the editor's zoom transform. The iframe itself
    // keeps the presentation viewport, including its media-query breakpoints.
    const observer = new ResizeObserver(([entry]) => {
      fit(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [viewport.width, viewport.height]);

  // Zoomed in, the slide can be wider than the canvas area. Scaling from the centre would push its left part to
  // where a scroll container cannot scroll, so it grows from its left edge and is centred only while it still fits.
  const zoomedIn = displayZoom > 1;
  return <div ref={shellRef} className="canvas-scale" style={{
    width: fittedWidth,
    transform: `scale(${displayZoom})`, transformOrigin: zoomedIn ? 'top left' : 'top center',
    ...(zoomedIn ? { alignSelf: 'flex-start', marginLeft: `max(0px, calc((100% - ${fittedWidth * displayZoom}px) / 2))` } : {}),
    marginBottom: `${fittedWidth * viewport.height / viewport.width * Math.max(0, displayZoom - 1)}px`,
  }}><div ref={frameRef} className="canvas-frame" aria-busy={busy} data-preview-state={busy ? 'updating' : 'ready'}>
    {[frames.previous, frames.current].filter((frame): frame is NonNullable<typeof frame> => !!frame?.html).map(frame => {
      const current = frame.version === frames.current.version;
      return <iframe key={frame.version} ref={current ? previewRef : undefined} srcDoc={frame.html}
      onLoad={current ? () => frames.loaded(frame.version) : undefined}
      inert={!current || busy}
      aria-hidden={!current || !frames.ready} tabIndex={current && !busy ? 0 : -1}
      className={current ? 'preview-current' : 'preview-previous'}
      data-preview-version={frame.version}
      style={{
        width: viewport.width, height: viewport.height,
        transform: `scale(${scale})`, transformOrigin: 'top left',
        visibility: scale > 0 ? 'visible' : 'hidden',
        opacity: current ? (frames.ready ? 1 : 0) : 1,
        zIndex: current ? 2 : 1,
        pointerEvents: current && !busy ? 'auto' : 'none',
      }}
      sandbox="allow-scripts" title={current ? 'Presentation slide preview' : 'Previous canvas view'}
      data-testid={current ? 'iframe-slide-preview' : 'iframe-previous-preview'} />;
    })}
    {busy && frames.previous && <div className="preview-updating" role="status">Updating canvas…</div>}
  </div></div>;
}