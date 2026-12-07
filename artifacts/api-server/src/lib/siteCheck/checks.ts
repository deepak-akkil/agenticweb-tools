import type { Actionability } from "./a11y";
import { STATIC_TREE_NOTE } from "./a11y";
import { checkLlmsTxt, describeOpenApi, excerpt, looksLikeHtml, parseSitemap } from "./documents";
import type { HtmlFacts } from "./html";
import { analysePage, type PageAnalysis, type SiteFacts } from "./page";
import type { JudgeOutcome } from "./judge";
import type { OrgEvidence } from "./siteFacts";
import { analyseAgentEvidence, buildSignals, type AgentAnalysis, type AgentFileId, type FileReport, type Signals } from "./signals";
import { parseRobots, robotsVerdict, type ParsedRobots } from "./robots";
import { MAX_BODY_BYTES, MAX_REDIRECTS, MAX_REQUESTS, REQUEST_TIMEOUT_MS, TOTAL_BUDGET_MS, type FetchFailure, type FetchOutcome, type FetchedResponse } from "./safeFetch";
import { TOKEN_APPROXIMATION, tokenSummary, type PageTokens } from "./tokens";

// Turns what was fetched (the evidence) into the report's findings. Everything here is a fixed rule over that
// evidence: no network, no model, the same input always gives the same findings. Text quoted from the checked site
// goes through excerpt(), so a finding never carries more than a short piece of a public file.
//
// Checks come in two kinds. Site-level checks (robots.txt, llms.txt, the 404 page …) are made once. Page-level
// checks are made on every sampled page; the report's `checks` list carries one roll-up per page-level check
// ("4 of 6 sampled pages have no canonical link"), and each page carries its own findings.

export type CheckStatus = "pass" | "warn" | "fail" | "info";
export type DimensionId = "access" | "readability" | "actionability";
export type GroupId = "crawl" | "discovery" | "policy" | "errors" | "delivery" | "content" | "tokens" | "structured" | "safety" | "controls" | "structure" | "barriers" | "protocols";
export type CheckResult = {
  id: string;
  group: GroupId;
  dimension: DimensionId;
  label: string;
  status: CheckStatus;
  /** What a pass is worth in the score; 0 for checks that only inform. */
  weight: number;
  /** The share of the weight earned, 0 to 1: 1 for a pass, 0.5 for a warn, 0 for a fail, and for a page-level check the mean of that over the pages it was made on. null when not scored. */
  points: number | null;
  /** "site": made once. "page": made on every sampled page and rolled up here. */
  scope: "site" | "page";
  /** For page-level checks: how many pages have a warn or a fail, out of the pages the check could be made on. */
  pages: { affected: number; checked: number; examples: string[] } | null;
  detail: string;
  /** What to change, or null when there is nothing to fix. */
  fix: string | null;
};
export type GroupSummary = { id: GroupId; dimension: DimensionId; label: string; score: number | null; pass: number; warn: number; fail: number; info: number };
export type DimensionSummary = {
  id: DimensionId;
  label: string;
  score: number | null;
  /** This dimension's share of the overall score, in percent. */
  weight: number;
  summary: string;
  pass: number;
  warn: number;
  fail: number;
  info: number;
};
export type TopFix = {
  id: string;
  label: string;
  dimension: DimensionId;
  status: CheckStatus;
  /** Points the overall score would gain if this check passed everywhere. */
  gain: number;
  pages: { affected: number; checked: number } | null;
  detail: string;
  fix: string;
};
export type PageFinding = { id: string; status: CheckStatus; detail: string };
export type PageReport = {
  url: string;
  /** The path, for labels. */
  path: string;
  /** How the page came to be sampled. */
  source: "entered" | "sitemap" | "link";
  /** The HTTP status of the final answer, or null when the page could not be fetched. */
  status: number | null;
  /** Why the page could not be fetched or read as HTML, or null. */
  error: string | null;
  /** 100 × earned ÷ possible weight over this page's own findings. */
  score: number | null;
  /** The token-cost sentence, or null when the page could not be measured. */
  summary: string | null;
  findings: PageFinding[];
  tokens: PageTokens | null;
  actionability: Actionability | null;
};
export type BotVerdict = {
  name: string;
  operator: string;
  /** search: builds an AI search index. assistant: fetches a page when a person asks. training: collects model training data. */
  purpose: "search" | "assistant" | "training";
  allowed: boolean;
  group: string | null;
  rule: string | null;
};

/** A fetch that was made, or null when it was never attempted. */
export type Probe = FetchOutcome | null;
/** One page of the sample: how it answered and what its HTML held. The HTML itself is not kept. */
export type SampledPage = {
  url: string;
  source: "entered" | "sitemap" | "link";
  outcome: FetchOutcome;
  analysis: PageAnalysis | null;
  /** Why there is no analysis, in words for the report. */
  why: string | null;
};
export type Evidence = {
  requestedUrl: string;
  /** The entered page. Same outcome as pages[0]. */
  page: FetchOutcome;
  /** The entered page first, then the other sampled pages. */
  pages: SampledPage[];
  /** Where the other pages were chosen from. */
  sampling: { source: "sitemap" | "links" | "none"; candidates: number; skipped: number };
  robots: Probe;
  /** The sitemap that was tried: the first one robots.txt lists, or /sitemap.xml when it lists none. */
  sitemap: { url: string; listed: boolean; outcome: FetchOutcome } | null;
  llms: Probe;
  llmsFull: Probe;
  apiCatalog: Probe;
  openapi: { path: string; outcome: Probe }[];
  /** The page again, asked for with `Accept: text/markdown`. */
  markdown: Probe;
  mcp: { path: string; outcome: Probe }[];
  missingPage: Probe;
  missingWellKnown: Probe;
  /** The agent files at fixed paths (see AGENT_FILES in signals.ts); a missing key was never attempted. */
  agentFiles: Partial<Record<AgentFileId, Probe>>;
  /** The answer to a signed-out JSON-RPC `initialize` POSTed to /mcp. */
  mcpEndpoint: Probe;
  /** The LLM judge's verdicts on the text agents read but people do not see; absent when it was not asked. */
  judge?: JudgeOutcome;
  /** How the entered page answered, read before its body is let go: who refused it, if anyone, and when to retry. */
  pageResponse?: PageResponse | null;
  /** Study mode: dedicated MCP hosts (mcp.<domain>): whether the name resolves to a public address, and the probes there. */
  mcpHosts?: { host: string; resolves: boolean; card: Probe; endpoint: Probe }[];
  /** Study mode: the legal notice / about / contact pages read for who runs the site (HTML already let go). */
  legalPages?: { url: string; status: number | null; org: OrgEvidence | null }[];
};
export type PageResponse = {
  status: number | null;
  server: string | null;
  /** The bot-protection service whose block page or headers the answer carries, if any. */
  blockVendor: string | null;
  /** The answer is a challenge (JavaScript check, CAPTCHA) rather than a plain refusal. */
  challenge: boolean;
  /** Seconds from a Retry-After header, when there is one. */
  retryAfter: number | null;
};

export const DIMENSIONS: { id: DimensionId; label: string; weight: number }[] = [
  { id: "access", label: "Access", weight: 40 },
  { id: "readability", label: "Readability", weight: 35 },
  { id: "actionability", label: "Actionability", weight: 25 },
];
export const GROUPS: { id: GroupId; dimension: DimensionId; label: string }[] = [
  { id: "crawl", dimension: "access", label: "Crawl access" },
  { id: "discovery", dimension: "access", label: "Agent discovery" },
  { id: "policy", dimension: "access", label: "AI usage rules" },
  { id: "errors", dimension: "access", label: "Honest errors" },
  { id: "delivery", dimension: "access", label: "Delivery" },
  { id: "content", dimension: "readability", label: "Content without JavaScript" },
  { id: "tokens", dimension: "readability", label: "Signal to noise" },
  { id: "structured", dimension: "readability", label: "Structured data and sharing" },
  { id: "safety", dimension: "readability", label: "Safe for agents to read" },
  { id: "controls", dimension: "actionability", label: "Controls and names" },
  { id: "structure", dimension: "actionability", label: "Structure" },
  { id: "barriers", dimension: "actionability", label: "Barriers" },
  { id: "protocols", dimension: "actionability", label: "Agent protocols" },
];

// Every check in report order: its group, label, weight in the score, and for page-level checks the words that
// finish the sentence "N of M sampled pages …".
// penaltyOnly: a pass is shown but not scored (finding no prompt injection is not a virtue that should lift a
// readability score); a warn or fail costs points as usual.
type CheckSpec = { group: GroupId; label: string; weight: number; problem?: string; penaltyOnly?: boolean };
const CHECKS = {
  "page-status": { group: "crawl", label: "Pages answer 200", weight: 3, problem: "do not answer 200 cleanly" },
  https: { group: "crawl", label: "Served over HTTPS", weight: 2 },
  "robots-txt": { group: "crawl", label: "robots.txt is present and parseable", weight: 2 },
  "robots-agents": { group: "crawl", label: "AI search and assistant agents may fetch the page", weight: 3 },
  "robots-training": { group: "crawl", label: "AI training crawlers", weight: 1 },
  "robots-sitemap": { group: "crawl", label: "robots.txt lists a sitemap", weight: 1 },
  sitemap: { group: "crawl", label: "Sitemap fetches and parses", weight: 1 },
  noindex: { group: "crawl", label: "Pages are not marked noindex", weight: 3, problem: "are marked noindex" },
  "llms-txt": { group: "discovery", label: "/llms.txt follows the convention", weight: 2 },
  "llms-full-txt": { group: "discovery", label: "/llms-full.txt", weight: 1 },
  openapi: { group: "discovery", label: "OpenAPI document at a common location", weight: 1 },
  "api-catalog": { group: "discovery", label: "/.well-known/api-catalog", weight: 1 },
  markdown: { group: "discovery", label: "Markdown version of the page", weight: 1 },
  "link-headers": { group: "discovery", label: "Link headers point agents to resources", weight: 0 },
  "ai-rules": { group: "policy", label: "robots.txt rules for AI crawlers", weight: 0 },
  "ai-preferences": { group: "policy", label: "Machine-readable AI usage preferences", weight: 1 },
  "robots-lint": { group: "policy", label: "robots.txt has no mistakes", weight: 1 },
  "soft-404": { group: "errors", label: "Unknown pages answer 404", weight: 2 },
  "well-known-404": { group: "errors", label: "Unknown /.well-known/ paths answer 404", weight: 1 },
  compression: { group: "delivery", label: "HTML is compressed", weight: 1, problem: "are sent uncompressed" },
  caching: { group: "delivery", label: "Caching headers", weight: 1, problem: "have no useful caching headers" },
  "response-time": { group: "delivery", label: "Response time", weight: 1, problem: "are slow to answer" },
  "html-size": { group: "delivery", label: "HTML size", weight: 1, problem: "are larger than 500 KB of HTML" },
  "static-text": { group: "content", label: "Text is in the initial HTML", weight: 3, problem: "have little or no text in their HTML" },
  "app-shell": { group: "content", label: "Pages are not an empty JavaScript shell", weight: 3, problem: "are an empty JavaScript shell or lean on one" },
  h1: { group: "content", label: "One <h1> heading", weight: 1, problem: "do not have exactly one <h1>" },
  "title-description": { group: "content", label: "Title and meta description", weight: 2, problem: "have a missing or badly sized title or description" },
  canonical: { group: "content", label: "Canonical URL", weight: 1, problem: "have no canonical link that matches the page" },
  "content-share": { group: "tokens", label: "Share of the download that is content", weight: 3, problem: "spend under 10% of their tokens on the main content" },
  "content-position": { group: "tokens", label: "Main content starts early in the HTML", weight: 2, problem: "start their main content beyond the first 8,000 tokens" },
  "markdown-saving": { group: "tokens", label: "Saving from a Markdown version", weight: 0, problem: "would be cheaper to read as Markdown" },
  "json-ld": { group: "structured", label: "JSON-LD structured data", weight: 1, problem: "have no valid JSON-LD" },
  "open-graph": { group: "structured", label: "Open Graph title, description and image", weight: 1, problem: "lack Open Graph tags" },
  lang: { group: "structured", label: "Language attribute", weight: 1, problem: "do not declare a language" },
  "prompt-injection": { group: "safety", label: "No prompt injection in text agents read", weight: 3, penaltyOnly: true },
  "invisible-characters": { group: "safety", label: "No hidden Unicode characters", weight: 1, penaltyOnly: true },
  "secret-leak": { group: "safety", label: "No credentials published", weight: 3, penaltyOnly: true },
  "control-names": { group: "controls", label: "Controls have a name an agent can use", weight: 3, problem: "have controls without a usable name, or none at all" },
  "duplicate-names": { group: "controls", label: "Names tell controls apart", weight: 1, problem: "repeat one name on controls that do different things" },
  "weak-names": { group: "controls", label: "Names are real labels, not hints", weight: 1, problem: "name controls only by a placeholder or title" },
  "click-targets": { group: "controls", label: "Click targets are real links and buttons", weight: 2, problem: "have click targets an agent cannot recognise" },
  "form-labels": { group: "controls", label: "Form fields are labelled", weight: 2, problem: "have form fields without a label" },
  "form-quality": { group: "controls", label: "Forms state what they expect", weight: 1, problem: "have forms that are hard to fill in by machine" },
  landmarks: { group: "structure", label: "Landmarks", weight: 2, problem: "lack landmarks such as <main> and <nav>" },
  "heading-order": { group: "structure", label: "Heading levels are not skipped", weight: 1, problem: "skip heading levels" },
  "skip-link": { group: "structure", label: "Skip link", weight: 1, problem: "have no skip link" },
  captcha: { group: "barriers", label: "No CAPTCHA in the way", weight: 3, problem: "carry CAPTCHA markers" },
  "login-wall": { group: "barriers", label: "No sign-in wall", weight: 3, problem: "are a sign-in wall" },
  "consent-overlay": { group: "barriers", label: "No consent overlay", weight: 1, problem: "load a cookie-consent overlay" },
  "opaque-content": { group: "barriers", label: "Content is not locked in a canvas or a foreign frame", weight: 1, problem: "put content in a canvas or a frame from another site" },
  "age-gate": { group: "barriers", label: "Age gate", weight: 0 },
  mcp: { group: "protocols", label: "MCP server", weight: 1 },
  "oauth-discovery": { group: "protocols", label: "OAuth discovery for agents", weight: 1 },
  a2a: { group: "protocols", label: "A2A agent card", weight: 1 },
  "agent-skills": { group: "protocols", label: "Agent skills index", weight: 1 },
  ard: { group: "protocols", label: "Agentic resource discovery manifest", weight: 1 },
  "web-bot-auth": { group: "protocols", label: "Web Bot Auth key directory", weight: 1 },
  ucp: { group: "protocols", label: "Universal Commerce Protocol profile", weight: 1 },
  "agent-payments": { group: "protocols", label: "Agent payment protocols (x402, MPP)", weight: 0 },
  webmcp: { group: "protocols", label: "WebMCP tools in the page", weight: 0 },
  "schema-actions": { group: "protocols", label: "schema.org actions", weight: 0 },
  "agent-extras": { group: "protocols", label: "Other agent files", weight: 0 },
} as const satisfies Record<string, CheckSpec>;
type CheckId = keyof typeof CHECKS;
const CHECK_IDS = Object.keys(CHECKS) as CheckId[];
const specOf = (id: CheckId): CheckSpec => CHECKS[id];
const isPageLevel = (id: CheckId) => specOf(id).problem !== undefined;
const dimensionOf = (group: GroupId): DimensionId => GROUPS.find((entry) => entry.id === group)!.dimension;

