import { Lexer } from 'marked';

// Markdown to a small document model. The Markdown usually comes from an AI agent, so it is untrusted: this file
// is where it stops being markup. The model holds only plain text, a fixed set of block and inline kinds, link
// targets that passed an allow-list, and images that are either embedded bytes or a remote address. Raw HTML in
// the Markdown ends up as literal text. The HTML preview, the print document and the Word file are all built from
// this model, never from HTML that marked rendered.

export type Marks = { bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean };
export type TextInline = { type: 'text'; text: string } & Marks;
export type BreakInline = { type: 'break' };
/**
 * `embedded`: `src` is a base64 `data:image/...` URL (written in the Markdown, or a local file the person attached).
 * `remote`: `src` is an http(s) address; nothing here ever fetches it.
 * `missing`: nothing to show. `src` is the name of a local file that hasn't been attached, or '' when the address
 *   is one that can't be used at all (an unsupported data URL, a `javascript:` address...).
 */
export type ImageInline = { type: 'image'; kind: 'embedded' | 'remote' | 'missing'; src: string; alt: string };
/** `href` is an absolute http, https, mailto or tel address, or `#id` of a heading in this document. */
export type LinkInline = { type: 'link'; href: string; children: Array<TextInline | BreakInline | ImageInline> };
export type Inline = TextInline | BreakInline | ImageInline | LinkInline;

export type Align = 'left' | 'center' | 'right' | null;
export type ListItem = { checked: boolean | null; blocks: Block[] };
export type Block =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; id: string; inlines: Inline[] }
  | { type: 'paragraph'; inlines: Inline[] }
  | { type: 'code'; text: string; lang: string }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'list'; ordered: boolean; start: number; tight: boolean; items: ListItem[] }
  | { type: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

export type MarkdownDocument = {
  blocks: Block[];
  /** Plain text of the first heading, or '' when there is none. */
  title: string;
};

export type ParseOptions = {
  /** Local image files the person attached: `imageKey(file name)` to base64 data URL. */
  images?: ReadonlyMap<string, string>;
};

// Marked's tokens are a wide union with optional fields; this is the subset read here.
type Tok = {
  type: string; raw?: string; text?: string; tokens?: Tok[]; depth?: number; lang?: string; href?: string;
  ordered?: boolean; start?: number | ''; loose?: boolean; items?: Tok[]; task?: boolean; checked?: boolean;
  header?: Tok[]; rows?: Tok[][]; align?: Align[]; block?: boolean;
};

/** Blocks nested deeper than this (quotes in lists in quotes...) are kept as plain text instead of recursing further. */
const MAX_DEPTH = 24;

// Characters XML 1.0 forbids. One of them inside a .docx makes Word refuse the whole file, so they are removed
// from the source before parsing (and from decoded entities, which could bring them back). In unicode mode a
// well-formed surrogate pair is one code point, so the last range only catches lone surrogates.
const XML_INVALID = /[\u{0}-\u{8}\u{b}\u{c}\u{e}-\u{1f}\u{fffe}\u{ffff}\u{d800}-\u{dfff}]/gu;
export const cleanText = (text: string) => text.replace(/\r\n?/g, '\n').replace(XML_INVALID, '');

// Marked decodes numeric character references itself and leaves named ones alone. The common named ones are
// decoded here; an unknown name stays as typed.
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\xa0', copy: '©', reg: '®', trade: '™', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•',
  middot: '·', deg: '°', times: '×', divide: '÷', plusmn: '±', micro: 'µ', para: '¶', sect: '§', euro: '€',
  pound: '£', yen: '¥', cent: '¢', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', le: '≤', ge: '≥',
  ne: '≠', asymp: '≈', infin: '∞', check: '✓', cross: '✗', frac12: '½', frac14: '¼', frac34: '¾', colon: ':',
  lpar: '(', rpar: ')', num: '#', excl: '!', quest: '?', ensp: '\u{2002}', emsp: '\u{2003}', thinsp: '\u{2009}',
};
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/g, (match, body: string) => {
    if (body[0] !== '#') return NAMED_ENTITIES[body] ?? match;
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\u{fffd}';
    return cleanText(String.fromCodePoint(code));
  });
}

