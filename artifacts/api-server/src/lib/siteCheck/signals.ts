import {
  agentLinkRels, checkAgentCard, checkAgentSkillsIndex, checkArdManifest, checkAuthServerMetadata, checkMcpEndpoint, checkMcpServerCard,
  checkPoppy, checkProtectedResource, checkUcpProfile, checkWebBotAuthDirectory, detectPaymentProtocols, lintApiCatalog, lintOpenApi,
  type FileVerdict, type HttpContext,
} from "./agentFiles";
import type { Evidence, PageResponse, Probe } from "./checks";
import type { FetchOutcome } from "./safeFetch";
import { excerpt, looksLikeHtml } from "./documents";
import {
  budgetCandidates, collectJsonAgentText, collectTextFileAgentText, findInvisibleCharacters, findSecrets,
  type AgentTextCandidate, type InvisibleChars, type SecretHit,
} from "./injection";
import type { JudgeOutcome } from "./judge";
import type { SiteFacts } from "./page";
import { mergeOrgEvidence } from "./legalPages";
import { parseContentUsageHeader, readRobotsPolicy, type RobotsPolicy } from "./robotsPolicy";
import type { FetchedResponse, TlsSubject } from "./safeFetch";

// The agent-facing files around a site, read once: which of them exist, whether each follows its standard, what
// robots.txt says about AI use, and anything in them that is unsafe for an agent to read. checks.ts turns this into
// findings and scores; `signals` is the same knowledge as a compact, stable record, for agents calling the API and
// for the State of the Agentic Web dataset. Pure functions over the evidence; no network.

/** Agent files fetched with GET at a fixed path on the site's origin. */
export const AGENT_FILES = {
  ucp: "/.well-known/ucp",
  agentCard: "/.well-known/agent-card.json",
  agentCardLegacy: "/.well-known/agent.json",
  protectedResource: "/.well-known/oauth-protected-resource",
  authServer: "/.well-known/oauth-authorization-server",
  openidConfiguration: "/.well-known/openid-configuration",
  ard: "/.well-known/ard.json",
  aiCatalog: "/.well-known/ai-catalog.json",
  agentSkills: "/.well-known/agent-skills/index.json",
  webBotAuth: "/.well-known/http-message-signatures-directory",
  poppy: "/.well-known/poppy.json",
  tdmrep: "/.well-known/tdmrep.json",
  aiTxt: "/ai.txt",
  authMd: "/auth.md",
  securityTxt: "/.well-known/security.txt",
} as const;
export type AgentFileId = keyof typeof AGENT_FILES;
/** Probed only when the file before it in the pair is missing. */
export const FALLBACK_FILES: Partial<Record<AgentFileId, AgentFileId>> = { agentCardLegacy: "agentCard", openidConfiguration: "authServer" };
export const MCP_ENDPOINT_PATH = "/mcp";

/** absent: the site answered, and there is no such file. unchecked: not fetched (unreachable, or the run's allowance ran out). */
export type FileState = "valid" | "invalid" | "absent" | "unchecked";
export type FileReport = { path: string; state: FileState; httpStatus: number | null; verdict: FileVerdict | null };

export type MarkdownSignal = {
  /** `<link rel="alternate" type="text/markdown">` on the entered page. */
  alternateLink: boolean;
  /** A Link response header naming a markdown alternate. */
  linkHeader: boolean;
  /** What the page answered to `Accept: text/markdown`: real markdown or text, its HTML page labelled as markdown or text, its normal HTML, an error, or not asked. */
  negotiation: "markdown" | "html-labelled-markdown" | "html" | "other" | "error" | "unchecked";
  /** The markdown answer says `Vary: Accept`, so a shared cache will not hand it to a browser. Null when there was no markdown answer. */
  varyAccept: boolean | null;
  contentType: string | null;
};

/**
 * `candidates`: text an agent reads that a person does not see, budgeted, for the LLM judge. `judge`: its verdicts
 * (live checker), or why there are none (no candidates, no judge configured, or judged later in bulk by the study).
 * `scanned`: how many documents (pages, text files, JSON files) were read for these findings.
 */
export type SafetyFindings = { candidates: AgentTextCandidate[]; judge: JudgeOutcome; invisible: InvisibleChars[]; secrets: SecretHit[]; scanned: number };

export type AgentAnalysis = {
  files: Record<AgentFileId, FileReport>;
  mcpCard: FileReport;
  mcpEndpoint: FileReport;
  /** Study mode: dedicated MCP hosts probed (mcp.<domain>): whether the name resolves, and the card and endpoint there. */
  mcpHosts: { host: string; resolves: boolean; card: FileReport | null; endpoint: FileReport | null }[];
  openapi: FileReport;
  apiCatalog: FileReport;
  robots: RobotsPolicy | null;
  /** AIPREF Content-Usage HTTP header on the entered page. */
  contentUsageHeader: { values: Record<string, string>; problems: string[] } | null;
  /** TDMRep: the /.well-known/tdmrep.json file, or a tdm-reservation header or meta tag. */
  tdmrep: { file: boolean; header: boolean; reserved: boolean | null };
  aiTxt: boolean;
  linkRels: string[];
  payments: string[];
  markdown: MarkdownSignal;
  safety: SafetyFindings;
  llmsLint: string[];
};