export const AI_BOTS: Pick<BotVerdict, "name" | "operator" | "purpose">[] = [
  { name: "GPTBot", operator: "OpenAI", purpose: "training" },
  { name: "OAI-SearchBot", operator: "OpenAI", purpose: "search" },
  { name: "ChatGPT-User", operator: "OpenAI", purpose: "assistant" },
  { name: "ClaudeBot", operator: "Anthropic", purpose: "training" },
  { name: "Claude-User", operator: "Anthropic", purpose: "assistant" },
  { name: "Claude-SearchBot", operator: "Anthropic", purpose: "search" },
  { name: "PerplexityBot", operator: "Perplexity", purpose: "search" },
  { name: "Perplexity-User", operator: "Perplexity", purpose: "assistant" },
  { name: "Google-Extended", operator: "Google", purpose: "training" },
  { name: "Googlebot", operator: "Google", purpose: "search" },
  { name: "Bingbot", operator: "Microsoft", purpose: "search" },
  { name: "CCBot", operator: "Common Crawl", purpose: "training" },
  { name: "Applebot-Extended", operator: "Apple", purpose: "training" },
  { name: "Bytespider", operator: "ByteDance", purpose: "training" },
  { name: "meta-externalagent", operator: "Meta", purpose: "training" },
];

export const SCORE_FORMULA =
  "Every scored check has a weight from 1 to 3 and earns a share of it: all of it for a pass, half for a warn, nothing for a fail; "
  + "a check made on several sampled pages earns the average over those pages; info results are left out. "
  + "Each of the three scores is 100 × earned weight ÷ possible weight over its own checks, rounded: "
  + "Access (crawl access, agent discovery, AI usage rules, honest errors, delivery), Readability (content without JavaScript, signal to noise, structured data, safe for agents to read) "
  + "and Actionability (controls and names, structure, barriers, agent protocols). "
  + "An agent protocol file (MCP, A2A, UCP and the like) is scored only when the site publishes it: a valid one passes, a broken one warns, a missing one is left out. "
  + "The safety checks (prompt injection, hidden characters, published credentials) only ever cost points: a pass is shown but not counted. "
  + "Overall = 40% Access + 35% Readability + 25% Actionability; a score that could not be worked out is left out and the others keep their proportions. "
  + "The scores say whether agents can fetch, read and use the site. They do not predict ranking or citation.";

