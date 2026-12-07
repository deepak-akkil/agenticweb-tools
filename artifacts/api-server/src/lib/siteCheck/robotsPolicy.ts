// What a robots.txt says about AI: which AI crawlers it names and blocks, the usage preferences it states (Cloudflare
// Content Signals, IETF AIPREF Content-Usage), the licences it points to (RSL), and a linter for the mistakes that
// make crawlers misread the file. Pure functions over text, linear in the size of the file; nothing here touches the
// network, and no regular expression is built from the file.

import { excerpt, looksLikeHtml } from "./documents";
import { parseRobots, robotsVerdict } from "./robots";

export type AiCrawlerPurpose = "training" | "search" | "assistant" | "archive" | "data" | "other";

// Snapshot of the ai.robots.txt project list (github.com/ai-robots-txt/ai.robots.txt, robots.json at commit 6c8d7d5,
// 2026-11-12): 208 entries. Left out: the `__usage_ai-training` policy token (not a crawler), and 8 entries that a
// crawler would match by the same product token as another (case variants such as Meta-ExternalAgent, and versioned
// or domain spellings such as "MistralAI-User/1.0", "panscient.com"), leaving 199. The operator is the list's own when
// it names one, or the company its description names; "Unknown" when neither does. The purpose is our reading of the
// list's "function" field: training = collects data to train models; search = builds an AI search index;
// assistant = fetches pages for a user's request (assistants and agents); data = crawls to sell or supply data;
// other = anything else.
const CRAWLER_ROWS: readonly (readonly [string, string, AiCrawlerPurpose])[] = [
  ["AddSearchBot", "AddSearch", "search"], ["AgentDataBot", "AgentData", "data"], ["AgentTimes", "The Agent Times", "data"],
  ["AGI Agent", "AGI", "assistant"], ["AI2Bot", "Ai2", "training"], ["AI2Bot-DeepResearchEval", "Ai2", "assistant"],
  ["Ai2Bot-Dolma", "Ai2", "training"], ["aiHitBot", "aiHit", "data"], ["AIWebIndex", "Lyrenth", "search"], ["amazon-kendra", "Amazon", "search"],
  ["amazon-QBusiness", "Amazon", "assistant"], ["Amazonbot", "Amazon", "assistant"], ["AmazonBuyForMe", "Amazon", "assistant"],
  ["Amzn-SearchBot", "Amazon", "search"], ["Amzn-User", "Amazon", "assistant"], ["Andibot", "Andi", "search"], ["Anomura", "Direqt", "search"],
  ["anthropic-ai", "Anthropic", "training"], ["ApifyBot", "Apify", "data"], ["ApifyWebsiteContentCrawler", "Apify", "data"],
  ["Applebot", "Apple", "search"], ["Applebot-Extended", "Apple", "training"], ["Aranet-SearchBot", "Unknown", "assistant"],
  ["atlassian-bot", "Atlassian", "assistant"], ["Awario", "Awario", "training"], ["AzureAI-SearchBot", "Unknown", "search"],
  ["bedrockbot", "Amazon", "data"], ["bigsur.ai", "Big Sur AI", "assistant"], ["BixelBot", "Bixel", "data"], ["Bravebot", "Brave", "search"],
  ["Brightbot", "Bright Data", "data"], ["BuddyBot", "BuddyBotLearning", "assistant"], ["Bytespider", "ByteDance", "training"],
  ["CartAI Agentic Commerce", "CartAI", "assistant"], ["CCBot", "Common Crawl", "training"], ["Channel3Bot", "Unknown", "search"],
  ["ChatGLM-Spider", "Unknown", "training"], ["ChatGPT Agent", "OpenAI", "assistant"], ["ChatGPT-User", "OpenAI", "assistant"],
  ["Claude-Agent", "Anthropic", "assistant"], ["Claude-Code", "Anthropic", "assistant"], ["Claude-SearchBot", "Anthropic", "search"],
  ["Claude-User", "Anthropic", "assistant"], ["Claude-Web", "Anthropic", "assistant"], ["ClaudeBot", "Anthropic", "training"],
  ["CledaraBot", "Cledara", "assistant"], ["Cloudflare-AutoRAG", "Cloudflare", "search"], ["CloudflareBrowserRenderingCrawler", "Cloudflare", "data"],
  ["CloudVertexBot", "Google", "training"], ["Code", "GitHub", "assistant"], ["Codex", "OpenAI", "assistant"], ["cohere-ai", "Cohere", "assistant"],
  ["cohere-training-data-crawler", "Cohere", "training"], ["Cotoyogi", "ROIS", "training"], ["CragCrawler", "CragSoftware", "data"],
  ["Crawl4AI", "Unknown", "assistant"], ["Crawlspace", "Crawlspace", "data"], ["Cursor", "Unknown", "assistant"],
  ["Datenbank Crawler", "Datenbank", "training"], ["DeepSeekBot", "DeepSeek", "training"], ["Devin", "Devin AI", "assistant"],
  ["Diffbot", "Diffbot", "data"], ["Diffbot-User", "Diffbot", "assistant"], ["Dot", "OpenAI", "assistant"], ["DoubaoBot", "ByteDance", "assistant"],
  ["DuckAssistBot", "DuckDuckGo", "assistant"], ["Echobot Bot", "Echobox", "training"], ["EchoboxBot", "Echobox", "other"],
  ["ElevenlabsBot", "ElevenLabs", "assistant"], ["ElevenlabsCrawler", "ElevenLabs", "training"], ["ERNIEBot", "Baidu", "training"],
  ["ExaBot", "Exa", "search"], ["ExaSearchBot", "Exa", "search"], ["ExaUser", "Exa", "assistant"], ["FacebookBot", "Meta", "training"],
  ["facebookexternalhit", "Meta", "other"], ["Factset_spyderbot", "Factset", "training"], ["FirecrawlAgent", "Firecrawl", "data"],
  ["FriendlyCrawler", "Unknown", "training"], ["GeistHaus-PageFetcher", "GeistHaus", "assistant"], ["Gemini-Deep-Research", "Google", "assistant"],
  ["Google-Agent", "Google", "assistant"], ["Google-CloudVertexBot", "Google", "training"], ["Google-Extended", "Google", "training"],
  ["Google-Firebase", "Google", "other"], ["Google-Gemini-CLI", "Google", "assistant"], ["Google-GeminiNotebook", "Google", "assistant"],
  ["Google-NotebookLM", "Google", "assistant"], ["GoogleAgent-Mariner", "Google", "assistant"], ["GoogleAgent-URLContext", "Google", "assistant"],
  ["GoogleOther", "Google", "other"], ["GoogleOther-Image", "Google", "other"], ["GoogleOther-Video", "Google", "other"],
  ["GPTBot", "OpenAI", "training"], ["Grok Bot", "xAI", "assistant"], ["GrokAppAndroid", "xAI", "search"], ["GrokBot", "xAI", "search"],
  ["Haiku-SearchBot", "Haiku", "assistant"], ["HarkBot", "Hark", "assistant"], ["HenkBot", "Valyu", "data"], ["Hunyuan", "Tencent", "training"],
  ["iAskBot", "Unknown", "assistant"], ["iaskspider", "iAsk", "search"], ["ICC-Crawler", "NICT", "training"], ["ImagesiftBot", "ImageSift", "data"],
  ["imageSpider", "Unknown", "training"], ["img2dataset", "img2dataset", "training"], ["Instinct", "Unknown", "assistant"],
  ["ISSCyberRiskCrawler", "ISS-Corporate", "training"], ["kagi-fetcher", "Kagi", "assistant"], ["Kangaroo Bot", "Kangaroo LLM", "training"],
  ["KeenableBot", "Keenable", "search"], ["Kimi-Agent", "Moonshot AI", "assistant"], ["Kimi-SearchBot", "Moonshot AI", "search"],
  ["Kimi-User", "Moonshot AI", "assistant"], ["KimiBot", "Moonshot AI", "training"], ["KlaviyoAIBot", "Klaviyo", "assistant"],
  ["KunatoCrawler", "Unknown", "assistant"], ["laion-huggingface-processor", "Unknown", "training"], ["LAIONDownloader", "LAION", "training"],
  ["LCC", "Unknown", "training"], ["Lightpanda", "Lightpanda users", "training"], ["Liner-User", "Liner", "assistant"],
  ["LinerBot", "Liner", "assistant"], ["Linguee Bot", "Linguee", "other"], ["LinkupBot", "Unknown", "search"],
  ["Manus-User", "Butterfly Effect", "assistant"], ["meta-externalagent", "Meta", "training"], ["meta-externalfetcher", "Meta", "assistant"],
  ["meta-webindexer", "Meta", "search"], ["MiniMaxAgent", "MiniMax", "assistant"], ["MistralAI-Index", "Mistral AI", "search"],
  ["MistralAI-Training", "Mistral AI", "training"], ["MistralAI-User", "Mistral AI", "assistant"], ["MoonshotBot", "Moonshot AI", "training"],
  ["Mozilla-Tabstack", "Mozilla", "data"], ["Muse", "Meta", "assistant"], ["MyCentralAIScraperBot", "Unknown", "training"],
  ["NagetBot", "Naget", "training"], ["nbot", "NBot", "search"], ["netEstate Imprint Crawler", "netEstate", "training"],
  ["newsai", "Unknown", "training"], ["NotebookLM", "Google", "assistant"], ["NovaAct", "Amazon", "assistant"], ["OAI-AdsBot", "OpenAI", "other"],
  ["OAI-SearchBot", "OpenAI", "search"], ["omgili", "Webz.io", "data"], ["omgilibot", "Webz.io", "data"], ["OpenAI", "OpenAI", "other"],
  ["opencode", "Unknown", "assistant"], ["Operator", "OpenAI", "assistant"], ["PanguBot", "Huawei", "training"], ["Panscient", "Panscient", "data"],
  ["Payhawk Invoice Fetching Agent", "Payhawk", "assistant"], ["Perplexity-User", "Perplexity", "assistant"],
  ["PerplexityBot", "Perplexity", "search"], ["PetalBot", "Huawei", "search"], ["PhindBot", "Phind", "assistant"],
  ["Poggio-Citations", "Poggio", "assistant"], ["Poseidon Research Crawler", "Poseidon Research", "other"], ["qodercli", "Qoder", "assistant"],
  ["QualifiedBot", "Qualified", "assistant"], ["Querit-SearchBot", "Querit", "data"], ["QueritBot", "Querit", "data"],
  ["QuillBot", "Quillbot", "other"], ["QwenBot", "Alibaba", "training"], ["Reflectionbot", "Reflection", "assistant"],
  ["SBIntuitionsBot", "SB Intuitions", "training"], ["Scrapy", "Zyte", "data"], ["ScryBot", "Scry", "assistant"],
  ["SemrushBot-OCOB", "Semrush", "other"], ["SemrushBot-SWA", "Semrush", "other"], ["Shap-User", "Parallel", "assistant"],
  ["ShapBot", "Parallel", "data"], ["Sidetrade indexer bot", "Sidetrade", "data"], ["Spider", "Unknown", "training"], ["TavilyBot", "Tavily", "data"],
  ["Terra Cotta", "Ceramic AI", "data"], ["TerraCotta", "Ceramic AI", "data"], ["Thinkbot", "Thinkbot", "other"],
  ["TikTokSpider", "ByteDance", "training"], ["Timpibot", "Timpi", "training"], ["TongyiBot", "Alibaba", "assistant"],
  ["Trae", "ByteDance", "assistant"], ["TwinAgent", "Twin", "assistant"], ["UseAI", "Use AI", "assistant"],
  ["VelenPublicWebCrawler", "Velen", "data"], ["WARDBot", "WEBSPARK", "training"], ["Webzio-Extended", "Webz.io", "data"],
  ["wpbot", "QuantumCloud", "assistant"], ["WRTNBot", "Unknown", "assistant"], ["xAI-Grok", "xAI", "other"], ["YaK", "Meltwater", "data"],
  ["YandexAdditional", "Yandex", "training"], ["YandexAdditionalBot", "Yandex", "training"], ["YiBot", "01.ai", "training"],
  ["YiyanBot", "Baidu", "assistant"], ["YouBot", "You", "search"], ["ZanistaBot", "Unknown", "search"],
];

