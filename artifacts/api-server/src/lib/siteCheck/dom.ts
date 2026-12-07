import { decodeEntities, readAttributes } from "./html";

// A small, tolerant HTML tree: enough structure to find a page's main content and to approximate the accessibility
// tree a browser agent works from. It is built from the HTML as served. Nothing is executed, styled or rendered,
// so whatever JavaScript would add later is not in it. Size is bounded: at most MAX_NODES elements, MAX_DEPTH deep.

export type DomNode = {
  tag: string;
  attrs: Record<string, string>;
  /** Elements and text, in document order. Text is as written in the source (entities not yet decoded). */
  children: (DomNode | string)[];
  parent: DomNode | null;
  /** Offsets into the HTML: where the opening tag starts and ends, and where the element ends. */
  start: number;
  openEnd: number;
  end: number;
};
export type Dom = { root: DomNode; truncated: boolean };

const MAX_NODES = 60_000;
const MAX_DEPTH = 200;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style", "title", "textarea"]);
// Opening one of these ends an open <p>, as in browsers.
const ENDS_PARAGRAPH = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);
// Elements a stray end tag or an implied end must not reach past.
const SCOPE: Record<string, Set<string>> = {
  li: new Set(["ul", "ol", "menu"]),
  dt: new Set(["dl"]), dd: new Set(["dl"]),
  option: new Set(["select", "datalist"]),
  tr: new Set(["table"]), td: new Set(["table", "tr"]), th: new Set(["table", "tr"]),
  thead: new Set(["table"]), tbody: new Set(["table"]), tfoot: new Set(["table"]),
};
const SIBLING_CLOSES: Record<string, string[]> = {
  li: ["li"], dt: ["dt", "dd"], dd: ["dt", "dd"], option: ["option"], tr: ["tr", "td", "th"], td: ["td", "th"], th: ["td", "th"],
  thead: ["thead", "tbody", "tfoot", "tr", "td", "th"], tbody: ["thead", "tbody", "tfoot", "tr", "td", "th"], tfoot: ["thead", "tbody", "tfoot", "tr", "td", "th"],
};
const INLINE = new Set(["a", "b", "i", "em", "strong", "span", "small", "u", "code", "font", "label", "mark", "sub", "sup"]);

const isSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
const isLetter = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

export function parseDom(html: string): Dom {
  const root: DomNode = { tag: "#root", attrs: {}, children: [], parent: null, start: 0, openEnd: 0, end: html.length };
  const lower = html.toLowerCase();
  const length = html.length;
  const stack: DomNode[] = [root];
  let nodes = 0;
  let truncated = false;
  const top = () => stack[stack.length - 1]!;
  // Inside SVG and MathML, unlike in HTML, a tag written as <path … /> really is closed.
  let foreign = 0;
  const popTo = (index: number, at: number) => {
    while (stack.length > index) {
      const node = stack.pop()!;
      node.end = at;
      if (node.tag === "svg" || node.tag === "math") foreign -= 1;
    }
  };
  /** Closes every open element with one of these tags, up to a scope boundary: a new <tr> ends the open cell and its row. */
  const closeOpen = (tags: string[], boundary: Set<string> | undefined, at: number) => {
    let outermost = 0;
    for (let i = stack.length - 1; i > 0; i--) {
      const tag = stack[i]!.tag;
      if (tags.includes(tag)) outermost = i;
      else if (boundary?.has(tag)) break;
    }
    if (outermost > 0) popTo(outermost, at);
  };

  let i = 0;
  while (i < length) {
    const open = html.indexOf("<", i);
    if (open < 0) {
      top().children.push(html.slice(i));
      break;
    }
    if (open > i) top().children.push(html.slice(i, open));
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      i = close < 0 ? length : close + 3;
      continue;
    }
    if (html[open + 1] === "!" || html[open + 1] === "?") {
      const close = html.indexOf(">", open + 2);
      i = close < 0 ? length : close + 1;
      continue;
    }
    const closing = html[open + 1] === "/";
    const nameStart = open + (closing ? 2 : 1);
    if (!isLetter(html.charCodeAt(nameStart))) {
      top().children.push("<");
      i = open + 1;
      continue;
    }
    let nameEnd = nameStart;
    while (nameEnd < length && !isSpace(html.charCodeAt(nameEnd)) && html[nameEnd] !== ">" && html[nameEnd] !== "/") nameEnd += 1;
    const tag = lower.slice(nameStart, nameEnd);
    const { attributes, end } = readAttributes(html, nameEnd);
    i = end;

    if (closing) {
      // A stray end tag with no matching open element is ignored.
      for (let at = stack.length - 1; at > 0; at--) {
        if (stack[at]!.tag === tag) {
          popTo(at, end);
          break;
        }
      }
      continue;
    }
    if (nodes >= MAX_NODES) {
      truncated = true;
      break;
    }

    if (SIBLING_CLOSES[tag]) closeOpen(SIBLING_CLOSES[tag]!, SCOPE[tag], open);
    if (ENDS_PARAGRAPH.has(tag)) {
      // A <p> stays open only through inline wrappers: <p><b>text<div> ends the paragraph.
      for (let at = stack.length - 1; at > 0; at--) {
        const openTag = stack[at]!.tag;
        if (openTag === "p") {
          popTo(at, open);
          break;
        }
        if (!INLINE.has(openTag)) break;
      }
    }

    const node: DomNode = { tag, attrs: attributes, children: [], parent: top(), start: open, openEnd: end, end };
    nodes += 1;
    top().children.push(node);
    if (RAW_TEXT.has(tag)) {
      const close = lower.indexOf(`</${tag}`, i);
      const contentEnd = close < 0 ? length : close;
      if (contentEnd > i) node.children.push(html.slice(i, contentEnd));
      const after = close < 0 ? -1 : html.indexOf(">", close);
      i = close < 0 || after < 0 ? length : after + 1;
      node.end = i;
      continue;
    }
    const isForeignRoot = tag === "svg" || tag === "math";
    const selfClosed = html[end - 2] === "/" && (foreign > 0 || isForeignRoot);
    // Past the depth limit elements are kept as leaves, so a pathological page cannot build an endless chain.
    if (!VOID.has(tag) && !selfClosed && stack.length < MAX_DEPTH) {
      stack.push(node);
      if (isForeignRoot) foreign += 1;
    }
  }
  popTo(1, length);
  return { root, truncated };
}

