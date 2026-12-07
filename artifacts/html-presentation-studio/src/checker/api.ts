// The Agent-Readiness Checker API (/api/site-checks), called through the same fetch wrapper as the generated client,
// so errors have the same shape (ApiError with `status`, `data` and `headers`) and pollFormat's apiErrorMessage reads
// them. Written by hand: this endpoint is not in the generated client yet. Once customFetch is exported from
// @workspace/api-client-react, the relative import below can become a package import.
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'info';
export type DimensionId = 'access' | 'readability' | 'actionability';
export type CheckGroupId =
  | 'crawl' | 'discovery' | 'policy' | 'errors' | 'delivery'
  | 'content' | 'tokens' | 'structured' | 'safety'
  | 'controls' | 'structure' | 'barriers' | 'protocols';

export type SiteCheck = {
  id: string;
  group: CheckGroupId;
  dimension: DimensionId;
  label: string;
  status: CheckStatus;
  /** What a pass is worth in the score; 0 for checks that only inform. */
  weight: number;
  /** The share of the weight earned, 0 to 1; for a page-level check the mean over the sampled pages. null when not scored. */
  points: number | null;
  /** "site": made once. "page": made on every sampled page and rolled up. */
  scope: 'site' | 'page';
  /** For page-level checks: pages with a warning or a fail, out of the pages the check could be made on. */
  pages: { affected: number; checked: number; examples: string[] } | null;
  detail: string;
  /** What to change, or null when there is nothing to fix. */
  fix: string | null;
};

export type SiteCheckGroup = { id: CheckGroupId; dimension: DimensionId; label: string; score: number | null; pass: number; warn: number; fail: number; info: number };
export type SiteDimension = { id: DimensionId; label: string; score: number | null; weight: number; summary: string; pass: number; warn: number; fail: number; info: number };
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

export type TokenParts = { main: number; boilerplate: number; markup: number; scripts: number; styles: number };
export type PageTokens = {
  rawTokens: number;
  visibleTokens: number;
  mainTokens: number;
  /** Five parts that add up to rawTokens. */
  parts: TokenParts;
  contentSharePercent: number;
  main: { method: 'main' | 'role-main' | 'article' | 'density' | 'none'; startsAtToken: number | null; startsWithin: 2000 | 8000 | 32000 | null };
  markdown: { offered: boolean; estimatedTokens: number; savingTokens: number; savingPercent: number };
  summary: string;
};

export type Offender = { kind: string; snippet: string; fix: string };
export type OutlineLine = { depth: number; role: string; name: string | null };
export type Actionability = {
  counts: { controls: number; named: number; unnamed: number; weakNames: number; links: number; buttons: number; fields: number; landmarks: number; headings: number };
  summary: string;
  landmarks: { main: boolean; navigation: boolean; banner: boolean; contentinfo: boolean };
  headings: { h1: number; skippedLevels: number };
  skipLink: boolean;
  duplicateNames: { name: string; role: string; count: number }[];
  clickTargets: { fakeButtons: number; deadLinks: number };
  forms: { forms: number; fields: number; unlabelled: number; missingAutocomplete: number; withoutSubmit: number; mistyped: number; wellTyped: number };
  barriers: { captcha: string[]; captchaWidget: boolean; loginWall: boolean; consent: string[]; canvases: number; foreignFrames: number };
  offenders: Offender[];
  offenderCount: number;
  outline: OutlineLine[];
  truncated: boolean;
};

export type PageFinding = { id: string; status: CheckStatus; detail: string };
export type PageReport = {
  url: string;
  path: string;
  source: 'entered' | 'sitemap' | 'link';
  status: number | null;
  error: string | null;
  score: number | null;
  summary: string | null;
  findings: PageFinding[];
  tokens: PageTokens | null;
  actionability: Actionability | null;
};

export type BotVerdict = {
  name: string;
  operator: string;
  purpose: 'search' | 'assistant' | 'training';
  allowed: boolean;
  /** The robots.txt group that applied: the bot's own name, "*", or null. */
  group: string | null;
  /** The robots.txt line that decided it, or null. */
  rule: string | null;
};

export type AgentFileId =
  | 'ucp' | 'agentCard' | 'agentCardLegacy' | 'protectedResource' | 'authServer' | 'openidConfiguration' | 'ard' | 'aiCatalog'
  | 'agentSkills' | 'webBotAuth' | 'poppy' | 'tdmrep' | 'aiTxt' | 'authMd' | 'securityTxt';
