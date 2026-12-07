import { createHash, randomBytes } from "node:crypto";
import { STATIC_TREE_NOTE } from "./a11y";
import {
  SCORE_FORMULA, buildChecks, readRobots, scoreChecks, siteActionability, siteTokens, toSampledPage, topFixes,
  type BotVerdict, type CheckResult, type DimensionSummary, type Evidence, type GroupSummary, type PageReport, type Probe, type SiteActionability, type SiteTokens, type TopFix,
} from "./checks";
import { excerpt, looksLikeHtml, parseSitemap } from "./documents";
import { robotsVerdict } from "./robots";
import { TOTAL_BUDGET_MS, createFetchSession, resolveHost, safeFetch, validateTargetUrl, type FetchOutcome, type Transport } from "./safeFetch";
import { MCP_INITIALIZE_BODY } from "./agentFiles";
import { judgeAgentText } from "./judge";
import { AGENT_FILES, FALLBACK_FILES, MCP_ENDPOINT_PATH, describePageResponse, siteCandidates, type AgentFileId, type Signals } from "./signals";
import { parseRobots, type ParsedRobots } from "./robots";
import { pickLegalPages } from "./legalPages";
import { extractOrgEvidence } from "./siteFacts";
import { MAX_SAMPLED_PAGES, chooseSample, sitemapLocs } from "./sampling";
import { TOKEN_APPROXIMATION } from "./tokens";

// One run of the Agent-Readiness Checker: fetch the entered page, the well-known files around it (discovery files,
// agent protocol files, AI usage rules), and up to five more pages of the same site, in order of importance, until
// the run's allowance (MAX_REQUESTS requests, TOTAL_BUDGET_MS) is used up; then hand the evidence to checks.ts.
// All fetching goes through safeFetch. Nothing is stored.

/** One agent file as the site served it (study mode, `keepFiles`): for the public file archive. */
export type ArchivedFile = { label: string; url: string; status: number; contentType: string | null; bytes: number; truncated: boolean; sha256: string; body: string };

export type SiteReport = {
  /** Study mode (`keepFiles`): the full text of every agent file the site served. */
  files?: ArchivedFile[];
  /** The address that was checked, normalised. */
  url: string;
  /** Where the page ended up after redirects, or null when it could not be fetched. */
  finalUrl: string | null;
  checkedAt: string;
  durationMs: number;
  /** The overall score. */
  score: number;
  /** The three published scores and the overall one. A score is null when nothing it covers could be checked. */
  scores: { overall: number; access: number | null; readability: number | null; actionability: number | null };
  formula: string;
  dimensions: DimensionSummary[];
  groups: GroupSummary[];
  /** The checks whose fixing would raise the overall score most. */
  topFixes: TopFix[];
  checks: CheckResult[];
  /** The entered page first, then the other sampled pages, each with its own findings and measurements. */
  pages: PageReport[];
  /** How the other pages were chosen. `skipped` counts chosen pages the run had no requests or time left for. */
  sampling: { source: "sitemap" | "links" | "none"; candidates: number; sampled: number; skipped: number; max: number };
  /** The token cost over all measured pages, or null when none could be measured. */
  tokens: SiteTokens | null;
  /** Named controls over all measured pages, or null when none could be read. */
  actionability: SiteActionability | null;
  bots: BotVerdict[];
  /** Each redirect on the way to the entered page, then the final answer. */
  redirects: { url: string; status: number }[];
  requests: { used: number; max: number };
  /** What the numbers are and are not. */
  limits: string[];
  userAgent: string;
  /** Every agent-readiness signal in one compact, stable record (for agents and for datasets). */
  signals: Signals;
  /** Whether robots.txt was honoured for this checker's own requests, and what it ruled out. */
  crawl: {
    /** Study mode: "public-resolver" when only the public resolvers answered for the site's name (provider DNS filtering). */
    dnsVia?: "system" | "public-resolver";
    respectedRobots: boolean; robots: "rules" | "allow-all" | "disallow-all" | "unreachable" | "refused" | "not-read";
    /** HTTP status of that robots.txt (a 403 here is usually the bot protection, not a policy), and whose it was. */
    robotsStatus: number | null; robotsOrigin: string | null;
    pageAllowed: boolean;
    /** The address robots.txt refused: the entered page, or a redirect target on an origin whose robots.txt disallows it. */
    refusedUrl: string | null;
  };
};

