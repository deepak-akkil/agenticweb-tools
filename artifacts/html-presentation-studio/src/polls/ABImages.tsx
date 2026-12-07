import type { LabeledImage } from '@workspace/api-client-react';
import './abImages.css';

/** One or two images side by side, labelled A and B, for A/B questions. Used by polls and Ask Humans. */
export function ABImages({ images, highlight }: { images: LabeledImage[]; highlight?: string | null }) {
  if (!images.length) return null;
  return <div className={`ab-images ${images.length === 1 ? 'is-single' : ''}`} role="group" aria-label={images.length === 2 ? 'Images A and B' : 'Image'}>
    {images.map(image => <figure key={image.label} className={`ab-image ${highlight === image.label ? 'is-highlighted' : ''}`}>
      <a href={image.url} target="_blank" rel="noopener noreferrer" title="Open full size">
        {/* External URLs are shown as given; no-referrer keeps the poll's URL from leaking to that host. */}
        <img src={image.url} alt={`Option ${image.label}`} loading="lazy" referrerPolicy="no-referrer" />
      </a>
      {images.length === 2 && <figcaption><span>{image.label}</span></figcaption>}
    </figure>)}
  </div>;
}