/** valid / invalid: published, and it follows (or breaks) its standard. absent: the site answered and there is no such file. unchecked: not fetched. */
export type FileState = 'valid' | 'invalid' | 'absent' | 'unchecked';
export type FileSignal = { state: FileState; errors: string[]; warnings: string[]; facts: Record<string, unknown> };
/** Text an agent reads but a person does not see, gathered by fixed rules for the prompt-injection judge. */
export type AgentTextCandidate = { where: string; kind: string; text: string; chars: number; hash: string };
export type JudgedItem = {
  where: string;
  kind: string;
  hash: string;
  verdict: 'benign' | 'suspicious' | 'injection';
  category: string;
  reason: string;
  excerpt: string;
};
/** The LLM judge's verdicts on those passages, or why there are none. */
export type JudgeOutcome =
  | { status: 'judged'; model: string; version: string; items: JudgedItem[] }
  | { status: 'skipped'; reason: 'no-candidates' | 'disabled' }
  | { status: 'error'; model: string; reason: string };
export type InvisibleChars = { where: string; tagChars: number; bidiControls: number; zeroWidth: number; variationSelectors: number; decodedTagText: string | null };
export type SecretHit = { where: string; kind: string; excerpt: string };

/**
 * Every agent-readiness signal for the site in one compact record (the server's `Signals` type in
 * api-server/src/lib/siteCheck/signals.ts). Typed here only as far as the page reads it.
 */
export type SiteSignals = {
  version: number;
  robotsTxt: { state: 'valid' | 'absent' | 'refused' | 'error' | 'unchecked'; httpStatus: number | null; lint: { code: string; severity: string; line: number | null }[] };
  aiRules: { named: string[]; blocked: string[]; allowed: string[]; anyCrawlerNamed: boolean; wildcardBlocksAll: boolean };
  contentSignals: { present: boolean; values: Record<string, string>[]; problems: string[] };
  contentUsage: { robots: boolean; header: boolean; values: Record<string, string>[]; problems: string[] };
  rsl: { licenses: string[] };
  tdmrep: { file: boolean; header: boolean; reserved: boolean | null };
  aiTxt: boolean;
  sitemap: { state: FileState | 'refused' | 'error'; httpStatus: number | null; listedInRobots: boolean };
  tls?: { subjectOrg: string | null; subjectCountry: string | null; subjectLocality: string | null; subjectState: string | null; jurisdictionCountry: string | null; businessCategory: string | null; issuerOrg: string | null } | null;
  llmsTxt: { state: FileState; problems: string[] };
  llmsFullTxt: boolean;
  markdown: {
    alternateLink: boolean;
    linkHeader: boolean;
    negotiation: 'markdown' | 'html-labelled-markdown' | 'html' | 'other' | 'error' | 'unchecked';
    varyAccept: boolean | null;
    contentType: string | null;
  };
  linkHeaderRels: string[];
  openapi: FileSignal & { path: string };
  apiCatalog: FileSignal;
  mcp: { card: FileSignal & { path: string }; endpoint: FileSignal & { httpStatus: number | null } };
  files: Record<AgentFileId, FileSignal>;
  payments: string[];
  webMcp: { imperative: boolean; declarativeForms: number; toolNames: string[] } | null;
  schemaActions: { actions: string[]; searchTemplate: boolean } | null;
  platforms: string[];
  ageGate: { rtaLabel: boolean; adultRating: boolean; ageGateText: boolean; ageVerificationVendor: string | null; restrictedThemes: string[] } | null;
  org: Record<string, unknown> | null;
  summaryText: string | null;
  safety: { candidates: AgentTextCandidate[]; judge: JudgeOutcome; invisible: InvisibleChars[]; secrets: SecretHit[]; scanned: number };
  acting: { any: boolean; anyBesidesCommerce: boolean };
};

export type SiteReport = {
  url: string;
  finalUrl: string | null;
  checkedAt: string;
  durationMs: number;
  /** The overall score. */
  score: number;
  scores: { overall: number; access: number | null; readability: number | null; actionability: number | null };
  formula: string;
  dimensions: SiteDimension[];
  groups: SiteCheckGroup[];
  topFixes: TopFix[];
  checks: SiteCheck[];
  pages: PageReport[];
  sampling: { source: 'sitemap' | 'links' | 'none'; candidates: number; sampled: number; skipped: number; max: number };
  tokens: { approximation: string; pages: number; rawTokens: number; mainTokens: number; contentSharePercent: number; summary: string } | null;
  actionability: { pages: number; controls: number; named: number; summary: string; note: string } | null;
  bots: BotVerdict[];
  redirects: { url: string; status: number }[];
  requests: { used: number; max: number };
  limits: string[];
  userAgent: string;
  /** Every agent-readiness signal in one compact record. Optional: a report from an older server has none. */
  signals?: SiteSignals;
};

/**
 * Runs one check. Fetching stops after 40 seconds or 45 requests, and the prompt-injection judge can add some seconds
 * after that; pass a signal to give up when the page is left.
 * Only the origin is sent as the referrer: this page's own address carries the checked URL (/check?url=…), and the
 * API's private request log keeps the Referer header, so the full address would put the checked URL in that log.
 */
export const runSiteCheck = (url: string, signal?: AbortSignal) =>
  customFetch<SiteReport>('/api/site-checks', { method: 'POST', body: JSON.stringify({ url }), signal, referrerPolicy: 'origin' });
