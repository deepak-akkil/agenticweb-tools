import { attr, walk, type Dom } from "./dom";
import { decodeEntities } from "./html";

// Which pages of a site to look at besides the one that was entered. The choice is a fixed rule, so the same
// sitemap always gives the same sample: no randomness, nothing learned from earlier runs.

export const MAX_SAMPLED_PAGES = 5;
const MAX_CANDIDATES = 20_000;

// Addresses that are files to download, not pages to read.
const NOT_PAGES = new Set([
  "7z", "avi", "bmp", "css", "csv", "doc", "docx", "dmg", "eot", "epub", "exe", "gif", "gz", "ico", "jpeg", "jpg", "js", "json", "m4a", "map", "mjs", "mov", "mp3",
  "md", "markdown", "mp4", "ogg", "otf", "pdf", "png", "ppt", "pptx", "rar", "rss", "svg", "tar", "tgz", "tif", "tiff", "ttf", "txt", "wav", "webm", "webp", "woff", "woff2", "xls",
  "xlsx", "xml", "yaml", "yml", "zip", "atom",
]);

/** The `<loc>` addresses of an XML sitemap or sitemap index, or the lines of a plain-text sitemap, in file order. */
export function sitemapLocs(text: string, max = MAX_CANDIDATES): string[] {
  const locs: string[] = [];
  const lower = text.toLowerCase();
  if (!lower.includes("<loc")) {
    for (const line of text.split(/\r\n|\r|\n/, max * 2)) {
      const value = line.trim();
      if (/^https?:\/\/\S+$/i.test(value) && locs.length < max) locs.push(value);
    }
    return locs;
  }
  for (let at = lower.indexOf("<loc"); at >= 0 && locs.length < max; at = lower.indexOf("<loc", at + 4)) {
    const open = lower.indexOf(">", at);
    const close = open < 0 ? -1 : lower.indexOf("</loc", open);
    if (close < 0) break;
    let value = text.slice(open + 1, close).trim();
    if (value.startsWith("<![CDATA[")) value = value.slice(9, value.endsWith("]]>") ? -3 : undefined).trim();
    if (value && value.length <= 2048) locs.push(decodeEntities(value));
    at = close;
  }
  return locs;
}

/** The addresses of a page's links (`<a href>`), in document order, resolved against the page. */
export function pageLinks(dom: Dom, pageUrl: string, max = 2000): string[] {
  const links: string[] = [];
  walk(dom.root, (node) => {
    if (links.length >= max) return false;
    if (node.tag === "a" && attr(node, "href")) {
      const href = attr(node, "href");
      if (!/^(#|javascript:|mailto:|tel:|data:)/i.test(href)) {
        try { links.push(new URL(href, pageUrl).href); } catch { /* not an address */ }
      }
    }
    return node.tag !== "script" && node.tag !== "style" && node.tag !== "template";
  });
  return links;
}

// Two spellings of one page compare equal: a trailing slash, and a directory's index file (/docs/index.html is /docs).
const pathKey = (pathname: string) => {
  const path = pathname.toLowerCase().replace(/\/index\.(html?|php)$/, "/");
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
};

/**
 * Picks up to `max` more pages of the same site, varied on purpose:
 *   - only addresses on the entered page's own origin, without a query string, that look like pages (not .pdf,
 *     .jpg and the like), that robots.txt allows for `*`, and that are not the entered page itself;
 *   - the home page first;
 *   - then one page from each top-level section (the first path segment), largest section first, and within a
 *     section the shortest path first; then a second page from each section, and so on.
 * Ties are broken alphabetically, so the result does not depend on the order the candidates came in.
 */
export function pickSamplePages(entered: URL, candidates: readonly string[], allowed: (pathWithQuery: string) => boolean, max = MAX_SAMPLED_PAGES): string[] {
  const enteredKey = pathKey(entered.pathname);
  const pages = new Map<string, URL>();
  const consider = (candidate: string) => {
    let url: URL;
    try {
      url = new URL(candidate, entered);
    } catch {
      return;
    }
    if (url.origin !== entered.origin || url.search !== "" || url.username !== "" || url.password !== "") return;
    url.hash = "";
    const key = pathKey(url.pathname);
    if (key === enteredKey || pages.has(key)) return;
    const lastSegment = url.pathname.split("/").pop() ?? "";
    const dot = lastSegment.lastIndexOf(".");
    if (dot >= 0 && NOT_PAGES.has(lastSegment.slice(dot + 1).toLowerCase())) return;
    if (!allowed(url.pathname)) return;
    pages.set(key, url);
  };
  consider(`${entered.origin}/`);
  for (const candidate of candidates.slice(0, MAX_CANDIDATES)) consider(candidate);

  const picked: string[] = [];
  const home = pages.get("/");
  if (home) {
    picked.push(home.href);
    pages.delete("/");
  }
  const sections = new Map<string, URL[]>();
  for (const url of pages.values()) {
    const segment = url.pathname.split("/")[1]!.toLowerCase();
    const section = sections.get(segment);
    if (section) section.push(url);
    else sections.set(segment, [url]);
  }
  const depth = (url: URL) => url.pathname.split("/").filter(Boolean).length;
  const ordered = [...sections.entries()]
    .map(([segment, urls]) => ({ segment, urls: urls.sort((a, b) => depth(a) - depth(b) || a.pathname.length - b.pathname.length || (a.pathname < b.pathname ? -1 : 1)) }))
    .sort((a, b) => b.urls.length - a.urls.length || (a.segment < b.segment ? -1 : 1));
  for (let round = 0; picked.length < max && ordered.some((section) => section.urls.length > round); round++) {
    for (const section of ordered) {
      if (picked.length >= max) break;
      const url = section.urls[round];
      if (url) picked.push(url.href);
    }
  }
  return picked.slice(0, max);
}

export type SampleChoice = { url: string; source: "sitemap" | "link" };

/**
 * The whole sample: pages from the sitemap first, and when the sitemap gives fewer than `max` (or there is none),
 * the entered page's own links fill the remaining places by the same rule.
 */
export function chooseSample(entered: URL, listed: readonly string[], linked: readonly string[], allowed: (pathWithQuery: string) => boolean, max = MAX_SAMPLED_PAGES): SampleChoice[] {
  const chosen: SampleChoice[] = pickSamplePages(entered, listed, allowed, max).map((url) => ({ url, source: "sitemap" }));
  if (chosen.length >= max) return chosen;
  for (const url of pickSamplePages(entered, linked, allowed, max)) {
    if (chosen.length < max && !chosen.some((entry) => entry.url === url)) chosen.push({ url, source: "link" });
  }
  return chosen;
}
