// Page set-up shared by every export, so the Word file, the printed PDF and the HTML file agree on paper size,
// margins and type. Lengths are in twips (1/1440 inch), the unit Word uses; CSS gets the same values in inches.
// How the document looks (colours, heading treatment, tables) lives in markdownStyles.ts.

export type PageSize = 'a4' | 'letter';
export type BaseFont = 'serif' | 'sans';
export type Margins = 'narrow' | 'normal' | 'wide';
export type StyleId = 'modern' | 'report' | 'technical' | 'plain';

export type ExportOptions = {
  /** The document style: one definition drives the preview, the PDF, the HTML file and the Word file. */
  style: StyleId;
  /** Accent colour as six hex digits, or '' for the style's own. */
  accent: string;
  pageSize: PageSize;
  /** 'auto' takes the font the style was designed with. */
  font: BaseFont | 'auto';
  /** Body text size in points. */
  fontSize: number;
  margins: Margins;
  /** A linked table of contents after the title, when the document has enough headings. */
  toc: boolean;
  /** Page numbers at the foot of each page (Word footer; PDF where the print engine draws page-margin boxes). */
  pageNumbers: boolean;
  /** The document title at the head of each page (same reach as page numbers). */
  headerTitle: boolean;
  /** Document properties. A blank title falls back to the first heading. */
  title: string;
  author: string;
};

export const DEFAULT_OPTIONS: ExportOptions = {
  style: 'modern', accent: '', pageSize: 'a4', font: 'auto', fontSize: 11, margins: 'normal',
  toc: false, pageNumbers: false, headerTitle: false, title: '', author: '',
};
export const FONT_SIZES = [10, 11, 12, 14] as const;
export const STYLE_IDS: readonly StyleId[] = ['modern', 'report', 'technical', 'plain'];

export const TWIPS_PER_INCH = 1440;
/** Word measures pictures at 96 pixels per inch. */
export const TWIPS_PER_PIXEL = 15;
export const TWIPS_PER_POINT = 20;

export const PAGE_SIZES: Record<PageSize, { label: string; width: number; height: number; css: string }> = {
  a4: { label: 'A4', width: 11906, height: 16838, css: 'A4' },
  letter: { label: 'US Letter', width: 12240, height: 15840, css: 'letter' },
};

export const MARGINS: Record<Margins, { label: string; twips: number }> = {
  narrow: { label: 'Narrow (0.5 in)', twips: 720 },
  normal: { label: 'Normal (1 in)', twips: 1440 },
  wide: { label: 'Wide (1.5 in)', twips: 2160 },
};

// Fonts that ship with Windows, macOS and iOS, so the Word file opens in the face it was built with and the
// browser's print engine has the same one: no web font is ever loaded. `word` is the single name Word stores;
// `css` is the fallback stack.
export const FONTS: Record<BaseFont, { label: string; word: string; css: string }> = {
  sans: { label: 'Sans-serif (Arial)', word: 'Arial', css: "Arial, Helvetica, 'Liberation Sans', sans-serif" },
  serif: { label: 'Serif (Georgia)', word: 'Georgia', css: "Georgia, 'Times New Roman', Times, serif" },
};
/** Courier New rather than a nicer face: a missing code font would be swapped for a proportional one and misalign code. */
export const MONO_FONT = { word: 'Courier New', css: "'Courier New', Courier, 'Liberation Mono', monospace" };

/** Code is set a little smaller than body text so 80-column lines fit the page. */
export const CODE_SCALE = 0.88;

/** Six hex digits in upper case, or '' when the input isn't a colour. Accepts a leading '#'. */
export function normalizeColor(input: unknown): string {
  const match = typeof input === 'string' ? /^#?([0-9a-f]{6})$/i.exec(input.trim()) : null;
  return match ? match[1].toUpperCase() : '';
}

/** Options arrive from form controls and session storage, so every field is checked before use. */
export function normalizeOptions(input: Partial<ExportOptions> | null | undefined): ExportOptions {
  const value = input ?? {};
  const text = (field: unknown) => (typeof field === 'string' ? field.replace(/[\u{0}-\u{1f}\u{7f}]/gu, ' ').trim().slice(0, 200) : '');
  return {
    style: STYLE_IDS.includes(value.style as StyleId) ? value.style as StyleId : DEFAULT_OPTIONS.style,
    accent: normalizeColor(value.accent),
    pageSize: value.pageSize && value.pageSize in PAGE_SIZES ? value.pageSize : DEFAULT_OPTIONS.pageSize,
    font: value.font === 'auto' || (value.font && value.font in FONTS) ? value.font as ExportOptions['font'] : DEFAULT_OPTIONS.font,
    fontSize: (FONT_SIZES as readonly number[]).includes(value.fontSize as number) ? value.fontSize as number : DEFAULT_OPTIONS.fontSize,
    margins: value.margins && value.margins in MARGINS ? value.margins : DEFAULT_OPTIONS.margins,
    toc: value.toc === true,
    pageNumbers: value.pageNumbers === true,
    headerTitle: value.headerTitle === true,
    title: text(value.title),
    author: text(value.author),
  };
}

/** The printable area in twips. */
export function contentBox(options: ExportOptions) {
  const page = PAGE_SIZES[options.pageSize];
  const margin = MARGINS[options.margins].twips;
  return { width: page.width - margin * 2, height: page.height - margin * 2, margin };
}
