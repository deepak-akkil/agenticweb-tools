import { FONTS, MONO_FONT, normalizeColor, type BaseFont, type ExportOptions, type StyleId } from './markdownOptions';

// The document styles. Each one is a single definition that the HTML stylesheet (preview, PDF, HTML file) and the
// Word builder both read, so a heading, a table or a quote is described once and looks the same in every output,
// as far as each format allows. Sizes and spacing are multiples of the body text size ("em"), rule and bar
// widths are in points, colours are six hex digits. No style needs a web font or any other remote asset.

/** A colour named by its role, resolved against the palette (which depends on the chosen accent), or a fixed hex value. */
type Tone = 'accent' | 'accentText' | 'onAccent' | 'tint' | 'tintStrong' | 'text' | 'heading' | 'muted' | 'line' | 'lineSoft' | 'panel' | 'panelLine' | 'band' | 'white';
type RuleSpec = { tone: Tone; width: number } | null;
type HeadingSpec = {
  /** Font size, as a multiple of the body size. */
  size: number;
  bold?: boolean;
  italic?: boolean;
  caps?: boolean;
  tone: Tone;
  /** A line under the heading. */
  rule?: RuleSpec;
  /** Space above and below, as multiples of the heading's own size. */
  before: number;
  after: number;
};
type StyleSpec = {
  label: string;
  blurb: string;
  font: BaseFont;
  /** Default accent; the person can choose another. */
  accent: string;
  neutrals: Record<'text' | 'heading' | 'muted' | 'line' | 'lineSoft' | 'panel' | 'panelLine' | 'band', string>;
  lineHeight: number;
  /** Space after a paragraph, list, table or code block, in em. */
  gap: number;
  /** The first heading, when it is the document's only H1. Null: it is an ordinary H1. */
  title: (HeadingSpec & { align: 'left' | 'center' }) | null;
  headings: [HeadingSpec, HeadingSpec, HeadingSpec, HeadingSpec, HeadingSpec, HeadingSpec];
  link: Tone;
  table: {
    headerFill: Tone | null;
    headerText: Tone;
    /** A heavier line under the header row. */
    headerRule: RuleSpec;
    /** Tint of every second body row. */
    band: Tone | null;
    /** 'grid': every cell boxed. 'rows': horizontal lines only. */
    lines: 'grid' | 'rows';
    line: Tone;
    /** Text size in em. */
    size: number;
  };
  quote: { bar: Tone; barWidth: number; fill: Tone | null; text: Tone; italic?: boolean };
  code: { fill: Tone; border: Tone | null; bar: Tone | null };
  inlineCode: { fill: Tone };
  /** Horizontal rule. `inset` shortens it from both ends, as a fraction of the text width. */
  rule: { tone: Tone; width: number; inset: number };
  /** Colour of a ticked task-list box. */
  checked: Tone;
  /** An image alone in its paragraph gets its alt text as a caption underneath. */
  captions: boolean;
};

const WARM = { text: '1F2328', heading: '16181D', muted: '5F6368', line: 'BFBFBF', lineSoft: 'DDD8D0', panel: 'F4F2EE', panelLine: 'DDD8D0', band: 'F0EDE8' };
const COOL = { text: '1F2328', heading: '111827', muted: '5B6470', line: 'D0D7DE', lineSoft: 'E3E7EC', panel: 'F6F8FA', panelLine: 'D8DEE4', band: 'F6F8FA' };