export const AI_CRAWLERS: readonly { name: string; operator: string; purpose: AiCrawlerPurpose }[] = CRAWLER_ROWS.map(
  ([name, operator, purpose]) => ({ name, operator, purpose }),
);

/** One Content-Signal or Content-Usage line, read into its key/value pairs. */
export type PreferenceLine = {
  line: number;
  text: string;
  /** "*" or the group's user-agents joined by ", ", or "global" when outside any group. */
  scope: string;
  values: Record<string, string>;
  problems: string[];
};

export type RobotsLint = {
  code: "missing-colon" | "rule-before-agent" | "allow-disallow-same-path" | "misspelled-agent" | "relative-sitemap" | "empty-agent"
    | "unknown-directive" | "html-body" | "bom-or-encoding" | "too-large";
  line: number | null;
  text: string;
  message: string;
  severity: "error" | "warning" | "info";
};

export type RobotsPolicy = {
  /** AI_CRAWLERS names (canonical spelling) that some User-agent line names (case-insensitive product-token match). */
  aiCrawlersNamed: string[];
  /** Of those, the ones whose own group(s) disallow the whole site ("Disallow: /" with no Allow that re-opens "/"). */
  aiCrawlersBlocked: string[];
  /** Named but not blocked at "/". */
  aiCrawlersAllowed: string[];
  /** Any User-agent other than "*" is named (AI or not). */
  anyCrawlerNamed: boolean;
  /** "*" group disallows the whole site. */
  wildcardBlocksAll: boolean;
  contentSignals: PreferenceLine[];
  contentUsage: PreferenceLine[];
  licenses: string[];
  lint: RobotsLint[];
};

