import { useEffect, useState } from 'react';

export type PreviewAspectRatio = 'screen' | '16:9' | '4:3';

export function previewRatio(choice: PreviewAspectRatio, width: number, height: number) {
  if (choice === '16:9') return 16 / 9;
  if (choice === '4:3') return 4 / 3;
  return Math.max(1, width) / Math.max(1, height);
}

export function presentationViewport(choice: PreviewAspectRatio, width: number, height: number) {
  const ratio = previewRatio(choice, width, height);
  const slideWidth = Math.min(Math.max(1, width), Math.max(1, height) * ratio);
  return { width: slideWidth, height: slideWidth / ratio };
}

export function fitPreviewWidth(viewport: { width: number; height: number }, width: number, height: number, maxWidth = 980) {
  return Math.max(1, Math.min(width, height * viewport.width / viewport.height, maxWidth, viewport.width));
}

// Preview preferences only: never alter the imported HTML or exported deck.
export function usePreviewAspectRatio() {
  const [choice, setChoice] = useState<PreviewAspectRatio>('screen');
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth, height: window.innerHeight,
  }));
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
    };
  }, []);
  return {
    choice, setChoice,
    ratio: previewRatio(choice, viewport.width, viewport.height),
    slideViewport: presentationViewport(choice, viewport.width, viewport.height),
  };
}