const FAILURE_TEXT: Record<FetchFailure, string> = {
  invalid_target: "the address is not one this checker fetches",
  bad_redirect: "it redirects to an address this checker refuses to fetch (not a public http or https address on a default port)",
  blocked_address: "the host does not resolve to public internet addresses only",
  dns_failed: "the host name could not be resolved",
  downgrade: "it redirects from https to plain http, which this checker does not follow",
  too_many_redirects: `it redirects more than ${MAX_REDIRECTS} times`,
  timeout: `it did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds`,
  tls_error: "the TLS certificate or handshake failed",
  connect_failed: "the connection failed",
  protocol_error: "the server's answer was not valid HTTP",
  budget_requests: `this run had already used its ${MAX_REQUESTS} requests`,
  budget_time: `this run had already used its ${TOTAL_BUDGET_MS / 1000} second budget`,
  robots_disallowed: "the site's robots.txt asks this checker not to fetch it",
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const kb = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`);
const mediaType = (response: FetchedResponse) => (response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
// Cut by the run's own limits, or skipped because robots.txt asked: either way the probe says nothing about the file.
const overBudget = (probe: Probe) => !!probe && !probe.ok && (probe.reason === "budget_requests" || probe.reason === "budget_time" || probe.reason === "robots_disallowed");
const quote = (text: string, max = 120) => `“${excerpt(text, max)}”`;

type Finding = { id: CheckId; status: CheckStatus; detail: string; fix: string | null };

function result(id: CheckId, status: CheckStatus, detail: string, fix: string | null = null): Finding {
  return { id, status, detail, fix: status === "pass" ? null : fix };
}

/** Why a probe says nothing about the site (never attempted, or cut by the run's own limits), or null when it does. */
function notChecked(probe: Probe): string | null {
  if (probe === null) return "Not checked: the site could not be reached.";
  if (overBudget(probe)) return `Not checked: ${FAILURE_TEXT[(probe as { reason: FetchFailure }).reason]}.`;
  return null;
}

/** A probe that found a real file: status 200 and not the site's HTML page served for every path. */
function foundFile(probe: Probe): FetchedResponse | null {
  return probe && probe.ok && probe.response.status === 200 && !probe.response.decodeFailed && !looksLikeHtml(probe.response.body) ? probe.response : null;
}

export type RobotsState =
  | { kind: "rules"; parsed: ParsedRobots }
  /** No usable robots.txt (4xx): crawlers may fetch anything. */
  | { kind: "none"; status: number }
  /** robots.txt is failing (5xx, 429, unreachable): crawlers that follow RFC 9309 treat the whole site as disallowed. */
  | { kind: "error"; status: number | null }
  | { kind: "unknown" };

export function readRobots(probe: Probe): RobotsState {
  if (probe === null || overBudget(probe)) return { kind: "unknown" };
  if (!probe.ok) return { kind: "error", status: null };
  const { status, body } = probe.response;
  if (status >= 200 && status < 300) return { kind: "rules", parsed: parseRobots(body) };
  if (status === 429 || status >= 500) return { kind: "error", status };
  return { kind: "none", status };
}

export function botVerdicts(robots: RobotsState, path: string): BotVerdict[] {
  if (robots.kind === "unknown") return [];
  return AI_BOTS.map((bot) => {
    if (robots.kind === "none") return { ...bot, allowed: true, group: null, rule: null };
    if (robots.kind === "error") return { ...bot, allowed: false, group: null, rule: null };
    const verdict = robotsVerdict(robots.parsed, bot.name, path);
    return { ...bot, allowed: verdict.allowed, group: verdict.group, rule: verdict.rule === null ? null : excerpt(verdict.rule) };
  });
}

type PageView = { response: FetchedResponse; facts: HtmlFacts; tokens: PageTokens; actionability: Actionability } | { why: string };

/**
 * Reads a fetched page into the facts the checks use, then lets go of its HTML. When the answer is not an HTML page
 * that can be read, `why` says so and the page-level checks report "not checked".
 */
export function toSampledPage(url: string, source: SampledPage["source"], outcome: FetchOutcome): SampledPage {
  let why: string | null = null;
  let analysis: PageAnalysis | null = null;
  if (!outcome.ok) why = "Not checked: the page could not be fetched.";
  else {
    const { response } = outcome;
    const type = mediaType(response);
    if (response.status >= 400) why = `Not checked: the page answered ${response.status}.`;
    else if (response.decodeFailed) why = "Not checked: the page's content encoding could not be unpacked.";
    else if (!type.includes("html") && !looksLikeHtml(response.body)) why = `Not checked: the page is ${type ? quote(type, 60) : "not HTML"}, not an HTML document.`;
    else analysis = analysePage(response.body, response.url, { headers: response.headers, siteFacts: source === "entered" });
    response.body = "";
  }
  return { url, source, outcome, analysis, why };
}

function viewPage(page: SampledPage): PageView {
  if (!page.outcome.ok || !page.analysis) return { why: page.why ?? "Not checked: the page could not be read." };
  return { response: page.outcome.response, facts: page.analysis.facts, tokens: page.analysis.tokens, actionability: page.analysis.actionability };
}

const hasNoindex = (value: string) => value.toLowerCase().split(",").some((part) => {
  // "googlebot: noindex" names a crawler first; the directive is what follows the last colon.
  const directive = part.slice(part.lastIndexOf(":") + 1).trim();
  return directive === "noindex" || directive === "none";
});

const trimSlash = (path: string) => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

function redirectChain(page: FetchOutcome): string {
  const steps = page.hops.map((hop) => `${hop.status} ${excerpt(hop.url, 90)}`);
  if (page.ok) steps.push(`${page.response.status} ${excerpt(page.response.url, 90)}`);
  return steps.join(" → ");
}

// ---------------------------------------------------------------------------------------------------------------
// The checks, group by group
// ---------------------------------------------------------------------------------------------------------------

function crawlChecks(evidence: Evidence, view: PageView, robots: RobotsState, bots: BotVerdict[]): Finding[] {
  const { page } = evidence;
  const checks: Finding[] = [];

  // Final status and redirect chain
  if (!page.ok) {
    checks.push(result("page-status", "fail",
      `The page could not be fetched: ${FAILURE_TEXT[page.reason]}.${page.hops.length ? ` Redirects so far: ${redirectChain(page)}.` : ""}`,
      page.reason === "downgrade" ? "Point the redirect at an https:// address. A hop from https to http exposes the visit and many agents stop there."
        : page.reason === "too_many_redirects" ? "Shorten the redirect chain to one hop straight to the final address."
          : "Make sure the address answers a plain GET from the public internet with a valid certificate, without a login or a JavaScript challenge."));
  } else {
    const { status } = page.response;
    const hops = page.hops.length;
    if (status >= 200 && status < 300) {
      checks.push(hops >= 3
        ? result("page-status", "warn", `Answers ${status} after ${hops} redirects: ${redirectChain(page)}.`, "Redirect once, straight to the final address. Each extra hop costs a crawler time and some give up.")
        : result("page-status", "pass", hops ? `Answers ${status} after ${plural(hops, "redirect")}: ${redirectChain(page)}.` : `Answers ${status} with no redirects.`));
    } else if (status === 401 || status === 403 || status === 429) {
      checks.push(result("page-status", "fail",
        `Answers ${status} to this checker's request, which names itself in its User-Agent. A firewall or bot filter that turns away unfamiliar clients turns away many AI agents too.`,
        "Let well-behaved automated clients fetch public pages: relax the bot filter for GET requests, or allow the agents you want by user agent."));
    } else {
      checks.push(result("page-status", "fail", `Answers ${status}${hops ? ` after ${plural(hops, "redirect")}: ${redirectChain(page)}` : ""}.`, "The page should answer 200 to a plain GET."));
    }
  }

  // HTTPS
  const startedSecure = evidence.requestedUrl.startsWith("https:");
  if (page.ok) {
    const secure = page.response.url.startsWith("https:");
    checks.push(secure
      ? result("https", "pass", startedSecure ? "The page is served over https." : "The http:// address redirects to https.")
      : result("https", "fail", "The final address is plain http.", "Serve the site over https and redirect http to it. Agents and browsers increasingly refuse plain http."));
  } else if (page.reason === "downgrade") {
    checks.push(result("https", "fail", "An https address redirects to plain http.", "Keep every redirect on https."));
  } else if (page.reason === "tls_error") {
    checks.push(result("https", "fail", "The TLS certificate or handshake failed, so a careful client will not connect.", "Install a valid certificate that covers this host name, including intermediate certificates."));
  } else {
    checks.push(result("https", "info", "Not checked: the page could not be fetched."));
  }

  // robots.txt
  const robotsFix = "Publish /robots.txt as text/plain with at least one User-agent group, and a Sitemap line.";
  const robotsSkipped = notChecked(evidence.robots);
  if (robotsSkipped) {
    checks.push(result("robots-txt", "info", robotsSkipped));
  } else if (robots.kind === "rules" && evidence.robots?.ok) {
    const response = evidence.robots.response;
    const rules = robots.parsed.groups.reduce((sum, group) => sum + group.rules.length, 0);
    if (looksLikeHtml(response.body)) checks.push(result("robots-txt", "warn", "/robots.txt answers with an HTML page instead of a robots file, so no rules are stated.", robotsFix));
    else if (robots.parsed.directives === 0) checks.push(result("robots-txt", "warn", "/robots.txt is there but has no directive a crawler recognises.", robotsFix));
    else {
      const type = mediaType(response);
      checks.push(result("robots-txt", "pass",
        `Found: ${plural(robots.parsed.groups.length, "group")}, ${plural(rules, "rule")}, ${plural(robots.parsed.sitemaps.length, "sitemap line")}.`
        + (type && type !== "text/plain" ? ` It is served as ${quote(type, 60)}; text/plain is the expected type.` : "")
        + (response.truncated ? " Only the first 1.5 MB was read." : "")));
    }
  } else if (robots.kind === "none") {
    checks.push(result("robots-txt", "warn", `No robots.txt (it answers ${robots.status}). Crawlers treat everything as allowed, but you cannot state rules for AI agents or point them at a sitemap.`, robotsFix));
  } else {
    const how = robots.kind === "error" && robots.status !== null ? `answers ${robots.status}`
      : evidence.robots && !evidence.robots.ok ? `could not be fetched (${FAILURE_TEXT[evidence.robots.reason]})` : "could not be read";
    checks.push(result("robots-txt", "fail", `/robots.txt ${how}. Crawlers that follow the standard treat a failing robots.txt as “everything is disallowed”.`,
      "Make /robots.txt answer 200 with the rules, or 404 if you have none. It must not answer 5xx or time out."));
  }

  // Per-bot verdicts
  const path = page.ok ? excerpt(new URL(page.response.url).pathname, 80) : "/";
  if (bots.length === 0) {
    checks.push(result("robots-agents", "info", robotsSkipped ?? "Not checked: robots.txt could not be read."));
    checks.push(result("robots-training", "info", robotsSkipped ?? "Not checked: robots.txt could not be read."));
  } else {
    const describe = (bot: BotVerdict) => (bot.rule ? `${bot.name} (${bot.rule}, group ${bot.group})` : bot.name);
    const agents = bots.filter((bot) => bot.purpose !== "training");
    const blockedAgents = agents.filter((bot) => !bot.allowed);
    const note = " This reads robots.txt only: a firewall that blocks bots by user agent is not visible from here.";
    checks.push(blockedAgents.length === 0
      ? result("robots-agents", "pass", `robots.txt lets all ${agents.length} fetch ${path}: ${agents.map((bot) => bot.name).join(", ")}.${note}`)
      : result("robots-agents", "fail",
        robots.kind === "error" ? `robots.txt is failing, so all ${agents.length} search and assistant agents must assume ${path} is off limits.`
          : `robots.txt blocks ${blockedAgents.length} of ${agents.length} from ${path}: ${blockedAgents.map(describe).join("; ")}.`,
        "Remove the rule that blocks them, or add a group for each agent you want (“User-agent: OAI-SearchBot” then “Allow: /”). A crawler obeys only the most specific group that names it, so a named group replaces the * group for that crawler."));

    const trainers = bots.filter((bot) => bot.purpose === "training");
    const blockedTrainers = trainers.filter((bot) => !bot.allowed);
    checks.push(blockedTrainers.length === 0
      ? result("robots-training", "pass", `All ${trainers.length} training crawlers may fetch ${path}: ${trainers.map((bot) => bot.name).join(", ")}. Disallow them by name if you do not want the content used for model training; that does not affect AI search or assistants.`)
      : result("robots-training", "info", `Blocked from ${path}: ${blockedTrainers.map(describe).join("; ")}. Many sites choose this. It keeps content out of training sets and does not stop AI search or assistant agents, which use their own user agents.`));
  }

  // Sitemap listed in robots.txt
  if (robots.kind === "unknown") checks.push(result("robots-sitemap", "info", robotsSkipped ?? "Not checked: robots.txt could not be read."));
  else if (robots.kind === "rules" && robots.parsed.sitemaps.length > 0) {
    checks.push(result("robots-sitemap", "pass", `robots.txt lists ${plural(robots.parsed.sitemaps.length, "sitemap")}: ${quote(`Sitemap: ${robots.parsed.sitemaps[0]}`, 200)}.`));
  } else {
    checks.push(result("robots-sitemap", "warn", "robots.txt has no Sitemap line, so crawlers have to guess where the sitemap is.", "Add a line such as “Sitemap: https://example.com/sitemap.xml” to robots.txt, with the full URL."));
  }

  // The sitemap itself
  const sitemap = evidence.sitemap;
  const sitemapSkipped = sitemap ? notChecked(sitemap.outcome) : "Not checked: the site could not be reached.";
  const sitemapFix = "Publish an XML sitemap listing the pages you want found, and name it in robots.txt.";
  if (!sitemap || sitemapSkipped) {
    checks.push(result("sitemap", "info", sitemapSkipped ?? ""));
  } else {
    const where = sitemap.listed ? "The sitemap listed in robots.txt" : "/sitemap.xml (no sitemap is listed in robots.txt)";
    const outcome = sitemap.outcome;
    if (!outcome.ok) checks.push(result("sitemap", sitemap.listed ? "fail" : "warn", `${where} could not be fetched: ${FAILURE_TEXT[outcome.reason]}.`, sitemapFix));
    else if (outcome.response.status !== 200) checks.push(result("sitemap", sitemap.listed ? "fail" : "warn", `${where} answers ${outcome.response.status}.`, sitemapFix));
    else if (outcome.response.url.toLowerCase().split("?")[0]!.endsWith(".gz") || mediaType(outcome.response).includes("gzip")) {
      checks.push(result("sitemap", "info", `${where} is a gzip archive, which this checker does not unpack.`));
    } else {
      const facts = parseSitemap(outcome.response.body);
      const atLeast = outcome.response.truncated ? "at least " : "";
      if (facts.kind === "html") checks.push(result("sitemap", sitemap.listed ? "fail" : "warn", `${where} answers with an HTML page, not a sitemap.`, sitemapFix));
      else if (facts.kind === "unknown" || facts.entries === 0) checks.push(result("sitemap", "warn", `${where} answers 200 but does not read as a sitemap with URLs in it.`, sitemapFix));
      else if (facts.kind === "index") checks.push(result("sitemap", "pass", `${where} is a sitemap index naming ${atLeast}${plural(facts.entries, "sitemap")}.`));
      else checks.push(result("sitemap", "pass", `${where} parses${facts.kind === "feed" ? " as a feed" : facts.kind === "text" ? " as a plain URL list" : ""} and lists ${atLeast}${plural(facts.entries, "URL")}.`));
    }
  }

  // noindex
  if (!page.ok || page.response.status >= 400) {
    checks.push(result("noindex", "info", "Not checked: the page could not be fetched."));
  } else {
    const header = page.response.headers["x-robots-tag"] ?? "";
    const meta = "facts" in view ? view.facts.metaRobots : [];
    const sources: string[] = [];
    if (header && hasNoindex(header)) sources.push(`the X-Robots-Tag header says ${quote(header, 100)}`);
    const blockingMeta = meta.find(hasNoindex);
    if (blockingMeta !== undefined) sources.push(`the robots meta tag says ${quote(blockingMeta, 100)}`);
    checks.push(sources.length
      ? result("noindex", "fail", `The page asks not to be indexed: ${sources.join(" and ")}. Search engines and AI search indexes will leave it out.`, "Remove noindex from the robots meta tag and the X-Robots-Tag header if this page should be found.")
      : result("noindex", "pass", "No noindex in the robots meta tag or the X-Robots-Tag header."));
  }
  return checks;
}

