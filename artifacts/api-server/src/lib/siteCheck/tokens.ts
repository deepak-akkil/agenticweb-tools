import { decodeEntities } from "./html";
import { attr, isHiddenByMarkup, visibleTextLength, walk, type Dom, type DomNode } from "./dom";

// "Token cost to read this page": how much an agent has to download to get at the page's main content, from the
// HTML alone. Tokens are an estimate, the same one everywhere: characters ÷ 4, which is about right for English
// text and rough for anything else. No tokenizer and no model is involved.

export const TOKEN_APPROXIMATION = "Tokens are estimated as characters ÷ 4, which is about right for English-like text and only a rough guide for other languages, code and markup.";
export const CHARS_PER_TOKEN = 4;
/** Read-ahead windows: an agent that stops reading after this many tokens never sees content that starts later. */
export const TOKEN_WINDOWS = [2000, 8000, 32000] as const;
// A Markdown version carries the main content plus some syntax and link addresses: reckoned at 10% on top.
const MARKDOWN_OVERHEAD = 1.1;
const MIN_MAIN_CHARS = 50;

export type MainMethod = "main" | "role-main" | "article" | "density" | "none";
export type TokenParts = {
  /** Text of the main content. */
  main: number;
  /** Other visible text: navigation, headers, footers, sidebars, forms. */
  boilerplate: number;
  /** Tags, attributes, comments and whitespace. */
  markup: number;
  /** Inline scripts and inline JSON (hydration data, JSON-LD). */
  scripts: number;
  /** Inline style sheets and inline SVG. */
  styles: number;
};
export type PageTokens = {
  /** The HTML as downloaded. Always the sum of `parts`. */
  rawTokens: number;
  /** All text a reader would see. */
  visibleTokens: number;
  /** The main content's text. */
  mainTokens: number;
  parts: TokenParts;
  /** mainTokens ÷ rawTokens, as a percentage with one decimal. */
  contentSharePercent: number;
  main: {
    /** How the main content was found; "none" when the HTML has none. */
    method: MainMethod;
    /** How many tokens of HTML come before the main content's first text, or null without main content. */
    startsAtToken: number | null;
    /** The smallest read-ahead window (2000, 8000 or 32000 tokens) the main content starts inside, or null when it starts later or does not exist. */
    startsWithin: (typeof TOKEN_WINDOWS)[number] | null;
  };
  markdown: {
    /** The page links a Markdown version (`<link rel="alternate" type="text/markdown">`). */
    offered: boolean;
    /** What a Markdown version of the main content would cost: mainTokens plus 10%. */
    estimatedTokens: number;
    savingTokens: number;
    savingPercent: number;
  };
  /** One plain sentence with the headline numbers. */
  summary: string;
};

const BOILERPLATE_TAGS = new Set(["nav", "header", "footer", "aside", "form", "noscript", "dialog", "menu"]);
const BOILERPLATE_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search", "dialog", "alertdialog", "menu", "menubar", "toolbar", "tablist"]);
const LINK_HEAVY_TAGS = new Set(["div", "ul", "ol", "section", "table", "p", "dl", "td", "li", "span"]);
const tokens = (chars: number) => Math.round(chars / CHARS_PER_TOKEN);
const role = (node: DomNode) => attr(node, "role").toLowerCase().split(/\s+/)[0] ?? "";

type Measure = { text: number; link: number; content: number; contentLink: number };

/**
 * One pass over the tree that gives every element three sizes: all its visible text, the part of that inside
 * links, and its "content" text, which leaves out navigation, headers, footers, sidebars, forms, hidden elements
 * and blocks whose remaining text is mostly (over 60%) link text.
 */