/** For batch use (the State of the Agentic Web study): fewer sampled pages, an own user agent, other limits. The web route uses the defaults. */
/**
 * judge: ask the LLM judge about hidden text before scoring (default true; it also needs server credentials). The
 * study judges later, in bulk.
 * respectRobots: read robots.txt before anything else and send no request it disallows for this checker's product
 * token (default false: a check someone asks for about one site is fetched on that person's behalf, like a browser).
 * probeConcurrency: how many requests to one site run at once (default 6).
 */
export type RunOptions = {
  samplePages?: number; userAgent?: string; maxRequests?: number; budgetMs?: number; judge?: boolean; respectRobots?: boolean; probeConcurrency?: number;
  /** Study mode: how many legal notice / about / contact pages to read for who runs the site (default 0). */
  legalPages?: number;
  /** With respectRobots: a robots.txt the site refuses to show stops the run instead of counting as "allow all". */
  stopOnRefusedRobots?: boolean;
  /** Study mode: keep the cookies sites set during the check and send them back (some sites redirect in a loop
   * until a cookie comes back), and follow https -> http redirects instead of stopping at them. */
  cookies?: boolean;
  allowDowngrade?: boolean;
  /** How many redirects the entered page may take (default MAX_REDIRECTS); browsers allow about 20. */
  pageRedirects?: number;
  /** Study mode: ask public resolvers when the system resolver gives no public answer (DNS filtering). */
  dnsFallback?: boolean;
  /** Study mode: return the full text of every agent file the site served (robots.txt, llms.txt, cards …) in `files`. */
  keepFiles?: boolean;
  /** Study mode: dedicated MCP hosts to probe as well (mcp.<domain>), each read for its server card and /mcp. */
  mcpHosts?: string[];
  /** How requests go out (safeFetch Transport); "node" unless the study asks for its curl second try. */
  transport?: Transport;
};

/** The product token robots.txt groups name this checker by (RFC 9309 matches the token, case-insensitively). */
export const ROBOTS_TOKEN = "AgenticWebToolsChecker";
type RobotsRules = { kind: "rules"; parsed: ParsedRobots } | { kind: "allow-all" } | { kind: "disallow-all" } | { kind: "unreachable" } | { kind: "refused" };
/** robots.txt answers that refuse the client rather than say there is no file. */
const ROBOTS_REFUSING_STATUS = new Set([401, 403, 407, 451]);
/**
 * RFC 9309 §2.3.1: a robots.txt that answers 4xx (or is not a robots file) allows everything; one that answers 5xx or
 * 429 means "assume everything is disallowed". One that cannot be fetched at all (no answer) also stops the run, but
 * is reported as the site being unreachable: usually the whole site is down, or the network was, not a rule.
 * With `stopOnRefused`, a robots.txt the site refuses to show (401/403/407/451, or a bot-protection challenge page) is
 * not read as permission: the policy behind it is unknown and may disallow everything (sciencedirect.com's does).
 */
function robotsRules(outcome: FetchOutcome, stopOnRefused: boolean): RobotsRules {
  if (!outcome.ok) return { kind: "unreachable" };
  const { status, body } = outcome.response;
  if (stopOnRefused && status !== 404 && status !== 410) {
    const answer = describePageResponse(outcome);
    // 202 is how some bot protection (AWS WAF, others) answers with a challenge; a robots.txt has no reason to send it.
    const challengeShaped = status === 202 || (!!answer.blockVendor && (looksLikeHtml(body) || !body.trim()));
    if (ROBOTS_REFUSING_STATUS.has(status) || answer.challenge || challengeShaped) return { kind: "refused" };
  }
  if (status >= 200 && status < 300) return looksLikeHtml(body) ? { kind: "allow-all" } : { kind: "rules", parsed: parseRobots(body) };
  if (status === 429 || status >= 500) return { kind: "disallow-all" };
  return { kind: "allow-all" };
}
const robotsAllows = (rules: RobotsRules, url: URL) => rules.kind === "allow-all" || (rules.kind === "rules" && robotsVerdict(rules.parsed, ROBOTS_TOKEN, `${url.pathname}${url.search}`).allowed);

