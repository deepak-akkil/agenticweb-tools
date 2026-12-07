/**
 * While presenting, an imported deck runs its own scripts inside the slide frame, and a frame can always navigate
 * itself. This page-wide policy limits every frame to content built in the browser (srcdoc, data: and blob:) or
 * served by this site, so a deck script cannot send the frame, and the slide text with it, to another site.
 * A policy can only be added to a page, never removed, so it is installed once.
 */
export function installFramePolicy(doc: Document = document) {
  if (doc.querySelector('meta[data-studio-frame-policy]')) return;
  const meta = doc.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = "frame-src 'self' data: blob:";
  meta.setAttribute('data-studio-frame-policy', '');
  doc.head.append(meta);
}
