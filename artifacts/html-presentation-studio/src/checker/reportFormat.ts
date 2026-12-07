import type { CheckStatus, DimensionId, PageReport, PageTokens, SiteReport, TokenParts } from './api';

// Pure helpers for the /check page: the address field, the shareable link, the token bar and the Markdown copy of a
// report.

export const STATUS_LABEL: Record<CheckStatus, string> = { pass: 'Pass', warn: 'Warning', fail: 'Fail', info: 'Info' };
export const DIMENSION_LABEL: Record<DimensionId, string> = { access: 'Access', readability: 'Readability', actionability: 'Actionability' };
export const TOKEN_NOTE = 'Tokens are estimated as characters ÷ 4.';
export const NOT_A_PREDICTION = 'These scores measure whether agents can fetch, read and use the site. They are not a prediction of ranking or of being cited.';

/** The address as the API should get it: trimmed, and read as https when no scheme was typed ("example.com"). */
export function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** A link that reopens /check and runs the same address again: `{origin}{base}/check?url=…`. */
export function shareLink(origin: string, base: string, url: string): string {
  return `${origin}${base.replace(/\/$/, '')}/check?url=${encodeURIComponent(url)}`;
}

const STATUS_ORDER: Record<CheckStatus, number> = { fail: 0, warn: 1, info: 2, pass: 3 };

/** Worst first: fails, then warnings, then info, then passes; within each, the heaviest checks first. */
export function worstFirst<T extends { status: CheckStatus; weight: number }>(checks: T[]): T[] {
  return [...checks].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.weight - a.weight);
}

/** What to fix, in order: every fail, then every warning. */
export const toFix = <T extends { status: CheckStatus; weight: number }>(checks: T[]) =>
  worstFirst(checks.filter(check => check.status === 'fail' || check.status === 'warn'));

/** One word for a score, shown next to the number so the number is not the only signal. */
export function scoreVerdict(score: number): string {
  if (score >= 85) return 'Ready for agents';
  if (score >= 65) return 'Mostly ready';
  if (score >= 40) return 'Needs work';
  return 'Hard for agents to use';
}

// The five parts of a page's download, in the order they are drawn and listed.
export const TOKEN_PARTS: { id: keyof TokenParts; label: string }[] = [
  { id: 'main', label: 'Main content' },
  { id: 'boilerplate', label: 'Navigation and other text' },
  { id: 'markup', label: 'Markup' },
  { id: 'scripts', label: 'Inline scripts and JSON' },
  { id: 'styles', label: 'Inline styles and SVG' },
];

export type BarSegment = { id: keyof TokenParts; label: string; tokens: number; percent: number };