/** The address cannot be checked at all; `code` and `message` are safe to show the caller. */
export class CheckRefusal extends Error {
  constructor(readonly code: "invalid_url" | "unresolvable_host", message: string) {
    super(message);
  }
}

const HTML_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5";
const TEXT_ACCEPT = "text/plain,text/markdown;q=0.9,*/*;q=0.5";
const DATA_ACCEPT = "application/json,application/yaml;q=0.9,*/*;q=0.5";
const XML_ACCEPT = "application/xml,text/xml;q=0.9,*/*;q=0.5";
const OPENAPI_PATHS = ["/openapi.json", "/openapi.yaml", "/.well-known/openapi.json"];
const MCP_PATHS = ["/.well-known/mcp.json", "/.well-known/mcp/server-card.json"];
const TEXT_FILES = new Set<AgentFileId>(["aiTxt", "authMd", "securityTxt"]);
// Agent files are asked for a few at a time, so a small site is not hit with twenty requests at once.
const PROBE_CONCURRENCY = 6;
// Sampled pages are fetched a few at a time: quick enough, and gentle on a small site.
const PAGE_CONCURRENCY = 3;
const LIMITS = [
  "The scores say whether agents can fetch, read and use the site. They are not a prediction of search ranking or of being cited by an AI system.",
  TOKEN_APPROXIMATION,
  STATIC_TREE_NOTE,
  `Up to ${MAX_SAMPLED_PAGES} pages besides the entered one are sampled by a fixed rule; a different page of the same site can score differently.`,
];