const MAX_LINES = 20_000;
const MAX_LINT = 50;
const MAX_UNKNOWN_DIRECTIVES = 5;
// RFC 9309 section 2.5: crawlers must read at least 500 KiB and may ignore whatever comes after.
const SIZE_LIMIT_BYTES = 500 * 1024;
// The misspelling check costs a little per distinct token; a file naming thousands of distinct bots is checked for
// its first thousand only, which keeps hostile files fast.
const MAX_SPELLING_CHECKS = 1000;

/** The product token of a User-agent value, as robots.ts reads it: `GPTBot/1.1 (+https://…)` is `gptbot`. */
function productToken(value: string): string {
  const text = value.trim();
  if (text === "*") return "*";
  let end = 0;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    const tokenChar = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 45 || code === 95;
    if (!tokenChar) break;
    end += 1;
  }
  return text.slice(0, end).toLowerCase();
}

const AI_BY_TOKEN = new Map<string, { name: string; operator: string; purpose: AiCrawlerPurpose }>();
for (const crawler of AI_CRAWLERS) {
  const token = productToken(crawler.name);
  if (token && !AI_BY_TOKEN.has(token)) AI_BY_TOKEN.set(token, crawler);
}

// Well-known crawlers that are not on the AI list. A token that is one of these is never "corrected" to an AI name.
const COMMON_CRAWLERS = new Set([
  "googlebot", "googlebot-image", "googlebot-news", "googlebot-video", "storebot-google", "google-inspectiontool", "adsbot-google",
  "adsbot-google-mobile", "mediapartners-google", "apis-google", "feedfetcher-google", "google-safety", "bingbot", "bingpreview", "msnbot",
  "adidxbot", "applebot", "yandex", "yandexbot", "yandeximages", "baiduspider", "duckduckbot", "slurp", "facebookexternalhit", "twitterbot",
  "linkedinbot", "pinterestbot", "pinterest", "ahrefsbot", "ahrefssiteaudit", "semrushbot", "mj12bot", "dotbot", "rogerbot", "seznambot",
  "sogou", "exabot", "ia_archiver", "archive", "discordbot", "telegrambot", "whatsapp", "slackbot", "slackbot-linkexpanding", "mojeekbot",
  "qwantify", "qwantbot", "naverbot", "yeti", "coccocbot", "amazonadbot", "screaming", "sitebulb", "turnitinbot", "mozilla", "nutch",
]);