function measureTree(root: DomNode): Map<DomNode, Measure> {
  const sizes = new Map<DomNode, Measure>();
  const NO_TEXT = new Set(["script", "style", "template", "svg", "head", "title", "select", "datalist", "iframe", "object", "canvas"]);
  const measure = (node: DomNode, inLink: boolean): Measure => {
    const own: Measure = { text: 0, link: 0, content: 0, contentLink: 0 };
    if (NO_TEXT.has(node.tag) || isHiddenByMarkup(node)) {
      sizes.set(node, own);
      return own;
    }
    const linked = inLink || node.tag === "a";
    for (const child of node.children) {
      if (typeof child === "string") {
        if (child.length === 0) continue;
        const length = decodeEntities(child).replace(/\s+/g, " ").trim().length;
        own.text += length;
        own.content += length;
        if (linked) {
          own.link += length;
          own.contentLink += length;
        }
      } else {
        const inner = measure(child, linked);
        own.text += inner.text;
        own.link += inner.link;
        own.content += inner.content;
        own.contentLink += inner.contentLink;
      }
    }
    // Link-heavy is judged on what is left once navigation inside the block is already set aside, so a wrapper
    // around a menu and an article is not thrown out for the menu's sake.
    const linkHeavy = LINK_HEAVY_TAGS.has(node.tag) && own.content >= 30 && own.contentLink > own.content * 0.6;
    if (BOILERPLATE_TAGS.has(node.tag) || BOILERPLATE_ROLES.has(role(node)) || linkHeavy) {
      own.content = 0;
      own.contentLink = 0;
    }
    sizes.set(node, own);
    return own;
  };
  measure(root, false);
  return sizes;
}

const insideMainSkip = (node: DomNode) => node.tag === "nav" || node.tag === "aside" || role(node) === "navigation" || role(node) === "complementary";

/**
 * Finds the page's main content.
 *   1. `<main>`, else `[role=main]`: the one with the most text.
 *   2. `<article>`: the one holding at least half of all article text, else the element that contains them all.
 *   3. Otherwise the densest block: starting at `<body>`, step into a child while that child holds at least 60%
 *      of the content text (text outside nav, header, footer, aside, forms, hidden elements and link-heavy blocks).
 * Returns no element when what is found has under 50 characters of text, as on an empty application shell.
 */
export function findMainContent(root: DomNode): { node: DomNode | null; method: MainMethod; chars: number } {
  const mains: DomNode[] = [];
  const roleMains: DomNode[] = [];
  const articles: DomNode[] = [];
  const seen: { body: DomNode | null } = { body: null };
  walk(root, (node) => {
    if (isHiddenByMarkup(node) || node.tag === "template") return false;
    if (node.tag === "body" && !seen.body) seen.body = node;
    if (node.tag === "main") mains.push(node);
    else if (role(node) === "main") roleMains.push(node);
    else if (node.tag === "article") {
      articles.push(node);
      return false; // an article inside an article is part of it
    }
    return true;
  });
  const sized = (nodes: DomNode[]) => nodes.map((node) => ({ node, chars: visibleTextLength(node, insideMainSkip) })).sort((a, b) => b.chars - a.chars);

  for (const [candidates, method] of [[mains, "main"], [roleMains, "role-main"]] as const) {
    const best = sized(candidates)[0];
    if (best && best.chars >= MIN_MAIN_CHARS) return { node: best.node, method, chars: best.chars };
  }
  if (articles.length) {
    const ranked = sized(articles);
    const total = ranked.reduce((sum, entry) => sum + entry.chars, 0);
    if (ranked[0]!.chars >= MIN_MAIN_CHARS && ranked[0]!.chars * 2 >= total) return { node: ranked[0]!.node, method: "article", chars: ranked[0]!.chars };
    // Several articles of similar size (a listing): the main content is whatever holds them all.
    const chain = (node: DomNode) => { const up: DomNode[] = []; for (let at: DomNode | null = node; at; at = at.parent) up.push(at); return up; };
    let shared = chain(articles[0]!);
    for (const article of articles.slice(1)) { const own = new Set(chain(article)); shared = shared.filter((node) => own.has(node)); }
    const holder = shared[0];
    if (holder && holder.tag !== "body" && holder.tag !== "html" && holder.tag !== "#root" && total >= MIN_MAIN_CHARS) {
      return { node: holder, method: "article", chars: visibleTextLength(holder, insideMainSkip) };
    }
  }

  const sizes = measureTree(root);
  let current: DomNode = seen.body ?? root;
  for (;;) {
    const here = sizes.get(current)?.content ?? 0;
    let best: DomNode | null = null;
    for (const child of current.children) {
      if (typeof child !== "string" && (sizes.get(child)?.content ?? 0) > (best ? sizes.get(best)!.content : 0)) best = child;
    }
    if (!best || sizes.get(best)!.content < here * 0.6 || sizes.get(best)!.content < MIN_MAIN_CHARS) break;
    current = best;
  }
  // Counted the same way as for a landmark (words joined by single spaces), leaving out what was set aside above.
  const chars = (sizes.get(current)?.content ?? 0) > 0 ? visibleTextLength(current, (node) => (sizes.get(node)?.content ?? 0) === 0) : 0;
  return chars >= MIN_MAIN_CHARS ? { node: current, method: "density", chars } : { node: null, method: "none", chars: 0 };
}

