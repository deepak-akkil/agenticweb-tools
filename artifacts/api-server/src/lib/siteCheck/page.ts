import { buildActionability, type Actionability } from "./a11y";
import { parseDom } from "./dom";
import { extractHtml, type HtmlFacts } from "./html";
import { collectHtmlAgentText, findInvisibleCharacters, findSecrets, type AgentTextCandidate, type InvisibleChars, type SecretHit } from "./injection";
import { pageLinks } from "./sampling";
import { detectAgeGate, detectPlatforms, detectWebMcp, extractOrgEvidence, pageSummaryText, schemaActions, type AgeGate, type OrgEvidence } from "./siteFacts";
import { CHARS_PER_TOKEN, measureTokens, type PageTokens } from "./tokens";

// Everything the checker learns from one page's HTML, worked out once, so the HTML itself can be let go straight
// after: a check holds on to these facts, not to megabytes of markup.

/** What the entered page says about the site as a whole: platform, age gate, agent features in the HTML, and evidence of who runs it. */
export type SiteFacts = {
  platforms: string[];
  ageGate: AgeGate;
  webMcp: { imperative: boolean; declarativeForms: number; toolNames: string[] };
  schemaActions: { actions: string[]; searchTemplate: boolean };
  org: OrgEvidence;
  summaryText: string;
};

export type PageAnalysis = {
  facts: HtmlFacts;
  tokens: PageTokens;
  actionability: Actionability;
  /** Where the page links to, resolved; used to choose more pages when the site has no sitemap. */
  links: string[];
  /** The HTML was too large or too deeply nested to read to the end, so counts may be low. */
  truncated: boolean;
  /** Text an agent reads that a person does not see (for the prompt-injection judge), invisible-character smuggling, and published credentials. */
  safety: { candidates: AgentTextCandidate[]; invisible: InvisibleChars | null; secrets: SecretHit[] };
  /** Only for the entered page. */
  site: SiteFacts | null;
};

// Maps keys are meant to sit in pages (they are locked to a referrer), so a Google API key in HTML is not a leak.
const PAGE_SAFE_SECRETS = /google/i;

export function analysePage(html: string, pageUrl: string, options: { headers?: Record<string, string>; siteFacts?: boolean } = {}): PageAnalysis {
  const facts = extractHtml(html);
  const dom = parseDom(html);
  const tokens = measureTokens(html, dom, facts.markdownAlternates.length > 0);
  const actionability = buildActionability(html, dom, pageUrl, tokens.visibleTokens * CHARS_PER_TOKEN);
  let where = "/";
  try { where = new URL(pageUrl).pathname || "/"; } catch { /* keep "/" */ }
  const safety = {
    candidates: collectHtmlAgentText(html, dom, where),
    invisible: findInvisibleCharacters(html, where),
    secrets: findSecrets(html, where).filter((hit) => !PAGE_SAFE_SECRETS.test(hit.kind)),
  };
  const headers = options.headers ?? {};
  const site: SiteFacts | null = options.siteFacts
    ? {
      platforms: detectPlatforms(headers, html),
      ageGate: detectAgeGate(html, headers),
      webMcp: detectWebMcp(html),
      schemaActions: schemaActions(html),
      org: extractOrgEvidence(html),
      summaryText: pageSummaryText(html),
    }
    : null;
  return { facts, tokens, actionability, links: pageLinks(dom, pageUrl), truncated: dom.truncated, safety, site };
}