/** The segments of a page's token bar: whole percentages that add up to 100 (largest remainders get the spare points). */
export function tokenBar(tokens: Pick<PageTokens, 'rawTokens' | 'parts'>): BarSegment[] {
  const total = tokens.rawTokens;
  const exact = TOKEN_PARTS.map(part => (total > 0 ? (tokens.parts[part.id] / total) * 100 : 0));
  const percents = exact.map(Math.floor);
  let spare = total > 0 ? 100 - percents.reduce((sum, value) => sum + value, 0) : 0;
  for (const index of exact.map((value, at) => ({ at, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest).map(entry => entry.at)) {
    if (spare <= 0) break;
    percents[index]! += 1;
    spare -= 1;
  }
  return TOKEN_PARTS.map((part, index) => ({ ...part, tokens: tokens.parts[part.id], percent: percents[index]! }));
}

/** Pages for the table, worst first: those that could not be measured, then the smallest share of content. */
export function pagesWorstFirst<T extends Pick<PageReport, 'tokens'>>(pages: readonly T[]): T[] {
  return [...pages].sort((a, b) => (a.tokens ? 1 : 0) - (b.tokens ? 1 : 0) || (a.tokens?.contentSharePercent ?? 0) - (b.tokens?.contentSharePercent ?? 0));
}

export const formatCount = (value: number) => value.toLocaleString('en-US');

/** "3%", or "under 1%" for a share too small to round to anything. */
export function shareText(sharePercent: number): string {
  if (sharePercent <= 0) return '0%';
  return sharePercent < 1 ? 'under 1%' : `${Math.round(sharePercent)}%`;
}

/** Where a page's main content starts: "token 2,378 (within 8,000)". */
export function startsAtText(tokens: PageTokens): string {
  const { startsAtToken, startsWithin } = tokens.main;
  if (startsAtToken === null) return 'no main content';
  return `token ${formatCount(startsAtToken)} (${startsWithin === null ? 'past 32,000' : `within ${formatCount(startsWithin)}`})`;
}

/** What a Markdown version would cost: "430 (-91%)". */
export function markdownText(tokens: PageTokens): string {
  return tokens.mainTokens > 0 ? `${formatCount(tokens.markdown.estimatedTokens)} (-${Math.round(tokens.markdown.savingPercent)}%)` : 'n/a';
}

export function samplingText(sampling: SiteReport['sampling']): string {
  const from = sampling.source === 'sitemap' ? 'from the sitemap' : sampling.source === 'links' ? 'from links on the entered page' : 'the entered page only';
  return `${sampling.sampled} (${from}${sampling.skipped ? `; ${sampling.skipped} more had no requests or time left` : ''})`;
}

// Roles of controls an agent acts on: an outline line with one of these and no name is an unnamed control.
const CONTROL_ROLES = new Set(['link', 'button', 'textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'slider', 'spinbutton', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio']);
export const isUnnamedControl = (line: { role: string; name: string | null }) => line.name === null && CONTROL_ROLES.has(line.role);

// Findings quote text from the checked site. In Markdown it stays inert: no line breaks, and the characters that
// would start a table cell, a link, an image or raw HTML are escaped.
const inert = (text: string) => text.replace(/\s+/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1').trim();
// A quoted opening tag goes in a code span, where only a backtick could end it and a pipe could split a table.
const inCode = (text: string) => `\`${text.replace(/\s+/g, ' ').replace(/`/g, '\'').replace(/\|/g, '\\|').trim()}\``;
const MAX_OFFENDERS_IN_MARKDOWN = 8;

/**
 * The whole report as Markdown, for pasting into an issue, a pull request or an agent's context: the three scores,
 * the top fixes, the token cost per page, what a browser agent sees, then every check. `why` (check id -> why agents
 * need it, from checkWhy.json) adds that reason under each failed top fix.
 */
export function reportMarkdown(report: SiteReport, link: string, why: Record<string, string | undefined> = {}): string {
  const lines: string[] = [
    `# Agent-readiness report: ${inert(report.url)}`,
    '',
    `- Overall: ${report.score}/100 (${scoreVerdict(report.score)})`,
    ...report.dimensions.map(dimension => `- ${dimension.label}: ${dimension.score === null ? 'not scored' : `${dimension.score}/100`}. ${inert(dimension.summary)}`),
    `- Checked: ${report.checkedAt}`,
    ...(report.finalUrl && report.finalUrl !== report.url ? [`- Final address after redirects: ${inert(report.finalUrl)}`] : []),
    `- Pages sampled: ${samplingText(report.sampling)}`,
    `- Requests made: ${report.requests.used} of ${report.requests.max}, in ${(report.durationMs / 1000).toFixed(1)} s`,
    `- Checker: ${inert(report.userAgent)}`,
    `- Run it again: ${link}`,
    '',
    `Score formula: ${report.formula}`,
    '',
    NOT_A_PREDICTION,
  ];

  // The fixes come first so the reader doesn't have to dig for them; the groups below keep the full detail.
  lines.push('', '## Top fixes', '');
  if (report.topFixes.length === 0) lines.push('Nothing failed and there are no warnings.');
  report.topFixes.forEach((fix, index) => {
    lines.push(`${index + 1}. **${inert(fix.label)}** (+${fix.gain} overall${fix.pages ? `, ${fix.pages.affected} of ${fix.pages.checked} pages` : ''}): ${inert(fix.detail)}`);
    const reason = fix.status === 'fail' ? why[fix.id] : undefined;
    if (reason) lines.push(`   - Why agents need this: ${inert(reason)}`);
    lines.push(`   - Fix: ${inert(fix.fix)}`);
  });

  if (report.pages.length) {
    lines.push('', '## Token cost per page', '', `${TOKEN_NOTE}${report.tokens ? ` ${inert(report.tokens.summary)}` : ''}`, '');
    lines.push('| Page | Tokens to download | Tokens of content | Content share | Content starts at | As Markdown |', '|---|---|---|---|---|---|');
    for (const page of pagesWorstFirst(report.pages)) {
      lines.push(page.tokens
        ? `| ${inert(page.path)} | ${formatCount(page.tokens.rawTokens)} | ${formatCount(page.tokens.mainTokens)} | ${shareText(page.tokens.contentSharePercent)} | ${startsAtText(page.tokens)} | ${markdownText(page.tokens)} |`
        : `| ${inert(page.path)} | not measured | | | | |`);
    }

    const seen = report.pages.filter(page => page.actionability);
    if (seen.length) {
      lines.push('', '## What a browser agent sees', '', `${report.actionability ? `${inert(report.actionability.summary)} ${inert(report.actionability.note)}` : ''}`.trim());
      for (const page of seen) {
        const tree = page.actionability!;
        lines.push('', `### ${inert(page.path)}`, '', inert(tree.summary));
        if (tree.offenders.length) lines.push('');
        for (const offender of tree.offenders.slice(0, MAX_OFFENDERS_IN_MARKDOWN)) lines.push(`- ${offender.kind}: ${inCode(offender.snippet)} — ${inert(offender.fix)}`);
        if (tree.offenderCount > MAX_OFFENDERS_IN_MARKDOWN) lines.push(`- … and ${tree.offenderCount - Math.min(tree.offenders.length, MAX_OFFENDERS_IN_MARKDOWN)} more`);
      }
    }
  }

  for (const dimension of report.dimensions) {
    const groups = report.groups.filter(group => group.dimension === dimension.id);
    if (groups.length === 0) continue;
    lines.push('', `## ${dimension.label}: ${dimension.score === null ? 'not scored' : `${dimension.score}/100`}`);
    for (const group of groups) {
      const checks = worstFirst(report.checks.filter(check => check.group === group.id));
      lines.push('', `### ${group.label}${group.score === null ? '' : `: ${group.score}/100`}`, '');
      for (const check of checks) {
        const notes = [check.weight > 0 ? `weight ${check.weight}` : '', check.pages && check.pages.affected > 0 ? `${check.pages.affected} of ${check.pages.checked} pages` : ''].filter(Boolean).join(', ');
        lines.push(`- **${STATUS_LABEL[check.status]}** · ${inert(check.label)}${notes ? ` (${notes})` : ''}: ${inert(check.detail)}`);
        if (check.fix && check.status !== 'pass') lines.push(`  - Fix: ${inert(check.fix)}`);
      }
      if (group.id === 'crawl' && report.bots.length) {
        lines.push('', '| Crawler | Operator | Purpose | robots.txt verdict | Deciding rule |', '|---|---|---|---|---|');
        for (const bot of report.bots) {
          lines.push(`| ${inert(bot.name)} | ${inert(bot.operator)} | ${bot.purpose} | ${bot.allowed ? 'Allowed' : 'Blocked'} | ${bot.rule ? `${inert(bot.rule)} (group ${inert(bot.group ?? '')})` : 'none'} |`);
        }
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