// What a browser's URL parser ignores at either end of an address: spaces, control and zero-width characters.
const URL_EDGES = /^[\u{0}-\u{20}\u{7f}-\u{a0}\u{200b}-\u{200f}\u{2028}\u{2029}\u{feff}]+|[\u{0}-\u{20}\u{7f}-\u{a0}\u{200b}-\u{200f}\u{2028}\u{2029}\u{feff}]+$/gu;

/**
 * A link target that is safe to put in a document, or null. An allow-list, not a block-list: only absolute http,
 * https, mailto and tel addresses pass (re-serialised by the URL parser), plus `#fragment` for headings in the
 * same document. `javascript:`, `data:`, `vbscript:`, `file:`, relative paths and anything that doesn't parse
 * are dropped; the caller keeps the link's text.
 */
export function safeLinkHref(raw: string): string | null {
  // Tabs and line breaks are ignored anywhere in an address, which is how `java<tab>script:` gets past naive checks.
  const value = decodeEntities(raw).replace(/[\t\n\r]/g, '').replace(URL_EDGES, '');
  if (value.startsWith('#')) {
    let fragment = value.slice(1);
    try { fragment = decodeURIComponent(fragment); } catch { /* keep it as typed */ }
    return fragment ? `#${fragment}` : null;
  }
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value)?.[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto' && scheme !== 'tel') return null;
  try {
    const url = new URL(value);
    if ((scheme === 'http' || scheme === 'https') && !url.hostname) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Image formats a browser draws from a data URL. Base64 only, so the address has no characters to escape. */
const DATA_IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp|bmp|avif|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/i;
export function safeDataImage(raw: string): string | null {
  const value = raw.replace(/\s+/g, '');
  return value.length > 30 && DATA_IMAGE.test(value) ? value : null;
}

/** How an attached file is matched to `![alt](path/Chart.PNG)`: by file name alone, ignoring folders and case. */
export function imageKey(reference: string): string {
  // \x5c is a backslash: Windows paths count as folders too.
  let name = reference.split(/[?#]/)[0].replace(/\x5c/g, '/');
  try { name = decodeURIComponent(name); } catch { /* keep it as typed */ }
  return name.slice(name.lastIndexOf('/') + 1).trim().toLowerCase();
}

function toImage(token: Tok, images: ReadonlyMap<string, string> | undefined): ImageInline {
  const alt = plainText(toInlines(token.tokens ?? [], {}, undefined, true)).trim() || decodeEntities(token.text ?? '').trim();
  const href = decodeEntities(token.href ?? '').trim();
  if (/^data:/i.test(href)) {
    const src = safeDataImage(href);
    return src ? { type: 'image', kind: 'embedded', src, alt } : { type: 'image', kind: 'missing', src: '', alt };
  }
  if (/^https?:/i.test(href)) {
    const src = safeLinkHref(href);
    return src ? { type: 'image', kind: 'remote', src, alt } : { type: 'image', kind: 'missing', src: '', alt };
  }
  // Any other scheme (javascript:, file:, blob:...) is not a file someone could attach; only the alt text is kept.
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[/\x5c]/i.test(href)) return { type: 'image', kind: 'missing', src: '', alt };
  const key = imageKey(href);
  const attached = safeDataImage(images?.get(key) ?? '');
  return attached ? { type: 'image', kind: 'embedded', src: attached, alt } : { type: 'image', kind: 'missing', src: key || href.slice(0, 120), alt };
}

const sameMarks = (a: Marks, b: Marks) => !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.strike === !!b.strike && !!a.code === !!b.code;

function toInlines(tokens: Tok[], marks: Marks, images: ReadonlyMap<string, string> | undefined, inLink = false): Inline[] {
  const out: Inline[] = [];
  // Neighbouring text with the same formatting is kept as one run.
  const push = (...items: Inline[]) => {
    for (const item of items) {
      const last = out[out.length - 1];
      if (item.type === 'text' && last?.type === 'text' && sameMarks(last, item)) last.text += item.text;
      else if (item.type !== 'text' || item.text) out.push(item);
    }
  };
  const pushText = (text: string, extra: Marks = {}) => push({ type: 'text', text, ...marks, ...extra });
  for (const token of tokens) {
    switch (token.type) {
      case 'strong': push(...toInlines(token.tokens ?? [], { ...marks, bold: true }, images, inLink)); break;
      case 'em': push(...toInlines(token.tokens ?? [], { ...marks, italic: true }, images, inLink)); break;
      case 'del': push(...toInlines(token.tokens ?? [], { ...marks, strike: true }, images, inLink)); break;
      case 'codespan': pushText(token.text ?? '', { code: true }); break;
      case 'br': push({ type: 'break' }); break;
      case 'escape': pushText(token.text ?? ''); break;
      case 'checkbox': break; // read from the list item instead
      case 'image': push(toImage(token, images)); break;
      case 'link': {
        const children = toInlines(token.tokens ?? [], marks, images, true) as LinkInline['children'];
        const href = inLink ? null : safeLinkHref(token.href ?? '');
        // An unsafe or unusable target loses the link, never the words.
        if (href && children.length) push({ type: 'link', href, children });
        else push(...children);
        break;
      }
      case 'html': {
        // Raw HTML is never passed through. A line break is understood, a comment is dropped as every Markdown
        // renderer does, and any other tag is shown as the text that was typed.
        const html = (token.text ?? token.raw ?? '').trim();
        if (/^<br\s*\/?>$/i.test(html)) push({ type: 'break' });
        else if (!/^<!--[^]*-->$/.test(html)) pushText((token.text ?? token.raw ?? '').replace(/\n/g, ' '));
        break;
      }
      default:
        if (token.tokens?.length) push(...toInlines(token.tokens, marks, images, inLink));
        // A soft line break inside a paragraph is a space, as in HTML.
        else pushText(decodeEntities(token.text ?? token.raw ?? '').replace(/\n/g, ' '));
    }
  }
  return out;
}

function literalParagraph(text: string): Block {
  const inlines: Inline[] = [];
  text.split('\n').forEach((line, index) => {
    if (index) inlines.push({ type: 'break' });
    if (line) inlines.push({ type: 'text', text: line });
  });
  return { type: 'paragraph', inlines };
}

function toBlocks(tokens: Tok[], images: ReadonlyMap<string, string> | undefined, depth: number): Block[] {
  const blocks: Block[] = [];
  for (const token of tokens) {
    if (depth > MAX_DEPTH) {
      const text = (token.raw ?? token.text ?? '').trim();
      if (text) blocks.push(literalParagraph(text));
      continue;
    }
    switch (token.type) {
      case 'space': case 'def': case 'checkbox': break;
      case 'heading':
        blocks.push({ type: 'heading', level: Math.min(6, Math.max(1, token.depth ?? 1)) as 1, id: '', inlines: toInlines(token.tokens ?? [], {}, images) });
        break;
      case 'code':
        blocks.push({ type: 'code', text: token.text ?? '', lang: (token.lang ?? '').trim().split(/\s+/)[0].slice(0, 40) });
        break;
      case 'hr': blocks.push({ type: 'rule' }); break;
      case 'blockquote': blocks.push({ type: 'quote', blocks: toBlocks(token.tokens ?? [], images, depth + 1) }); break;
      case 'list':
        blocks.push({
          type: 'list',
          ordered: !!token.ordered,
          start: token.ordered && typeof token.start === 'number' && token.start >= 0 ? Math.min(token.start, 32000) : 1,
          tight: !token.loose,
          items: (token.items ?? []).map(item => ({ checked: item.task ? !!item.checked : null, blocks: toBlocks(item.tokens ?? [], images, depth + 1) })),
        });
        break;
      case 'table': {
        const header = (token.header ?? []).map(cell => toInlines(cell.tokens ?? [], {}, images));
        const width = header.length;
        blocks.push({
          type: 'table',
          align: Array.from({ length: width }, (_, column) => token.align?.[column] ?? null),
          header,
          rows: (token.rows ?? []).map(row => Array.from({ length: width }, (_, column) => toInlines(row[column]?.tokens ?? [], {}, images))),
        });
        break;
      }
      case 'html': {
        // A block of raw HTML becomes a paragraph of literal text; comments are dropped.
        const text = (token.text ?? token.raw ?? '').replace(/<!--[^]*?-->/g, '').trim();
        if (text) blocks.push(literalParagraph(text));
        break;
      }
      default: {
        // 'paragraph', and 'text' (the unwrapped line of a tight list item).
        const inlines = toInlines(token.tokens ?? [{ type: 'text', text: token.text ?? token.raw ?? '' }], {}, images);
        if (inlines.length) blocks.push({ type: 'paragraph', inlines });
      }
    }
  }
  return blocks;
}

export function plainText(inlines: Inline[]): string {
  return inlines.map(item => (item.type === 'text' ? item.text : item.type === 'break' ? ' ' : item.type === 'image' ? item.alt : plainText(item.children))).join('');
}

/** GitHub-style heading anchor: lower case, punctuation removed, spaces to hyphens. */
export function slugify(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-');
}

/** Calls `visit` with every list of inlines in the document (headings, paragraphs, table cells), nested blocks included. */
function eachInlineList(blocks: Block[], visit: (inlines: Inline[], block: Block) => Inline[]) {
  for (const block of blocks) {
    if (block.type === 'heading' || block.type === 'paragraph') block.inlines = visit(block.inlines, block);
    else if (block.type === 'quote') eachInlineList(block.blocks, visit);
    else if (block.type === 'list') for (const item of block.items) eachInlineList(item.blocks, visit);
    else if (block.type === 'table') {
      block.header = block.header.map(cell => visit(cell, block));
      block.rows = block.rows.map(row => row.map(cell => visit(cell, block)));
    }
  }
}

export function parseMarkdown(markdown: string, options: ParseOptions = {}): MarkdownDocument {
  const tokens = Lexer.lex(cleanText(markdown), { gfm: true }) as unknown as Tok[];
  const blocks = toBlocks(tokens, options.images, 0);

  // Give every heading a unique id, then keep only the `#fragment` links that point at one.
  const ids = new Set<string>();
  let title: string | null = null;
  eachInlineList(blocks, (inlines, block) => {
    if (block.type !== 'heading') return inlines;
    const text = plainText(inlines).trim();
    title ??= text;
    const base = slugify(text) || 'section';
    let id = base;
    for (let n = 1; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    block.id = id;
    return inlines;
  });
  eachInlineList(blocks, inlines => {
    if (!inlines.some(item => item.type === 'link' && item.href.startsWith('#'))) return inlines;
    const kept: Inline[] = [];
    const add = (item: Inline) => {
      const last = kept[kept.length - 1];
      if (item.type === 'text' && last?.type === 'text' && sameMarks(last, item)) last.text += item.text;
      else kept.push(item);
    };
    for (const item of inlines) {
      if (item.type !== 'link' || !item.href.startsWith('#')) { add(item); continue; }
      const wanted = item.href.slice(1);
      const id = ids.has(wanted) ? wanted : ids.has(slugify(wanted)) ? slugify(wanted) : null;
      // No such heading: the words stay, joined back into the text around them.
      if (id) add({ ...item, href: `#${id}` });
      else item.children.forEach(add);
    }
    return kept;
  });
  return { blocks, title: title ?? '' };
}

/** Every image in the document, in reading order (the same data URL may appear more than once). */
export function listImages(doc: MarkdownDocument): ImageInline[] {
  const found: ImageInline[] = [];
  const scan = (inlines: Inline[]) => {
    for (const item of inlines) {
      if (item.type === 'image') found.push(item);
      else if (item.type === 'link') scan(item.children);
    }
    return inlines;
  };
  eachInlineList(doc.blocks, scan);
  return found;
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/**
 * A download name (without extension) from a title, normally the first heading: letters and digits of any script
 * are kept, everything else becomes a hyphen, and the result is capped at 80 characters. 'document' when nothing
 * usable is left or the name is one Windows reserves.
 */
export function fileBaseName(title: string): string {
  const cleaned = title.normalize('NFC').replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/^-+|-+$/g, '');
  const short = Array.from(cleaned).slice(0, 80).join('').replace(/-+$/, '');
  return !short || RESERVED_NAMES.test(short) ? 'document' : short;
}
