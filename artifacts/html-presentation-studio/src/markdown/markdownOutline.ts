import { plainText, type Block, type ImageInline, type MarkdownDocument } from './markdownModel';

// What the document's headings say about its shape: which one is the title, and what a table of contents lists.
// Pure functions of the model, shared by the HTML and Word builders so both make the same choices.

export type TocEntry = {
  /** 1 to 3, counted from the highest heading level the contents list uses, so entries never start indented. */
  level: 1 | 2 | 3;
  /** The heading's own level in the document, 1 to 6. */
  heading: number;
  /** The heading's id in the model (its HTML anchor; the Word builder maps it to a bookmark). */
  id: string;
  text: string;
};

/** A contents list shorter than this isn't worth the space. */
export const TOC_MINIMUM = 3;

/**
 * The id of the heading that acts as the document's title: the first heading, when it is an H1, nothing but
 * blank space comes before it, and it is the only H1. A document with several H1s uses them as chapters, so none
 * of them is the title.
 */
export function titleHeadingId(doc: MarkdownDocument): string | null {
  const first = doc.blocks[0];
  if (first?.type !== 'heading' || first.level !== 1) return null;
  return doc.blocks.filter(block => block.type === 'heading' && block.level === 1).length === 1 ? first.id : null;
}

/**
 * The entries of a table of contents: the top-level headings, three levels deep, without the title. Empty when
 * there are too few to be useful. Headings inside quotes and list items are not sections and are left out.
 */
export function buildToc(doc: MarkdownDocument, minimum = TOC_MINIMUM): TocEntry[] {
  const titleId = titleHeadingId(doc);
  const headings = doc.blocks.filter((block): block is Extract<Block, { type: 'heading' }> => block.type === 'heading' && block.id !== titleId && !!plainText(block.inlines).trim());
  if (!headings.length) return [];
  const top = Math.min(...headings.map(heading => heading.level));
  const entries = headings
    .filter(heading => heading.level - top < 3)
    .map(heading => ({ level: (heading.level - top + 1) as TocEntry['level'], heading: heading.level, id: heading.id, text: plainText(heading.inlines).trim() }));
  return entries.length >= minimum ? entries : [];
}

/**
 * The image a paragraph consists of, when its alt text reads as a caption: a picture on its own line whose
 * description is a phrase, not a file name or a single word. Null otherwise.
 */
export function captionedImage(block: Block): ImageInline | null {
  if (block.type !== 'paragraph' || block.inlines.length !== 1) return null;
  const only = block.inlines[0];
  if (only.type !== 'image' || only.kind === 'missing') return null;
  const alt = only.alt.trim();
  const reads = alt.length >= 8 && alt.length <= 200 && /\s/.test(alt) && !/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(alt);
  return reads ? only : null;
}