function discoveryChecks(evidence: Evidence, view: PageView, analysis: AgentAnalysis): Finding[] {
  const checks: Finding[] = [];

  // /llms.txt
  const llmsFix = "Publish /llms.txt as text/plain or text/markdown: a “# Site name” heading first, a “> one-paragraph summary” blockquote, then “## Section” headings with “- [Title](https://…): note” link lists. See llmstxt.org.";
  const llmsSkipped = notChecked(evidence.llms);
  const llms = evidence.llms;
  if (llmsSkipped || !llms) checks.push(result("llms-txt", "info", llmsSkipped ?? ""));
  else if (!llms.ok) checks.push(result("llms-txt", "warn", `/llms.txt could not be fetched: ${FAILURE_TEXT[llms.reason]}.`, llmsFix));
  else if (llms.response.status !== 200) checks.push(result("llms-txt", "warn", `No /llms.txt (it answers ${llms.response.status}). Agents that look for a plain-language map of the site find nothing.`, llmsFix));
  else if (looksLikeHtml(llms.response.body)) checks.push(result("llms-txt", "warn", "/llms.txt answers 200 with an HTML page, so there is no llms.txt and an agent reading it gets markup instead.", llmsFix));
  else {
    const shape = checkLlmsTxt(llms.response.body);
    const type = mediaType(llms.response);
    // checkLlmsTxt already reports a title that is not first; only the plain-http links are new here.
    const problems = [...shape.problems, ...analysis.llmsLint.filter((problem) => !problem.startsWith("Text before the title"))];
    if (type !== "text/plain" && type !== "text/markdown") problems.unshift(`It is served as ${type ? quote(type, 60) : "an unnamed type"}, not text/plain or text/markdown.`);
    checks.push(problems.length === 0
      ? result("llms-txt", "pass", `Found, served as ${type}: title ${quote(shape.title ?? "", 80)}, a summary, ${plural(shape.sections, "section")} and ${plural(shape.links, "link")}.`)
      : result("llms-txt", "warn", `/llms.txt is there but does not follow the convention. ${problems.join(" ")}`, llmsFix));
  }

  // /llms-full.txt
  const fullSkipped = notChecked(evidence.llmsFull);
  const full = foundFile(evidence.llmsFull);
  if (fullSkipped) checks.push(result("llms-full-txt", "info", fullSkipped));
  else if (full && full.bytes > 0) checks.push(result("llms-full-txt", "pass", `Found: ${full.truncated ? "more than " : ""}${kb(full.bytes)} of text an agent can read in one request.`));
  else checks.push(result("llms-full-txt", "info", "No /llms-full.txt. It is optional: the whole of your documentation in one markdown file, for agents that would rather read everything at once.", "If your docs are small enough, publish them in one file at /llms-full.txt and link it from /llms.txt."));

  // OpenAPI
  const tried = evidence.openapi.filter((entry) => entry.outcome !== null && !overBudget(entry.outcome));
  const untried = evidence.openapi.filter((entry) => overBudget(entry.outcome));
  // A catch-all answer (the same 200 for every path) is not an OpenAPI file: the analysis decides what is there.
  const hit = analysis.openapi.state === "absent" ? undefined : tried.find((entry) => foundFile(entry.outcome));
  const untriedNote = untried.length ? ` Not checked, because the run had used its requests: ${untried.map((entry) => entry.path).join(", ")}.` : "";
  if (hit) {
    const response = foundFile(hit.outcome)!;
    const claimsJson = hit.path.endsWith(".json") || mediaType(response).includes("json");
    const facts = describeOpenApi(response.body, claimsJson, response.truncated);
    if (facts.brokenJson) checks.push(result("openapi", "warn", `${hit.path} answers 200 and claims to be JSON, but it does not parse as JSON.`, "Serve a valid OpenAPI document there, or remove the file."));
    else if (facts.version === null) checks.push(result("openapi", "warn", `${hit.path} answers 200 but has no top-level “openapi” (or “swagger”) version field, so it is not an OpenAPI document.`, "Serve a valid OpenAPI document there, or remove the file."));
    else {
      const lint = analysis.openapi.verdict;
      const errors = lint?.errors ?? [];
      const warnings = lint?.warnings ?? [];
      const operations = typeof lint?.facts["operations"] === "number" ? `, ${plural(lint.facts["operations"] as number, "operation")}` : "";
      checks.push(errors.length
        ? result("openapi", "warn", `Found at ${hit.path}: OpenAPI ${facts.version}${operations}, but it breaks the standard: ${errors.slice(0, 4).join(" ")}${warnings.length ? ` Also: ${warnings.slice(0, 2).join(" ")}` : ""}`,
          "Fix the listed mistakes: every operation needs a unique operationId and a summary or description, and servers and sign-in URLs must use https.")
        : result("openapi", "pass", `Found at ${hit.path}: OpenAPI ${facts.version}${claimsJson ? ", valid JSON" : ""}${operations}.${warnings.length ? ` Could be easier for agents: ${warnings.slice(0, 3).join(" ")}` : ""}`));
    }
  } else if (tried.length === 0) {
    checks.push(result("openapi", "info", notChecked(evidence.openapi[0]?.outcome ?? null) ?? "Not checked."));
  } else {
    checks.push(result("openapi", "info", `No OpenAPI document at ${tried.map((entry) => entry.path).join(", ")}.${untriedNote} Only relevant if the site has an API.`,
      "If you have an HTTP API, publish its OpenAPI description at /openapi.json so agents can call it without guessing."));
  }

  // /.well-known/api-catalog (RFC 9727)
  const catalogSkipped = notChecked(evidence.apiCatalog);
  const catalog = analysis.apiCatalog.state === "absent" ? null : foundFile(evidence.apiCatalog);
  if (catalogSkipped) checks.push(result("api-catalog", "info", catalogSkipped));
  else if (catalog) {
    let linkset = false;
    try {
      const parsed: unknown = JSON.parse(catalog.body);
      linkset = !!parsed && typeof parsed === "object" && Array.isArray((parsed as { linkset?: unknown }).linkset);
    } catch { /* not JSON: reported below */ }
    const catalogLint = analysis.apiCatalog.verdict;
    checks.push(linkset && catalogLint && catalogLint.errors.length + catalogLint.warnings.length > 0
      ? result("api-catalog", "warn", `Found a linkset, with mistakes: ${[...catalogLint.errors, ...catalogLint.warnings].slice(0, 4).join(" ")}`, "Serve it as application/linkset+json, give every entry an anchor, and use https links.")
      : linkset
      ? result("api-catalog", "pass", `Found: a linkset served as ${quote(mediaType(catalog) || "an unnamed type", 60)}.`)
      : result("api-catalog", "warn", "/.well-known/api-catalog answers 200 but is not a JSON linkset.", "Serve an RFC 9727 API catalog there: application/linkset+json with a “linkset” array pointing at your API descriptions."));
  } else {
    checks.push(result("api-catalog", "info", "No /.well-known/api-catalog. Only relevant if the site has an API.", "If you have an HTTP API, an RFC 9727 catalog at /.well-known/api-catalog tells agents where its description lives."));
  }

  // Markdown version of the page: a linked alternate, a Link header, or an answer to `Accept: text/markdown`.
  const markdownFix = "Add <link rel=\"alternate\" type=\"text/markdown\" href=\"…\"> pointing at a markdown version of the page, or answer requests that send “Accept: text/markdown” with markdown, labelled text/markdown and sent with “Vary: Accept”.";
  const md = analysis.markdown;
  if (!("facts" in view)) checks.push(result("markdown", "info", view.why));
  else if (md.negotiation === "html-labelled-markdown") {
    checks.push(result("markdown", "warn", `Asked with “Accept: text/markdown”, the page sends its normal HTML labelled as ${quote(md.contentType ?? "text", 40)}. An agent that trusts the label gets markup it did not ask for.${md.alternateLink || md.linkHeader ? " The page does also link a markdown version." : ""}`, markdownFix));
  } else if (md.negotiation === "markdown" && md.varyAccept === false) {
    checks.push(result("markdown", "warn", "The page answers “Accept: text/markdown” with markdown, but without “Vary: Accept”, so a shared cache can hand the markdown to browsers (or the HTML to agents).", "Send “Vary: Accept” on both the HTML and the markdown answers."));
  } else if (view.facts.markdownAlternates.length) checks.push(result("markdown", "pass", `The page links a markdown version: ${quote(view.facts.markdownAlternates[0]!, 160)}.${md.negotiation === "markdown" ? " It also answers “Accept: text/markdown” with markdown." : ""}`));
  else if (md.linkHeader) checks.push(result("markdown", "pass", "The Link response header names a markdown alternate."));
  else if (md.negotiation === "markdown") checks.push(result("markdown", "pass", "Asked with “Accept: text/markdown”, the page answers in markdown, with “Vary: Accept”."));
  else {
    checks.push(result("markdown", "warn",
      `No <link rel="alternate" type="text/markdown">${md.negotiation === "html" || md.negotiation === "other" ? ", and the page answers “Accept: text/markdown” with something else" : "; asking with “Accept: text/markdown” was not tried or got no answer in this run"}. Agents have to strip the HTML themselves.`,
      markdownFix));
  }

  // Link response headers that point agents somewhere (RFC 8288): reported, never scored.
  if (!evidence.page.ok) checks.push(result("link-headers", "info", "Not checked: the page could not be fetched."));
  else if (analysis.linkRels.length) checks.push(result("link-headers", "pass", `The page's Link header points agents to: ${analysis.linkRels.slice(0, 8).join(", ")}.`));
  else checks.push(result("link-headers", "info", "The page sends no Link header pointing to an API catalog, API description, markdown version or other agent resource.", "Optionally add a Link header such as </.well-known/api-catalog>; rel=\"api-catalog\" so agents find your machine-readable files from any page."));
  return checks;
}

