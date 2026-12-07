import { excerpt } from "./documents";

// What an agent that does not run JavaScript can read from a page's HTML: a single forward pass over the markup
// that collects facts (title, headings, meta tags, visible text, scripts, JSON-LD). It is a tolerant scanner, not a
// browser: nothing is executed or rendered, and its cost grows only in step with the size of the document.

export type HtmlFacts = {
  title: string | null;
  metaDescription: string | null;
  /** Content of every `<meta name="robots">` (and googlebot/bingbot) tag. */
  metaRobots: string[];
  canonical: string | null;
  lang: string | null;
  /** Text of each `<h1>`, shortened. */
  h1: string[];
  /** Characters of text outside scripts, styles, templates, SVG and the head, whitespace collapsed. */
  textLength: number;
  inlineScriptBytes: number;
  externalScripts: number;
  /** The id (or tag name) of an app mount point with nothing inside it, e.g. "root" for `<div id="root"></div>`. */
  emptyRoot: string | null;
  /** An "enable JavaScript" style notice in the page text. */
  jsNotice: boolean;
  jsonLd: { valid: boolean; types: string[] }[];
  og: { title: string | null; description: string | null; image: string | null };
  /** hrefs of `<link rel="alternate" type="text/markdown">`. */
  markdownAlternates: string[];
};

const RAW_TEXT = new Set(["script", "style", "title", "textarea"]);
// Elements whose text is not page content a reader would see.
const UNSEEN = new Set(["template", "svg", "select", "datalist"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const MOUNT_IDS = new Set(["root", "app", "__next", "__nuxt", "___gatsby", "svelte", "app-root", "q-app", "main-app", "react-root"]);
const MOUNT_TAGS = new Set(["app-root", "ng-app"]);
const ROBOTS_META = new Set(["robots", "googlebot", "bingbot"]);
const JS_NOTICE = /(enable|turn on|activate|requires?|needs?) javascript|javascript (is )?(required|disabled|not enabled|must be enabled)/i;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", copy: "©", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const point = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const isSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
const isNameStart = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

/** Reads the attributes of a tag starting at `from` (just after the tag name). Returns them and the index after `>`. */
export function readAttributes(html: string, from: number): { attributes: Record<string, string>; end: number } {
  const attributes: Record<string, string> = {};
  const length = html.length;
  let i = from;
  while (i < length) {
    while (i < length && (isSpace(html.charCodeAt(i)) || html[i] === "/")) i += 1;
    if (i >= length) break;
    if (html[i] === ">") return { attributes, end: i + 1 };
    const nameStart = i;
    while (i < length && !isSpace(html.charCodeAt(i)) && html[i] !== "=" && html[i] !== ">" && html[i] !== "/") i += 1;
    const name = html.slice(nameStart, i).toLowerCase();
    while (i < length && isSpace(html.charCodeAt(i))) i += 1;
    let value = "";
    if (html[i] === "=") {
      i += 1;
      while (i < length && isSpace(html.charCodeAt(i))) i += 1;
      const quote = html[i];
      if (quote === "\"" || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        value = html.slice(i + 1, close < 0 ? length : close);
        i = close < 0 ? length : close + 1;
      } else {
        const valueStart = i;
        while (i < length && !isSpace(html.charCodeAt(i)) && html[i] !== ">") i += 1;
        value = html.slice(valueStart, i);
      }
    }
    // The first occurrence of an attribute wins, as in browsers. A name that is empty means stray markup: skip a character.
    if (name === "") i += 1;
    else if (!(name in attributes)) attributes[name] = decodeEntities(value);
  }
  return { attributes, end: length };
}

function jsonLdTypes(content: string): { valid: boolean; types: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { valid: false, types: [] };
  }
  const types: string[] = [];
  const visit = (node: unknown, depth: number) => {
    if (depth > 3 || types.length >= 20 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 50)) visit(item, depth + 1);
      return;
    }
    const record = node as Record<string, unknown>;
    const type = record["@type"];
    for (const name of Array.isArray(type) ? type : [type]) {
      if (typeof name === "string" && types.length < 20 && !types.includes(excerpt(name, 40))) types.push(excerpt(name, 40));
    }
    visit(record["@graph"], depth + 1);
  };
  visit(parsed, 0);
  return { valid: true, types };
}

