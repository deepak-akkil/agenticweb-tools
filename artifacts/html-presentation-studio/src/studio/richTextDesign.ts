export type WordRange = { start: number; end: number; word: string };

/** Unicode-aware word offsets into the original text, suitable for range UI. */
export function meaningfulWordRanges(text: string): WordRange[] {
  const ranges: WordRange[] = [];
  const matcher = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
  for (const match of text.matchAll(matcher)) {
    const start = match.index ?? 0;
    ranges.push({ start, end: start + match[0].length, word: match[0] });
  }
  return ranges;
}

const PAINTER_PROPERTIES = new Set([
  'color', 'background-color', 'font-family', 'font-size', 'font-style', 'font-weight',
  'line-height', 'letter-spacing', 'text-align', 'text-decoration', 'text-decoration-color',
  'text-decoration-line', 'text-decoration-style', 'text-indent', 'text-transform',
  'text-shadow', 'white-space', 'word-spacing', 'vertical-align',
  'box-shadow', 'border-color', 'border-style', 'border-width', 'border-radius',
  'border-left-color', 'border-left-style', 'border-left-width', 'opacity', 'fill', 'stroke', 'stroke-width',
]);

/** Appearance-only declarations for the format painter; geometry and asset URLs never travel. */
export function formatPainterStyles(styles: Record<string, string> | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [rawName, rawValue] of Object.entries(styles || {})) {
    const name = rawName.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`).toLowerCase();
    const value = String(rawValue || '').trim();
    if (!PAINTER_PROPERTIES.has(name) || !value || value.length > 500
      || /url\s*\(|expression\s*\(|@import|[{};]/i.test(value)) continue;
    result[name] = value;
  }
  return result;
}

const ALLOWED_TAGS = new Set([
  'a', 'b', 'blockquote', 'br', 'code', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'i', 'li', 'mark', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u', 'ul',
  'abbr', 'cite', 'del', 'ins', 'kbd', 'samp', 'var', 'q', 'time', 'data', 'dfn',
  'label', 'figcaption', 'dt', 'dd', 'summary', 'address', 'legend', 'output',
]);
const VOID_TAGS = new Set(['br']);
const DROP_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template',
  'video', 'audio', 'picture', 'canvas',
]);
const DROP_VOID_TAGS = new Set(['img', 'source', 'track']);

function decodeUrlEntities(value: string): string {
  return value
    .replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (match, hex: string, decimal: string) => {
      const code = Number.parseInt(hex || decimal, hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&colon;?/gi, ':').replace(/&tab;?/gi, '\t').replace(/&newline;?/gi, '\n')
    .replace(/&amp;/gi, '&');
}

function safeHref(value: string): string | null {
  const decoded = decodeUrlEntities(value).trim().replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
  if (!decoded || decoded.length > 2048 || decoded.startsWith('//')) return null;
  if (/^(?:https?:|mailto:|tel:)/i.test(decoded)) return decoded;
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded)) return null;
  return decoded;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function readTag(source: string, start: number, end: number) {
  const raw = source.slice(start + 1, end);
  const closing = /^\s*\//.test(raw);
  const match = raw.match(/^\s*\/?\s*([a-z][\w:-]*)/i);
  if (!match) return null;
  const name = match[1].toLowerCase();
  const attributes: Array<[string, string]> = [];
  if (!closing) {
    let cursor = (raw.indexOf(match[0]) + match[0].length);
    while (cursor < raw.length) {
      while (/\s|\//.test(raw[cursor] || '') && cursor < raw.length) cursor++;
      if (cursor >= raw.length) break;
      const nameMatch = raw.slice(cursor).match(/^([^\s=/>]+)/);
      if (!nameMatch) { cursor++; continue; }
      const attrName = nameMatch[1].toLowerCase();
      cursor += nameMatch[0].length;
      while (/\s/.test(raw[cursor] || '')) cursor++;
      let value = '';
      if (raw[cursor] === '=') {
        cursor++;
        while (/\s/.test(raw[cursor] || '')) cursor++;
        const quote = raw[cursor] === '"' || raw[cursor] === "'" ? raw[cursor++] : '';
        if (quote) {
          const valueStart = cursor;
          while (cursor < raw.length && raw[cursor] !== quote) cursor++;
          value = raw.slice(valueStart, cursor);
          if (raw[cursor] === quote) cursor++;
        } else {
          const valueMatch = raw.slice(cursor).match(/^[^\s>]*/);
          value = valueMatch?.[0] || '';
          cursor += value.length;
        }
      }
      attributes.push([attrName, value]);
    }
  }
  return { name, closing, attributes, selfClosing: /\/\s*$/.test(raw) };
}

function safeStyle(value: string): string {
  const withoutComments = value.replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (withoutComments.includes('/*')) return '';
  const kept: string[] = [];
  for (const declaration of withoutComments.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 1) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    const raw = declaration.slice(colon + 1).trim();
    if (!/^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/i.test(name) || !raw || raw.length > 1000
      || /[{}<>]/.test(raw) || unsafeCssValue(raw)) continue;
    kept.push(`${name}:${raw}`);
  }
  return kept.join(';');
}

function decodeCssEscapes(value: string): string {
  return value.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_match, hex: string, char: string) => {
    if (!hex) return char || '';
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

function unsafeCssValue(value: string): boolean {
  const noComments = value.replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (noComments.includes('/*')) return true;
  const normalized = decodeCssEscapes(noComments).replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  return /url\s*\(|expression\s*\(|@import|(?:^|[;{}])(?:behavior|-moz-binding)\s*:/.test(normalized);
}

/**
 * Retains safe inline/block rich-text markup while dropping executable markup,
 * event handlers, unsafe links, and CSS capable of loading external resources.
 * The document parameter is part of the parent bridge contract and deliberately
 * is not mutated: callers assign the returned string to the guarded text node.
 */
export function sanitizeRichHtml(_doc: Document, html: string): string {
  if (typeof html !== 'string' || html.length > 2_000_000) return '';
  let output = '';
  let cursor = 0;
  let skipTag = '';
  let skipDepth = 0;
  const openTags: string[] = [];
  while (cursor < html.length) {
    if (html[cursor] !== '<') {
      const next = html.indexOf('<', cursor);
      const end = next < 0 ? html.length : next;
      if (!skipDepth) output += html.slice(cursor, end);
      cursor = end;
      continue;
    }
    if (html.startsWith('<!--', cursor)) {
      const close = html.indexOf('-->', cursor + 4);
      cursor = close < 0 ? html.length : close + 3;
      continue;
    }
    let end = cursor + 1;
    let quote = '';
    while (end < html.length) {
      const char = html[end];
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
      end++;
    }
    if (end >= html.length) {
      if (!skipDepth) output += '&lt;';
      cursor++;
      continue;
    }
    const tag = readTag(html, cursor, end);
    cursor = end + 1;
    if (!tag) { if (!skipDepth) output += '&lt;'; continue; }
    if (skipDepth) {
      if (tag.name === skipTag && !tag.closing && !tag.selfClosing) skipDepth++;
      if (tag.name === skipTag && tag.closing && --skipDepth === 0) skipTag = '';
      continue;
    }
    if (DROP_CONTENT_TAGS.has(tag.name)) {
      if (!tag.closing && !tag.selfClosing) { skipTag = tag.name; skipDepth = 1; }
      continue;
    }
    if (DROP_VOID_TAGS.has(tag.name)) continue;
    if (!ALLOWED_TAGS.has(tag.name)) continue;
    if (tag.closing) {
      const stackIndex = openTags.lastIndexOf(tag.name);
      if (stackIndex < 0) continue;
      for (let index = openTags.length - 1; index >= stackIndex; index--) output += `</${openTags.pop()}>`;
      continue;
    }
    let attrs = '';
    for (const [name, rawValue] of tag.attributes) {
      if (name.startsWith('on') || name === 'src' || name === 'srcdoc' || name === 'formaction') continue;
      if (name === 'id' || name === 'class' || name === 'title' || name === 'lang' || name === 'dir' || name === 'aria-label') {
        if (rawValue.length <= 512) attrs += ` ${name}="${escapeAttribute(rawValue)}"`;
      } else if ((/^(?:data|aria)-[a-z0-9_.-]+$/.test(name) && !name.startsWith('data-studio-')) || name === 'role' || name === 'datetime' || name === 'cite') {
        // Inert attributes that scripts, styles and assistive technology of the deck rely on.
        if (rawValue.length <= 512) attrs += ` ${name}="${escapeAttribute(rawValue)}"`;
      } else if (name === 'target' && tag.name === 'a') {
        if (/^_(?:blank|self|parent|top)$/i.test(rawValue)) attrs += ` target="${rawValue.toLowerCase()}"`;
      } else if (name === 'style') {
        const style = safeStyle(rawValue);
        if (style) attrs += ` style="${escapeAttribute(style)}"`;
      } else if (name === 'href' && tag.name === 'a') {
        const href = safeHref(rawValue);
        if (href !== null) attrs += ` href="${escapeAttribute(href)}"`;
      }
    }
    if (tag.name === 'a' && attrs.includes(' href=')) attrs += ' rel="noopener noreferrer"';
    output += `<${tag.name}${attrs}>`;
    if (!VOID_TAGS.has(tag.name) && !tag.selfClosing) openTags.push(tag.name);
  }
  while (openTags.length) output += `</${openTags.pop()}>`;
  return output;
}

const PARAGRAPH_BLOCK_TAGS = new Set([
  'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol', 'li',
]);

function normalizeParagraphHtml(html: string): string {
  let output = '';
  let cursor = 0;
  let lineHasContent = false;
  let pendingBreak = false;
  while (cursor < html.length) {
    if (html[cursor] !== '<') {
      const next = html.indexOf('<', cursor);
      const end = next < 0 ? html.length : next;
      const text = html.slice(cursor, end);
      if (pendingBreak && text.trim()) {
        output += '<br>';
        pendingBreak = false;
        lineHasContent = false;
      }
      output += text;
      if (text.trim()) lineHasContent = true;
      cursor = end;
      continue;
    }
    const end = html.indexOf('>', cursor + 1);
    if (end < 0) { output += html.slice(cursor); break; }
    const sourceTag = html.slice(cursor, end + 1);
    const tag = readTag(html, cursor, end);
    cursor = end + 1;
    if (!tag) { output += sourceTag; continue; }
    if (PARAGRAPH_BLOCK_TAGS.has(tag.name)) {
      if (!tag.closing && lineHasContent) {
        output += '<br>';
        lineHasContent = false;
        pendingBreak = false;
      } else if (tag.closing && lineHasContent) {
        pendingBreak = true;
      }
      continue;
    }
    if (tag.name === 'br') {
      pendingBreak = false;
      output += '<br>';
      lineHasContent = false;
      continue;
    }
    if (pendingBreak && !tag.closing) {
      output += '<br>';
      pendingBreak = false;
      lineHasContent = false;
    }
    output += sourceTag;
  }
  return output;
}

/** Sanitizes rich HTML and canonicalizes paragraph block children as inline line breaks. */
export function normalizeRichHtml(doc: Document, html: string, tag: string): string {
  const safe = sanitizeRichHtml(doc, html);
  return tag.toLowerCase() === 'p' ? normalizeParagraphHtml(safe) : safe;
}

const INLINE_TEXT_TAGS = new Set(['a', 'b', 'strong', 'em', 'i', 'u', 's', 'mark', 'small', 'sub', 'sup', 'code', 'span', 'br', 'abbr', 'cite', 'del', 'ins', 'kbd', 'samp', 'var', 'q', 'time', 'data', 'dfn']);
const TEXT_BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'blockquote', 'pre', 'td', 'th', 'caption', 'button', 'label', 'figcaption', 'dt', 'dd', 'summary', 'address', 'legend', 'output']);
const FORBIDDEN_RICH_TAGS = new Set([
  'body', 'html', 'section', 'table', 'thead', 'tbody', 'tfoot', 'tr',
  'script', 'style', 'link', 'meta', 'img', 'video', 'audio', 'source', 'track', 'picture',
  'svg', 'canvas', 'iframe', 'object', 'embed', 'input', 'textarea', 'select', 'option',
  'hr', 'form', 'nav', 'header', 'footer', 'main', 'aside',
]);

function inlineChildrenOnly(element: Element): boolean {
  return Array.from(element.children).every(child =>
    !child.hasAttribute('data-slide') && !child.classList.contains('slide')
      && child.getAttribute('data-studio-locked') !== 'true'
      && INLINE_TEXT_TAGS.has(child.tagName.toLowerCase()) && inlineChildrenOnly(child));
}

function blockChildrenOnly(element: Element): boolean {
  return Array.from(element.children).every(child => {
    if (child.hasAttribute('data-slide') || child.classList.contains('slide')
      || child.getAttribute('data-studio-locked') === 'true'
      || (isLayoutRoot(child) && !inlineChildrenOnly(child))) return false;
    const tag = child.tagName.toLowerCase();
    return INLINE_TEXT_TAGS.has(tag) ? inlineChildrenOnly(child)
      : TEXT_BLOCK_TAGS.has(tag) ? blockChildrenOnly(child)
        : (tag === 'ul' || tag === 'ol') && listChildrenOnly(child);
  });
}

function isLayoutRoot(element: Element): boolean {
  const className = element.getAttribute('class') || '';
  const role = element.getAttribute('role') || '';
  const style = element.getAttribute('style') || '';
  return ['data-layout', 'data-columns', 'data-grid', 'data-row'].some(name => element.hasAttribute(name))
    || /\b(?:grid|flex|table|tree|listbox|navigation)\b/i.test(role)
    || /(^|[-_\s])(?:grid|flex|layout|container|columns?|row|table)(?=$|[-_\s])/i.test(className)
    || /(?:^|;)\s*display\s*:\s*(?:inline-)?(?:grid|flex|table|contents)\b|(?:grid-template|flex-direction)\s*:/i.test(style);
}

function listChildrenOnly(element: Element): boolean {
  const items = Array.from(element.children);
  return items.length > 0 && items.every(item => {
    if (item.hasAttribute('data-slide') || item.classList.contains('slide') || item.tagName.toLowerCase() !== 'li') return false;
    return Array.from(item.children).every(child => {
      const tag = child.tagName.toLowerCase();
      return !child.hasAttribute('data-slide') && !child.classList.contains('slide')
        && !isLayoutRoot(child)
        && (INLINE_TEXT_TAGS.has(tag) || (tag === 'p' && inlineChildrenOnly(child))
          || ((tag === 'ul' || tag === 'ol') && listChildrenOnly(child)));
    });
  });
}

/** Text-only rich containers and well-formed list structures; never layout roots. */
export function isRichTextElement(element: Element | null | undefined, allowEmpty = false): element is HTMLElement {
  if (!element || element.closest?.('[data-studio-locked="true"]') || FORBIDDEN_RICH_TAGS.has(element.tagName.toLowerCase())
    || element.hasAttribute('data-slide') || element.classList.contains('slide')
    || (!allowEmpty && !element.textContent?.trim())) return false;
  const tag = element.tagName.toLowerCase();
  if (tag === 'ul' || tag === 'ol') return listChildrenOnly(element);
  if (tag === 'li') {
    return !!element.parentElement && ['ul', 'ol'].includes(element.parentElement.tagName.toLowerCase())
      && Array.from(element.children).every(child => {
        const childTag = child.tagName.toLowerCase();
        return !child.hasAttribute('data-slide') && !child.classList.contains('slide')
          && !isLayoutRoot(child)
          && (INLINE_TEXT_TAGS.has(childTag) || (childTag === 'p' && inlineChildrenOnly(child))
            || ((childTag === 'ul' || childTag === 'ol') && listChildrenOnly(child)));
      });
  }
  if (['data-layout', 'data-columns', 'data-grid', 'data-row'].some(name=>element.hasAttribute(name))
    || (isLayoutRoot(element) && !inlineChildrenOnly(element))) return false;
  if (INLINE_TEXT_TAGS.has(tag)) return inlineChildrenOnly(element);
  return TEXT_BLOCK_TAGS.has(tag) && blockChildrenOnly(element);
}

export type RichTextStructureCommand =
  | { type: 'block'; tag: string }
  | { type: 'list'; tag: 'ul' | 'ol' }
  | { type: 'unlist' };

function copySourceAttributes(from: Element, to: Element, merge = false) {
  for (const attribute of Array.from(from.attributes)) {
    if (!merge || !to.hasAttribute(attribute.name)) {
      to.setAttribute(attribute.name, attribute.value);
    } else if (attribute.name === 'class') {
      to.setAttribute('class', `${to.getAttribute('class') || ''} ${attribute.value}`.trim());
    } else if (attribute.name === 'style') {
      to.setAttribute('style', `${attribute.value};${to.getAttribute('style') || ''}`);
    }
  }
}

function moveSourceChildren(from: Element, to: Element) {
  while (from.firstChild) to.appendChild(from.firstChild);
}

function replaceSourceRoot(source: HTMLElement, replacement: HTMLElement): HTMLElement {
  if (!source.parentNode) throw new Error('The selected rich-text source element cannot be replaced.');
  source.parentNode.replaceChild(replacement, source);
  return replacement;
}

/** Performs paragraph/list transforms against the editable source DOM (not the preview iframe). */
export function transformRichTextStructure(
  doc: Document,
  source: Element,
  command: RichTextStructureCommand,
): HTMLElement {
  if (source.closest?.('[data-studio-locked="true"]')) {
    throw new Error('Cannot change text structure on a source element locked by the presentation.');
  }
  if (!isRichTextElement(source)) {
    throw new Error('Select an unlocked, text-only source element to change its block or list structure.');
  }
  const sourceTag = source.tagName.toLowerCase();
  if (!/^(?:div|p|h[1-6]|blockquote|pre|ul|ol)$/.test(sourceTag) && !INLINE_TEXT_TAGS.has(sourceTag)) {
    throw new Error('Edit the text inside this element without replacing its table or control structure.');
  }

  if (command.type === 'block') {
    const targetTag = command.tag.toLowerCase();
    if (!/^(?:p|h[1-6]|blockquote|pre)$/.test(targetTag)) {
      throw new Error('Choose a valid paragraph, heading, quote, or preformatted block.');
    }
    if (!TEXT_BLOCK_TAGS.has(sourceTag) || !inlineChildrenOnly(source)) {
      throw new Error('Block styling requires a text block with valid inline content.');
    }
    const replacement = doc.createElement(targetTag);
    copySourceAttributes(source, replacement);
    moveSourceChildren(source, replacement);
    return replaceSourceRoot(source, replacement);
  }

  if (command.type === 'list') {
    if (sourceTag === command.tag) return source;
    if (sourceTag === 'ul' || sourceTag === 'ol') {
      const replacement = doc.createElement(command.tag);
      copySourceAttributes(source, replacement);
      moveSourceChildren(source, replacement);
      return replaceSourceRoot(source, replacement);
    }
    if ((!TEXT_BLOCK_TAGS.has(sourceTag) && !INLINE_TEXT_TAGS.has(sourceTag))
      || !inlineChildrenOnly(source)) {
      throw new Error('Lists require a text-only paragraph or heading with valid inline content.');
    }
    const list = doc.createElement(command.tag);
    const item = doc.createElement('li');
    copySourceAttributes(source, list);
    moveSourceChildren(source, item);
    list.appendChild(item);
    return replaceSourceRoot(source, list);
  }

  if (sourceTag !== 'ul' && sourceTag !== 'ol') {
    throw new Error('Select a source list before removing its list structure.');
  }
  const items = Array.from(source.children);
  if (!items.length || items.some(item => item.tagName.toLowerCase() !== 'li' || !inlineChildrenOnly(item))) {
    throw new Error('Unlisting is only available for lists whose items contain inline text.');
  }
  if (items.length === 1) {
    const paragraph = doc.createElement('p');
    copySourceAttributes(source, paragraph);
    copySourceAttributes(items[0], paragraph, true);
    moveSourceChildren(items[0], paragraph);
    return replaceSourceRoot(source, paragraph);
  }
  const container = doc.createElement('div');
  copySourceAttributes(source, container);
  for (const item of items) {
    const paragraph = doc.createElement('p');
    copySourceAttributes(item, paragraph);
    moveSourceChildren(item, paragraph);
    container.appendChild(paragraph);
  }
  return replaceSourceRoot(source, container);
}