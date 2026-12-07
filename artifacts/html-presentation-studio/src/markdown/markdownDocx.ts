import { CODE_SCALE, PAGE_SIZES, TWIPS_PER_PIXEL, TWIPS_PER_POINT, contentBox, normalizeOptions, type ExportOptions } from './markdownOptions';
import { documentTitle } from './markdownHtml';
import { listImages, type Block, type Inline, type MarkdownDocument, type TextInline } from './markdownModel';
import { buildToc, captionedImage, titleHeadingId } from './markdownOutline';
import { ELEMENT_STYLES, resolveLook, type Look, type ResolvedHeading } from './markdownStyles';

// The document model as a Word file. Built from the model, not from HTML, so the result is a native document:
// headings use Word's own Heading 1-6 styles (the navigation pane and an inserted table of contents pick them
// up), lists are real numbered and bulleted lists, links are hyperlinks, tables are tables.
//
// The look comes from the chosen document style (markdownStyles.ts), written as real Word styles: paragraph
// styles for headings, the title, quotes, code and captions, a character style for inline code, and a table
// style with a header row and banding. Someone who opens the file can restyle it from Word's style gallery
// instead of fighting formatting applied piece by piece.
//
// The `docx` library is large, so it is imported inside buildDocx: the page only downloads it when someone
// exports.

type Docx = typeof import('docx');
type DocxChild = InstanceType<Docx['Paragraph']> | InstanceType<Docx['Table']>;
type DocxInline = InstanceType<Docx['TextRun']> | InstanceType<Docx['ImageRun']> | InstanceType<Docx['ExternalHyperlink']> | InstanceType<Docx['InternalHyperlink']>;

/** A picture Word can hold as it is, with its size in pixels. */
export type DocxImage = { type: 'png' | 'jpg' | 'gif' | 'bmp'; data: Uint8Array; width: number; height: number };

export function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Reads the format and pixel size from an image's own header. The format comes from the bytes, not from the MIME
 * type in the data URL, which is often wrong. Null for anything Word can't embed directly (WebP, AVIF, SVG) or
 * that doesn't parse; the browser redraws those as PNG first (see rasterizeImages in MarkdownTool.tsx).
 */
