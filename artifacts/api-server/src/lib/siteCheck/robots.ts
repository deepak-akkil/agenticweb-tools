// robots.txt parser and matcher, following RFC 9309: groups chosen by user-agent with a fallback to `*`, the longest
// matching rule wins, Allow beats Disallow on a tie, `*` matches any run of characters and a trailing `$` anchors
// the end. Pure functions over text; no regular expressions are built from the file, so a hostile robots.txt
// cannot make matching slow.

export type RobotsRule = { allow: boolean; pattern: string; line: string };
export type RobotsGroup = { agents: string[]; rules: RobotsRule[] };
export type ParsedRobots = { groups: RobotsGroup[]; sitemaps: string[]; directives: number };
export type RobotsVerdict = {
  allowed: boolean;
  /** The group that applied: the bot's own name, "*", or null when no group covers it. */
  group: string | null;
  /** The rule line that decided it, as written, or null when no rule matched. */
  rule: string | null;
};

const MAX_LINES = 20_000;
const KEYS: Record<string, "agent" | "allow" | "disallow" | "sitemap"> = {
  "user-agent": "agent", useragent: "agent", "user agent": "agent",
  allow: "allow",
  disallow: "disallow", dissallow: "disallow", disalow: "disallow",
  sitemap: "sitemap", "site-map": "sitemap",
};

/** The product token of a User-agent line: `GPTBot/1.0 (+https://…)` names the crawler `gptbot`. */
function productToken(value: string): string {
  if (value.trim() === "*") return "*";
  let end = 0;
  const text = value.trim();
  while (end < text.length) {
    const code = text.charCodeAt(end);
    const tokenChar = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 45 || code === 95;
    if (!tokenChar) break;
    end += 1;
  }
  return text.slice(0, end).toLowerCase();
}

/** Upper-cases percent escapes and escapes non-ASCII characters, so `/caf%c3%a9`, `/caf%C3%A9` and `/café` compare equal. */
function normalizePath(path: string): string {
  let out = "";
  for (let i = 0; i < path.length; i++) {
    const char = path[i]!;
    if (char === "%" && i + 2 < path.length && /^[0-9a-fA-F]{2}$/.test(path.slice(i + 1, i + 3))) {
      out += `%${path.slice(i + 1, i + 3).toUpperCase()}`;
      i += 2;
    } else if (char.charCodeAt(0) > 0x7f) {
      // Take a whole code point, so a surrogate pair is encoded together.
      const point = String.fromCodePoint(path.codePointAt(i)!);
      try { out += encodeURIComponent(point); } catch { out += "%EF%BF%BD"; }
      i += point.length - 1;
    } else {
      out += char;
    }
  }
  return out;
}

export function parseRobots(text: string): ParsedRobots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let directives = 0;
  let current: RobotsGroup | null = null;
  // True while reading the run of User-agent lines that opens a group; the first rule line closes the run.
  let namingAgents = false;

  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/, MAX_LINES);
  for (const raw of lines) {
    const hash = raw.indexOf("#");
    const line = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = KEYS[line.slice(0, colon).trim().toLowerCase()];
    // Lines the standard does not define (Crawl-delay, Host, …) are skipped and do not end a group.
    if (!key) continue;
    const value = line.slice(colon + 1).trim();
    directives += 1;

    if (key === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (key === "agent") {
      if (!namingAgents || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
        namingAgents = true;
      }
      const token = productToken(value);
      if (token) current.agents.push(token);
    } else {
      namingAgents = false;
      // A rule before any User-agent line belongs to no group and is ignored.
      if (!current) continue;
      // An empty Disallow means "nothing is disallowed"; an empty Allow says nothing either.
      if (value === "") continue;
      current.rules.push({ allow: key === "allow", pattern: normalizePath(value), line: `${key === "allow" ? "Allow" : "Disallow"}: ${value}` });
    }
  }
  return { groups, sitemaps, directives };
}

/** Whether one rule pattern matches a path: a prefix match, with `*` wildcards and an optional `$` end anchor. */
export function matchesPattern(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts[0]!;
  if (!path.startsWith(first)) return false;
  let position = first.length;
  if (parts.length === 1) return anchored ? path.length === position : true;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (i === parts.length - 1 && anchored) return path.length - part.length >= position && path.endsWith(part);
    // Taking the earliest place each piece fits leaves the most room for the pieces after it.
    const found = path.indexOf(part, position);
    if (found < 0) return false;
    position = found + part.length;
  }
  return true;
}

/**
 * The verdict for one crawler and one path (path plus query string, starting with `/`). Every group naming the
 * crawler is merged; only if there is none do the `*` groups apply; with neither, everything is allowed.
 */
export function robotsVerdict(robots: ParsedRobots, userAgent: string, path: string): RobotsVerdict {
  const token = userAgent.toLowerCase();
  let groupName: string | null = userAgent;
  let groups = robots.groups.filter((group) => group.agents.includes(token));
  if (groups.length === 0) {
    groups = robots.groups.filter((group) => group.agents.includes("*"));
    groupName = groups.length ? "*" : null;
  }

  const target = normalizePath(path.startsWith("/") ? path : `/${path}`);
  let best: RobotsRule | null = null;
  for (const group of groups) {
    for (const rule of group.rules) {
      if (!matchesPattern(rule.pattern, target)) continue;
      if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)) best = rule;
    }
  }
  return { allowed: best ? best.allow : true, group: groupName, rule: best ? best.line : null };
}
