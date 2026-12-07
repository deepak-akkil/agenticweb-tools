import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

type Frame = { html: string; version: number };
type Frames = { current: Frame; previous: Frame | null; ready: boolean };
export const PREVIEW_FADE_MS = 180;

/** Keep the actual old iframe, including its live edits, until its replacement paints. */
export function usePreviewFrames(html: string, version: number, previewRef: RefObject<HTMLIFrameElement | null>, onLoad: (version: number) => void, onStage?: (stage: unknown) => void, onNavigated?: () => void) {
  const [frames, setFrames] = useState<Frames>({ current: { html, version }, previous: null, ready: false });
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const lastReady = useRef<Frame | null>(null);
  const latest = useRef({ version, onLoad, onStage, onNavigated });
  latest.current = { version, onLoad, onStage, onNavigated };
  const fallback = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retire = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    if (framesRef.current.current.version === version && framesRef.current.current.html === html) return;
    if (fallback.current) clearTimeout(fallback.current);
    if (retire.current) clearTimeout(retire.current);
    setFrames({ current: { html, version }, previous: lastReady.current, ready: false });
  }, [html, version]);

  const readyRef = useRef<(loadedVersion: number) => void>(() => {});
  readyRef.current = loadedVersion => {
    const state = framesRef.current;
    if (loadedVersion !== latest.current.version || loadedVersion !== state.current.version || state.ready) return;
    if (fallback.current) clearTimeout(fallback.current);
    lastReady.current = state.current;
    // Synchronously guard against duplicate load/readiness messages.
    framesRef.current = { ...state, ready: true };
    setFrames(framesRef.current);
    latest.current.onLoad(loadedVersion);
    retire.current = setTimeout(() => {
      setFrames(current => current.current.version === loadedVersion && current.ready
        ? { ...current, previous: null } : current);
    }, PREVIEW_FADE_MS + 40);
  };

  useEffect(() => {
    const painted = (event: MessageEvent) => {
      if (event.source !== previewRef.current?.contentWindow || event.data?.__studioPreviewReady !== true) return;
      // The window size a script-scaled canvas needs is reported with the same message; null means the page has none.
      if (event.data.stage !== undefined) latest.current.onStage?.(event.data.stage);
      readyRef.current(framesRef.current.current.version);
    };
    window.addEventListener('message', painted);
    return () => {
      window.removeEventListener('message', painted);
      if (fallback.current) clearTimeout(fallback.current);
      if (retire.current) clearTimeout(retire.current);
    };
  }, [previewRef]);

  const loaded = (loadedVersion: number) => {
    if (loadedVersion !== latest.current.version) return;
    // A frame's content is set once. Loading again after it was shown means the page inside navigated away (a deck
    // script, a link), so what is on screen is no longer the slide.
    if (framesRef.current.ready) {
      if (framesRef.current.current.version === loadedVersion) latest.current.onNavigated?.();
      return;
    }
    // Native load is a fallback if an imported document prevents the readiness
    // bridge from running. Never discard the old view before the new frame loads.
    if (fallback.current) clearTimeout(fallback.current);
    fallback.current = setTimeout(() => readyRef.current(loadedVersion), 1800);
  };
  return { ...frames, loaded };
}