// Candidates for the misspelling check: AI crawler tokens of at least 5 characters, so that short names such as
// "Code" or "Dot" do not attract unrelated words.
const SPELLING_CANDIDATES = [...AI_BY_TOKEN.entries()].filter(([token]) => token.length >= 5);

/**
 * Edit distance between two short strings, counting a swap of two neighbouring letters as one edit (so "gtpbot" is
 * one edit from "gptbot"). Gives up early, returning max + 1, as soon as the distance must exceed `max`.
 */
function boundedDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let previous: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, before[j - 2]! + 1);
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    before = previous;
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * Edit-distance based: the AI_CRAWLERS name a mistyped user-agent token most likely meant ("GTPBot" -> "GPTBot"), or
 * null. Matching is case-insensitive, so a difference of case is never a typo. Only tokens of 5 or more characters are
 * considered, at distance 1 (or 2 for tokens of 10 or more), and never a token that is itself a known crawler.
 */
export function likelyMisspelledCrawler(token: string): string | null {
  const word = productToken(token);
  if (word.length < 5 || word.length > 60) return null;
  if (AI_BY_TOKEN.has(word) || COMMON_CRAWLERS.has(word)) return null;
  const max = word.length >= 10 ? 2 : 1;
  let best: string | null = null;
  let bestDistance = max + 1;
  for (const [candidate, crawler] of SPELLING_CANDIDATES) {
    const distance = boundedDistance(word, candidate, Math.min(max, bestDistance - 1));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = crawler.name;
      if (distance === 1) break;
    }
  }
  return best;
}

