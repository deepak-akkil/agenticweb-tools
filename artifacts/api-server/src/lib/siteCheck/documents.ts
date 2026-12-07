// Pure readers for the small text files the checker looks at (llms.txt, sitemaps, OpenAPI documents), plus the
// one function every piece of remote text goes through before it is quoted in a report.

/**
 * A short, single-line quote of remote text: control characters and line breaks become spaces, and it is cut at
 * `max` characters (200 by default). Reports quote public files only in excerpts made here, never whole bodies.
 */
export function excerpt(text: string, max = 200): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** True when a body that should be a text or data file is really an HTML page (a site's catch-all "soft 404"). */
export function looksLikeHtml(body: string): boolean {
  const start = body.slice(0, 2000).replace(/^\uFEFF/, "").trimStart().toLowerCase();
  return start.startsWith("<!doctype html") || start.startsWith("<html") || start.startsWith("<head") || start.startsWith("<body")
    || (start.startsWith("<!--") && start.includes("<html"));
}

export type LlmsTxtShape = {
  /** The text of the first `# ` heading, or null. */
  title: string | null;
  h1Count: number;
  /** A `> ` blockquote between the H1 and the first `## ` section. */
  hasSummary: boolean;
  sections: number;
  /** List items of the form `- [name](url)`. */
  links: number;
  /** What does not follow the llmstxt.org shape, in plain words. Empty when the file is well formed. */
  problems: string[];
};

/**
 * Checks a file against the llms.txt convention (llmstxt.org): an H1 with the site or project name first, a
 * blockquote summary, then `## ` sections holding markdown link lists.
 */
export function checkLlmsTxt(text: string): LlmsTxtShape {
  const shape: LlmsTxtShape = { title: null, h1Count: 0, hasSummary: false, sections: 0, links: 0, problems: [] };
  if (looksLikeHtml(text)) {
    shape.problems.push("The response is an HTML page, not a markdown text file.");
    return shape;
  }
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/, 20_000);
  let fenced = false;
  let firstContentIsH1: boolean | null = null;
  for (const raw of lines) {
    const line = raw.slice(0, 2000);
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    // Headings and links inside a code block are examples, not structure.
    if (fenced || line.trim() === "") continue;
    const isH1 = /^# +\S/.test(line);
    if (firstContentIsH1 === null) firstContentIsH1 = isH1;
    if (isH1) {
      shape.h1Count += 1;
      if (shape.title === null) shape.title = excerpt(line.replace(/^# +/, ""), 120);
    } else if (/^## +\S/.test(line)) {
      shape.sections += 1;
    } else if (/^\s{0,3}>/.test(line)) {
      if (shape.h1Count > 0 && shape.sections === 0) shape.hasSummary = true;
    } else if (/^\s*[-*+] +\[[^\]]+\]\([^)\s]+\)/.test(line)) {
      shape.links += 1;
    }
  }

  if (shape.h1Count === 0) shape.problems.push("There is no H1 heading (a line starting with \"# \") naming the site or project.");
  else if (!firstContentIsH1) shape.problems.push("The H1 heading is not the first line of the file.");
  if (shape.h1Count > 1) shape.problems.push(`There are ${shape.h1Count} H1 headings; the convention has exactly one.`);
  if (!shape.hasSummary) shape.problems.push("There is no blockquote summary (a line starting with \"> \") right after the H1.");
  if (shape.sections === 0) shape.problems.push("There are no \"## \" sections.");
  if (shape.links === 0) shape.problems.push("There are no link list items of the form \"- [Title](https://…)\".");
  return shape;
}

export type SitemapFacts = {
  kind: "urlset" | "index" | "feed" | "text" | "html" | "unknown";
  /** Number of URLs (or child sitemaps, for an index) found in what was read. */
  entries: number;
};

/** Recognises an XML sitemap, a sitemap index, an RSS/Atom feed or a plain-text URL list, and counts its entries. */
export function parseSitemap(text: string): SitemapFacts {
  const body = text.replace(/^\uFEFF/, "").trimStart();
  if (looksLikeHtml(body)) return { kind: "html", entries: 0 };
  const head = body.slice(0, 4000).toLowerCase();
  const count = (needle: string) => {
    let entries = 0;
    for (let at = body.indexOf(needle); at >= 0 && entries < 100_000; at = body.indexOf(needle, at + needle.length)) entries += 1;
    return entries;
  };
  if (head.includes("<sitemapindex")) return { kind: "index", entries: count("<loc>") };
  if (head.includes("<urlset")) return { kind: "urlset", entries: count("<loc>") };
  if (head.includes("<rss") || head.includes("<feed")) return { kind: "feed", entries: count("<item") + count("<entry") };
  const lines = body.split(/\r\n|\r|\n/, 50_000).map((line) => line.trim()).filter(Boolean);
  if (lines.length > 0 && lines.slice(0, 50).every((line) => /^https?:\/\/\S+$/i.test(line))) return { kind: "text", entries: lines.length };
  return { kind: "unknown", entries: 0 };
}

export type OpenApiFacts = {
  /** "3.1.0", "2.0" … from the `openapi` or `swagger` field, or null when the document has neither. */
  version: string | null;
  /** The file says it is JSON (by its path or content type) but does not parse as JSON. */
  brokenJson: boolean;
};

/**
 * Looks for the version field that makes a document an OpenAPI description. JSON is parsed for real; YAML is only
 * scanned for a top-level `openapi:` or `swagger:` line, since the server carries no YAML parser. `truncated` means
 * the body was cut at the size cap, where a JSON parse failure says nothing about the file.
 */
export function describeOpenApi(body: string, claimsJson: boolean, truncated = false): OpenApiFacts {
  const text = body.replace(/^\uFEFF/, "");
  if (claimsJson || text.trimStart().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(text);
      const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
      const version = typeof record["openapi"] === "string" ? record["openapi"] : typeof record["swagger"] === "string" ? record["swagger"] : null;
      return { version: version === null ? null : excerpt(version, 20), brokenJson: false };
    } catch {
      const field = /"(?:openapi|swagger)"\s*:\s*"([^"]{1,20})"/.exec(text.slice(0, 4000));
      if (truncated && field) return { version: excerpt(field[1]!, 20), brokenJson: false };
      if (claimsJson) return { version: null, brokenJson: true };
    }
  }
  const line = /^(?:openapi|swagger)\s*:\s*["']?([0-9][0-9A-Za-z.-]{0,19})/m.exec(text.slice(0, 20_000));
  return { version: line ? line[1]! : null, brokenJson: false };
}