function contentChecks(evidence: Evidence, view: PageView): Finding[] {
  if (!("facts" in view)) {
    return (["static-text", "app-shell", "h1", "title-description", "canonical"] as const).map((id) => result(id, "info", view.why));
  }
  const { facts, response } = view;
  const checks: Finding[] = [];
  const renderFix = "Put the page's main content in the HTML the server sends (server rendering, static generation or prerendering). Most AI crawlers do not run JavaScript.";

  // Visible text against script weight
  const share = response.bytes > 0 ? Math.round((facts.textLength / response.bytes) * 100) : 0;
  const weights = `${facts.textLength.toLocaleString("en-US")} characters of readable text in ${kb(response.bytes)} of HTML (${share}%), next to ${kb(facts.inlineScriptBytes)} of inline script and ${plural(facts.externalScripts, "external script")}.`;
  if (facts.textLength < 150) checks.push(result("static-text", "fail", `Almost nothing to read without JavaScript: ${weights}`, renderFix));
  else if (facts.textLength < 500) checks.push(result("static-text", "warn", `Little to read without JavaScript: ${weights}`, renderFix));
  else if (facts.textLength < 1500 && facts.inlineScriptBytes > facts.textLength * 20) checks.push(result("static-text", "warn", `The HTML is mostly script: ${weights}`, renderFix));
  else checks.push(result("static-text", "pass", weights));

  // Empty app root, "enable JavaScript" notices
  const thin = facts.textLength < 500;
  if (facts.emptyRoot && thin) {
    checks.push(result("app-shell", "fail", `The app's mount point (${quote(facts.emptyRoot, 40)}) is empty in the HTML, so the page is blank until JavaScript runs.${facts.jsNotice ? " It also shows an “enable JavaScript” notice." : ""}`, renderFix));
  } else if (facts.jsNotice && thin) {
    checks.push(result("app-shell", "warn", "The page shows an “enable JavaScript” notice and has little other text in its HTML.", renderFix));
  } else if (facts.emptyRoot) {
    checks.push(result("app-shell", "warn", `An app mount point (${quote(facts.emptyRoot, 40)}) is empty in the HTML, though the page has text elsewhere. Whatever renders into it is invisible without JavaScript.`, renderFix));
  } else {
    checks.push(result("app-shell", "pass", "No empty app mount point, and no “enable JavaScript” notice standing in for the content."));
  }

  // One h1
  if (facts.h1.length === 1) checks.push(result("h1", "pass", `One <h1>: ${quote(facts.h1[0]!)}.`));
  else if (facts.h1.length === 0) checks.push(result("h1", "warn", "No <h1> in the HTML.", "Give the page one <h1> that says what it is about, present in the server's HTML."));
  else checks.push(result("h1", "warn", `${facts.h1.length} <h1> headings; the first is ${quote(facts.h1[0]!)}.`, "Keep one <h1> for the page's subject and make the others <h2>."));

  // Title and description
  const titleLength = facts.title?.length ?? 0;
  const descriptionLength = facts.metaDescription?.length ?? 0;
  const notes: string[] = [];
  if (!titleLength) notes.push("there is no <title>");
  else if (titleLength < 10 || titleLength > 70) notes.push(`the title is ${titleLength} characters (10-70 reads best)`);
  if (!descriptionLength) notes.push("there is no meta description");
  else if (descriptionLength < 50 || descriptionLength > 170) notes.push(`the description is ${descriptionLength} characters (50-170 reads best)`);
  const summary = `${titleLength ? `Title (${titleLength} characters): ${quote(facts.title!, 90)}.` : "No title."} ${descriptionLength ? `Description: ${descriptionLength} characters.` : "No description."}`;
  checks.push(notes.length === 0
    ? result("title-description", "pass", summary)
    : result("title-description", titleLength ? "warn" : "fail", `${summary} To improve: ${notes.join("; ")}.`,
      "Give every page its own <title> of 10-70 characters and a <meta name=\"description\"> of 50-170 characters. Agents and search results quote both."));

  // Canonical
  const canonicalFix = "Add <link rel=\"canonical\" href=\"…\"> with the full https:// address of the page's preferred URL.";
  if (!facts.canonical) checks.push(result("canonical", "warn", "No canonical link.", canonicalFix));
  else if (!/^https?:\/\//i.test(facts.canonical)) checks.push(result("canonical", "warn", `The canonical link is not an absolute URL: ${quote(facts.canonical, 160)}.`, canonicalFix));
  else {
    let canonical: URL | null = null;
    try { canonical = new URL(facts.canonical); } catch { /* reported below */ }
    const final = new URL(response.url);
    if (!canonical) checks.push(result("canonical", "warn", `The canonical link is not a valid URL: ${quote(facts.canonical, 160)}.`, canonicalFix));
    else if (canonical.protocol === final.protocol && canonical.host === final.host && trimSlash(canonical.pathname) === trimSlash(final.pathname)) {
      checks.push(result("canonical", "pass", `The canonical link matches the page: ${quote(facts.canonical, 160)}.`));
    } else {
      checks.push(result("canonical", "warn", `The canonical link points somewhere else: ${quote(facts.canonical, 160)}. Agents will treat that address as the real page.`,
        "If this page is the preferred version, make the canonical link its own address (same scheme, host and path)."));
    }
  }
  return checks;
}

function errorChecks(evidence: Evidence): Finding[] {
  const judge = (id: "soft-404" | "well-known-404", probe: Probe, what: string, fix: string): Finding => {
    const skipped = notChecked(probe);
    if (skipped || !probe) return result(id, "info", skipped ?? "");
    if (!probe.ok) return result(id, "info", `Not checked: the request for ${what} failed (${FAILURE_TEXT[probe.reason]}).`);
    const { status } = probe.response;
    const via = probe.hops.length ? ` after redirecting to ${quote(probe.response.url, 90)}` : "";
    if (status === 404 || status === 410) return result(id, "pass", `${what} answers ${status}.`);
    if (status >= 200 && status < 300) return result(id, "fail", `${what} answers ${status}${via}. An agent cannot tell a missing page from a real one, and will read the fallback page as the answer.`, fix);
    return result(id, "warn", `${what} answers ${status}${via}, not 404.`, fix);
  };
  return [
    judge("soft-404", evidence.missingPage, "A made-up address that cannot exist",
      "Answer 404 (or 410) for addresses that do not exist. For a single-page app, have the server or host send the 404 status with the fallback page instead of 200."),
    judge("well-known-404", evidence.missingWellKnown, "A made-up address under /.well-known/",
      "Answer 404 under /.well-known/ for files you do not publish. Agents probe that folder for discovery files and take a 200 to mean the file exists."),
  ];
}

function structuredChecks(view: PageView): Finding[] {
  if (!("facts" in view)) return (["json-ld", "open-graph", "lang"] as const).map((id) => result(id, "info", view.why));
  const { facts } = view;
  const checks: Finding[] = [];

  const jsonLdFix = "Add a <script type=\"application/ld+json\"> block describing the page with schema.org types (Organization, WebSite, Article, Product, FAQPage …).";
  const broken = facts.jsonLd.filter((block) => !block.valid).length;
  const types = [...new Set(facts.jsonLd.flatMap((block) => block.types))].slice(0, 12);
  if (facts.jsonLd.length === 0) checks.push(result("json-ld", "warn", "No JSON-LD in the HTML.", jsonLdFix));
  else if (broken) checks.push(result("json-ld", "warn", `${broken} of ${plural(facts.jsonLd.length, "JSON-LD block")} ${broken === 1 ? "is" : "are"} not valid JSON and will be ignored.`, "Fix the JSON syntax in the application/ld+json block (trailing commas and unescaped quotes are the usual causes)."));
  else checks.push(result("json-ld", "pass", `${plural(facts.jsonLd.length, "JSON-LD block")}, valid JSON${types.length ? `, with @type ${types.join(", ")}` : ", but with no @type"}.`));

  const missing = (["title", "description", "image"] as const).filter((key) => !facts.og[key]);
  if (missing.length === 0) {
    const relative = !/^https?:\/\//i.test(facts.og.image!);
    checks.push(relative
      ? result("open-graph", "warn", `og:image is not an absolute URL: ${quote(facts.og.image!, 160)}.`, "Use a full https:// address for og:image.")
      : result("open-graph", "pass", "og:title, og:description and og:image are all present."));
  } else {
    checks.push(result("open-graph", "warn", `Missing: ${missing.map((key) => `og:${key}`).join(", ")}.`, "Add og:title, og:description and og:image meta tags, so a shared or cited link shows a title, a summary and a picture."));
  }

  checks.push(facts.lang
    ? result("lang", "pass", `The page declares its language: lang=${quote(facts.lang, 35)}.`)
    : result("lang", "warn", "The <html> element has no lang attribute.", "Add lang to the <html> element, for example <html lang=\"en\">."));
  return checks;
}

function deliveryChecks(evidence: Evidence): Finding[] {
  const { page } = evidence;
  if (!page.ok) return (["compression", "caching", "response-time", "html-size"] as const).map((id) => result(id, "info", "Not checked: the page could not be fetched."));
  const { response } = page;
  // An error page says nothing about how the site delivers its real pages.
  if (response.status >= 400) return (["compression", "caching", "response-time", "html-size"] as const).map((id) => result(id, "info", `Not checked: the page answered ${response.status}.`));
  const checks: Finding[] = [];

  if (response.decodeFailed) checks.push(result("compression", "warn", `The page declares Content-Encoding ${quote(response.encoding ?? "", 40)}, which this checker did not ask for or could not unpack.`, "Answer with an encoding the client lists in Accept-Encoding (here: gzip or br)."));
  else if (response.encoding && response.encoding !== "identity") checks.push(result("compression", "pass", `Compressed with ${response.encoding}: ${kb(response.wireBytes)} sent for ${kb(response.bytes)} of HTML.`));
  else if (response.bytes < 1024) checks.push(result("compression", "pass", `Not compressed, but at ${kb(response.bytes)} there is little to gain.`));
  else checks.push(result("compression", "warn", `Not compressed: ${kb(response.bytes)} sent as is, although the request accepted gzip and br.`, "Turn on gzip or Brotli compression for HTML on the server or CDN."));

  const cacheControl = response.headers["cache-control"] ?? "";
  const validators = [response.headers["etag"] ? "ETag" : "", response.headers["last-modified"] ? "Last-Modified" : ""].filter(Boolean);
  const cachingFix = "Send an ETag or Last-Modified header so repeat visits can revalidate cheaply, and a Cache-Control header that says how long the page may be reused.";
  if (/no-store/i.test(cacheControl)) checks.push(result("caching", "warn", `Cache-Control is ${quote(cacheControl, 100)}: every visit downloads the whole page again.`, cachingFix));
  else if (cacheControl) checks.push(result("caching", "pass", `Cache-Control is ${quote(cacheControl, 100)}${validators.length ? `, and repeat visits can revalidate with ${validators.join(" and ")}` : ""}.`));
  else if (validators.length) checks.push(result("caching", "pass", `No Cache-Control header, but repeat visits can revalidate with ${validators.join(" and ")}.`));
  else checks.push(result("caching", "warn", "No Cache-Control, ETag or Last-Modified header.", cachingFix));

  const timing = `First byte after ${response.ttfbMs} ms, whole page after ${response.totalMs} ms, measured once from this checker's server.`;
  checks.push(response.ttfbMs < 800 ? result("response-time", "pass", timing)
    : result("response-time", response.ttfbMs < 2500 ? "warn" : "fail", timing, "Bring the time to first byte under 800 ms: cache the rendered page, or serve it from a CDN. Agents work with tight time limits."));

  if (response.truncated) checks.push(result("html-size", "fail", `The HTML is larger than ${(MAX_BODY_BYTES / 1_000_000).toFixed(1)} MB; the checker stopped reading there, and many agents stop sooner.`, "Cut the HTML down: move inline data and scripts into separate files, and paginate long lists."));
  else if (response.bytes > 500_000) checks.push(result("html-size", "warn", `The HTML is ${kb(response.bytes)}. Agents with a limited context read only the start of a page this large.`, "Aim for under 500 KB of HTML: move inline data and scripts into separate files."));
  else checks.push(result("html-size", "pass", `The HTML is ${kb(response.bytes)}.`));
  return checks;
}

const count = (value: number) => value.toLocaleString("en-US");

function tokenChecks(view: PageView): Finding[] {
  if (!("facts" in view)) return (["content-share", "content-position", "markdown-saving"] as const).map((id) => result(id, "info", view.why));
  const { tokens } = view;
  const { parts } = tokens;
  const checks: Finding[] = [];
  const of = (part: number) => `${tokens.rawTokens > 0 ? Math.round((part / tokens.rawTokens) * 100) : 0}%`;
  const split = `Of the download, ${of(parts.main)} is main content, ${of(parts.boilerplate)} navigation and other text, ${of(parts.markup)} markup, ${of(parts.scripts)} inline scripts and JSON, ${of(parts.styles)} inline styles and SVG.`;
  const foundBy = {
    main: "taken from the <main> element", "role-main": "taken from the element with role=\"main\"", article: "taken from the <article> element",
    density: "taken as the densest block of text, because the page has no <main> or <article>", none: "",
  }[tokens.main.method];
  const shareFix = "Cut what surrounds the content: move inline scripts, JSON and styles into files, trim wrapper markup and repeated navigation, or offer a Markdown version of the page.";

  // Content share: main-content tokens ÷ tokens downloaded
  if (tokens.mainTokens === 0) {
    checks.push(result("content-share", "fail", `${tokens.summary} ${split} (Tokens are estimated as characters ÷ 4.)`, "Put the page's main content in the HTML the server sends, inside a <main> element."));
  } else {
    const detail = `${tokens.summary} ${split} The main content was ${foundBy}. (Tokens are estimated as characters ÷ 4.)`;
    checks.push(tokens.contentSharePercent >= 10 ? result("content-share", "pass", detail)
      : result("content-share", tokens.contentSharePercent >= 3 ? "warn" : "fail", detail, shareFix));
  }

  // How far into the HTML the main content starts
  const startsAt = tokens.main.startsAtToken;
  if (startsAt === null) checks.push(result("content-position", "info", "Not checked: no main content was found in the served HTML."));
  else if (tokens.main.startsWithin === 2000) checks.push(result("content-position", "pass", `The main content starts about ${count(startsAt)} tokens into the HTML, inside the first 2,000.`));
  else if (tokens.main.startsWithin === 8000) checks.push(result("content-position", "pass", `The main content starts about ${count(startsAt)} tokens into the HTML: past the first 2,000, inside the first 8,000.`));
  else {
    checks.push(result("content-position", tokens.main.startsWithin === 32000 ? "warn" : "fail",
      `The main content starts about ${count(startsAt)} tokens into the HTML, ${tokens.main.startsWithin === 32000 ? "past the first 8,000" : "past the first 32,000"}. An agent that reads only the start of a page never reaches it.`,
      "Bring the main content forward in the HTML: move large inline scripts, styles and SVG sprites after it or into files, and keep what comes before it short."));
  }

  // What a Markdown version would save: reported, never scored
  if (tokens.mainTokens === 0) checks.push(result("markdown-saving", "info", "Not worked out: no main content was found in the served HTML."));
  else {
    checks.push(result("markdown-saving", "info",
      `As Markdown this page would cost about ${count(tokens.markdown.estimatedTokens)} tokens instead of ${count(tokens.rawTokens)}: ${Math.round(tokens.markdown.savingPercent)}% less (the main content plus 10% for Markdown syntax). ${tokens.markdown.offered ? "The page links a Markdown version." : "The page links no Markdown version."}`,
      tokens.markdown.offered ? null : "Publish a Markdown version of the page and link it with <link rel=\"alternate\" type=\"text/markdown\" href=\"…\">."));
  }
  return checks;
}

const ACTION_IDS = ["control-names", "duplicate-names", "weak-names", "click-targets", "form-labels", "form-quality", "landmarks", "heading-order", "skip-link", "captcha", "login-wall", "consent-overlay", "opaque-content"] as const;

function actionChecks(view: PageView): Finding[] {
  if (!("facts" in view)) return ACTION_IDS.map((id) => result(id, "info", view.why));
  const { actionability: tree, facts } = view;
  const { counts } = tree;
  const checks: Finding[] = [];
  const kinds = (kind: string) => tree.offenders.filter((offender) => offender.kind === kind).length;
  const served = " Counted in the HTML as served; controls added by JavaScript are not seen.";

  // An empty application shell: one finding says it, the rest of the tree has nothing to say.
  const shell = !!facts.emptyRoot && facts.textLength < 500;
  if (shell) {
    checks.push(result("control-names", "fail",
      `The served HTML is an empty application shell (the mount point ${quote(facts.emptyRoot!, 40)} has nothing in it): an agent reading it sees ${counts.controls === 0 ? "nothing" : `only ${plural(counts.controls, "control")}`} to act on. A browser agent has to run the page's JavaScript and wait before anything appears, and this check cannot see what that produces.`,
      "Render the page's links, buttons and forms on the server, so they exist in the HTML before any script runs."));
    for (const id of ["duplicate-names", "weak-names", "click-targets", "form-labels", "form-quality", "landmarks", "heading-order", "skip-link"] as const) {
      checks.push(result(id, "info", "Not checked: the served HTML is an empty application shell, so there is no tree to inspect."));
    }
    // With nothing in the tree, "no barrier found" would be credit for an empty page: only a barrier that is
    // actually there is reported.
    const { barriers } = tree;
    const empty = "Not checked: the served HTML is an empty application shell.";
    checks.push(barriers.captcha.length ? result("captcha", barriers.captchaWidget ? "fail" : "warn", `The shell loads a CAPTCHA (${barriers.captcha.join(", ")}).`, "Agents cannot solve a CAPTCHA. Keep it off the pages and actions you want agents to complete, or give them an API instead.") : result("captcha", "info", empty));
    checks.push(result("login-wall", "info", empty));
    checks.push(barriers.consent.length ? result("consent-overlay", "warn", `The shell loads a cookie-consent product (${barriers.consent.join(", ")}).`, "Make sure the banner's buttons have names, that it does not trap focus, and that the page underneath stays usable.") : result("consent-overlay", "info", empty));
    checks.push(result("opaque-content", "info", empty));
    return checks;
  } else {
    // Names
    if (counts.controls === 0) {
      checks.push(result("control-names", "info", `No links, buttons or form fields in the served HTML.${served}`));
      checks.push(result("duplicate-names", "info", "Not checked: there are no controls in the served HTML."));
      checks.push(result("weak-names", "info", "Not checked: there are no controls in the served HTML."));
    } else {
      const unnamedKinds = [["unnamed-link", "link"], ["unnamed-button", "button"], ["icon-button", "icon-only control"], ["image-button", "image used as a control"], ["unlabelled-field", "form field"]] as const;
      const breakdown = unnamedKinds.map(([kind, word]) => [kinds(kind), word] as const).filter(([found]) => found > 0).map(([found, word]) => plural(found, word)).join(", ");
      const detail = `${tree.summary} That is ${plural(counts.links, "link")}, ${plural(counts.buttons, "button")} and ${plural(counts.fields, "form field")}.${counts.unnamed ? ` Without a name: ${breakdown || plural(counts.unnamed, "control")}${tree.offenderCount > tree.offenders.length ? " among those listed" : ""}.` : ""}${served}`;
      const share = counts.named / counts.controls;
      checks.push(counts.unnamed === 0 ? result("control-names", "pass", detail)
        : result("control-names", share >= 0.9 ? "warn" : "fail", detail, "Give every link, button and field a name: visible text, a <label>, an alt on an image used as a control, or an aria-label on an icon."));

      const repeats = tree.duplicateNames;
      checks.push(repeats.length === 0 ? result("duplicate-names", "pass", "No name is shared by controls that do different things.")
        : result("duplicate-names", "warn", `The same name on controls that do different things: ${repeats.map((entry) => `${quote(entry.name, 40)} × ${entry.count} (${entry.role}s)`).join(", ")}. An agent told to “click ${excerpt(repeats[0]!.name, 30)}” cannot tell which one is meant.`,
          "Make each name say what it leads to (“Read more about pricing”), or add an aria-label that does."));
      checks.push(counts.weakNames === 0 ? result("weak-names", "pass", "No control is named only by a placeholder or a title attribute.")
        : result("weak-names", "warn", `${plural(counts.weakNames, "control")} ${counts.weakNames === 1 ? "is" : "are"} named only by a placeholder or a title attribute. Those are hints: a placeholder disappears once something is typed, and not every agent reads a title.`,
          "Add a <label> or an aria-label; keep the placeholder as an example of what to type."));
    }

    // Click targets an agent cannot see as such
    const { fakeButtons, deadLinks } = tree.clickTargets;
    const hiddenTargets = fakeButtons + deadLinks;
    checks.push(hiddenTargets === 0 ? result("click-targets", "pass", "No script-only click targets: nothing clickable hides in a <div> or <span>, and no link points at “#” or “javascript:”.")
      : result("click-targets", hiddenTargets <= 3 ? "warn" : "fail",
        `${[fakeButtons ? `${plural(fakeButtons, "element")} with an onclick handler or a tab stop but no role (a <div>, <span> or <a> without href)` : "", deadLinks ? `${plural(deadLinks, "link")} that go${deadLinks === 1 ? "es" : ""} nowhere (href="#" or javascript:)` : ""].filter(Boolean).join(", and ")}. In the accessibility tree these are plain text or dead ends, so an agent does not know they can be clicked or what they do.`,
        "Use <button> for actions and <a href> with a real address for navigation; if a <div> must stay, give it role=\"button\", tabindex=\"0\" and a name."));

    // Forms
    const { forms } = tree;
    if (forms.fields === 0) {
      checks.push(result("form-labels", "info", "No form fields in the served HTML."));
      checks.push(result("form-quality", "info", "No form fields in the served HTML."));
    } else {
      checks.push(forms.unlabelled === 0 ? result("form-labels", "pass", `All ${plural(forms.fields, "form field")} ${forms.fields === 1 ? "has" : "have"} a label.`)
        : result("form-labels", forms.unlabelled / forms.fields <= 0.25 ? "warn" : "fail", `${forms.unlabelled} of ${plural(forms.fields, "form field")} ${forms.unlabelled === 1 ? "has" : "have"} no label, so an agent cannot tell what to type into ${forms.unlabelled === 1 ? "it" : "them"}.`,
          "Connect a <label> to each field (for=\"id\", or wrap the field), or add an aria-label."));
      const notes = [
        forms.missingAutocomplete ? `${plural(forms.missingAutocomplete, "personal field")} (email, phone, name, address, password) without an autocomplete attribute` : "",
        forms.mistyped ? `${plural(forms.mistyped, "text field")} that should use a specific type (email, tel, url, date)` : "",
        forms.withoutSubmit ? `${plural(forms.withoutSubmit, "form")} with no submit control` : "",
      ].filter(Boolean);
      checks.push(notes.length === 0 ? result("form-quality", "pass", `Forms state what they expect${forms.wellTyped ? `: ${plural(forms.wellTyped, "field")} with a specific input type` : ""}, personal fields carry autocomplete, and every form has a submit control.`)
        : result("form-quality", "warn", `${notes.join("; ")}.`, "Add autocomplete (email, tel, name, street-address …) to personal fields, use type=\"email\", \"tel\", \"url\" or \"date\" where they fit, and give every form a <button type=\"submit\">."));
    }

    // Structure
    const marks = tree.landmarks;
    const present = [marks.main ? "main" : "", marks.navigation ? "navigation" : "", marks.banner ? "banner (header)" : "", marks.contentinfo ? "contentinfo (footer)" : ""].filter(Boolean);
    const landmarkFix = "Wrap the page's primary content in <main>, its menus in <nav>, and use <header> and <footer> for the page's top and bottom.";
    if (marks.main && present.length > 1) checks.push(result("landmarks", "pass", `Landmarks present: ${present.join(", ")}. An agent can jump straight to the main content.`));
    else if (present.length > 0) checks.push(result("landmarks", "warn", `Landmarks present: ${present.join(", ")}. ${marks.main ? "There is nothing else to navigate by." : "There is no main landmark, so an agent has to guess where the content starts."}`, landmarkFix));
    else checks.push(result("landmarks", "fail", "No landmarks: no <main>, <nav>, <header> or <footer>. The page is one undivided region to an agent.", landmarkFix));

    if (counts.headings === 0) checks.push(result("heading-order", "info", "No headings in the served HTML."));
    else checks.push(tree.headings.skippedLevels === 0 ? result("heading-order", "pass", `${plural(counts.headings, "heading")}, with no level skipped.`)
      : result("heading-order", "warn", `${plural(counts.headings, "heading")}, with a level skipped ${plural(tree.headings.skippedLevels, "time")} (for example an <h4> straight after an <h2>). The outline an agent builds from the headings has gaps.`,
        "Step heading levels one at a time: an <h2> is followed by an <h2> or an <h3>."));
    checks.push(tree.skipLink ? result("skip-link", "pass", "The page starts with a skip link to its content.")
      : result("skip-link", "info", "No skip link among the first links. It mostly helps keyboard users; agents that tab through a page benefit too.", "Add a first link such as <a href=\"#main\">Skip to content</a>."));
  }

  // Barriers
  const { barriers } = tree;
  if (barriers.captcha.length === 0) checks.push(result("captcha", "pass", "No CAPTCHA markers in the served HTML."));
  else {
    checks.push(result("captcha", barriers.captchaWidget ? "fail" : "warn",
      barriers.captchaWidget ? `A CAPTCHA is on the page (${barriers.captcha.join(", ")}). An agent cannot get past it.`
        : `The page loads a CAPTCHA script (${barriers.captcha.join(", ")}) but shows no widget in its HTML. It may score visitors silently or appear when a form is sent.`,
      "Agents cannot solve a CAPTCHA. Keep it off the pages and actions you want agents to complete, or give them an API instead."));
  }
  checks.push(barriers.loginWall ? result("login-wall", "fail", "The page is a sign-in form with next to nothing else on it: a password field and under 600 characters of text.", "Publish what agents may read without an account, or document an API and how to get credentials for it.")
    : result("login-wall", "pass", "The page is not a sign-in wall."));
  checks.push(barriers.consent.length === 0 ? result("consent-overlay", "pass", "No cookie-consent product recognised by its scripts.")
    : result("consent-overlay", "warn", `The page loads a cookie-consent product (${barriers.consent.join(", ")}). In a browser its banner sits on top of the page until dismissed; it is added by script, so it is not in the served HTML.`,
      "Make sure the banner's buttons have names, that it does not trap focus, and that the page underneath stays usable."));
  const opaque = [barriers.canvases ? plural(barriers.canvases, "<canvas> element") : "", barriers.foreignFrames ? plural(barriers.foreignFrames, "frame") + " from another site" : ""].filter(Boolean).join(" and ");
  if (!opaque) checks.push(result("opaque-content", "pass", "No <canvas> and no frames from other sites."));
  else {
    checks.push(result("opaque-content", facts.textLength < 500 ? "warn" : "info", `The page has ${opaque}. What is drawn or framed there is not in this page's tree${facts.textLength < 500 ? ", and the page has little other text" : ""}.`,
      "Offer what the canvas or frame shows as text and real controls as well, or link to it."));
  }
  return checks;
}

// ---------------------------------------------------------------------------------------------------------------
// AI usage rules, safety, agent protocols: site-level checks over the agent analysis (signals.ts)
// ---------------------------------------------------------------------------------------------------------------

function policyChecks(evidence: Evidence, analysis: AgentAnalysis): Finding[] {
  const checks: Finding[] = [];
  const robots = readRobots(evidence.robots);
  const policy = analysis.robots;
  const skipped = notChecked(evidence.robots);

  // Which AI crawlers robots.txt names: a statement of fact, never scored (allowing or blocking is the owner's call).
  if (skipped) checks.push(result("ai-rules", "info", skipped));
  else if (!policy) checks.push(result("ai-rules", "info", robots.kind === "none" ? "There is no robots.txt, so no AI crawler is named: all may fetch everything." : "robots.txt could not be read, so its AI rules are unknown."));
  else if (policy.aiCrawlersNamed.length === 0) {
    checks.push(result("ai-rules", "info", `robots.txt names no AI crawler${policy.anyCrawlerNamed ? " (it does name other crawlers)" : ""}; they follow the rules for “*”${policy.wildcardBlocksAll ? ", which block the whole site" : ""}.`,
      "If you want to treat AI crawlers differently from search engines, name them in robots.txt: for example allow OAI-SearchBot and Claude-SearchBot and decide separately on training crawlers such as GPTBot and ClaudeBot."));
  } else {
    const blocked = policy.aiCrawlersBlocked;
    const list = (names: string[]) => `${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}`;
    checks.push(result("ai-rules", "pass", `robots.txt names ${plural(policy.aiCrawlersNamed.length, "AI crawler")}. ${blocked.length ? `Blocked from the whole site: ${list(blocked)}.` : "None is blocked from the whole site."}${policy.aiCrawlersAllowed.length ? ` Not blocked: ${list(policy.aiCrawlersAllowed)}.` : ""}`));
  }

  // Machine-readable preferences: Content Signals, AIPREF Content-Usage, TDMRep, RSL, ai.txt.
  const declared: string[] = [];
  const problems: string[] = [];
  const pairs = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key}=${value}`).join(", ");
  if (policy?.contentSignals.length) {
    declared.push(`Content-Signal (${policy.contentSignals.slice(0, 2).map((line) => pairs(line.values)).join("; ")})`);
    problems.push(...policy.contentSignals.flatMap((line) => line.problems));
  }
  if (policy?.contentUsage.length) {
    declared.push(`Content-Usage in robots.txt (${policy.contentUsage.slice(0, 2).map((line) => pairs(line.values)).join("; ")})`);
    problems.push(...policy.contentUsage.flatMap((line) => line.problems));
  }
  if (analysis.contentUsageHeader) {
    declared.push("a Content-Usage response header");
    problems.push(...analysis.contentUsageHeader.problems);
  }
  if (analysis.tdmrep.file || analysis.tdmrep.header) declared.push(`TDMRep (${analysis.tdmrep.reserved ? "rights reserved" : analysis.tdmrep.reserved === false ? "not reserved" : "present"})`);
  else if (analysis.files.tdmrep.state === "invalid") problems.push("/.well-known/tdmrep.json is not a valid TDMRep file.");
  if (policy?.licenses.length) declared.push(`an RSL licence (${excerpt(policy.licenses[0]!, 80)})`);
  if (analysis.aiTxt) declared.push("/ai.txt");
  const prefsFix = "Say how AI systems may use your content in a form they can read: a Content-Signal line in robots.txt (e.g. “Content-Signal: search=yes, ai-input=yes, ai-train=no”), the IETF AIPREF Content-Usage line or header, or TDMRep.";
  if (skipped && !analysis.contentUsageHeader && !analysis.tdmrep.header) checks.push(result("ai-preferences", "info", skipped));
  else if (declared.length === 0) checks.push(result("ai-preferences", "warn", "No machine-readable AI usage preference: no Content-Signal or Content-Usage line in robots.txt, no Content-Usage header, no TDMRep, no RSL licence and no /ai.txt. AI systems cannot tell whether you allow search, answers or training.", prefsFix));
  else if (problems.length) checks.push(result("ai-preferences", "warn", `Declared: ${declared.join("; ")}. With mistakes: ${problems.slice(0, 4).join(" ")}`, prefsFix));
  else checks.push(result("ai-preferences", "pass", `Declared: ${declared.join("; ")}.`));

  // robots.txt mistakes
  if (skipped) checks.push(result("robots-lint", "info", skipped));
  else if (!policy) checks.push(result("robots-lint", "info", "No robots.txt to check."));
  else {
    const serious = policy.lint.filter((entry) => entry.severity !== "info");
    const describe = (entry: (typeof policy.lint)[number]) => `${entry.line ? `line ${entry.line}: ` : ""}${entry.message}`;
    if (serious.length === 0) checks.push(result("robots-lint", "pass", `No mistakes found in robots.txt.${policy.lint.length ? ` Notes: ${policy.lint.slice(0, 2).map(describe).join("; ")}.` : ""}`));
    else {
      const errors = serious.filter((entry) => entry.severity === "error");
      checks.push(result("robots-lint", errors.length ? "fail" : "warn", `${plural(serious.length, "mistake")} in robots.txt: ${serious.slice(0, 4).map(describe).join("; ")}.`,
        "Fix the listed lines: every line is “Field: value”, rules come after a User-agent line, crawler names are spelled as their operators publish them, and Sitemap lines are full URLs."));
    }
  }
  return checks;
}

function safetyChecks(analysis: AgentAnalysis): Finding[] {
  const { candidates, judge, invisible, secrets, scanned } = analysis.safety;
  if (scanned === 0) {
    const why = "Not checked: nothing an agent would read (pages, llms.txt, agent files) could be fetched.";
    return [result("prompt-injection", "info", why), result("invisible-characters", "info", why), result("secret-leak", "info", why)];
  }
  const checks: Finding[] = [];
  // Rules only gather the text agents read and people do not see; an LLM judge decides whether it is an injection.
  const injectionFix = "Remove text that gives AI agents instructions, especially text hidden from people (hidden elements, HTML comments, invisible characters) and anything telling an agent to ignore its instructions, keep something from its user or send data elsewhere. Describe your site; do not instruct the reader's agent.";
  const kinds = [...new Set(candidates.map((candidate) => candidate.kind.replace(/-/g, " ")))].join(", ");
  const read = `${plural(candidates.length, "passage")} agents read that people do not see (${kinds})`;
  if (candidates.length === 0) checks.push(result("prompt-injection", "pass", "Nothing hidden from people for agents to read: no hidden text, comments, llms.txt or agent-file descriptions that could carry instructions."));
  else if (judge.status === "judged") {
    const describe = (item: (typeof judge.items)[number]) => `${item.where}: ${quote(item.excerpt, 100)} (${item.category.replace(/-/g, " ")}: ${item.reason})`;
    const injected = judge.items.filter((item) => item.verdict === "injection");
    const suspicious = judge.items.filter((item) => item.verdict === "suspicious");
    if (injected.length) checks.push(result("prompt-injection", "fail", `An LLM judge (${judge.model}) found prompt injection in ${plural(injected.length, "passage")}: ${injected.slice(0, 3).map(describe).join("; ")}.`, injectionFix));
    else if (suspicious.length) checks.push(result("prompt-injection", "warn", `An LLM judge (${judge.model}) found text that tries to steer AI agents in ${plural(suspicious.length, "passage")}: ${suspicious.slice(0, 3).map(describe).join("; ")}.`, injectionFix));
    else checks.push(result("prompt-injection", "pass", `An LLM judge (${judge.model}) read the ${read} and found no prompt injection.`));
  } else if (judge.status === "error") checks.push(result("prompt-injection", "info", `Not judged: the LLM judge could not be reached (${judge.reason}). There are ${read}.`));
  else checks.push(result("prompt-injection", "info", `Not judged in this run: there are ${read}; an LLM judge decides whether any of it is a prompt injection.`));

  const tagged = invisible.filter((entry) => entry.tagChars > 0);
  const charsFix = "Remove Unicode tag characters, bidirectional controls and runs of zero-width characters from text agents read: they are invisible to people and are used to smuggle instructions past them.";
  const charsDetail = (entry: (typeof invisible)[number]) => {
    const counts = [
      entry.tagChars ? `${entry.tagChars} tag characters` : "", entry.bidiControls ? `${entry.bidiControls} bidi controls` : "",
      entry.zeroWidth ? `${entry.zeroWidth} zero-width characters` : "", entry.variationSelectors ? `${entry.variationSelectors} variation selectors` : "",
    ].filter(Boolean).join(", ");
    return `${entry.where}: ${counts}${entry.decodedTagText ? ` (hidden text: ${quote(entry.decodedTagText, 80)})` : ""}`;
  };
  if (tagged.length) checks.push(result("invisible-characters", "fail", `Invisible Unicode tag characters, a known way to hide instructions from people: ${tagged.slice(0, 3).map(charsDetail).join("; ")}.`, charsFix));
  else if (invisible.length) checks.push(result("invisible-characters", "warn", `Invisible characters: ${invisible.slice(0, 3).map(charsDetail).join("; ")}.`, charsFix));
  else checks.push(result("invisible-characters", "pass", "No invisible Unicode tag characters, bidi controls or zero-width runs in what agents read."));

  if (secrets.length) checks.push(result("secret-leak", "fail", `Published credentials: ${secrets.slice(0, 4).map((hit) => `${hit.where}: ${hit.kind} ${hit.excerpt}`).join("; ")}. Anyone, including any agent, can read and use them.`, "Revoke and replace these credentials now, then remove them from the public files. Publish only public keys."));
  else checks.push(result("secret-leak", "pass", "No private keys or API secrets found in the pages and agent files that were read."));
  return checks;
}

/** One agent file, judged only when published: valid passes, broken warns, missing informs. */
function fileFinding(id: CheckId, name: string, report: FileReport, absentText: string, fix: string): Finding {
  const facts = report.verdict?.facts ?? {};
  const factText = Object.entries(facts)
    .filter(([, value]) => value !== "" && value !== false && !(Array.isArray(value) && value.length === 0))
    .slice(0, 5)
    .map(([key, value]) => `${key} ${Array.isArray(value) ? value.slice(0, 5).join(", ") : String(value)}`)
    .join("; ");
  if (report.state === "unchecked") return result(id, "info", `Not checked: ${report.path} was not fetched in this run.`);
  if (report.state === "absent") return result(id, "info", absentText);
  const errors = report.verdict?.errors ?? [];
  const warnings = report.verdict?.warnings ?? [];
  if (report.state === "invalid" || errors.length) return result(id, "warn", `${name} at ${report.path}, but it breaks the standard: ${[...errors, ...warnings].slice(0, 4).join(" ")}`, fix);
  return result(id, "pass", `${name} at ${report.path}${factText ? `: ${excerpt(factText, 300)}` : ""}.${warnings.length ? ` Could be easier for agents: ${warnings.slice(0, 2).join(" ")}` : ""}`);
}

const published = (report: FileReport) => report.state === "valid" || report.state === "invalid";

function protocolChecks(analysis: AgentAnalysis, site: SiteFacts | null): Finding[] {
  const checks: Finding[] = [];
  const { files } = analysis;

  // MCP: a server card, and whether /mcp answers an `initialize` (or asks for sign-in the standard way).
  const card = analysis.mcpCard;
  const endpoint = analysis.mcpEndpoint;
  const mcpFix = "Publish an MCP server card at /.well-known/mcp/server-card.json naming the server and its https endpoint; if it needs sign-in, answer 401 with WWW-Authenticate: Bearer resource_metadata=\"…\" (RFC 9728).";
  if (!published(card) && !published(endpoint)) {
    checks.push(card.state === "unchecked" && endpoint.state === "unchecked"
      ? result("mcp", "info", "Not checked: the MCP files were not fetched in this run.")
      : result("mcp", "info", `No MCP server card at ${card.path} and nothing answers an MCP initialize at /mcp. Only relevant if you run an MCP server.`));
  } else {
    const parts: string[] = [];
    const problems: string[] = [];
    if (published(card)) {
      parts.push(`server card at ${card.path}${card.verdict?.facts["name"] ? ` (${excerpt(String(card.verdict.facts["name"]), 60)})` : ""}`);
      problems.push(...(card.verdict?.errors ?? []));
    }
    if (published(endpoint)) {
      const facts = endpoint.verdict?.facts ?? {};
      parts.push(facts["requiresAuth"] ? "/mcp asks for sign-in" : `/mcp answers initialize${facts["serverName"] ? ` as ${excerpt(String(facts["serverName"]), 60)}` : ""}`);
      problems.push(...(endpoint.verdict?.errors ?? []), ...(endpoint.verdict?.warnings ?? []));
    }
    checks.push(problems.length ? result("mcp", "warn", `MCP: ${parts.join("; ")}. Problems: ${problems.slice(0, 4).join(" ")}`, mcpFix) : result("mcp", "pass", `MCP: ${parts.join("; ")}.`));
  }

  // OAuth discovery: RFC 9728 protected resource metadata and RFC 8414 / OIDC authorization server metadata.
  const oauthReports = [files.protectedResource, files.authServer, files.openidConfiguration].filter(published);
  if (oauthReports.length === 0) {
    checks.push(result("oauth-discovery", "info", "No OAuth discovery files (/.well-known/oauth-protected-resource, oauth-authorization-server or openid-configuration). Only relevant if agents sign in to your API or MCP server."));
  } else {
    const errors = oauthReports.flatMap((report) => (report.verdict?.errors ?? []).map((text) => `${report.path}: ${text}`));
    const warnings = oauthReports.flatMap((report) => (report.verdict?.warnings ?? []).map((text) => `${report.path}: ${text}`));
    const names = oauthReports.map((report) => report.path).join(", ");
    checks.push(errors.length
      ? result("oauth-discovery", "warn", `Found ${names}, with mistakes: ${[...errors, ...warnings].slice(0, 4).join(" ")}`, "Use https everywhere, make issuer and resource match the address they are served from, support PKCE (S256), and drop the implicit and password grants.")
      : result("oauth-discovery", "pass", `Found ${names}.${warnings.length ? ` Could be easier for agents: ${warnings.slice(0, 2).join(" ")}` : ""}`));
  }

  const agentCard = published(files.agentCard) || files.agentCardLegacy.state === "unchecked" ? files.agentCard : files.agentCardLegacy;
  checks.push(fileFinding("a2a", "A2A agent card", agentCard, "No A2A agent card at /.well-known/agent-card.json (or the older /.well-known/agent.json). Only relevant if you run an agent other agents can call.", "Fix the agent card: name, description, version, an https endpoint, capabilities, input and output modes, and skills that each have an id, name and description."));
  checks.push(fileFinding("agent-skills", "Agent skills index", files.agentSkills, "No agent skills index at /.well-known/agent-skills/index.json. Optional: it lists instructions agents can load to use your site.", "Give every skill in the index a name, a description and a URL."));
  const ard = published(files.ard) ? files.ard : files.aiCatalog;
  checks.push(fileFinding("ard", "Agentic resource discovery manifest", ard, "No /.well-known/ard.json or /.well-known/ai-catalog.json. Optional: a catalogue of the agent resources the site offers.", "Give every entry an identifier in the form the manifest's standard asks for, a name people can read, and an https URL."));
  checks.push(fileFinding("web-bot-auth", "Web Bot Auth key directory", files.webBotAuth, "No /.well-known/http-message-signatures-directory. Only relevant if you run bots or agents that sign their requests.", "Serve the directory as application/http-message-signatures-directory+json, with public Ed25519 keys only."));
  checks.push(fileFinding("ucp", "Universal Commerce Protocol profile", files.ucp, "No UCP profile at /.well-known/ucp. Only relevant for shops that want agents to buy on a customer's behalf.", "Fix the UCP profile: a top-level ucp object with version (a date), services and payment_handlers, https endpoints, public keys only, no redirect, and Cache-Control: public with max-age of at least 60."));

  if (analysis.payments.length) checks.push(result("agent-payments", "pass", `A request was answered with HTTP 402 and a machine-payment offer: ${analysis.payments.join(", ")}.`));
  else checks.push(result("agent-payments", "info", "No request in this run was answered with an HTTP 402 payment offer (x402, MPP, L402). Only relevant for content or APIs sold per request to agents."));

  if (!site) checks.push(result("webmcp", "info", "Not checked: the entered page could not be read as HTML."));
  else if (site.webMcp.imperative || site.webMcp.declarativeForms > 0) {
    const names = site.webMcp.toolNames.length ? `: ${site.webMcp.toolNames.slice(0, 6).map((name) => excerpt(name, 40)).join(", ")}` : "";
    checks.push(result("webmcp", "pass", `The page offers WebMCP tools to in-browser agents${names}${site.webMcp.declarativeForms ? ` (${plural(site.webMcp.declarativeForms, "declarative form")})` : ""}.`));
  } else checks.push(result("webmcp", "info", "No WebMCP tools in the served HTML (navigator.modelContext or declarative tool forms). Optional and still a draft; tools added by scripts later are not seen."));

  if (!site) checks.push(result("schema-actions", "info", "Not checked: the entered page could not be read as HTML."));
  else if (site.schemaActions.actions.length) checks.push(result("schema-actions", "pass", `JSON-LD declares ${site.schemaActions.actions.slice(0, 8).join(", ")}${site.schemaActions.searchTemplate ? ", with a search URL template agents can fill in" : ""}.`));
  else checks.push(result("schema-actions", "info", "No schema.org actions (such as a SearchAction with a URL template) in the page's JSON-LD.", "Optionally declare a WebSite SearchAction with a urlTemplate so agents can search the site directly."));

  const extraNames = { poppy: "Personal Agent Protocol (/.well-known/poppy.json)", authMd: "/auth.md", securityTxt: "security.txt" } as const;
  const extras = (Object.keys(extraNames) as (keyof typeof extraNames)[]).filter((id) => files[id].state === "valid");
  checks.push(result("agent-extras", extras.length ? "pass" : "info", extras.length
    ? `Also found: ${extras.map((id) => extraNames[id]).join(", ")}.`
    : "None of the other agent files were found: Personal Agent Protocol (/.well-known/poppy.json), /auth.md, /.well-known/security.txt."));
  return checks;
}

function ageGateCheck(site: SiteFacts | null): Finding {
  if (!site) return result("age-gate", "info", "Not checked: the entered page could not be read as HTML.");
  const gate = site.ageGate;
  const signs = [
    gate.rtaLabel ? "an RTA adult label" : "", gate.adultRating ? "an adult rating meta tag" : "", gate.ageGateText ? "age-check wording" : "",
    gate.ageVerificationVendor ? `an age-verification service (${excerpt(gate.ageVerificationVendor, 40)})` : "",
  ].filter(Boolean);
  if (signs.length === 0) return result("age-gate", "info", "No age gate or adult-content label found on the entered page.");
  return result("age-gate", "info", `The page carries ${signs.join(", ")}${gate.restrictedThemes.length ? ` (${gate.restrictedThemes.join(", ")})` : ""}. An agent may stop at the gate, which is often the point: it is reported, not scored.`);
}

// ---------------------------------------------------------------------------------------------------------------
// Assembly: site-level checks once, page-level checks per page, then the roll-ups and the scores
// ---------------------------------------------------------------------------------------------------------------

const POINTS: Record<CheckStatus, number | null> = { pass: 1, warn: 0.5, fail: 0, info: null };
const WORST: CheckStatus[] = ["fail", "warn", "pass", "info"];
const pathLabel = (url: string) => {
  try {
    const parsed = new URL(url);
    return excerpt(`${parsed.pathname}${parsed.search}`, 80);
  } catch {
    return excerpt(url, 80);
  }
};

function weighted(entries: readonly { weight: number; points: number | null }[]): number | null {
  let earned = 0;
  let possible = 0;
  for (const entry of entries) {
    if (entry.points === null || entry.weight <= 0) continue;
    earned += entry.points * entry.weight;
    possible += entry.weight;
  }
  return possible > 0 ? Math.round((100 * earned) / possible) : null;
}

/** Every check (site-level ones, and one roll-up per page-level check), each sampled page's own findings, and the per-bot robots.txt verdicts. */
export function buildChecks(evidence: Evidence): { checks: CheckResult[]; bots: BotVerdict[]; pages: PageReport[]; signals: Signals } {
  // Evidence built by hand (tests, older callers) may leave out the newer probes.
  evidence = { ...evidence, agentFiles: evidence.agentFiles ?? {}, mcpEndpoint: evidence.mcpEndpoint ?? null };
  const sampled = evidence.pages.length ? evidence.pages : [toSampledPage(evidence.requestedUrl, "entered", evidence.page)];
  const entered = sampled[0]!;
  const robots = readRobots(evidence.robots);
  const target = evidence.page.ok ? new URL(evidence.page.response.url) : null;
  const bots = botVerdicts(robots, target ? `${target.pathname}${target.search}` : "/");

  const enteredView = viewPage(entered);
  const siteFacts = entered.analysis?.site ?? null;
  const analysis = analyseAgentEvidence({ ...evidence, pages: sampled }, "facts" in enteredView && enteredView.facts.markdownAlternates.length > 0);
  const site = new Map<CheckId, Finding>();
  for (const found of [
    ...crawlChecks(evidence, enteredView, robots, bots), ...discoveryChecks(evidence, enteredView, analysis), ...policyChecks(evidence, analysis), ...errorChecks(evidence),
    ...safetyChecks(analysis), ...protocolChecks(analysis, siteFacts), ageGateCheck(siteFacts),
  ]) {
    if (!isPageLevel(found.id)) site.set(found.id, found);
  }
  const perPage = sampled.map((page) => {
    const view = viewPage(page);
    // The site-level parts are left out here: only this page's own findings are kept from these calls.
    const own: Evidence = { ...evidence, page: page.outcome, robots: null, sitemap: null };
    const all = [...crawlChecks(own, view, robots, bots), ...contentChecks(own, view), ...structuredChecks(view), ...deliveryChecks(own), ...tokenChecks(view), ...actionChecks(view)];
    return new Map(all.filter((found) => isPageLevel(found.id)).map((found) => [found.id, found]));
  });

  const checks: CheckResult[] = [];
  for (const id of CHECK_IDS) {
    const spec = specOf(id);
    const base = { id, group: spec.group, dimension: dimensionOf(spec.group), label: spec.label, weight: spec.weight };
    const once = site.get(id);
    if (once) {
      const points = spec.penaltyOnly && once.status === "pass" ? null : POINTS[once.status];
      checks.push({ ...base, status: once.status, points, scope: "site", pages: null, detail: once.detail, fix: once.fix });
      continue;
    }
    const found = perPage.map((findings, index) => ({ page: sampled[index]!, finding: findings.get(id)! })).filter((entry) => entry.finding);
    const scored = found.filter((entry) => entry.finding.status !== "info");
    const status = WORST.find((candidate) => found.some((entry) => entry.finding.status === candidate)) ?? "info";
    const affected = scored.filter((entry) => entry.finding.status !== "pass");
    const worst = found.find((entry) => entry.finding.status === status)!;
    const where = pathLabel(worst.page.outcome.ok ? worst.page.outcome.response.url : worst.page.url);
    const detail = sampled.length === 1 ? worst.finding.detail
      : status === "info" ? `${where}: ${worst.finding.detail}`
        : affected.length === 0 ? `All ${plural(scored.length, "sampled page")} pass. ${where}: ${worst.finding.detail}`
          : `${affected.length} of ${plural(scored.length, "sampled page")} ${spec.problem}. ${where}: ${worst.finding.detail}`;
    checks.push({
      ...base, status,
      points: scored.length ? scored.reduce((sum, entry) => sum + POINTS[entry.finding.status]!, 0) / scored.length : null,
      scope: "page",
      pages: { affected: affected.length, checked: scored.length, examples: affected.slice(0, 6).map((entry) => pathLabel(entry.page.outcome.ok ? entry.page.outcome.response.url : entry.page.url)) },
      detail,
      fix: worst.finding.fix ?? found.find((entry) => entry.finding.fix)?.finding.fix ?? null,
    });
  }

  const pages: PageReport[] = sampled.map((page, index) => {
    const findings = [...perPage[index]!.values()];
    const url = page.outcome.ok ? page.outcome.response.url : page.url;
    return {
      url: excerpt(url, 300), path: pathLabel(url), source: page.source,
      status: page.outcome.ok ? page.outcome.response.status : null,
      error: !page.outcome.ok ? `Could not be fetched: ${FAILURE_TEXT[page.outcome.reason]}.` : page.why,
      score: weighted(findings.map((found) => ({ weight: specOf(found.id).weight, points: POINTS[found.status] }))),
      summary: page.analysis?.tokens.summary ?? null,
      findings: findings.map((found) => ({ id: found.id, status: found.status, detail: found.detail })),
      tokens: page.analysis?.tokens ?? null,
      actionability: page.analysis?.actionability ?? null,
    };
  });
  const statusOf = (id: string) => checks.find((check) => check.id === id)?.status;
  return { checks, bots, pages, signals: buildSignals({ ...evidence, pages: sampled }, analysis, siteFacts, statusOf) };
}

export type SiteTokens = {
  /** How the numbers are estimated. */
  approximation: string;
  /** Pages that could be measured. */
  pages: number;
  rawTokens: number;
  mainTokens: number;
  contentSharePercent: number;
  summary: string;
};
export type SiteActionability = { pages: number; controls: number; named: number; summary: string; note: string };

/** The token cost across all measured pages: totals, not an average of percentages. */
export function siteTokens(pages: readonly PageReport[]): SiteTokens | null {
  const measured = pages.filter((page) => page.tokens);
  if (measured.length === 0) return null;
  const rawTokens = measured.reduce((sum, page) => sum + page.tokens!.rawTokens, 0);
  const mainTokens = measured.reduce((sum, page) => sum + page.tokens!.mainTokens, 0);
  const contentSharePercent = rawTokens > 0 ? Math.round((mainTokens / rawTokens) * 1000) / 10 : 0;
  const summary = measured.length === 1 ? measured[0]!.tokens!.summary
    : tokenSummary(rawTokens, mainTokens, contentSharePercent).replace("An agent spends", `Across ${measured.length} sampled pages an agent spends`);
  return { approximation: TOKEN_APPROXIMATION, pages: measured.length, rawTokens, mainTokens, contentSharePercent, summary };
}

export function siteActionability(pages: readonly PageReport[]): SiteActionability | null {
  const measured = pages.filter((page) => page.actionability);
  if (measured.length === 0) return null;
  const controls = measured.reduce((sum, page) => sum + page.actionability!.counts.controls, 0);
  const named = measured.reduce((sum, page) => sum + page.actionability!.counts.named, 0);
  const across = measured.length === 1 ? "" : ` across ${measured.length} sampled pages`;
  return {
    pages: measured.length, controls, named, note: STATIC_TREE_NOTE,
    summary: controls === 0 ? `The served HTML has no links, buttons or form fields for an agent to act on${across}.` : `${count(named)} of ${count(controls)} controls${across} have a name an agent can use.`,
  };
}

/** The three scores, the overall one and the per-group scores, by the formula in SCORE_FORMULA. */
export function scoreChecks(checks: readonly CheckResult[], pages: readonly PageReport[] = []): { score: number; dimensions: DimensionSummary[]; groups: GroupSummary[] } {
  const tally = (subset: readonly CheckResult[]) => {
    const of = (status: CheckStatus) => subset.filter((check) => check.status === status).length;
    return { score: weighted(subset), pass: of("pass"), warn: of("warn"), fail: of("fail"), info: of("info") };
  };
  const groups = GROUPS.map(({ id, dimension, label }) => ({ id, dimension, label, ...tally(checks.filter((check) => check.group === id)) }));
  const tokens = siteTokens(pages);
  const tree = siteActionability(pages);
  const can = (score: number, hard: string) => (score >= 85 ? "can" : score >= 60 ? "can mostly" : hard);
  const dimensions = DIMENSIONS.map(({ id, label, weight }) => {
    const own = checks.filter((check) => check.dimension === id);
    const numbers = tally(own);
    const scored = numbers.pass + numbers.warn + numbers.fail;
    let summary: string;
    if (numbers.score === null) summary = "Not scored: no page could be read as HTML.";
    else if (id === "access") summary = `Agents and crawlers ${can(numbers.score, "struggle to")} fetch and discover the site: ${numbers.pass} of ${scored} scored checks pass.`;
    else if (id === "readability") summary = `Agents ${can(numbers.score, "struggle to")} read the pages without running JavaScript.${tokens ? ` ${tokens.summary}` : ""}`;
    else summary = `A browser agent ${can(numbers.score, "would struggle to")} find and name what it needs to act.${tree ? ` ${tree.summary}` : ""}`;
    return { id, label, weight, summary, ...numbers };
  });
  const available = dimensions.filter((dimension) => dimension.score !== null);
  const share = available.reduce((sum, dimension) => sum + dimension.weight, 0);
  const score = share > 0 ? Math.round(available.reduce((sum, dimension) => sum + dimension.score! * dimension.weight, 0) / share) : 0;
  return { score, dimensions, groups };
}

/** The checks whose fixing would raise the overall score most, largest gain first. */
export function topFixes(checks: readonly CheckResult[], max = 5): TopFix[] {
  const scoredShare = DIMENSIONS.filter(({ id }) => checks.some((check) => check.dimension === id && check.points !== null && check.weight > 0)).reduce((sum, { weight }) => sum + weight, 0);
  const fixes: TopFix[] = [];
  for (const check of checks) {
    if (check.points === null || check.points >= 1 || check.weight <= 0 || !check.fix) continue;
    const possible = checks.filter((other) => other.dimension === check.dimension && other.points !== null).reduce((sum, other) => sum + other.weight, 0);
    const dimensionWeight = DIMENSIONS.find(({ id }) => id === check.dimension)!.weight / scoredShare;
    const gain = Math.round(((100 * dimensionWeight * check.weight * (1 - check.points)) / possible) * 10) / 10;
    fixes.push({ id: check.id, label: check.label, dimension: check.dimension, status: check.status, gain, pages: check.pages ? { affected: check.pages.affected, checked: check.pages.checked } : null, detail: check.detail, fix: check.fix });
  }
  return fixes.sort((a, b) => b.gain - a.gain).slice(0, max);
}