// Content Signals Policy (Cloudflare, contentsignals.org): `Content-Signal: search=yes, ai-input=yes, ai-train=no`.
const SIGNAL_KEYS = new Set(["search", "ai-input", "ai-train"]);

// IETF AIPREF vocabulary, draft-ietf-aipref-vocab-08 (September 2026): train-ai, ai-use and search, each y or n.
const USAGE_KEYS = new Set(["train-ai", "ai-use", "search"]);
// Labels that earlier revisions of the draft defined and the current one dropped.
const EARLIER_USAGE_KEYS: Record<string, string> = {
  all: "draft-ietf-aipref-vocab-02",
  bots: "draft-ietf-aipref-vocab-03 and -04",
  "train-genai": "draft-ietf-aipref-vocab-02 and -03",
  "ai-output": "draft-ietf-aipref-vocab-04",
};

function quote(text: string): string {
  return `"${excerpt(text, 60)}"`;
}

/** Splits text at commas that are outside double-quoted strings (a structured-field dictionary may quote values). */
function splitMembers(text: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === "\\") i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === separator) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Reads an AIPREF preference list, a structured-field dictionary such as `train-ai=n, search=y` (RFC 9651). Keys are
 * kept as written; parameters after `;` are ignored, as the draft says. Each departure from the draft is a problem.
 */
function readUsageDictionary(text: string): { values: Record<string, string>; problems: string[] } {
  const values: Record<string, string> = {};
  const problems: string[] = [];
  if (text.trim() === "") {
    problems.push("The line states no preferences.");
    return { values, problems };
  }
  const members = splitMembers(text, ",");
  for (const raw of members) {
    const member = splitMembers(raw, ";")[0]!.trim();
    if (member === "") {
      problems.push("There is an empty entry (a stray comma); a strict parser rejects the whole line.");
      continue;
    }
    const equals = member.indexOf("=");
    const rawKey = (equals < 0 ? member : member.slice(0, equals));
    const key = rawKey.trim();
    if (key !== rawKey || (equals >= 0 && member.slice(equals + 1) !== member.slice(equals + 1).trimStart())) {
      problems.push(`${quote(member)} has spaces around "="; a strict parser rejects the whole line.`);
    }
    if (!/^[a-z*][a-z0-9_.*-]*$/.test(key)) {
      if (/^[a-z*][a-z0-9_.*-]*$/.test(key.toLowerCase())) {
        problems.push(`${quote(key)} has capital letters; keys are lower case, and under the draft a key with capitals makes the whole line unreadable.`);
      } else {
        problems.push(`${quote(key)} is not a valid key.`);
        continue;
      }
    }
    const lower = key.toLowerCase();
    if (!USAGE_KEYS.has(lower)) {
      const earlier = EARLIER_USAGE_KEYS[lower];
      problems.push(earlier
        ? `${quote(key)} comes from an earlier AIPREF draft (${earlier}) and is not in the current vocabulary (train-ai, ai-use, search); agents following the current draft ignore it.`
        : `${quote(key)} is not in the AIPREF vocabulary (train-ai, ai-use, search); agents ignore it.`);
    }
    if (equals < 0) {
      problems.push(`${quote(key)} has no value; write ${key}=y or ${key}=n.`);
      continue;
    }
    const value = member.slice(equals + 1).trim();
    if (value !== "y" && value !== "n") problems.push(`${quote(key)} is set to ${quote(value)}; only y or n are defined, and anything else means no preference.`);
    if (Object.prototype.hasOwnProperty.call(values, key)) problems.push(`${quote(key)} is listed more than once; the last value counts.`);
    values[key] = excerpt(value, 60);
  }
  return { values, problems };
}