export const STYLES: Record<StyleId, StyleSpec> = {
  modern: {
    label: 'Modern',
    blurb: 'Clean sans-serif with an accent colour: coloured headings, a filled table header, tinted quotes.',
    font: 'sans',
    accent: '00BEFF',
    neutrals: COOL,
    lineHeight: 1.55,
    gap: 0.8,
    title: { size: 2.3, bold: true, tone: 'heading', rule: { tone: 'accent', width: 2.25 }, before: 0, after: 0.55, align: 'left' },
    headings: [
      { size: 1.7, bold: true, tone: 'accentText', before: 1.1, after: 0.4 },
      { size: 1.35, bold: true, tone: 'heading', rule: { tone: 'lineSoft', width: 0.75 }, before: 1.2, after: 0.5 },
      { size: 1.15, bold: true, tone: 'accentText', before: 1.2, after: 0.4 },
      { size: 1, bold: true, tone: 'heading', before: 1.2, after: 0.35 },
      { size: 0.85, bold: true, caps: true, tone: 'muted', before: 1.3, after: 0.35 },
      { size: 0.85, bold: true, italic: true, tone: 'muted', before: 1.3, after: 0.35 },
    ],
    link: 'accentText',
    table: { headerFill: 'accent', headerText: 'onAccent', headerRule: null, band: 'tint', lines: 'rows', line: 'lineSoft', size: 0.95 },
    quote: { bar: 'accent', barWidth: 3, fill: 'tint', text: 'text' },
    code: { fill: 'panel', border: 'panelLine', bar: null },
    inlineCode: { fill: 'panel' },
    rule: { tone: 'accent', width: 1.5, inset: 0.36 },
    checked: 'accentText',
    captions: true,
  },
  report: {
    label: 'Report',
    blurb: 'Classic serif report: a centred title, ruled headings, book-style tables with light row lines.',
    font: 'serif',
    accent: '1F3A5F',
    neutrals: { ...WARM, panel: 'F7F5F0', band: 'F3F1EC' },
    lineHeight: 1.6,
    gap: 0.85,
    title: { size: 2.2, tone: 'heading', rule: { tone: 'accent', width: 1 }, before: 0, after: 0.7, align: 'center' },
    headings: [
      { size: 1.6, bold: true, tone: 'heading', rule: { tone: 'accent', width: 1 }, before: 1.2, after: 0.5 },
      { size: 1.3, bold: true, tone: 'accentText', before: 1.2, after: 0.4 },
      { size: 1.12, bold: true, italic: true, tone: 'heading', before: 1.2, after: 0.35 },
      { size: 1, bold: true, tone: 'heading', before: 1.2, after: 0.3 },
      { size: 1, italic: true, tone: 'heading', before: 1.2, after: 0.3 },
      { size: 0.85, bold: true, caps: true, tone: 'muted', before: 1.3, after: 0.3 },
    ],
    link: 'accentText',
    table: { headerFill: 'band', headerText: 'heading', headerRule: { tone: 'heading', width: 1 }, band: null, lines: 'rows', line: 'lineSoft', size: 0.95 },
    quote: { bar: 'accent', barWidth: 2.25, fill: null, text: 'muted', italic: true },
    code: { fill: 'panel', border: 'panelLine', bar: null },
    inlineCode: { fill: 'panel' },
    rule: { tone: 'line', width: 0.75, inset: 0.3 },
    checked: 'accentText',
    captions: true,
  },
  technical: {
    label: 'Technical',
    blurb: 'Compact documentation look: tight spacing, underlined section headings, gridded tables, marked code.',
    font: 'sans',
    accent: '0969DA',
    neutrals: { ...COOL, band: 'F6F8FA' },
    lineHeight: 1.4,
    gap: 0.65,
    title: { size: 1.9, bold: true, tone: 'heading', rule: { tone: 'line', width: 1 }, before: 0, after: 0.5, align: 'left' },
    headings: [
      { size: 1.55, bold: true, tone: 'heading', rule: { tone: 'line', width: 0.75 }, before: 1, after: 0.45 },
      { size: 1.3, bold: true, tone: 'heading', rule: { tone: 'lineSoft', width: 0.75 }, before: 1, after: 0.45 },
      { size: 1.1, bold: true, tone: 'heading', before: 1, after: 0.35 },
      { size: 1, bold: true, tone: 'heading', before: 1, after: 0.3 },
      { size: 0.9, bold: true, tone: 'heading', before: 1, after: 0.3 },
      { size: 0.85, bold: true, tone: 'muted', before: 1, after: 0.3 },
    ],
    link: 'accentText',
    table: { headerFill: 'band', headerText: 'heading', headerRule: null, band: 'band', lines: 'grid', line: 'line', size: 0.92 },
    quote: { bar: 'line', barWidth: 3, fill: null, text: 'muted' },
    code: { fill: 'panel', border: 'line', bar: 'accent' },
    inlineCode: { fill: 'lineSoft' },
    rule: { tone: 'line', width: 2, inset: 0 },
    checked: 'accentText',
    captions: true,
  },
  plain: {
    label: 'Plain',
    blurb: 'Black on white with no decoration: bold headings, a simple boxed table. The accent only colours links.',
    font: 'sans',
    accent: '0563C1',
    neutrals: WARM,
    lineHeight: 1.5,
    gap: 0.8,
    title: null,
    headings: [
      { size: 2, bold: true, tone: 'heading', before: 0.6, after: 0.25 },
      { size: 1.5, bold: true, tone: 'heading', before: 0.9, after: 0.3 },
      { size: 1.25, bold: true, tone: 'heading', before: 1.1, after: 0.35 },
      { size: 1.1, bold: true, tone: 'heading', before: 1.2, after: 0.4 },
      { size: 1, bold: true, tone: 'heading', before: 1.2, after: 0.45 },
      { size: 1, bold: true, tone: 'muted', before: 1.2, after: 0.45 },
    ],
    link: 'accentText',
    table: { headerFill: 'band', headerText: 'text', headerRule: null, band: null, lines: 'grid', line: 'line', size: 1 },
    quote: { bar: 'lineSoft', barWidth: 2.25, fill: null, text: 'muted' },
    code: { fill: 'panel', border: 'panelLine', bar: null },
    inlineCode: { fill: 'panel' },
    rule: { tone: 'line', width: 0.75, inset: 0 },
    checked: 'text',
    captions: false,
  },
};