const mediaType = (response: FetchedResponse) => (response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
/** Answers that refuse the client rather than say the file is missing (202: a bot-protection challenge): the content behind them is unknown. */
const REFUSING_STATUS = new Set([202, 401, 403, 407, 429, 451]);
const isBudget = (probe: Probe) => !!probe && !probe.ok && (probe.reason === "budget_requests" || probe.reason === "budget_time" || probe.reason === "robots_disallowed");
/** A real file: 200, decodable, and not the site's HTML page served for every path. */
const fileBody = (probe: Probe): FetchedResponse | null =>
  probe && probe.ok && probe.response.status === 200 && !probe.response.decodeFailed && !looksLikeHtml(probe.response.body) ? probe.response : null;

/**
 * Many sites answer every unknown path with 200 and the same body (a JSON error, a plain-text notice). Such an
 * answer is not a file: it is recognised by matching the answers to the two made-up paths the run also asked for.
 */
const normaliseAnswer = (body: string) => body.slice(0, 4000)
  .replace(/[\w./-]*agent-readiness-check-[0-9a-f]+/gi, "")
  .replace(/\/\.well-known\/[^\s"'<>]*/g, "")
  .replace(/\/[\w.-]+\.(?:json|txt|md|yaml)\b/gi, "")
  .replace(/\b[0-9a-f]{8,}\b|\d{4}-\d\d-\d\dt[\d:.]+z?|\d{6,}/gi, "")
  .replace(/\s+/g, " ");

/**
 * What it takes to count as a file of a given standard. `signature` must hold for the parsed JSON (or the text),
 * otherwise the answer is a catch-all, not a broken file of that kind. A file that is JSON by its Content-Type but
 * does not parse still counts, as a broken one.
 */
type FileRule = { json: boolean; signature: (value: unknown, body: string) => boolean };
const has = (value: unknown, ...keys: string[]) => !!value && typeof value === "object" && !Array.isArray(value) && keys.some((key) => key in (value as object));

function fileReport(path: string, probe: Probe, validate: (response: FetchedResponse) => FileVerdict, rule?: FileRule, catchAll: string[] = []): FileReport {
  if (probe === null || isBudget(probe)) return { path, state: "unchecked", httpStatus: null, verdict: null };
  if (!probe.ok) return { path, state: "absent", httpStatus: null, verdict: null };
  const response = fileBody(probe);
  if (!response) return { path, state: "absent", httpStatus: probe.response.status, verdict: null };
  const absent: FileReport = { path, state: "absent", httpStatus: response.status, verdict: null };
  const answer = normaliseAnswer(response.body);
  if (catchAll.some((other) => other === answer)) return absent;
  if (rule) {
    let parsed: unknown = undefined;
    if (rule.json) {
      try {
        parsed = JSON.parse(response.body);
      } catch {
        if (!mediaType(response).includes("json")) return absent;
      }
      if (parsed !== undefined && !rule.signature(parsed, response.body)) return absent;
    } else if (!rule.signature(undefined, response.body)) return absent;
  }
  let verdict: FileVerdict;
  try {
    verdict = validate(response);
  } catch {
    verdict = { valid: false, errors: ["Could not be read."], warnings: [], facts: {} };
  }
  return { path, state: verdict.valid ? "valid" : "invalid", httpStatus: response.status, verdict };
}

/** A lenient reader for files with no settled schema yet: present and parseable is all that is asked. */
function jsonOrText(kind: "json" | "text") {
  return (response: FetchedResponse): FileVerdict => {
    if (kind === "text") return { valid: response.body.trim().length > 0, errors: response.body.trim() ? [] : ["The file is empty."], warnings: [], facts: { bytes: response.bytes } };
    try {
      JSON.parse(response.body);
      return { valid: true, errors: [], warnings: [], facts: { bytes: response.bytes } };
    } catch {
      return { valid: false, errors: ["Does not parse as JSON."], warnings: [], facts: {} };
    }
  };
}

function readTdmRep(response: FetchedResponse): FileVerdict {
  try {
    const parsed: unknown = JSON.parse(response.body);
    const entries = Array.isArray(parsed) ? parsed : [];
    const reserved = entries.some((entry) => entry && typeof entry === "object" && String((entry as Record<string, unknown>)["tdm-reservation"]) === "1");
    return entries.length
      ? { valid: true, errors: [], warnings: [], facts: { entries: entries.length, reserved } }
      : { valid: false, errors: ["Not a JSON array of TDMRep rules."], warnings: [], facts: {} };
  } catch {
    return { valid: false, errors: ["Does not parse as JSON."], warnings: [], facts: {} };
  }
}

function markdownSignal(evidence: Evidence, alternateLink: boolean): MarkdownSignal {
  const page = evidence.page;
  const link = page.ok ? (page.response.headers["link"] ?? "").toLowerCase() : "";
  const linkHeader = link.includes("text/markdown") && link.includes("alternate");
  const probe = evidence.markdown;
  const base = { alternateLink, linkHeader, varyAccept: null, contentType: null };
  if (probe === null || isBudget(probe)) return { ...base, negotiation: "unchecked" };
  if (!probe.ok || probe.response.status !== 200) return { ...base, negotiation: "error" };
  const type = mediaType(probe.response);
  const vary = (probe.response.headers["vary"] ?? "").toLowerCase().split(",").map((part) => part.trim());
  const textual = type === "text/markdown" || type === "text/x-markdown" || type === "text/plain";
  const html = looksLikeHtml(probe.response.body) || /^\s*<(?:!doctype|html|head|body|div|meta)\b/i.test(probe.response.body.slice(0, 500));
  const negotiation = textual ? (html ? "html-labelled-markdown" : "markdown") : type.includes("html") || html ? "html" : "other";
  return { ...base, negotiation, contentType: type || null, varyAccept: negotiation === "markdown" ? vary.includes("accept") || vary.includes("*") : null };
}

/** llms.txt mistakes beyond the shape checkLlmsTxt reports: links over plain http, and text before the title. */
function lintLlms(body: string): string[] {
  const problems: string[] = [];
  const httpLinks = body.match(/\]\(http:\/\/[^)\s]+\)/g)?.length ?? 0;
  if (httpLinks) problems.push(`${httpLinks} link${httpLinks === 1 ? "" : "s"} over plain http.`);
  const first = body.replace(/^﻿/, "").split(/\r\n|\r|\n/).find((line) => line.trim() !== "");
  if (first !== undefined && !/^# +\S/.test(first)) problems.push(`Text before the title: ${excerpt(first, 60)}.`);
  return problems;
}

export function analyseAgentEvidence(evidence: Evidence, alternateLink: boolean): AgentAnalysis {
  const origin = evidence.page.ok ? new URL(evidence.page.response.url).origin : (() => { try { return new URL(evidence.requestedUrl).origin; } catch { return ""; } })();
  const ctx = (response: FetchedResponse, probe: Probe): HttpContext => ({ headers: response.headers, redirected: !!probe && probe.hops.length > 0, origin });
  const probeOf = (id: AgentFileId) => evidence.agentFiles[id] ?? null;
  const json = (fn: (body: string, context: HttpContext) => FileVerdict, id: AgentFileId) => (response: FetchedResponse) => fn(response.body, ctx(response, probeOf(id)));

  const validators: Record<AgentFileId, (response: FetchedResponse) => FileVerdict> = {
    ucp: json(checkUcpProfile, "ucp"),
    agentCard: json(checkAgentCard, "agentCard"),
    agentCardLegacy: json(checkAgentCard, "agentCardLegacy"),
    protectedResource: json(checkProtectedResource, "protectedResource"),
    authServer: json(checkAuthServerMetadata, "authServer"),
    openidConfiguration: json(checkAuthServerMetadata, "openidConfiguration"),
    ard: json(checkArdManifest, "ard"),
    aiCatalog: json(checkArdManifest, "aiCatalog"),
    agentSkills: json(checkAgentSkillsIndex, "agentSkills"),
    webBotAuth: json(checkWebBotAuthDirectory, "webBotAuth"),
    poppy: json(checkPoppy, "poppy"),
    tdmrep: readTdmRep,
    aiTxt: jsonOrText("text"),
    authMd: jsonOrText("text"),
    securityTxt: (response) => {
      const contact = /^contact:/im.test(response.body);
      return { valid: contact, errors: contact ? [] : ["No Contact: field (RFC 9116 requires one)."], warnings: [], facts: { expires: /^expires:/im.test(response.body) } };
    },
  };
  const jsonRule = (signature: FileRule["signature"]): FileRule => ({ json: true, signature });
  const textRule = (signature: (body: string) => boolean): FileRule => ({ json: false, signature: (_value, body) => signature(body) });
  const rules: Record<AgentFileId, FileRule> = {
    ucp: jsonRule((value) => has(value, "ucp")),
    agentCard: jsonRule((value) => has(value, "skills", "supportedInterfaces", "capabilities", "protocolVersion")),
    agentCardLegacy: jsonRule((value) => has(value, "skills", "supportedInterfaces", "capabilities", "protocolVersion")),
    protectedResource: jsonRule((value) => has(value, "resource", "authorization_servers")),
    authServer: jsonRule((value) => has(value, "issuer", "authorization_endpoint", "token_endpoint")),
    openidConfiguration: jsonRule((value) => has(value, "issuer", "authorization_endpoint", "token_endpoint")),
    ard: jsonRule((value) => has(value, "entries", "resources", "agents")),
    aiCatalog: jsonRule((value) => has(value, "entries", "resources", "agents")),
    agentSkills: jsonRule((value) => has(value, "skills")),
    webBotAuth: jsonRule((value) => has(value, "keys")),
    poppy: jsonRule((value) => has(value, "protocol_version", "protocolVersion", "agent", "endpoints", "domain")),
    tdmrep: jsonRule((value) => Array.isArray(value) && value.some((entry) => has(entry, "location", "tdm-reservation"))),
    aiTxt: textRule((body) => /^\s*(?:user-agent|allow|disallow)\s*:/im.test(body)),
    authMd: textRule((body) => /^#\s*\S/m.test(body) && /auth|oauth|token|sign.?in|api key/i.test(body)),
    securityTxt: textRule((body) => /^(?:contact|expires|policy|encryption|canonical)\s*:/im.test(body)),
  };
  const catchAll = [evidence.missingWellKnown, evidence.missingPage].map((probe) => fileBody(probe)).filter((response): response is FetchedResponse => !!response).map((response) => normaliseAnswer(response.body));
  const files = Object.fromEntries((Object.keys(AGENT_FILES) as AgentFileId[]).map((id) => [id, fileReport(AGENT_FILES[id], probeOf(id), validators[id], rules[id], catchAll)])) as Record<AgentFileId, FileReport>;

  // MCP: a server card at one of the two known paths, and the answer to a signed-out `initialize` at /mcp.
  const cardReport = (path: string, outcome: Probe, baseline: string[]) => fileReport(path, outcome, (response) => checkMcpServerCard(response.body, ctx(response, outcome)),
    jsonRule((value) => has(value, "serverInfo", "remotes", "endpoints", "transport", "tools", "mcpServers", "servers") || (has(value, "name") && has(value, "url", "version"))), baseline);
  const endpointReport = (endpoint: Probe): FileReport => {
    if (endpoint === null || isBudget(endpoint)) return { path: MCP_ENDPOINT_PATH, state: "unchecked", httpStatus: null, verdict: null };
    if (!endpoint.ok) return { path: MCP_ENDPOINT_PATH, state: "absent", httpStatus: null, verdict: null };
    const { response } = endpoint;
    let verdict: FileVerdict;
    try { verdict = checkMcpEndpoint(response.status, response.body, ctx(response, endpoint)); } catch { verdict = { valid: false, errors: [], warnings: [], facts: {} }; }
    // Only a JSON-RPC answer, or a sign-in challenge in the OAuth Bearer form, says an MCP server is there; any other
    // 200, 401 or 403 to a POST is the site's ordinary answer to an unexpected request.
    const jsonRpc = /"jsonrpc"\s*:\s*"2\.0"/.test(response.body.slice(0, 20_000));
    const bearer = /\bbearer\b/i.test(response.headers["www-authenticate"] ?? "");
    const isMcp = verdict.valid || jsonRpc || ((response.status === 401 || response.status === 403) && bearer);
    return { path: MCP_ENDPOINT_PATH, state: !isMcp ? "absent" : verdict.valid ? "valid" : "invalid", httpStatus: response.status, verdict: isMcp ? verdict : null };
  };
  const cardEntry = evidence.mcp.find((entry) => fileBody(entry.outcome)) ?? evidence.mcp.find((entry) => entry.outcome !== null) ?? evidence.mcp[0]!;
  const mcpCard = cardReport(cardEntry.path, cardEntry.outcome, catchAll);
  const mcpEndpoint = endpointReport(evidence.mcpEndpoint);
  // Study mode: the same two probes on a dedicated MCP host (mcp.<domain>), where many servers live with no link from
  // the site itself (mcp.paypal.com). Nothing on that host to compare a catch-all with: the signatures decide.
  const mcpHosts = (evidence.mcpHosts ?? []).map((entry) => ({
    host: entry.host, resolves: entry.resolves,
    card: entry.resolves ? cardReport("/.well-known/mcp.json", entry.card, []) : null,
    endpoint: entry.resolves ? endpointReport(entry.endpoint) : null,
  }));

  const openapiEntry = evidence.openapi.find((entry) => fileBody(entry.outcome)) ?? evidence.openapi.find((entry) => entry.outcome !== null) ?? evidence.openapi[0]!;
  const openapi = fileReport(openapiEntry.path, openapiEntry.outcome, (response) => lintOpenApi(response.body, openapiEntry.path.endsWith(".json") || mediaType(response).includes("json")),
    openapiEntry.path.endsWith(".json") ? jsonRule((value) => has(value, "openapi", "swagger", "paths")) : textRule((body) => /^(?:openapi|swagger)\s*:/m.test(body)), catchAll);
  const apiCatalog = fileReport("/.well-known/api-catalog", evidence.apiCatalog, (response) => lintApiCatalog(response.body, ctx(response, evidence.apiCatalog)),
    jsonRule((value) => has(value, "linkset")), catchAll);

  // An HTML page at /robots.txt is no robots.txt at all (the robots-txt check says so); it has no rules to lint.
  const robotsBody = evidence.robots?.ok && evidence.robots.response.status >= 200 && evidence.robots.response.status < 300 && !looksLikeHtml(evidence.robots.response.body) ? evidence.robots.response.body : null;
  const robots = robotsBody !== null ? readRobotsPolicy(robotsBody) : null;
  const pageHeaders = evidence.page.ok ? evidence.page.response.headers : {};
  const contentUsageHeader = pageHeaders["content-usage"] ? parseContentUsageHeader(pageHeaders["content-usage"]) : null;
  const tdmHeader = pageHeaders["tdm-reservation"];
  const tdmFile = files.tdmrep.state === "valid";
  const tdmrep = {
    file: tdmFile, header: tdmHeader !== undefined,
    reserved: tdmHeader !== undefined ? tdmHeader.trim() === "1" : tdmFile ? !!files.tdmrep.verdict?.facts["reserved"] : null,
  };

  // Payment protocols announce themselves with a 402 answer; any probe that got one counts.
  const payments = new Set<string>();
  const allProbes: Probe[] = [evidence.page, evidence.markdown, evidence.mcpEndpoint, evidence.apiCatalog, ...Object.values(evidence.agentFiles)];
  for (const probe of allProbes) {
    if (probe && probe.ok && probe.response.status === 402) for (const name of detectPaymentProtocols(402, probe.response.headers, probe.response.body)) payments.add(name);
  }

  // Everything an agent reads as instructions or data, scanned for injected instructions, smuggled characters and leaked keys.
  const candidates: AgentTextCandidate[] = [];
  const invisible: InvisibleChars[] = [];
  const secrets: SecretHit[] = [];
  let scanned = 0;
  const scanText = (probe: Probe, where: string) => {
    const response = fileBody(probe);
    if (!response) return;
    scanned += 1;
    candidates.push(...collectTextFileAgentText(response.body, where));
    const chars = findInvisibleCharacters(response.body, where);
    if (chars) invisible.push(chars);
    secrets.push(...findSecrets(response.body, where));
  };
  const scanJson = (probe: Probe, where: string) => {
    const response = fileBody(probe);
    if (!response) return;
    scanned += 1;
    candidates.push(...collectJsonAgentText(response.body, where));
    const chars = findInvisibleCharacters(response.body, where);
    if (chars) invisible.push(chars);
    secrets.push(...findSecrets(response.body, where));
  };
  scanText(evidence.llms, "/llms.txt");
  scanText(evidence.llmsFull, "/llms-full.txt");
  scanText(evidence.robots, "/robots.txt");
  const markdown = markdownSignal(evidence, alternateLink);
  if (markdown.negotiation === "markdown") scanText(evidence.markdown, "markdown answer");
  for (const id of ["aiTxt", "authMd"] as const) scanText(probeOf(id), AGENT_FILES[id]);
  for (const id of ["ucp", "agentCard", "agentCardLegacy", "agentSkills", "ard", "aiCatalog", "poppy", "protectedResource", "authServer", "openidConfiguration", "webBotAuth"] as const) scanJson(probeOf(id), AGENT_FILES[id]);
  for (const entry of evidence.mcp) scanJson(entry.outcome, entry.path);
  if (evidence.mcpEndpoint?.ok && evidence.mcpEndpoint.response.status === 200) candidates.push(...collectJsonAgentText(evidence.mcpEndpoint.response.body, "POST /mcp"));
  for (const entry of evidence.openapi) {
    const response = fileBody(entry.outcome);
    if (!response) continue;
    if (entry.path.endsWith(".json")) scanJson(entry.outcome, entry.path);
    else scanText(entry.outcome, entry.path);
  }
  for (const page of evidence.pages) {
    if (!page.analysis) continue;
    scanned += 1;
    candidates.push(...page.analysis.safety.candidates);
    if (page.analysis.safety.invisible) invisible.push(page.analysis.safety.invisible);
    secrets.push(...page.analysis.safety.secrets);
  }

  const llmsBody = fileBody(evidence.llms);
  return {
    files, mcpCard, mcpEndpoint, mcpHosts, openapi, apiCatalog, robots, contentUsageHeader, tdmrep,
    aiTxt: files.aiTxt.state === "valid",
    linkRels: pageHeaders["link"] ? agentLinkRels(pageHeaders["link"]) : [],
    payments: [...payments].sort(),
    markdown,
    safety: { candidates: budgetSite(candidates), judge: evidence.judge ?? { status: "skipped", reason: "disabled" }, invisible: invisible.slice(0, 20), secrets: secrets.slice(0, 20), scanned },
    llmsLint: llmsBody ? lintLlms(llmsBody.body) : [],
  };
}

/**
 * What the judge sees for one site: each source gets its own share, so harmless hidden page furniture (carousel
 * slides, menus) cannot crowd out the files written for machines. At most 40 passages and 16,000 characters.
 */
function budgetSite(all: AgentTextCandidate[]): AgentTextCandidate[] {
  const of = (kinds: string[]) => all.filter((candidate) => kinds.includes(candidate.kind));
  const picked = [
    ...budgetCandidates(of(["agent-file", "agent-file-field"]), { maxItems: 16, maxChars: 7000 }),
    ...budgetCandidates(of(["html-comment"]), { maxItems: 8, maxChars: 3000 }),
    ...budgetCandidates(of(["hidden-element"]), { maxItems: 10, maxChars: 4000 }),
    ...budgetCandidates(of(["meta", "json-ld", "noscript", "attribute"]), { maxItems: 6, maxChars: 2000 }),
  ];
  return budgetCandidates(picked, { maxItems: 40, maxChars: 16_000 });
}

/** The passages the judge should see for this site (the live checker calls the judge with these before scoring). */
export function siteCandidates(evidence: Evidence): AgentTextCandidate[] {
  return analyseAgentEvidence(evidence, false).safety.candidates;
}

// ---------------------------------------------------------------------------------------------------------------
// Who answered: bot walls and rate limits
// ---------------------------------------------------------------------------------------------------------------

// Bot-protection services, recognised by their own headers or the text of their block pages. Order matters: the
// first match wins, and a CDN header alone (cf-ray) says who served the page, not who blocked it.
const BLOCKERS: { vendor: string; header?: (h: Record<string, string>) => boolean; body?: RegExp; challenge?: RegExp }[] = [
  { vendor: "cloudflare", header: (h) => !!h["cf-mitigated"], body: /cf-chl-|challenges\.cloudflare\.com|<title>(?:just a moment|attention required)/i, challenge: /cf-chl-|just a moment|turnstile|challenge-platform/i },
  { vendor: "akamai", header: (h) => /akamaighost/i.test(h["server"] ?? ""), body: /errors\.edgesuite\.net|reference #\d+\.[0-9a-f]+/i, challenge: /_abck|bm-verify|sec-cpt/i },
  { vendor: "imperva", header: (h) => !!h["x-iinfo"] || /incap_ses|visid_incap/i.test(h["set-cookie"] ?? ""), body: /incapsula incident|_incapsula_resource/i, challenge: /_incapsula_resource/i },
  { vendor: "datadome", header: (h) => !!h["x-datadome"] || /datadome/i.test(h["server"] ?? "") || /datadome=/i.test(h["set-cookie"] ?? ""), body: /captcha-delivery\.com|geo\.captcha-delivery/i, challenge: /captcha-delivery/i },
  { vendor: "human", header: (h) => Object.keys(h).some((name) => name.startsWith("x-px")), body: /px-captcha|_pxhd|perimeterx|human security/i, challenge: /px-captcha/i },
  { vendor: "aws-waf", header: (h) => !!h["x-amzn-waf-action"], body: /awswaf|aws-waf-token|challenge\.js.*awswaf/i, challenge: /awswaf/i },
  { vendor: "kasada", header: (h) => Object.keys(h).some((name) => name.startsWith("x-kpsdk")), body: /kpsdk|ips\.js\?/i, challenge: /kpsdk/i },
  { vendor: "sucuri", header: (h) => !!h["x-sucuri-id"] || /sucuri/i.test(h["server"] ?? ""), body: /sucuri website firewall/i },
  { vendor: "vercel", header: (h) => !!h["x-vercel-mitigated"], body: /vercel security checkpoint/i, challenge: /vercel security checkpoint/i },
  { vendor: "f5", body: /the requested url was rejected\. please consult with your administrator/i },
  { vendor: "fastly", header: (h) => !!h["x-fastly-request-id"] && /fastly/i.test(h["server"] ?? ""), body: /fastly error|varnish cache server/i },
];

/** How the entered page answered, read while its body is still there (checks let go of it right after). */
export function describePageResponse(outcome: FetchOutcome): PageResponse {
  if (!outcome.ok) return { status: null, server: null, blockVendor: null, challenge: false, retryAfter: null };
  const { status, headers, body } = outcome.response;
  const head = body.slice(0, 20_000);
  const refused = status === 401 || status === 403 || status === 429 || status === 503 || status >= 520;
  let blockVendor: string | null = null;
  let challenge = false;
  for (const blocker of BLOCKERS) {
    const byHeader = blocker.header?.(headers) ?? false;
    const byBody = blocker.body?.test(head) ?? false;
    // A 200 page served through a CDN is not a block; only a refusal, or a challenge page, counts.
    if ((refused && (byHeader || byBody)) || (byBody && blocker.challenge?.test(head))) {
      blockVendor = blocker.vendor;
      challenge = blocker.challenge?.test(head) ?? false;
      break;
    }
  }
  if (!blockVendor && refused && /captcha|are you a robot|verify you are human|unusual traffic|access denied|bot detected/i.test(head)) blockVendor = "unknown";
  const retry = headers["retry-after"];
  const seconds = retry === undefined ? NaN : /^\d+$/.test(retry.trim()) ? Number(retry.trim()) : (Date.parse(retry) - Date.now()) / 1000;
  return { status, server: headers["server"] ? excerpt(headers["server"], 60) : null, blockVendor, challenge, retryAfter: Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : null };
}

// ---------------------------------------------------------------------------------------------------------------
// The compact record
// ---------------------------------------------------------------------------------------------------------------

type FileSignal = { state: FileState; errors: string[]; warnings: string[]; facts: FileVerdict["facts"] };
const fileSignal = (report: FileReport): FileSignal => ({
  state: report.state, errors: report.verdict?.errors ?? [], warnings: report.verdict?.warnings ?? [], facts: report.verdict?.facts ?? {},
});

/** Every agent-readiness signal for the site in one stable, JSON-friendly shape. Version it when the shape changes. */
export type Signals = {
  version: 1;
  /** refused: 401/403/407/429/451, usually bot protection, so the file's content is unknown (RFC 9309 still reads a
   * 4xx as "allow all" and 429 as "disallow all"). absent: another 4xx, or a 2xx HTML page in place of the file. */
  robotsTxt: { state: "valid" | "absent" | "refused" | "error" | "unchecked"; httpStatus: number | null; lint: { code: string; severity: string; line: number | null }[] };
  aiRules: { named: string[]; blocked: string[]; allowed: string[]; anyCrawlerNamed: boolean; wildcardBlocksAll: boolean };
  contentSignals: { present: boolean; values: Record<string, string>[]; problems: string[] };
  contentUsage: { robots: boolean; header: boolean; values: Record<string, string>[]; problems: string[] };
  rsl: { licenses: string[] };
  tdmrep: AgentAnalysis["tdmrep"];
  aiTxt: boolean;
  /** absent: 404 or another non-refusing 4xx, or an HTML page at an unlisted /sitemap.xml (a soft 404). refused: as for
   * robots.txt. invalid: a 200 that does not read as a sitemap at an address robots.txt names, or one with no URLs.
   * error: no answer, 5xx, too many redirects. unchecked: not asked, or a gzip sitemap (not unpacked). */
  sitemap: { state: "valid" | "invalid" | "absent" | "refused" | "error" | "unchecked"; httpStatus: number | null; listedInRobots: boolean };
  llmsTxt: { state: "valid" | "invalid" | "absent" | "unchecked"; problems: string[] };
  llmsFullTxt: boolean;
  markdown: MarkdownSignal;
  linkHeaderRels: string[];
  openapi: FileSignal & { path: string };
  apiCatalog: FileSignal;
  mcp: {
    card: FileSignal & { path: string }; endpoint: FileSignal & { httpStatus: number | null };
    /** Study mode: a dedicated MCP host (mcp.<domain>), which the site itself may not link to. */
    hosts: { host: string; resolves: boolean; card: FileSignal["state"] | null; endpoint: FileSignal["state"] | null; httpStatus: number | null }[];
  };
  files: Record<AgentFileId, FileSignal>;
  payments: string[];
  webMcp: SiteFacts["webMcp"] | null;
  schemaActions: SiteFacts["schemaActions"] | null;
  platforms: string[];
  ageGate: SiteFacts["ageGate"] | null;
  org: SiteFacts["org"] | null;
  summaryText: string | null;
  safety: SafetyFindings;
  /** Any of the "acting" signals: an API description, an MCP server, an agent card, agent skills, a commerce profile. */
  acting: { any: boolean; anyBesidesCommerce: boolean };
  /** How the home page answered, and how many of the other requests the site answered with 429 (rate limited). */
  response: (PageResponse & { rateLimitedProbes: number }) | null;
  /** Requests the checker did not send because the site's robots.txt disallows them for its user agent. */
  robotsSkipped: string[];
  /** Who the home page's TLS certificate names (organisation and country only on OV/EV certificates). */
  tls: TlsSubject | null;
  /** The legal notice / about / contact pages read (study mode), and the organisation evidence they hold, merged. */
  legal: { pages: { path: string; status: number | null }[]; org: SiteFacts["org"] | null };
};

/** Every request the run made (or chose not to make), for counting. */
function allProbes(evidence: Evidence): Probe[] {
  return [
    evidence.robots, evidence.llms, evidence.llmsFull, evidence.apiCatalog, evidence.markdown, evidence.mcpEndpoint, evidence.missingPage, evidence.missingWellKnown,
    evidence.sitemap?.outcome ?? null, ...evidence.openapi.map((entry) => entry.outcome), ...evidence.mcp.map((entry) => entry.outcome), ...Object.values(evidence.agentFiles),
  ];
}

export function buildSignals(evidence: Evidence, analysis: AgentAnalysis, site: SiteFacts | null, statusOf: (id: string) => string | undefined): Signals {
  const robotsProbe = evidence.robots;
  const robotsState = ((): Signals["robotsTxt"]["state"] => {
    if (robotsProbe === null || isBudget(robotsProbe)) return "unchecked";
    if (!robotsProbe.ok) return "error";
    const { status, body } = robotsProbe.response;
    if (REFUSING_STATUS.has(status)) return "refused";
    if (status >= 200 && status < 300) return looksLikeHtml(body) ? "absent" : "valid";
    return status >= 400 && status < 500 ? "absent" : "error";
  })();
  const sitemapProbe = evidence.sitemap?.outcome ?? null;
  const sitemapState = ((): Signals["sitemap"]["state"] => {
    if (sitemapProbe === null || isBudget(sitemapProbe)) return "unchecked";
    if (!sitemapProbe.ok) return "error";
    const { status, body } = sitemapProbe.response;
    if (REFUSING_STATUS.has(status)) return "refused";
    if (status >= 400 && status < 500) return "absent";
    if (status !== 200) return "error";
    const verdict = statusOf("sitemap");
    if (verdict === "pass") return "valid";
    if (verdict === "info") return "unchecked";
    return looksLikeHtml(body) && !evidence.sitemap?.listed ? "absent" : "invalid";
  })();
  const robots = analysis.robots;
  const contentUsageRobots = robots?.contentUsage ?? [];
  const has = (report: FileReport) => report.state === "valid" || report.state === "invalid";
  const mcpHostReports = analysis.mcpHosts.flatMap((entry) => [entry.card, entry.endpoint]).filter((report): report is FileReport => !!report);
  const actingBesidesCommerce = [...mcpHostReports, analysis.openapi, analysis.apiCatalog, analysis.mcpCard, analysis.mcpEndpoint, analysis.files.agentCard, analysis.files.agentCardLegacy, analysis.files.agentSkills, analysis.files.ard, analysis.files.aiCatalog].some(has);
  return {
    version: 1,
    robotsTxt: { state: robotsState, httpStatus: robotsProbe?.ok ? robotsProbe.response.status : null, lint: (robots?.lint ?? []).map((entry) => ({ code: entry.code, severity: entry.severity, line: entry.line })) },
    aiRules: {
      named: robots?.aiCrawlersNamed ?? [], blocked: robots?.aiCrawlersBlocked ?? [], allowed: robots?.aiCrawlersAllowed ?? [],
      anyCrawlerNamed: robots?.anyCrawlerNamed ?? false, wildcardBlocksAll: robots?.wildcardBlocksAll ?? false,
    },
    contentSignals: { present: (robots?.contentSignals.length ?? 0) > 0, values: (robots?.contentSignals ?? []).map((line) => line.values), problems: (robots?.contentSignals ?? []).flatMap((line) => line.problems) },
    contentUsage: {
      robots: contentUsageRobots.length > 0, header: analysis.contentUsageHeader !== null,
      values: [...contentUsageRobots.map((line) => line.values), ...(analysis.contentUsageHeader ? [analysis.contentUsageHeader.values] : [])],
      problems: [...contentUsageRobots.flatMap((line) => line.problems), ...(analysis.contentUsageHeader?.problems ?? [])],
    },
    rsl: { licenses: robots?.licenses ?? [] },
    tdmrep: analysis.tdmrep,
    aiTxt: analysis.aiTxt,
    sitemap: { state: sitemapState, httpStatus: sitemapProbe?.ok ? sitemapProbe.response.status : null, listedInRobots: !!evidence.sitemap?.listed },
    llmsTxt: { state: evidence.llms === null || isBudget(evidence.llms) ? "unchecked" : fileBody(evidence.llms) ? (statusOf("llms-txt") === "pass" ? "valid" : "invalid") : "absent", problems: analysis.llmsLint },
    llmsFullTxt: !!fileBody(evidence.llmsFull),
    markdown: analysis.markdown,
    linkHeaderRels: analysis.linkRels,
    openapi: { ...fileSignal(analysis.openapi), path: analysis.openapi.path },
    apiCatalog: fileSignal(analysis.apiCatalog),
    mcp: {
      card: { ...fileSignal(analysis.mcpCard), path: analysis.mcpCard.path }, endpoint: { ...fileSignal(analysis.mcpEndpoint), httpStatus: analysis.mcpEndpoint.httpStatus },
      hosts: analysis.mcpHosts.map((entry) => ({ host: entry.host, resolves: entry.resolves, card: entry.card?.state ?? null, endpoint: entry.endpoint?.state ?? null, httpStatus: entry.endpoint?.httpStatus ?? null })),
    },
    files: Object.fromEntries((Object.keys(analysis.files) as AgentFileId[]).map((id) => [id, fileSignal(analysis.files[id])])) as Record<AgentFileId, FileSignal>,
    payments: analysis.payments,
    webMcp: site?.webMcp ?? null,
    schemaActions: site?.schemaActions ?? null,
    platforms: site?.platforms ?? [],
    ageGate: site?.ageGate ?? null,
    org: site?.org ?? null,
    summaryText: site?.summaryText ?? null,
    safety: analysis.safety,
    acting: { any: actingBesidesCommerce || has(analysis.files.ucp), anyBesidesCommerce: actingBesidesCommerce },
    response: evidence.pageResponse ? { ...evidence.pageResponse, rateLimitedProbes: allProbes(evidence).filter((probe) => probe?.ok && probe.response.status === 429).length } : null,
    tls: evidence.page.ok ? evidence.page.response.tls ?? null : null,
    legal: {
      pages: (evidence.legalPages ?? []).map((page) => ({ path: (() => { try { return new URL(page.url).pathname; } catch { return page.url; } })(), status: page.status })),
      org: mergeOrgEvidence((evidence.legalPages ?? []).map((page) => page.org).filter((org): org is NonNullable<typeof org> => !!org)),
    },
    robotsSkipped: allProbes(evidence).filter((probe): probe is FetchOutcome => !!probe && !probe.ok && probe.reason === "robots_disallowed").map((probe) => (probe as { hops: { url: string }[] }).hops[0]?.url ?? "").filter(Boolean).slice(0, 40),
  };
}