/** Parses an HTTP `Content-Usage` header value (AIPREF attach) into values + problems. */
export function parseContentUsageHeader(value: string): { values: Record<string, string>; problems: string[] } {
  return readUsageDictionary(value);
}

/** Reads the value of a robots.txt Content-Usage line: an optional path, then the preference list. */
function readUsageLine(value: string): { values: Record<string, string>; problems: string[] } {
  if (value.startsWith("/")) {
    const space = value.search(/[ \t]/);
    if (space < 0) return { values: {}, problems: ["The line gives a path but no preferences."] };
    return readUsageDictionary(value.slice(space).trim());
  }
  return readUsageDictionary(value);
}

/** Reads the value of a Content-Signal line: comma-separated `name=yes|no` pairs, names and values case-insensitive. */
function readSignalLine(value: string): { values: Record<string, string>; problems: string[] } {
  const values: Record<string, string> = {};
  const problems: string[] = [];
  let text = value;
  if (text.startsWith("/")) {
    // A path before the signals limits them to part of the site; the signals themselves follow the first space.
    const space = text.search(/[ \t]/);
    text = space < 0 ? "" : text.slice(space).trim();
  }
  if (text.trim() === "") {
    problems.push("The line states no signals.");
    return { values, problems };
  }
  for (const raw of text.split(",")) {
    const pair = raw.trim();
    if (pair === "") {
      problems.push("There is an empty entry (a stray comma).");
      continue;
    }
    const equals = pair.indexOf("=");
    const key = (equals < 0 ? pair : pair.slice(0, equals)).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]*$/.test(key)) {
      problems.push(`${quote(pair)} is not a valid signal.`);
      continue;
    }
    if (!SIGNAL_KEYS.has(key)) problems.push(`${quote(key)} is not one of the three signals the Content Signals Policy defines (search, ai-input, ai-train); crawlers may ignore it.`);
    if (equals < 0) {
      problems.push(`${quote(key)} has no value; write ${key}=yes or ${key}=no.`);
      continue;
    }
    const signal = pair.slice(equals + 1).trim().toLowerCase();
    if (signal !== "yes" && signal !== "no") problems.push(`${quote(key)} is set to ${quote(signal)}; only yes or no are defined.`);
    if (Object.prototype.hasOwnProperty.call(values, key)) problems.push(`${quote(key)} is listed more than once.`);
    values[key] = excerpt(signal, 60);
  }
  return { values, problems };
}

type Directive = "agent" | "allow" | "disallow" | "sitemap" | "signal" | "usage" | "license" | "other";

// Every directive the linter recognises: RFC 9309, sitemaps, the common extensions (Crawl-delay, Yandex's Host and
// Clean-param, …), and the AI preference and licence lines.
const DIRECTIVES: Record<string, Directive> = {
  "user-agent": "agent", allow: "allow", disallow: "disallow", sitemap: "sitemap",
  "content-signal": "signal", "content-usage": "usage", license: "license",
  "crawl-delay": "other", host: "other", "clean-param": "other", "request-rate": "other", "visit-time": "other", noindex: "other", nofollow: "other",
};
// Misspellings robots.ts reads anyway (as Google does); other crawlers may not, so they are pointed out.
const ALIASES: Record<string, { directive: Directive; standard: string }> = {
  useragent: { directive: "agent", standard: "User-agent" },
  "user agent": { directive: "agent", standard: "User-agent" },
  dissallow: { directive: "disallow", standard: "Disallow" },
  disalow: { directive: "disallow", standard: "Disallow" },
  "site-map": { directive: "sitemap", standard: "Sitemap" },
};