export function readImage(data: Uint8Array): DocxImage | null {
  const u16 = (at: number) => (data[at] << 8) | data[at + 1];
  const u16le = (at: number) => data[at] | (data[at + 1] << 8);
  const u32 = (at: number) => data[at] * 0x1000000 + ((data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]);
  const sized = (type: DocxImage['type'], width: number, height: number): DocxImage | null =>
    (width > 0 && height > 0 && width <= 30000 && height <= 30000 ? { type, data, width, height } : null);
  if (data.length >= 24 && u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a) return sized('png', u32(16), u32(20));
  if (data.length >= 10 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return sized('gif', u16le(6), u16le(8));
  if (data.length >= 26 && data[0] === 0x42 && data[1] === 0x4d) {
    const height = u16le(22) | (u16le(24) << 16);
    return sized('bmp', u16le(18) | (u16le(20) << 16), Math.abs(height | 0));
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    // JPEG: walk the segments to the frame header (SOF0-SOF15, except the three markers in that range that aren't frames).
    let at = 2;
    while (at + 9 < data.length) {
      if (data[at] !== 0xff) { at++; continue; }
      const marker = data[at + 1];
      if (marker === 0xff) { at++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return sized('jpg', u16(at + 7), u16(at + 5));
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
      at += 2 + u16(at + 2);
    }
  }
  return null;
}

/** The bytes of a base64 data URL as a Word-ready image, or null when it needs redrawing first. */
export function readDataImage(src: string): DocxImage | null {
  const comma = src.indexOf(',');
  if (comma < 0) return null;
  try { return readImage(decodeBase64(src.slice(comma + 1))); } catch { return null; }
}

/** Embedded images Word can't take as they are. The page redraws these as PNG and passes them to buildDocx. */
export function imagesToRasterize(doc: MarkdownDocument): string[] {
  const sources = new Set(listImages(doc).filter(image => image.kind === 'embedded').map(image => image.src));
  return [...sources].filter(src => !readDataImage(src));
}

const LIST_STEP = 500;
const LIST_HANGING = 320;
const QUOTE_STEP = 300;
const CODE_INSET = 100;
/** Word has nine list levels; anything deeper stays on the last one. */
const MAX_LIST_LEVEL = 8;
const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STYLE = Object.fromEntries(Object.entries(ELEMENT_STYLES).map(([key, value]) => [key, value.word])) as { [K in keyof typeof ELEMENT_STYLES]: string };

/** Word counts border widths in eighths of a point. */
const eighths = (points: number) => Math.max(2, Math.round(points * 8));

/**
 * The table style, as the XML Word stores it (the docx library has no builder for table styles). The header
 * row and the banding are conditional formats of the style, so a table keeps them when rows are added in Word.
 * Every value is a number or a hex colour computed by resolveLook: nothing from the document is written here.
 */
export function tableStyleXml(look: Look): string {
  const { table } = look;
  const line = `w:val="single" w:sz="4" w:space="0" w:color="${table.line}"`;
  const borders = [`<w:top ${line}/>`, table.lines === 'grid' ? `<w:left ${line}/>` : '', `<w:bottom ${line}/>`, table.lines === 'grid' ? `<w:right ${line}/>` : '', `<w:insideH ${line}/>`, table.lines === 'grid' ? `<w:insideV ${line}/>` : ''].join('');
  const size = Math.round(look.size * table.size * 2);
  const padV = Math.round(look.size * 0.3 * TWIPS_PER_POINT), padH = Math.round(look.size * 0.55 * TWIPS_PER_POINT);
  const shade = (fill: string) => `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`;
  const headerRule = table.headerRule ? `<w:tcBorders><w:bottom w:val="single" w:sz="${eighths(table.headerRule.width)}" w:space="0" w:color="${table.headerRule.color}"/></w:tcBorders>` : '';
  return `<w:style w:type="table" w:styleId="${STYLE.table}"><w:name w:val="Markdown Table"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="59"/><w:qFormat/>`
    + `<w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:rPr><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>`
    + `<w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblStyleColBandSize w:val="1"/><w:tblBorders>${borders}</w:tblBorders>`
    + `<w:tblCellMar><w:top w:w="${padV}" w:type="dxa"/><w:left w:w="${padH}" w:type="dxa"/><w:bottom w:w="${padV}" w:type="dxa"/><w:right w:w="${padH}" w:type="dxa"/></w:tblCellMar></w:tblPr>`
    + `<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:bCs/><w:color w:val="${table.headerText}"/></w:rPr><w:tcPr>${headerRule}${table.headerFill ? shade(table.headerFill) : ''}</w:tcPr></w:tblStylePr>`
    + (table.band ? `<w:tblStylePr w:type="band2Horz"><w:tcPr>${shade(table.band)}</w:tcPr></w:tblStylePr>` : '')
    + '</w:style>';
}

type Context = { left: number; quote: boolean; listDepth: number; tight: boolean };
type RunStyle = { color?: string; italic?: boolean; link?: boolean };

/**
 * Builds the .docx bytes. `rasterized` holds PNG versions of the images listed by imagesToRasterize, keyed by
 * their data URL; an image missing from it is replaced by its alt text.
 */
export async function buildDocx(doc: MarkdownDocument, rawOptions: Partial<ExportOptions>, rasterized: ReadonlyMap<string, DocxImage> = new Map()): Promise<Uint8Array> {
  const docx = await import('docx');
  const {
    AlignmentType, Bookmark, BorderStyle, BuilderElement, Document, ExternalHyperlink, Footer, Header, HeadingLevel, ImageRun, InternalHyperlink,
    LevelFormat, LineRuleType, Packer, PageNumber, Paragraph, ShadingType, StringContainer, Tab, Table, TableCell, TableRow, TextRun, UnderlineType, WidthType,
  } = docx;
  const options = normalizeOptions(rawOptions);
  const look = resolveLook(options);
  const box = contentBox(options);
  const page = PAGE_SIZES[options.pageSize];
  const font = look.font.word;
  const mono = look.mono.word;
  const title = documentTitle(doc, options);
  // Word counts font sizes in half-points and spacing in twentieths of a point.
  const halfPoints = (em: number) => Math.round(look.size * em * 2);
  const twips = (em: number, base = look.size) => Math.round(em * base * TWIPS_PER_POINT);
  const gap = twips(look.gap);
  const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
  const shade = (fill: string) => ({ type: ShadingType.CLEAR, fill, color: 'auto' });
  const lineBorder = (color: string, points: number, space = 0) => ({ style: BorderStyle.SINGLE, size: eighths(points), color, space });

  const titleId = look.title ? titleHeadingId(doc) : null;
  const toc = options.toc ? buildToc(doc) : [];

  // Headings get a bookmark so `[text](#heading)` links and the contents list work inside the Word file. Word
  // limits bookmark names to 40 letters, digits and underscores, so they are numbered; the leading underscore
  // hides them from its dialog.
  const bookmarks = new Map<string, string>();
  const nameHeadings = (blocks: Block[]) => {
    for (const block of blocks) {
      if (block.type === 'heading') bookmarks.set(block.id, `_md_h${bookmarks.size + 1}`);
      else if (block.type === 'quote') nameHeadings(block.blocks);
      else if (block.type === 'list') block.items.forEach(item => nameHeadings(item.blocks));
    }
  };
  nameHeadings(doc.blocks);

  const images = new Map<string, DocxImage | null>();
  const imageFor = (src: string) => {
    if (!images.has(src)) images.set(src, rasterized.get(src) ?? readDataImage(src));
    return images.get(src) ?? null;
  };

  // Lists. Every Markdown list gets its own numbering instance, which is what makes Word restart at 1 (or at the
  // list's own first number) instead of carrying on from the previous list. A numbering's first number is part
  // of its definition, so there is one definition per distinct start value.
  const BULLETS = 'md-bullets';
  const orderedStarts = new Set<number>();
  let listCount = 0;
  const levels = (start: number, pick: (level: number) => { format: (typeof LevelFormat)[keyof typeof LevelFormat]; text: string }) =>
    Array.from({ length: MAX_LIST_LEVEL + 1 }, (_, level) => ({
      level, ...pick(level), start, alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: LIST_STEP * (level + 1), hanging: LIST_HANGING } } },
    }));

  const textRun = (item: TextInline, style: RunStyle) => new TextRun({
    text: item.text,
    ...(item.bold ? { bold: true } : {}),
    ...(item.italic || style.italic ? { italics: true } : {}),
    ...(item.strike ? { strike: true } : {}),
    // A run takes one character style. Inline code inside a link keeps the link's and gets its look directly.
    ...(item.code ? (style.link ? { font: mono, shading: shade(look.inlineCode.fill) } : { style: STYLE.inlineCode }) : {}),
    ...(style.link ? { style: STYLE.link } : style.color ? { color: style.color } : {}),
  });
  const note = (text: string) => new TextRun({ text, italics: true, color: look.palette.muted });

  /** `width` is the room the paragraph has, in twips; pictures wider than it are scaled down to fit. */
  const runs = (inlines: Inline[], style: RunStyle, width: number): DocxInline[] => inlines.flatMap((item): DocxInline[] => {
    if (item.type === 'text') return [textRun(item, style)];
    if (item.type === 'break') return [new TextRun({ break: 1 })];
    if (item.type === 'link') {
      const children = runs(item.children, { ...style, link: true }, width);
      if (!item.href.startsWith('#')) return [new ExternalHyperlink({ link: item.href, children })];
      const anchor = bookmarks.get(item.href.slice(1));
      return anchor ? [new InternalHyperlink({ anchor, children })] : runs(item.children, style, width);
    }
    if (item.kind === 'remote') {
      // Fetching a remote picture would send a request off this device, so it becomes a link labelled with its alt text.
      const label = new TextRun({ text: item.alt || item.src, style: STYLE.link });
      return [style.link ? label : new ExternalHyperlink({ link: item.src, children: [label] })];
    }
    const image = item.kind === 'embedded' ? imageFor(item.src) : null;
    if (!image) return [note(`[image: ${item.alt || (item.kind === 'missing' && item.src) || 'not shown'}]`)];
    const scale = Math.min(1, Math.max(48, width / TWIPS_PER_PIXEL) / image.width, (box.height * 0.9) / TWIPS_PER_PIXEL / image.height);
    return [new ImageRun({
      type: image.type,
      data: image.data,
      transformation: { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) },
      altText: { name: item.alt.slice(0, 80) || 'Image', title: item.alt.slice(0, 250), description: item.alt },
    })];
  });

  const quoteBar = { left: lineBorder(look.quote.bar, look.quote.barWidth, 8) };
  /**
   * Indent, and inside a quote its bar and tint, for the paragraphs that aren't plain quote text (list items,
   * headings, captions): those keep their own style, so the quote's look is added to them directly.
   */
  const frame = (context: Context) => ({
    ...(context.left ? { indent: { left: context.left } } : {}),
    ...(context.quote ? { border: quoteBar, ...(look.quote.fill ? { shading: shade(look.quote.fill) } : {}) } : {}),
  });
  const quoted = (context: Context): RunStyle => (context.quote ? { color: look.quote.text, italic: look.quote.italic } : {});

  const build = (blocks: Block[], context: Context): DocxChild[] => blocks.flatMap((block): DocxChild[] => {
    const width = Math.max(1440, box.width - context.left);
    switch (block.type) {
      case 'heading':
        return [new Paragraph({
          // The title has its own style; it keeps outline level 1, so it still leads the navigation pane.
          ...(block.id === titleId ? { style: STYLE.title } : { heading: HEADINGS[block.level - 1] }),
          ...frame(context),
          children: [new Bookmark({ id: bookmarks.get(block.id) ?? '_md_h0', children: runs(block.inlines, {}, width) })],
        })];
      case 'paragraph': {
        const figure = look.captions ? captionedImage(block) : null;
        if (figure?.kind === 'embedded' && imageFor(figure.src)) {
          return [
            new Paragraph({ ...frame(context), alignment: AlignmentType.CENTER, keepNext: true, spacing: { after: 60 }, children: runs(block.inlines, {}, width) }),
            new Paragraph({ style: STYLE.caption, ...frame(context), children: [new TextRun({ text: figure.alt.trim() })] }),
          ];
        }
        if (context.quote) return [new Paragraph({ style: STYLE.quote, indent: { left: context.left }, ...(context.tight ? { spacing: { after: 60 } } : {}), children: runs(block.inlines, {}, width) })];
        return [new Paragraph({ ...frame(context), ...(context.tight ? { spacing: { after: 60 } } : {}), children: runs(block.inlines, {}, width) })];
      }
      case 'code': {
        // One paragraph with a line break per line: the panel stays in one piece, and Word can only move to the
        // next page between lines. Font, shading and border all come from the Code Block style.
        const lines = block.text.replace(/\t/g, '    ').split('\n');
        return [new Paragraph({
          style: STYLE.code,
          ...(context.left ? { indent: { left: context.left + CODE_INSET, right: CODE_INSET } } : {}),
          children: lines.map((line, index) => new TextRun({ text: line, ...(index ? { break: 1 } : {}) })),
        })];
      }
      case 'quote':
        return build(block.blocks, { ...context, left: context.left + QUOTE_STEP, quote: true });
      case 'rule': {
        const inset = Math.round(width * look.rule.inset);
        return [new Paragraph({ style: STYLE.rule, ...(context.left ? { indent: { left: context.left + inset, right: inset } } : {}) })];
      }
      case 'list': {
        const level = Math.min(context.listDepth, MAX_LIST_LEVEL);
        if (block.ordered) orderedStarts.add(block.start);
        const numbering = { reference: block.ordered ? `md-ordered-${block.start}` : BULLETS, level, instance: ++listCount };
        const left = context.left + LIST_STEP;
        const inner: Context = { ...context, left, listDepth: context.listDepth + 1, tight: block.tight };
        return block.items.flatMap(item => {
          const lead = item.blocks[0]?.type === 'paragraph' ? item.blocks[0] : null;
          const task = item.checked !== null;
          // In a bulleted list the checkbox takes the bullet's place; in a numbered one it follows the number.
          const boxOnly = task && !block.ordered;
          const checkbox = task
            ? [new TextRun({ text: item.checked ? '☑' : '☐', ...(item.checked ? { color: look.checked } : {}) }), boxOnly ? new TextRun({ children: [new Tab()] }) : new TextRun({ text: ' ' })]
            : [];
          const head = new Paragraph({
            ...(boxOnly ? { style: STYLE.listItem } : { numbering }),
            ...frame(context),
            indent: { left, hanging: LIST_HANGING },
            ...(block.tight ? { spacing: { after: 60 } } : {}),
            children: [...checkbox, ...(lead ? runs(lead.inlines, quoted(context), Math.max(1440, box.width - left)) : [])],
          });
          return [head, ...build(lead ? item.blocks.slice(1) : item.blocks, inner)];
        });
      }
      case 'table': {
        const columns = Math.max(1, block.header.length);
        // Columns share the width in proportion to their longest cell, within limits so one long cell can't starve the rest.
        const weights = Array.from({ length: columns }, (_, column) => {
          const longest = Math.max(...[block.header, ...block.rows].map(row => inlineLength(row[column] ?? [])));
          return Math.min(40, Math.max(6, longest));
        });
        const total = weights.reduce((sum, weight) => sum + weight, 0);
        const widths = weights.map(weight => Math.floor((width * weight) / total));
        const row = (cells: Inline[][], header: boolean) => new TableRow({
          // The header row repeats at the top of every page the table runs onto, and no row is split across pages.
          tableHeader: header,
          cantSplit: true,
          children: Array.from({ length: columns }, (_, column) => new TableCell({
            width: { size: widths[column], type: WidthType.DXA },
            children: [new Paragraph({
              alignment: block.align[column] === 'center' ? AlignmentType.CENTER : block.align[column] === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT,
              children: runs(cells[column] ?? [], {}, widths[column] - 240),
            })],
          })),
        });
        return [
          new Table({
            // Borders, header shading, banding and cell padding all come from the table style.
            style: STYLE.table,
            tableLook: { firstRow: true, lastRow: false, firstColumn: false, lastColumn: false, noHBand: false, noVBand: true },
            width: { size: widths.reduce((sum, value) => sum + value, 0), type: WidthType.DXA },
            columnWidths: widths,
            ...(context.left ? { indent: { size: context.left, type: WidthType.DXA } } : {}),
            rows: [row(block.header, true), ...block.rows.map(cells => row(cells, false))],
          }),
          // Space after the table; without a paragraph here two tables in a row would also merge into one.
          new Paragraph({ spacing: { after: 0, line: Math.max(120, gap), lineRule: LineRuleType.EXACT } }),
        ];
      }
    }
  });

  // The contents list is a real Word TOC field holding ready-made entries: links to the heading bookmarks, so it
  // works as it is and nothing asks to update it on opening. "Update field" in Word rebuilds it with page numbers.
  const tocBlocks = (): DocxChild[] => {
    if (!toc.length) return [];
    const fieldChar = (type: 'begin' | 'separate' | 'end') => new BuilderElement({ name: 'w:fldChar', attributes: { type: { key: 'w:fldCharType', value: type } } });
    // The field names the heading levels the entries were built from, so updating it in Word gives the same
    // list (a title above them is not a section and stays out).
    const first = Math.min(...toc.map(entry => entry.heading));
    const begin = new TextRun({ children: [fieldChar('begin'), new StringContainer('w:instrText', ` TOC \\o "${first}-${first + 2}" \\h \\z `), fieldChar('separate')] });
    const end = new TextRun({ children: [fieldChar('end')] });
    const entries = toc.map((entry, index) => new Paragraph({
      style: [STYLE.toc1, STYLE.toc2, STYLE.toc3][entry.level - 1],
      ...(index === toc.length - 1 ? { spacing: { after: Math.round(gap * 1.5) } } : {}),
      children: [
        ...(index === 0 ? [begin] : []),
        new InternalHyperlink({ anchor: bookmarks.get(entry.id) ?? '_md_h0', children: [new TextRun({ text: entry.text })] }),
        ...(index === toc.length - 1 ? [end] : []),
      ],
    }));
    return [new Paragraph({ style: STYLE.tocTitle, children: [new TextRun({ text: 'Contents' })] }), ...entries];
  };

  const top: Context = { left: 0, quote: false, listDepth: 0, tight: false };
  const lead = titleHeadingId(doc) ? 1 : 0;
  const children = [...build(doc.blocks.slice(0, lead), top), ...tocBlocks(), ...build(doc.blocks.slice(lead), top)];

  // Styles. A heading's spacing is given in multiples of its own size, as in the stylesheet.
  const headingStyle = (heading: ResolvedHeading) => {
    const points = look.size * heading.size;
    return {
      run: {
        font, size: Math.round(points * 2), color: heading.color, bold: heading.bold, italics: heading.italic, allCaps: heading.caps,
        ...(heading.caps ? { characterSpacing: 12 } : {}),
      },
      paragraph: {
        spacing: { before: twips(heading.before, points), after: twips(heading.after, points), line: 250 },
        // keepNext holds a heading on the same page as the paragraph that follows it.
        keepNext: true,
        keepLines: true,
        ...(heading.rule ? { border: { bottom: lineBorder(heading.rule.color, heading.rule.width, 4) } } : {}),
      },
    };
  };
  const codeLine = look.code.border ? lineBorder(look.code.border, 0.5, 4) : null;
  const ruleInset = Math.round(box.width * look.rule.inset);
  const author = options.author.trim();
  // A header or footer needs room inside the page margin, or Word pushes the text down to make it.
  const edge = Math.min(708, Math.round(box.margin / 2));
  const marginText = { size: 18, color: look.palette.muted };

  const file = new Document({
    title,
    creator: author,
    lastModifiedBy: author,
    description: '',
    // The table style travels as a styles part of its own; the library merges it with the styles below.
    externalStyles: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${WORD_NAMESPACE}">${tableStyleXml(look)}</w:styles>`,
    styles: {
      default: {
        document: { run: { font, size: halfPoints(1), color: look.palette.text }, paragraph: { spacing: { after: gap, line: Math.round(look.lineHeight * 200) } } },
        heading1: headingStyle(look.headings[0]), heading2: headingStyle(look.headings[1]), heading3: headingStyle(look.headings[2]),
        heading4: headingStyle(look.headings[3]), heading5: headingStyle(look.headings[4]), heading6: headingStyle(look.headings[5]),
        hyperlink: { run: { color: look.link, underline: { type: UnderlineType.SINGLE } } },
        caption: { run: { italics: true, size: halfPoints(0.9), color: look.palette.muted }, paragraph: { alignment: AlignmentType.CENTER, spacing: { before: 0, after: gap } } },
      },
      paragraphStyles: [
        ...(look.title ? [{
          id: STYLE.title, name: 'Document Title', basedOn: 'Normal', next: 'Normal', quickFormat: true,
          run: headingStyle(look.title).run,
          paragraph: { ...headingStyle(look.title).paragraph, outlineLevel: 0, alignment: look.title.align === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT },
        }] : []),
        {
          id: STYLE.quote, name: 'Quote', basedOn: 'Normal', quickFormat: true,
          run: { color: look.quote.text, italics: look.quote.italic },
          paragraph: { indent: { left: QUOTE_STEP }, border: quoteBar, ...(look.quote.fill ? { shading: shade(look.quote.fill) } : {}) },
        },
        {
          id: STYLE.code, name: 'Code Block', basedOn: 'Normal', quickFormat: true,
          run: { font: mono, size: halfPoints(CODE_SCALE) },
          paragraph: {
            alignment: AlignmentType.LEFT,
            // Word draws a paragraph's border outside its text; the indent pulls the panel back inside the margins.
            indent: { left: CODE_INSET, right: CODE_INSET },
            shading: shade(look.code.fill),
            border: {
              ...(codeLine ? { top: codeLine, bottom: codeLine, right: codeLine, left: codeLine } : {}),
              ...(look.code.bar ? { left: lineBorder(look.code.bar, 3, 4) } : {}),
            },
            spacing: { before: 80, after: Math.max(gap, 160), line: 260 },
          },
        },
        {
          id: STYLE.rule, name: 'Horizontal Rule', basedOn: 'Normal', next: 'Normal',
          paragraph: { indent: { left: ruleInset, right: ruleInset }, border: { bottom: lineBorder(look.rule.color, look.rule.width, 1) }, spacing: { before: 120, after: 240 } },
        },
        { id: STYLE.tocTitle, name: 'TOC Heading', basedOn: 'Normal', next: 'Normal', run: { bold: true, size: halfPoints(1.1), color: look.palette.heading }, paragraph: { keepNext: true, spacing: { before: 120, after: 80 } } },
        // Replacements for the library's TOC 1-3, with tighter spacing.
        ...[STYLE.toc1, STYLE.toc2, STYLE.toc3].map((id, index) => ({
          id, name: `toc ${index + 1}`, basedOn: 'Normal', next: 'Normal', run: { color: look.link }, paragraph: { indent: { left: index * twips(1.4) }, spacing: { after: 50 } },
        })),
        { id: STYLE.header, name: 'header', basedOn: 'Normal', run: marginText, paragraph: { spacing: { after: 0 } } },
        { id: STYLE.footer, name: 'footer', basedOn: 'Normal', run: marginText, paragraph: { spacing: { after: 0 } } },
      ],
      characterStyles: [
        { id: STYLE.inlineCode, name: 'Inline Code', basedOn: 'DefaultParagraphFont', quickFormat: true, run: { font: mono, shading: shade(look.inlineCode.fill) } },
      ],
    },
    numbering: {
      config: [
        { reference: BULLETS, levels: levels(1, level => ({ format: LevelFormat.BULLET, text: ['•', '◦', '▪'][level % 3] })) },
        ...[...orderedStarts].map(start => ({
          reference: `md-ordered-${start}`,
          levels: levels(start, level => ({ format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3], text: `%${level + 1}.` })),
        })),
      ],
    },
    sections: [{
      properties: { page: { size: { width: page.width, height: page.height }, margin: { top: box.margin, right: box.margin, bottom: box.margin, left: box.margin, header: edge, footer: edge } } },
      ...(options.headerTitle ? { headers: { default: new Header({ children: [new Paragraph({ style: STYLE.header, alignment: AlignmentType.RIGHT, children: [new TextRun({ text: title })] })] }) } } : {}),
      ...(options.pageNumbers ? { footers: { default: new Footer({ children: [new Paragraph({ style: STYLE.footer, alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT] })] })] }) } } : {}),
      children: children.length ? children : [new Paragraph({})],
    }],
  });
  return new Uint8Array(await Packer.toArrayBuffer(file));
}

/** Rough length of a table cell's text, for sharing out column widths. */
function inlineLength(inlines: Inline[]): number {
  return inlines.reduce((sum, item) => sum + (item.type === 'text' ? item.text.length : item.type === 'link' ? inlineLength(item.children) : item.type === 'image' ? 12 : 0), 0);
}