/** Depth-first walk in document order. Return false from `visit` to skip an element's children. */
export function walk(node: DomNode, visit: (node: DomNode) => boolean | void): void {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (visit(child) !== false) walk(child, visit);
  }
}

export const attr = (node: DomNode, name: string): string => (node.attrs[name] ?? "").trim();
export const hasAttr = (node: DomNode, name: string): boolean => name in node.attrs;

/** Removed from view by the markup itself: `hidden`, or an inline `display:none` / `visibility:hidden`. */
export function isHiddenByMarkup(node: DomNode): boolean {
  if (hasAttr(node, "hidden") && node.attrs["hidden"]!.toLowerCase() !== "until-found") return true;
  if (node.tag === "input" && attr(node, "type").toLowerCase() === "hidden") return true;
  const style = node.attrs["style"];
  return !!style && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style);
}

// Elements whose text a reader does not see as page text.
const NO_TEXT = new Set(["script", "style", "template", "svg", "head", "title", "select", "datalist", "iframe", "object", "canvas"]);

/**
 * The text a reader would see inside an element: entities decoded, whitespace collapsed, skipping scripts, styles,
 * templates, SVG, elements hidden by their own markup, and any element `skip` says to leave out.
 */
export function visibleText(node: DomNode, skip?: (node: DomNode) => boolean, limit = Infinity): string {
  const parts: string[] = [];
  let size = 0;
  const collect = (current: DomNode) => {
    for (const child of current.children) {
      if (size >= limit) return;
      if (typeof child === "string") {
        if (child.length === 0) continue;
        const text = decodeEntities(child).replace(/\s+/g, " ").trim();
        if (text) {
          parts.push(text);
          size += text.length + 1;
        }
      } else if (!NO_TEXT.has(child.tag) && !isHiddenByMarkup(child) && !(skip && skip(child))) {
        collect(child);
      }
    }
  };
  if (!NO_TEXT.has(node.tag)) collect(node);
  return parts.join(" ");
}

/** Length of visibleText without building the string for the whole page twice. */
export function visibleTextLength(node: DomNode, skip?: (node: DomNode) => boolean): number {
  let size = 0;
  let pieces = 0;
  const collect = (current: DomNode) => {
    for (const child of current.children) {
      if (typeof child === "string") {
        // Whitespace-only text between tags is formatting, not text.
        if (child.length === 0) continue;
        const text = decodeEntities(child).replace(/\s+/g, " ").trim();
        if (text) {
          size += text.length;
          pieces += 1;
        }
      } else if (!NO_TEXT.has(child.tag) && !isHiddenByMarkup(child) && !(skip && skip(child))) {
        collect(child);
      }
    }
  };
  if (!NO_TEXT.has(node.tag)) collect(node);
  return size + Math.max(0, pieces - 1);
}

/** The opening tag as written, for quoting an offending element. */
export const openingTag = (html: string, node: DomNode): string => html.slice(node.start, node.openEnd);