const SEVERITY_RANK: Record<RobotsLint["severity"], number> = { error: 0, warning: 1, info: 2 };

function emptyPolicy(): RobotsPolicy {
  return {
    aiCrawlersNamed: [], aiCrawlersBlocked: [], aiCrawlersAllowed: [], anyCrawlerNamed: false, wildcardBlocksAll: false,
    contentSignals: [], contentUsage: [], licenses: [], lint: [],
  };
}

/** Whether `token`'s rules close the whole site: both "/" and a path below it are disallowed by its own group. */
function blocksWholeSite(parsed: ReturnType<typeof parseRobots>, token: string): boolean {
  const top = robotsVerdict(parsed, token, "/");
  if (top.allowed || top.group !== (token === "*" ? "*" : token)) return false;
  return !robotsVerdict(parsed, token, "/a").allowed;
}

/** Everything a robots.txt says about AI usage, plus the mistakes in it. */
export function readRobotsPolicy(text: string): RobotsPolicy {
  const policy = emptyPolicy();
  const lint: RobotsLint[] = [];
  const perCode = new Map<RobotsLint["code"], number>();
  const report = (code: RobotsLint["code"], severity: RobotsLint["severity"], line: number | null, raw: string, message: string, cap = MAX_LINT) => {
    const count = perCode.get(code) ?? 0;
    if (count >= cap) return;
    perCode.set(code, count + 1);
    lint.push({ code, line, text: excerpt(raw, 160), message, severity });
  };
  const finish = (): RobotsPolicy => {
    lint.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || (a.line ?? 0) - (b.line ?? 0));
    policy.lint = lint.slice(0, MAX_LINT);
    return policy;
  };

  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > SIZE_LIMIT_BYTES) {
    report("too-large", "warning", null, `${Math.round(bytes / 1024)} KiB`,
      `The file is ${Math.round(bytes / 1024)} KiB; RFC 9309 lets crawlers stop reading after 500 KiB, so rules past that point may be ignored.`);
  }
  if (looksLikeHtml(text)) {
    report("html-body", "error", null, text.slice(0, 160),
      "The response is an HTML page, not a robots.txt file; crawlers find no rules in it.");
    return finish();
  }
  const hasBom = text.charCodeAt(0) === 0xfeff;
  if (hasBom) {
    report("bom-or-encoding", "info", 1, "",
      "The file starts with a byte-order mark. RFC 9309 parsers skip it, but some older crawlers read the first line as an unknown directive.");
  }

  const named: string[] = [];
  const namedSet = new Set<string>();
  const spellingChecked = new Map<string, string | null>();
  // The User-agent values of the group being read (as written), shared by reference with the preference lines in it,
  // so that their scope is the group's full list even when User-agent lines follow them (robots.ts groups that way).
  let agents: string[] | null = null;
  let namingAgents = false;
  let paths = new Map<string, number>();
  let encodingReported = false;
  const scoped: { entry: PreferenceLine; agents: string[] | null }[] = [];

  const lines = (hasBom ? text.slice(1) : text).split(/\r\n|\r|\n/, MAX_LINES);
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]!;
    const lineNo = index + 1;
    if (!encodingReported && raw.includes("�")) {
      encodingReported = true;
      report("bom-or-encoding", "warning", lineNo, raw,
        "The file has characters that could not be decoded (it is probably not UTF-8); crawlers may misread the paths on this line and others like it.");
    }
    const hash = raw.indexOf("#");
    const line = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    if (line === "") continue;
    const colon = line.indexOf(":");
    const name = (colon < 0 ? line : line.slice(0, colon)).trim().toLowerCase();

    let directive: Directive | undefined = colon < 0 ? undefined : DIRECTIVES[name] ?? ALIASES[name]?.directive;
    if (colon < 0 || (!directive && /\s/.test(name))) {
      // "Disallow /admin" or "Disallow /a:b": the first word is a directive with its colon missing.
      const first = name.split(/\s/, 1)[0]!;
      if (colon < 0 || DIRECTIVES[first] || ALIASES[first]) {
        const label = DIRECTIVES[first] || ALIASES[first] ? ` after "${excerpt(line.split(/\s/, 1)[0]!, 40)}"` : "";
        report("missing-colon", "error", lineNo, raw, `This line has no colon${label}, so crawlers skip it.`);
        continue;
      }
    }
    if (!directive) {
      report("unknown-directive", "info", lineNo, raw,
        name === "" ? "This line has nothing before its colon, so crawlers skip it."
          : `${quote(line.slice(0, colon).trim())} is not a robots.txt directive crawlers know; they skip the line.`,
        MAX_UNKNOWN_DIRECTIVES);
      continue;
    }
    const alias = ALIASES[name];
    if (alias) {
      report("unknown-directive", "info", lineNo, raw,
        `${quote(line.slice(0, colon).trim())} is not the standard spelling of ${alias.standard}; Google reads it, but other crawlers may skip the line.`,
        MAX_UNKNOWN_DIRECTIVES);
    }
    const value = line.slice(colon + 1).trim();

    if (directive === "agent") {
      if (!namingAgents || agents === null) {
        agents = [];
        paths = new Map();
        namingAgents = true;
      }
      if (value === "") {
        report("empty-agent", "warning", lineNo, raw, "This User-agent line names no crawler, so the rules under it may apply to no one.");
        continue;
      }
      agents.push(value);
      const token = productToken(value);
      if (!token || token === "*") continue;
      policy.anyCrawlerNamed = true;
      const crawler = AI_BY_TOKEN.get(token);
      if (crawler) {
        if (!namedSet.has(crawler.name)) {
          namedSet.add(crawler.name);
          named.push(crawler.name);
        }
        continue;
      }
      let guess = spellingChecked.get(token);
      if (guess === undefined && spellingChecked.size < MAX_SPELLING_CHECKS) {
        guess = likelyMisspelledCrawler(token);
        spellingChecked.set(token, guess);
      }
      if (guess) {
        report("misspelled-agent", "warning", lineNo, raw,
          `${quote(value)} looks like a misspelling of "${guess}"; crawlers match their name exactly, so these rules would not reach ${guess}.`);
      }
    } else if (directive === "allow" || directive === "disallow") {
      namingAgents = false;
      if (agents === null) {
        report("rule-before-agent", "error", lineNo, raw, "This rule comes before any User-agent line, so it belongs to no group and crawlers ignore it.");
        continue;
      }
      if (value === "") continue;
      const bit = directive === "allow" ? 1 : 2;
      const seen = paths.get(value) ?? 0;
      if (seen !== 0 && (seen & bit) === 0) {
        report("allow-disallow-same-path", "warning", lineNo, raw,
          `This group both allows and disallows ${quote(value)}; under RFC 9309 Allow wins the tie, which may not be what was meant.`);
      }
      paths.set(value, seen | bit);
    } else if (directive === "sitemap") {
      if (!/^https?:\/\/[^\s/?#]+/i.test(value)) {
        report("relative-sitemap", "warning", lineNo, raw,
          value === "" ? "This Sitemap line is empty." : "The Sitemap value must be a full URL starting with https:// or http://; crawlers skip a relative one.");
      }
    } else if (directive === "signal" || directive === "usage") {
      const read = directive === "signal" ? readSignalLine(value) : readUsageLine(value);
      const entry: PreferenceLine = { line: lineNo, text: excerpt(raw, 160), scope: "global", values: read.values, problems: read.problems };
      if (directive === "usage" && agents === null) {
        entry.problems.push("This line is outside any User-agent group; the AIPREF draft defines Content-Usage only inside a group.");
      }
      scoped.push({ entry, agents });
      (directive === "signal" ? policy.contentSignals : policy.contentUsage).push(entry);
    } else if (directive === "license") {
      if (value !== "") policy.licenses.push(excerpt(value, 300));
    }
  }
  for (const { entry, agents: group } of scoped) {
    if (group !== null) entry.scope = group.join(", ");
  }

  const parsed = parseRobots(text);
  policy.aiCrawlersNamed = named;
  for (const name of named) {
    (blocksWholeSite(parsed, productToken(name)) ? policy.aiCrawlersBlocked : policy.aiCrawlersAllowed).push(name);
  }
  policy.wildcardBlocksAll = blocksWholeSite(parsed, "*");
  return finish();
}