// Colour arithmetic. Word has no "8% of the accent": every tint is worked out here, once, as plain hex, and the
// stylesheet uses the same numbers.
const channels = (hex: string) => [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16));
const toHex = (values: number[]) => values.map(value => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, '0')).join('').toUpperCase();
/** `amount` of `b` mixed into `a` (0 = all a, 1 = all b). */
export const mix = (a: string, b: string, amount: number) => { const from = channels(a), to = channels(b); return toHex(from.map((value, index) => value + (to[index] - value) * amount)); };
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(value => { const s = value / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
/** The colour itself if text in it is readable on white, otherwise the nearest darker shade that is (4.5:1). */
export function readableOnWhite(hex: string): string {
  for (let step = 0; step <= 20; step++) {
    const shade = mix(hex, '000000', step / 20);
    if (contrast(shade, 'FFFFFF') >= 4.5) return shade;
  }
  return '000000';
}

export type Palette = Record<Tone, string>;
export type ResolvedRule = { color: string; width: number } | null;
export type ResolvedHeading = { size: number; bold: boolean; italic: boolean; caps: boolean; color: string; rule: ResolvedRule; before: number; after: number };
/** A style with its accent applied: every colour is concrete, ready for CSS and for Word. */
export type Look = {
  id: StyleId;
  label: string;
  font: { word: string; css: string };
  mono: { word: string; css: string };
  /** Body text size in points. */
  size: number;
  lineHeight: number;
  gap: number;
  palette: Palette;
  title: (ResolvedHeading & { align: 'left' | 'center' }) | null;
  headings: ResolvedHeading[];
  link: string;
  table: { headerFill: string | null; headerText: string; headerRule: ResolvedRule; band: string | null; lines: 'grid' | 'rows'; line: string; size: number };
  quote: { bar: string; barWidth: number; fill: string | null; text: string; italic: boolean };
  code: { fill: string; border: string | null; bar: string | null };
  inlineCode: { fill: string };
  rule: { color: string; width: number; inset: number };
  checked: string;
  captions: boolean;
};

/** The chosen style with the chosen accent, font and size: the one description every output is built from. */
export function resolveLook(options: ExportOptions): Look {
  const spec = STYLES[options.style] ?? STYLES.modern;
  const accent = normalizeColor(options.accent) || spec.accent;
  const palette: Palette = {
    ...spec.neutrals,
    accent,
    // Headings and links in the accent must stay readable, whatever colour was picked.
    accentText: readableOnWhite(accent),
    onAccent: contrast(accent, 'FFFFFF') >= 3 ? 'FFFFFF' : spec.neutrals.heading,
    tint: mix(accent, 'FFFFFF', 0.93),
    tintStrong: mix(accent, 'FFFFFF', 0.85),
    white: 'FFFFFF',
  };
  const tone = (name: Tone) => palette[name];
  const rule = (value: RuleSpec | undefined): ResolvedRule => (value ? { color: tone(value.tone), width: value.width } : null);
  const heading = (value: HeadingSpec): ResolvedHeading => ({
    size: value.size, bold: !!value.bold, italic: !!value.italic, caps: !!value.caps, color: tone(value.tone), rule: rule(value.rule), before: value.before, after: value.after,
  });
  return {
    id: options.style in STYLES ? options.style : 'modern',
    label: spec.label,
    font: FONTS[options.font === 'auto' ? spec.font : options.font] ?? FONTS[spec.font],
    mono: MONO_FONT,
    size: options.fontSize,
    lineHeight: spec.lineHeight,
    gap: spec.gap,
    palette,
    title: spec.title ? { ...heading(spec.title), align: spec.title.align } : null,
    headings: spec.headings.map(heading),
    link: tone(spec.link),
    table: {
      headerFill: spec.table.headerFill ? tone(spec.table.headerFill) : null,
      headerText: tone(spec.table.headerText),
      headerRule: rule(spec.table.headerRule),
      band: spec.table.band ? tone(spec.table.band) : null,
      lines: spec.table.lines,
      line: tone(spec.table.line),
      size: spec.table.size,
    },
    quote: { bar: tone(spec.quote.bar), barWidth: spec.quote.barWidth, fill: spec.quote.fill ? tone(spec.quote.fill) : null, text: tone(spec.quote.text), italic: !!spec.quote.italic },
    code: { fill: tone(spec.code.fill), border: spec.code.border ? tone(spec.code.border) : null, bar: spec.code.bar ? tone(spec.code.bar) : null },
    inlineCode: { fill: tone(spec.inlineCode.fill) },
    rule: { color: tone(spec.rule.tone), width: spec.rule.width, inset: spec.rule.inset },
    checked: tone(spec.checked),
    captions: spec.captions,
  };
}

/**
 * Where each kind of element gets its formatting in each output: the Word style id it is given, and the HTML
 * element and class it is written as. The builders use these names, and the tests hold them to it.
 */
export const ELEMENT_STYLES = {
  title: { word: 'MdTitle', html: 'h1.doc-title' },
  heading1: { word: 'Heading1', html: 'h1' },
  heading2: { word: 'Heading2', html: 'h2' },
  heading3: { word: 'Heading3', html: 'h3' },
  heading4: { word: 'Heading4', html: 'h4' },
  heading5: { word: 'Heading5', html: 'h5' },
  heading6: { word: 'Heading6', html: 'h6' },
  quote: { word: 'Quote', html: 'blockquote' },
  code: { word: 'MdCode', html: 'pre' },
  inlineCode: { word: 'MdInlineCode', html: 'code' },
  link: { word: 'Hyperlink', html: 'a' },
  table: { word: 'MdTable', html: 'table' },
  caption: { word: 'Caption', html: 'figcaption' },
  rule: { word: 'MdRule', html: 'hr' },
  listItem: { word: 'ListParagraph', html: 'li' },
  tocTitle: { word: 'TOCHeading', html: 'p.toc-title' },
  toc1: { word: 'TOC1', html: 'li.toc-1' },
  toc2: { word: 'TOC2', html: 'li.toc-2' },
  toc3: { word: 'TOC3', html: 'li.toc-3' },
  header: { word: 'Header', html: '' },
  footer: { word: 'Footer', html: '' },
} as const;