export function extractHtml(html: string): HtmlFacts {
  const facts: HtmlFacts = {
    title: null, metaDescription: null, metaRobots: [], canonical: null, lang: null, h1: [],
    textLength: 0, inlineScriptBytes: 0, externalScripts: 0, emptyRoot: null, jsNotice: false,
    jsonLd: [], og: { title: null, description: null, image: null }, markdownAlternates: [],
  };
  const lower = html.toLowerCase();
  const length = html.length;
  let unseenDepth = 0;
  let inHead = false;
  let h1Text: string | null = null;
  // Enough of the visible text to look for an "enable JavaScript" notice; the rest is only counted.
  let sample = "";

  const addText = (raw: string) => {
    if (h1Text !== null) h1Text += raw;
    if (unseenDepth > 0 || inHead) return;
    const text = decodeEntities(raw).replace(/\s+/g, " ").trim();
    if (!text) return;
    facts.textLength += text.length + (facts.textLength > 0 ? 1 : 0);
    if (sample.length < 6000) sample += ` ${text.slice(0, 2000)}`;
  };

  let i = 0;
  while (i < length) {
    const open = html.indexOf("<", i);
    if (open < 0) {
      addText(html.slice(i));
      break;
    }
    if (open > i) addText(html.slice(i, open));

    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      i = close < 0 ? length : close + 3;
      continue;
    }
    const next = html.charCodeAt(open + 1);
    if (html[open + 1] === "!" || html[open + 1] === "?") {
      const close = html.indexOf(">", open + 2);
      i = close < 0 ? length : close + 1;
      continue;
    }
    const closing = html[open + 1] === "/";
    const nameStart = open + (closing ? 2 : 1);
    if (!isNameStart(closing ? html.charCodeAt(nameStart) : next)) {
      // A bare "<" in text, not a tag.
      addText("<");
      i = open + 1;
      continue;
    }
    let nameEnd = nameStart;
    while (nameEnd < length && !isSpace(html.charCodeAt(nameEnd)) && html[nameEnd] !== ">" && html[nameEnd] !== "/") nameEnd += 1;
    const name = lower.slice(nameStart, nameEnd);
    const { attributes, end } = readAttributes(html, nameEnd);
    i = end;

    if (closing) {
      if (UNSEEN.has(name) && unseenDepth > 0) unseenDepth -= 1;
      else if (name === "head") inHead = false;
      else if (name === "h1" && h1Text !== null) {
        if (facts.h1.length < 10) facts.h1.push(excerpt(decodeEntities(h1Text), 120));
        h1Text = null;
      }
      continue;
    }

    if (RAW_TEXT.has(name)) {
      // The content of these elements is text, not markup: take everything up to the matching end tag.
      const close = lower.indexOf(`</${name}`, i);
      const content = html.slice(i, close < 0 ? length : close);
      const after = close < 0 ? -1 : html.indexOf(">", close);
      i = close < 0 || after < 0 ? length : after + 1;
      if (name === "title" && facts.title === null && unseenDepth === 0) facts.title = excerpt(decodeEntities(content), 300);
      if (name === "textarea") addText(content);
      if (name === "script") {
        const type = (attributes["type"] ?? "").trim().toLowerCase();
        if (type === "application/ld+json") {
          if (facts.jsonLd.length < 20) facts.jsonLd.push(jsonLdTypes(content));
        } else if ("src" in attributes) {
          facts.externalScripts += 1;
        } else {
          // Inline code and inline data (hydration payloads) both count as script weight.
          facts.inlineScriptBytes += Buffer.byteLength(content, "utf8");
        }
      }
      continue;
    }

    if (name === "html" && facts.lang === null && attributes["lang"]?.trim()) facts.lang = excerpt(attributes["lang"], 35);
    else if (name === "head") inHead = true;
    else if (name === "body") inHead = false;
    else if (name === "h1" && h1Text === null) h1Text = "";
    else if (UNSEEN.has(name) && !html.startsWith("/>", end - 2)) unseenDepth += 1;
    else if (name === "meta") {
      const key = (attributes["name"] ?? attributes["property"] ?? "").trim().toLowerCase();
      const content = attributes["content"] ?? "";
      if (key === "description" && facts.metaDescription === null) facts.metaDescription = excerpt(content, 400);
      else if (ROBOTS_META.has(key) && facts.metaRobots.length < 10) facts.metaRobots.push(excerpt(content, 120));
      else if (key === "og:title" && facts.og.title === null) facts.og.title = excerpt(content, 200);
      else if (key === "og:description" && facts.og.description === null) facts.og.description = excerpt(content, 200);
      else if (key === "og:image" && facts.og.image === null) facts.og.image = excerpt(content, 200);
    } else if (name === "link") {
      const rel = (attributes["rel"] ?? "").toLowerCase().split(/\s+/);
      const href = (attributes["href"] ?? "").trim();
      if (rel.includes("canonical") && facts.canonical === null && href) facts.canonical = href.slice(0, 2048);
      if (rel.includes("alternate") && (attributes["type"] ?? "").trim().toLowerCase() === "text/markdown" && href && facts.markdownAlternates.length < 5) {
        facts.markdownAlternates.push(excerpt(href, 200));
      }
    }

    // An app mount point with nothing in it: the tag is followed, past whitespace and comments, by its own end tag.
    const id = (attributes["id"] ?? "").trim().toLowerCase();
    if (facts.emptyRoot === null && !VOID.has(name) && (MOUNT_IDS.has(id) || MOUNT_TAGS.has(name))) {
      let at = end;
      for (;;) {
        while (at < length && isSpace(html.charCodeAt(at))) at += 1;
        if (!html.startsWith("<!--", at)) break;
        const close = html.indexOf("-->", at + 4);
        at = close < 0 ? length : close + 3;
      }
      if (lower.startsWith(`</${name}`, at)) facts.emptyRoot = MOUNT_IDS.has(id) ? id : name;
    }
  }

  facts.jsNotice = JS_NOTICE.test(sample);
  return facts;
}