/** People type "example.com": read an address without a scheme as https. */
function withScheme(input: string): string {
  const trimmed = input.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

const found = (probe: Probe) => !!probe && probe.ok && probe.response.status === 200 && !looksLikeHtml(probe.response.body);
const outOfAllowance = (outcome: FetchOutcome) => !outcome.ok && (outcome.reason === "budget_requests" || outcome.reason === "budget_time" || outcome.reason === "robots_disallowed");

export async function runSiteCheck(input: string, options: RunOptions = {}): Promise<SiteReport> {
  const started = Date.now();
  const target = validateTargetUrl(withScheme(input));
  if (!target.ok) throw new CheckRefusal("invalid_url", target.message);

  const session = createFetchSession(started, { maxRequests: options.maxRequests, budgetMs: options.budgetMs, userAgent: options.userAgent, transport: options.transport, cookies: options.cookies, dnsFallback: options.dnsFallback });
  const maxRequests = session.requestsLeft;
  const samplePages = Math.max(0, Math.min(MAX_SAMPLED_PAGES, options.samplePages ?? MAX_SAMPLED_PAGES));
  // Resolved before anything is fetched. One answer for "does not exist" and "is not public", so the endpoint
  // cannot be used to find out which internal names resolve.
  const resolved = await resolveHost(session, target.url.hostname);
  if (!resolved.ok) {
    throw new CheckRefusal("unresolvable_host", "url: this host does not resolve to a public internet address. Check the spelling, and that the site is reachable from the public internet.");
  }

  // Study mode reads robots.txt before anything else and lets a request through only if the robots.txt of the origin
  // it goes to allows it. That holds for every address, the first and each redirect: example.com -> www.example.com,
  // or a home page that redirects to a login host whose robots.txt disallows everything. Each origin's file is read
  // once, the first time something is asked of that origin (requests started together share the one read).
  type RobotsEntry = { outcome: FetchOutcome; rules: RobotsRules };
  const robotsReads = new Map<string, Promise<RobotsEntry>>();
  const rulesByOrigin = new Map<string, RobotsEntry>();
  const readRobotsFor = (origin: string): Promise<RobotsEntry> => {
    let pending = robotsReads.get(origin);
    if (!pending) {
      pending = (async () => {
        let outcome = await safeFetch(session, `${origin}/robots.txt`, { accept: TEXT_ACCEPT });
        // One more try when nothing answered: a slow moment should not decide the whole site.
        if (!outcome.ok && (outcome.reason === "timeout" || outcome.reason === "connect_failed")) outcome = await safeFetch(session, `${origin}/robots.txt`, { accept: TEXT_ACCEPT });
        const entry = { outcome, rules: robotsRules(outcome, !!options.stopOnRefusedRobots) };
        rulesByOrigin.set(origin, entry);
        return entry;
      })();
      robotsReads.set(origin, pending);
    }
    return pending;
  };
  const refused = (url: string): FetchOutcome => ({ ok: false, reason: "robots_disallowed", hops: [{ url, status: 0 }] });
  const permitted = async (url: URL) => url.pathname === "/robots.txt" || robotsAllows((await readRobotsFor(url.origin)).rules, url);
  const politeFetch = async (href: string, given: Parameters<typeof safeFetch>[2] = {}): Promise<FetchOutcome> => {
    const init = options.allowDowngrade ? { ...given, allowDowngrade: true } : given;
    if (!options.respectRobots) return safeFetch(session, href, init);
    let url: URL;
    try { url = new URL(href); } catch { return safeFetch(session, href, init); /* safeFetch reports the bad address */ }
    if (!/^https?:$/.test(url.protocol)) return safeFetch(session, href, init);
    if (!(await permitted(url))) return refused(href);
    return safeFetch(session, href, { ...init, allowHop: permitted });
  };

  if (options.respectRobots) await readRobotsFor(target.url.origin);
  const page = await politeFetch(target.url.href, { accept: HTML_ACCEPT, ...(options.pageRedirects ? { maxRedirects: options.pageRedirects } : {}) });
  const pageResponse = describePageResponse(page);
  // Chosen while the home page's HTML is still held; fetched later, after the agent files.
  const legalUrls = options.legalPages && page.ok && page.response.status < 400 && /html/i.test(page.response.headers["content-type"] ?? "html")
    ? pickLegalPages(page.response.body, page.response.url, options.legalPages) : [];
  // The other files are looked up on the origin the page ended on. If the page failed after answering at least one
  // redirect, the site is still there and its last address is used; if nothing answered, there is nothing to probe.
  const base = page.ok ? new URL(page.response.url) : page.hops.length ? new URL(page.hops[page.hops.length - 1]!.url) : null;
  // Read into facts straight away; from here on the entered page's HTML is no longer held.
  const entered = toSampledPage(target.url.href, "entered", page);
  const evidence: Evidence = {
    requestedUrl: target.url.href, page, pages: [entered], sampling: { source: "none", candidates: 0, skipped: 0 },
    robots: null, sitemap: null, llms: null, llmsFull: null, apiCatalog: null,
    openapi: OPENAPI_PATHS.map((path) => ({ path, outcome: null })),
    markdown: null,
    mcp: MCP_PATHS.map((path) => ({ path, outcome: null })),
    missingPage: null, missingWellKnown: null,
    agentFiles: {}, mcpEndpoint: null,
    pageResponse,
  };
  const probeConcurrency = Math.max(1, options.probeConcurrency ?? PROBE_CONCURRENCY);

  if (base && !(options.respectRobots && !page.ok && page.reason === "robots_disallowed")) {
    const at = (path: string) => new URL(path, base.origin).href;
    const get = (url: string, accept: string): Promise<FetchOutcome> => politeFetch(url, { accept });
    // The landing origin's robots.txt is read before anything else is asked of it (already read if it is the same).
    const baseRobots = options.respectRobots ? (await readRobotsFor(base.origin)).outcome : null;
    const token = randomBytes(8).toString("hex");

    // Requests in one batch run together; a batch starts only when the one before it is done, so when the
    // allowance runs short it is the later, less important batches that go unchecked.
    [evidence.robots, evidence.llms, evidence.missingPage, evidence.missingWellKnown] = await Promise.all([
      baseRobots ? Promise.resolve(baseRobots) : get(at("/robots.txt"), TEXT_ACCEPT),
      get(at("/llms.txt"), TEXT_ACCEPT),
      get(at(`/agent-readiness-check-${token}`), HTML_ACCEPT),
      get(at(`/.well-known/agent-readiness-check-${token}`), "*/*"),
    ]);

    const robots = readRobots(evidence.robots);
    const listed = robots.kind === "rules" ? robots.parsed.sitemaps[0] : undefined;
    let sitemapUrl = at("/sitemap.xml");
    if (listed) {
      try { sitemapUrl = new URL(listed, at("/robots.txt")).href; } catch { /* an unusable Sitemap line: safeFetch reports it */ sitemapUrl = listed; }
    }
    const [sitemap, openapiJson, apiCatalog, llmsFull] = await Promise.all([
      get(sitemapUrl, XML_ACCEPT),
      get(at(OPENAPI_PATHS[0]!), DATA_ACCEPT),
      get(at("/.well-known/api-catalog"), "application/linkset+json,application/json;q=0.9,*/*;q=0.5"),
      get(at("/llms-full.txt"), TEXT_ACCEPT),
    ]);
    evidence.sitemap = { url: sitemapUrl, listed: !!listed, outcome: sitemap };
    evidence.openapi[0]!.outcome = openapiJson;
    evidence.apiCatalog = apiCatalog;
    evidence.llmsFull = llmsFull;

    // The agent protocol files, the MCP endpoint and the markdown answer. Fallback paths (the older A2A card, OpenID
    // discovery) are only asked for when the main one is missing. Agent files follow at most two redirects.
    const primary = (Object.keys(AGENT_FILES) as AgentFileId[]).filter((id) => !Object.keys(FALLBACK_FILES).includes(id));
    const getFile = (id: AgentFileId) => politeFetch(at(AGENT_FILES[id]), { accept: TEXT_FILES.has(id) ? TEXT_ACCEPT : DATA_ACCEPT, maxRedirects: 2 });
    for (let from = 0; from < primary.length; from += probeConcurrency) {
      const batch = primary.slice(from, from + probeConcurrency);
      const outcomes = await Promise.all(batch.map(getFile));
      batch.forEach((id, index) => { evidence.agentFiles[id] = outcomes[index]!; });
    }
    const fallbacks = (Object.entries(FALLBACK_FILES) as [AgentFileId, AgentFileId][]).filter(([, main]) => !found(evidence.agentFiles[main] ?? null));
    const [mcpJson, serverCard, mcpEndpoint, markdown, ...fallbackOutcomes] = await Promise.all([
      get(at(MCP_PATHS[0]!), DATA_ACCEPT),
      get(at(MCP_PATHS[1]!), DATA_ACCEPT),
      politeFetch(at(MCP_ENDPOINT_PATH), { method: "POST", body: MCP_INITIALIZE_BODY, contentType: "application/json", accept: "application/json, text/event-stream" }),
      page.ok ? get(page.response.url, "text/markdown") : Promise.resolve(null),
      ...fallbacks.map(([id]) => getFile(id)),
    ]);
    evidence.mcp[0]!.outcome = mcpJson;
    evidence.mcp[1]!.outcome = serverCard;
    evidence.mcpEndpoint = mcpEndpoint;
    evidence.markdown = markdown;
    fallbacks.forEach(([id], index) => { evidence.agentFiles[id] = fallbackOutcomes[index]!; });

    // A dedicated MCP host: one DNS lookup; only a name that resolves to a public address is asked anything (its
    // robots.txt first, like every origin).
    if (options.mcpHosts?.length) {
      evidence.mcpHosts = [];
      for (const host of options.mcpHosts) {
        const resolvedHost = await resolveHost(session, host);
        if (!resolvedHost.ok) { evidence.mcpHosts.push({ host, resolves: false, card: null, endpoint: null }); continue; }
        const origin = `https://${host}`;
        const [card, endpoint] = await Promise.all([
          politeFetch(`${origin}${MCP_PATHS[0]}`, { accept: DATA_ACCEPT, maxRedirects: 2 }),
          politeFetch(`${origin}${MCP_ENDPOINT_PATH}`, { method: "POST", body: MCP_INITIALIZE_BODY, contentType: "application/json", accept: "application/json, text/event-stream" }),
        ]);
        evidence.mcpHosts.push({ host, resolves: true, card, endpoint });
      }
    }

    // Who runs the site: the legal notice and its neighbours, read for name, address, registration number and legal
    // form, then let go. Only pages robots.txt allows, on the same site.
    if (legalUrls.length) {
      const outcomes = await Promise.all(legalUrls.map((url) => politeFetch(url, { accept: HTML_ACCEPT })));
      evidence.legalPages = outcomes.map((outcome, index) => {
        const readable = outcome.ok && outcome.response.status === 200 && !outcome.response.decodeFailed;
        const org = readable ? extractOrgEvidence(outcome.response.body) : null;
        if (outcome.ok) outcome.response.body = "";
        return { url: outcome.ok ? outcome.response.url : legalUrls[index]!, status: outcome.ok ? outcome.response.status : null, org };
      });
    }

    // More pages to look at: from the sitemap (one level into a sitemap index); when that gives fewer than five,
    // the entered page's own links fill the rest. robots.txt is honoured: nothing it disallows for `*` is fetched.
    const allowed = (path: string) => (robots.kind === "rules" ? robotsVerdict(robots.parsed, "*", path).allowed : robots.kind !== "error");
    let listedPages: string[] = [];
    if (found(sitemap) && sitemap.ok) {
      listedPages = sitemapLocs(sitemap.response.body);
      if (parseSitemap(sitemap.response.body).kind === "index") {
        const child = listedPages.find((loc) => loc.startsWith(base.origin)) ?? listedPages[0];
        const inner = child ? await get(child, XML_ACCEPT) : null;
        listedPages = found(inner) && inner?.ok ? sitemapLocs(inner.response.body) : [];
      }
    }
    const linkedPages = entered.analysis?.links ?? [];
    const chosen = chooseSample(base, listedPages, linkedPages, allowed).slice(0, samplePages);
    const usedSitemap = chosen.some((entry) => entry.source === "sitemap");
    evidence.sampling.source = usedSitemap ? "sitemap" : chosen.length ? "links" : "none";
    evidence.sampling.candidates = usedSitemap ? listedPages.length : linkedPages.length;
    const seen = new Set([page.ok ? page.response.url : target.url.href]);
    for (let from = 0; from < chosen.length; from += PAGE_CONCURRENCY) {
      const outcomes = await Promise.all(chosen.slice(from, from + PAGE_CONCURRENCY).map((entry) => get(entry.url, HTML_ACCEPT).then((outcome) => ({ ...entry, outcome }))));
      for (const { url, source, outcome } of outcomes) {
        if (outOfAllowance(outcome)) {
          evidence.sampling.skipped += 1;
          continue;
        }
        // Two addresses that redirect to the same page are one page.
        const landed = outcome.ok ? outcome.response.url : url;
        if (seen.has(landed)) continue;
        seen.add(landed);
        evidence.pages.push(toSampledPage(url, source, outcome));
      }
    }

    const openapiYaml = found(openapiJson) ? null : await get(at(OPENAPI_PATHS[1]!), DATA_ACCEPT);
    evidence.openapi[1]!.outcome = openapiYaml;
    evidence.openapi[2]!.outcome = found(openapiJson) || found(openapiYaml) ? null : await get(at(OPENAPI_PATHS[2]!), DATA_ACCEPT);
  }

  // A page robots.txt refused: nothing else is asked of the site, but the file that refused it was read and is
  // analysed like any other (which crawlers it names, its content signals), so a refusal is still described.
  const pageRefused = !page.ok && page.reason === "robots_disallowed";
  const refusedOrigin = pageRefused ? new URL(page.hops[page.hops.length - 1]?.url ?? target.url.href).origin : null;
  // The robots.txt that governs the page: the one of the origin it landed on, or was refused at.
  const governing = refusedOrigin ? rulesByOrigin.get(refusedOrigin)
    : rulesByOrigin.get(page.ok ? new URL(page.response.url).origin : target.url.origin) ?? rulesByOrigin.get(target.url.origin);
  // A robots.txt that was read is analysed even when nothing after it was asked (page refused by it, or the page
  // itself never answered): its rules are a finding either way.
  if (refusedOrigin) evidence.robots = rulesByOrigin.get(refusedOrigin)?.outcome ?? null;
  else if (!evidence.robots && governing) evidence.robots = governing.outcome;
  // Refused at robots.txt itself: that answer is the site's refusal, so it is the one described (status, vendor).
  if (pageRefused && governing?.rules.kind === "refused") evidence.pageResponse = describePageResponse(governing.outcome);

  // Study mode: the agent files the site actually served, in full, for the public file archive (and for judging
  // whole llms.txt files). Only 200 answers that are not HTML pages; bodies are capped at MAX_BODY_BYTES by safeFetch.
  const files: ArchivedFile[] = [];
  if (options.keepFiles) {
    const keep = (label: string, outcome: Probe | undefined) => {
      if (!outcome || !outcome.ok || outcome.response.status !== 200 || !outcome.response.body || looksLikeHtml(outcome.response.body)) return;
      const { response } = outcome;
      if (files.some((file) => file.url === response.url && file.label === label)) return;
      files.push({
        label, url: response.url, status: response.status, contentType: response.headers["content-type"] ?? null,
        bytes: response.bytes, truncated: response.truncated, sha256: createHash("sha256").update(response.body).digest("hex"), body: response.body,
      });
    };
    keep("robots.txt", evidence.robots ?? undefined);
    keep("llms.txt", evidence.llms ?? undefined);
    keep("llms-full.txt", evidence.llmsFull ?? undefined);
    keep("api-catalog", evidence.apiCatalog ?? undefined);
    for (const entry of evidence.openapi) keep(`openapi:${entry.path}`, entry.outcome ?? undefined);
    for (const entry of evidence.mcp) keep(`mcp-card:${entry.path}`, entry.outcome ?? undefined);
    keep("mcp-endpoint:POST /mcp", evidence.mcpEndpoint ?? undefined);
    for (const [id, outcome] of Object.entries(evidence.agentFiles)) keep(`agent-file:${id}`, outcome ?? undefined);
    for (const host of evidence.mcpHosts ?? []) { keep(`mcp-host-card:${host.host}`, host.card ?? undefined); keep(`mcp-host-endpoint:${host.host}`, host.endpoint ?? undefined); }
  }

  if (options.judge !== false) evidence.judge = await judgeAgentText(siteCandidates(evidence));
  const { checks, bots, pages, signals } = buildChecks(evidence);
  const { score, dimensions, groups } = scoreChecks(checks, pages);
  const scoreOf = (id: string) => dimensions.find((dimension) => dimension.id === id)?.score ?? null;
  const redirects = page.hops.map((hop) => ({ url: excerpt(hop.url), status: hop.status }));
  if (page.ok) redirects.push({ url: excerpt(page.response.url), status: page.response.status });
  return {
    url: target.url.href,
    finalUrl: page.ok ? page.response.url : null,
    checkedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    score,
    scores: { overall: score, access: scoreOf("access"), readability: scoreOf("readability"), actionability: scoreOf("actionability") },
    formula: SCORE_FORMULA,
    dimensions, groups,
    topFixes: topFixes(checks),
    checks, pages,
    sampling: { ...evidence.sampling, sampled: pages.length, max: samplePages + 1 },
    tokens: siteTokens(pages),
    actionability: siteActionability(pages),
    bots, redirects,
    requests: { used: maxRequests - session.requestsLeft, max: maxRequests },
    limits: [...LIMITS, `A check makes at most ${maxRequests} requests in ${(options.budgetMs ?? TOTAL_BUDGET_MS) / 1000} seconds; what it had no allowance left for is reported as not checked.`],
    userAgent: session.userAgent,
    signals,
    ...(options.keepFiles ? { files } : {}),
    crawl: {
      ...(options.dnsFallback && resolved.ok && resolved.via ? { dnsVia: resolved.via } : {}),
      respectedRobots: !!options.respectRobots,
      robots: options.respectRobots ? governing?.rules.kind ?? "not-read" : "not-read",
      robotsStatus: governing?.outcome.ok ? governing.outcome.response.status : null,
      robotsOrigin: options.respectRobots && governing ? [...rulesByOrigin].find(([, entry]) => entry === governing)?.[0] ?? null : null,
      pageAllowed: !pageRefused,
      refusedUrl: pageRefused ? excerpt(page.hops[page.hops.length - 1]?.url ?? target.url.href) : null,
    },
  };
}