/** Where in the HTML the main content's first text sits: the start of the first element inside it that directly holds text. */
function contentStart(main: DomNode): number {
  let found = -1;
  const look = (node: DomNode) => {
    if (found >= 0 || isHiddenByMarkup(node) || node.tag === "script" || node.tag === "style" || node.tag === "svg" || node.tag === "template" || insideMainSkip(node)) return;
    let direct = 0;
    for (const child of node.children) if (typeof child === "string") direct += child.replace(/\s+/g, " ").trim().length;
    if (direct >= 3) {
      found = node.start;
      return;
    }
    for (const child of node.children) if (typeof child !== "string") look(child);
  };
  look(main);
  return found >= 0 ? found : main.start;
}

const rounded = (value: number) => {
  const step = value >= 10_000 ? 100 : value >= 1000 ? 10 : 1;
  return (Math.round(value / step) * step).toLocaleString("en-US");
};
const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** "3%", or "under 1%" for the shares too small to round to anything. */
export function shareText(sharePercent: number): string {
  if (sharePercent <= 0) return "0%";
  return sharePercent < 1 ? "under 1%" : `${Math.round(sharePercent)}%`;
}

export function tokenSummary(rawTokens: number, mainTokens: number, sharePercent: number): string {
  if (mainTokens <= 0) return `An agent spends about ${rounded(rawTokens)} tokens and finds no main content in the served HTML.`;
  return `An agent spends about ${rounded(rawTokens)} tokens to read ${rounded(mainTokens)} tokens of content: ${shareText(sharePercent)}.`;
}

/** Measures one page. `markdownOffered` is whether the page links a Markdown version of itself. */
export function measureTokens(html: string, dom: Dom, markdownOffered: boolean): PageTokens {
  const found = findMainContent(dom.root);
  let scriptChars = 0;
  let styleChars = 0;
  walk(dom.root, (node) => {
    if (node.tag === "script") {
      if (!("src" in node.attrs)) for (const child of node.children) if (typeof child === "string") scriptChars += child.length;
      return false;
    }
    if (node.tag === "style") {
      for (const child of node.children) if (typeof child === "string") styleChars += child.length;
      return false;
    }
    if (node.tag === "svg") {
      styleChars += node.end - node.start;
      return false;
    }
    return true;
  });
  const visibleChars = visibleTextLength(dom.root);
  const mainChars = Math.min(found.chars, visibleChars);

  const main = tokens(mainChars);
  const boilerplate = tokens(visibleChars - mainChars);
  const scripts = tokens(scriptChars);
  const styles = tokens(styleChars);
  // Markup is what remains, so the five parts always add up to the whole download.
  const markup = Math.max(0, Math.ceil(html.length / CHARS_PER_TOKEN) - main - boilerplate - scripts - styles);
  const rawTokens = main + boilerplate + markup + scripts + styles;

  const startsAtToken = found.node ? Math.floor(contentStart(found.node) / CHARS_PER_TOKEN) : null;
  const startsWithin = startsAtToken === null ? null : TOKEN_WINDOWS.find((window) => startsAtToken < window) ?? null;
  const estimatedTokens = Math.round(main * MARKDOWN_OVERHEAD);
  const savingTokens = main > 0 ? Math.max(0, rawTokens - estimatedTokens) : 0;
  const contentSharePercent = percent(main, rawTokens);
  return {
    rawTokens, visibleTokens: tokens(visibleChars), mainTokens: main,
    parts: { main, boilerplate, markup, scripts, styles },
    contentSharePercent,
    main: { method: found.method, startsAtToken, startsWithin },
    markdown: { offered: markdownOffered, estimatedTokens, savingTokens, savingPercent: percent(savingTokens, rawTokens) },
    summary: tokenSummary(rawTokens, main, contentSharePercent),
  };
}
