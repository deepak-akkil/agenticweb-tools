import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronsUpDown, Copy, Info, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { CopyField, useCopy } from '@/site/created';
import type { AgentFileId, CheckStatus, FileState, PageReport, SiteCheck, SiteReport } from './api';
import {
  NOT_A_PREDICTION, STATUS_LABEL, TOKEN_NOTE, TOKEN_PARTS, formatCount, isUnnamedControl, markdownText, pagesWorstFirst, reportMarkdown, samplingText, scoreVerdict,
  shareLink, shareText, startsAtText, tokenBar, worstFirst,
} from './reportFormat';
import CHECK_WHY from './checkWhy.json';
import './report.css';

// The report for one check: the three scores, the top fixes, every finding by group, the token cost of each sampled
// page and what a browser agent sees on it. Everything shown is text from the API, rendered as text.

// Each label names the goal ("Text is in the initial HTML"), which reads oddly next to "Fail": the reason it matters
// to agents says which way round it is. Shown for fails only, in Top fixes. tests/checker-why.test.cjs keeps one
// entry per check the API can return.
const WHY: Record<string, string | undefined> = CHECK_WHY;
const STATUS_ICON = { pass: Check, warn: TriangleAlert, fail: X, info: Info } as const;
const OFFENDER_LABEL: Record<string, string> = {
  'unnamed-link': 'Link with no name', 'unnamed-button': 'Button with no name', 'icon-button': 'Icon-only control with no label', 'image-button': 'Image used as a control, no alt',
  'unlabelled-field': 'Form field with no label', 'weak-name': 'Named only by a placeholder or title', 'duplicate-name': 'Same name on different controls',
  'fake-button': 'Clickable element with no role', 'dead-link': 'Link that goes nowhere', 'missing-autocomplete': 'Personal field without autocomplete', 'no-submit': 'Form with no submit control',
  'wrong-type': 'Text field that should use a specific type', 'skipped-heading': 'Heading level skipped', captcha: 'CAPTCHA', 'login-wall': 'Sign-in wall', consent: 'Consent overlay',
  canvas: 'Canvas', 'foreign-frame': 'Frame from another site',
};

const hostOf = (url: string) => {
  try { return new URL(url).host; } catch { return url; }
};

/** A finding's status as an icon with its own shape and a word beside it, so it never rests on colour alone. */
export function StatusMark({ status }: { status: CheckStatus }) {
  const Icon = STATUS_ICON[status];
  return <span className={`check-mark is-${status}`}><Icon size={11} strokeWidth={3} aria-hidden="true" /> {STATUS_LABEL[status]}</span>;
}

function Finding({ check, open }: { check: SiteCheck; open: boolean }) {
  // "2 of 6 pages" only means something when more than one page was sampled.
  const affected = check.pages && check.pages.affected > 0 && check.pages.checked > 1 ? check.pages : null;
  return <details className={`check-finding is-${check.status}`} id={`check-finding-${check.id}`} open={open} data-testid={`finding-${check.id}`}>
    <summary>
      <StatusMark status={check.status} />
      <span className="check-finding-label">{check.label}</span>
      {affected && <span className="check-pages-chip">{affected.affected} of {affected.checked} pages</span>}
      {check.weight > 0 && <span className="check-weight">weight {check.weight}</span>}
      <ChevronDown size={14} className="check-chevron" aria-hidden="true" />
    </summary>
    <div className="check-finding-body">
      {/* Findings quote the checked site; they are plain text and rendered as text. */}
      <p>{check.detail}</p>
      {affected && <p className="check-affected"><b>Pages affected</b> {affected.examples.map(path => <code key={path}>{path}</code>)}</p>}
      {check.fix && check.status !== 'pass' && <p className="check-fix"><b>{check.status === 'info' ? 'If you want it' : 'How to fix'}</b> {check.fix}</p>}
    </div>
  </details>;
}

function BotTable({ report }: { report: SiteReport }) {
  if (!report.bots.length) return null;
  return <div className="check-bots">
    <h4>What robots.txt tells each AI crawler about the entered page</h4>
    <div className="check-table-scroll">
      <table>
        <thead><tr><th scope="col">Crawler</th><th scope="col">Operator</th><th scope="col">Used for</th><th scope="col">Verdict</th><th scope="col">Deciding rule</th></tr></thead>
        <tbody>
          {report.bots.map(bot => <tr key={bot.name}>
            <th scope="row"><code>{bot.name}</code></th>
            <td>{bot.operator}</td>
            <td>{bot.purpose === 'search' ? 'AI search index' : bot.purpose === 'assistant' ? 'Fetching for a person' : 'Model training'}</td>
            <td><span className={`check-mark is-${bot.allowed ? 'pass' : bot.purpose === 'training' ? 'info' : 'fail'}`}>
              {bot.allowed ? <Check size={11} strokeWidth={3} aria-hidden="true" /> : <X size={11} strokeWidth={3} aria-hidden="true" />} {bot.allowed ? 'Allowed' : 'Blocked'}
            </span></td>
            <td>{bot.rule ? <><code>{bot.rule}</code> <span className="check-bots-group">in group {bot.group}</span></> : <span className="check-bots-group">no rule matches</span>}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </div>;
}

// The agent files the checker asks for at fixed paths (AGENT_FILES in api-server/src/lib/siteCheck/signals.ts).
const AGENT_FILE_ROWS: [AgentFileId, string, string][] = [
  ['agentCard', 'A2A agent card', '/.well-known/agent-card.json'],
  ['agentCardLegacy', 'A2A agent card, older path', '/.well-known/agent.json'],
  ['protectedResource', 'OAuth protected resource metadata', '/.well-known/oauth-protected-resource'],
  ['authServer', 'OAuth authorization server metadata', '/.well-known/oauth-authorization-server'],
  ['openidConfiguration', 'OpenID configuration', '/.well-known/openid-configuration'],
  ['agentSkills', 'Agent skills index', '/.well-known/agent-skills/index.json'],
  ['ard', 'Agentic resource discovery manifest', '/.well-known/ard.json'],
  ['aiCatalog', 'AI catalog', '/.well-known/ai-catalog.json'],
  ['webBotAuth', 'Web Bot Auth key directory', '/.well-known/http-message-signatures-directory'],
  ['ucp', 'Universal Commerce Protocol profile', '/.well-known/ucp'],
  ['poppy', 'Personal Agent Protocol', '/.well-known/poppy.json'],
  ['tdmrep', 'TDMRep rights', '/.well-known/tdmrep.json'],
  ['aiTxt', 'ai.txt', '/ai.txt'],
  ['authMd', 'auth.md', '/auth.md'],
  ['securityTxt', 'security.txt', '/.well-known/security.txt'],
];
// Asked for only when the file before them is missing, so "not checked" there says nothing.
const FALLBACK_ROWS = new Set<AgentFileId>(['agentCardLegacy', 'openidConfiguration']);
const FILE_STATE: Record<FileState, { status: CheckStatus; label: string }> = {
  valid: { status: 'pass', label: 'Found' }, invalid: { status: 'warn', label: 'Has mistakes' },
  absent: { status: 'info', label: 'Not found' }, unchecked: { status: 'info', label: 'Not checked' },
};

/** Which agent protocol files the site publishes, from the report's `signals` (absent on reports from older servers). */
function AgentFiles({ report }: { report: SiteReport }) {
  const signals = report.signals;
  if (!signals?.files || !signals.mcp) return null;
  const rows: { key: string; name: string; path: string; state: FileState }[] = [
    { key: 'mcp-card', name: 'MCP server card', path: signals.mcp.card.path, state: signals.mcp.card.state },
    { key: 'mcp-endpoint', name: 'MCP endpoint (signed-out initialize)', path: 'POST /mcp', state: signals.mcp.endpoint.state },
    ...AGENT_FILE_ROWS
      .filter(([id]) => signals.files[id] && !(FALLBACK_ROWS.has(id) && signals.files[id].state === 'unchecked'))
      .map(([id, name, path]) => ({ key: id, name, path, state: signals.files[id].state })),
  ];
  return <div className="check-bots">
    <h4>Agent files the checker looked for</h4>
    <div className="check-table-scroll">
      <table>
        <thead><tr><th scope="col">File</th><th scope="col">Address</th><th scope="col">Result</th></tr></thead>
        <tbody>
          {rows.map(row => <tr key={row.key}>
            <th scope="row">{row.name}</th>
            <td><code>{row.path}</code></td>
            <td><StatusMarkLabel status={FILE_STATE[row.state].status} label={FILE_STATE[row.state].label} /></td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </div>;
}

function StatusMarkLabel({ status, label }: { status: CheckStatus; label: string }) {
  const Icon = STATUS_ICON[status];
  return <span className={`check-mark is-${status}`}><Icon size={11} strokeWidth={3} aria-hidden="true" /> {label}</span>;
}

/**
 * The five checks whose fixing would raise the overall score most, at the top of the report: one line each that
 * opens in place (no jump to the group below) to show what was found, on how many pages, how to fix it and, for a
 * fail, why agents need it. "+N" is how many points the overall score would gain if the check passed everywhere.
 */
function TopFixes({ report }: { report: SiteReport }) {
  const fixes = report.topFixes;
  const examples = new Map(report.checks.map(check => [check.id, check.pages?.examples ?? []]));
  return <section className="check-fixfirst" aria-labelledby="check-fixfirst-title" data-testid="check-fix-first">
    <h3 id="check-fixfirst-title">
      {fixes.length ? 'Top fixes' : 'Nothing to fix'}
      <span>{fixes.length ? 'largest gain in the overall score first' : 'No fails and no warnings'}</span>
    </h3>
    {fixes.length > 0 && <ol>
      {fixes.map(fix => <li key={fix.id}>
        <details className={`check-fixfirst-item is-${fix.status}`} data-testid={`fix-first-${fix.id}`}>
          <summary>
            <StatusMark status={fix.status} />
            <span className="check-finding-label">{fix.label}</span>
            <small>{fix.pages && fix.pages.checked > 1 ? `${fix.pages.affected} of ${fix.pages.checked} pages · ` : ''}+{fix.gain} overall</small>
            <ChevronDown size={14} className="check-chevron" aria-hidden="true" />
          </summary>
          <div className="check-finding-body">
            {fix.status === 'fail' && WHY[fix.id] && <p className="check-why"><b>Why agents need this</b> {WHY[fix.id]}</p>}
            <p>{fix.detail}</p>
            {fix.pages && fix.pages.checked > 1 && (examples.get(fix.id)?.length ?? 0) > 0 && <p className="check-affected"><b>Pages affected</b> {examples.get(fix.id)!.map(path => <code key={path}>{path}</code>)}</p>}
            <p className="check-fix"><b>How to fix</b> {fix.fix}</p>
          </div>
        </details>
      </li>)}
    </ol>}
  </section>;
}

/** One page's download as a segmented bar: widths in proportion to tokens, the share printed where it fits. */
function TokenBar({ page }: { page: PageReport }) {
  if (!page.tokens) return null;
  const segments = tokenBar(page.tokens).filter(segment => segment.tokens > 0);
  const described = segments.map(segment => `${segment.label} ${formatCount(segment.tokens)} tokens (${segment.percent}%)`).join(', ');
  return <div className="check-bar" role="img" aria-label={`${page.path}: ${described}`}>
    {segments.map(segment => <span key={segment.id} className={`check-bar-part is-${segment.id}`} style={{ flexGrow: segment.tokens }}
      title={`${segment.label}: ${formatCount(segment.tokens)} tokens (${segment.percent}%)`}>{segment.percent >= 9 ? `${segment.percent}%` : ''}</span>)}
  </div>;
}

function TokenCost({ report }: { report: SiteReport }) {
  const pages = pagesWorstFirst(report.pages);
  return <div className="check-block" id="check-token-cost" data-testid="check-token-cost">
    <h4>Token cost to read each page</h4>
    <p className="check-block-lede">{report.tokens ? report.tokens.summary : 'No page could be measured.'} <span>{TOKEN_NOTE}</span></p>
    {/* The legend names the parts in the order they are drawn; the numbers are in the table at the end of the report. */}
    <ul className="check-legend" aria-label="Parts of the download, in bar order">
      {TOKEN_PARTS.map(part => <li key={part.id}><i className={`check-bar-part is-${part.id}`} aria-hidden="true" />{part.label}</li>)}
    </ul>
    <ol className="check-bars">
      {pages.map(page => <li key={page.url}>
        <code>{page.path}</code>
        <p>{page.summary ?? page.error ?? 'Not measured.'}</p>
        <TokenBar page={page} />
      </li>)}
    </ol>
  </div>;
}

function AgentView({ report }: { report: SiteReport }) {
  const pages = report.pages.filter(page => page.actionability);
  return <div className="check-block" id="check-agent-view" data-testid="check-agent-view">
    <h4>What a browser agent sees</h4>
    <p className="check-block-lede">{report.actionability ? report.actionability.summary : 'No page could be read as HTML.'} <span>{report.actionability?.note}</span></p>
    {pages.map((page, index) => {
      const tree = page.actionability!;
      const { counts } = tree;
      return <details className="check-tree" key={page.url} open={index === 0}>
        <summary><code>{page.path}</code><span>{tree.summary}</span><ChevronDown size={14} className="check-chevron" aria-hidden="true" /></summary>
        <div className="check-tree-body">
          <p className="check-tree-counts">{counts.links} links · {counts.buttons} buttons · {counts.fields} form fields · {counts.landmarks} landmarks · {counts.headings} headings
            {counts.weakNames > 0 && <> · {counts.weakNames} named only by a placeholder or title</>}
            {tree.duplicateNames.length > 0 && <> · repeated names: {tree.duplicateNames.map(entry => `“${entry.name}” × ${entry.count}`).join(', ')}</>}</p>
          {tree.outline.length > 0 ? <>
            <ol className="check-outline" aria-label={`Accessibility outline of ${page.path}`}>
              {tree.outline.map((line, at) => <li key={at} style={{ paddingLeft: `${Math.min(line.depth, 6) * 16}px` }} className={line.role === 'more' ? 'is-more' : isUnnamedControl(line) ? 'is-unnamed' : undefined}>
                {line.role === 'more' ? <span>… {line.name}</span> : <>
                  <b>{line.role}</b>
                  {line.name !== null && <span>{line.name}</span>}
                  {isUnnamedControl(line) && <em><TriangleAlert size={10} strokeWidth={3} aria-hidden="true" /> no name</em>}
                </>}
              </li>)}
            </ol>
            {tree.truncated && <p className="poll-hint">The outline is trimmed: long runs of the same role are folded, and it stops after 60 lines.</p>}
          </> : <p className="poll-hint">Nothing to show: the served HTML has no landmarks, headings or controls.</p>}
          {tree.offenders.length > 0 && <>
            <h5>Elements an agent would struggle with</h5>
            <ul className="check-offenders">
              {tree.offenders.map((offender, at) => <li key={at}>
                <b>{OFFENDER_LABEL[offender.kind] ?? offender.kind}</b>
                <code>{offender.snippet}</code>
                <span>{offender.fix}</span>
              </li>)}
            </ul>
            {tree.offenderCount > tree.offenders.length && <p className="poll-hint">{tree.offenderCount - tree.offenders.length} more like these are not listed.</p>}
          </>}
        </div>
      </details>;
    })}
  </div>;
}

function PageTable({ report }: { report: SiteReport }) {
  const count = (page: PageReport, status: CheckStatus) => page.findings.filter(finding => finding.status === status).length;
  return <section className="check-group" id="check-pages" aria-labelledby="check-pages-title" data-testid="check-pages">
    <h3 id="check-pages-title">Sampled pages <span>{samplingText(report.sampling)}</span></h3>
    <div className="check-bots check-table-scroll">
      <table className="check-page-table">
        <thead><tr>
          <th scope="col">Page</th><th scope="col">Status</th><th scope="col">Page score</th><th scope="col">Tokens to download</th><th scope="col">Tokens of content</th>
          <th scope="col">Content share</th><th scope="col">Content starts at</th><th scope="col">As Markdown</th><th scope="col">Controls named</th><th scope="col">Fails · warnings</th>
        </tr></thead>
        <tbody>
          {pagesWorstFirst(report.pages).map(page => <tr key={page.url}>
            <th scope="row"><code>{page.path}</code>{page.source === 'entered' && <span className="check-bots-group"> entered</span>}</th>
            <td>{page.status ?? 'no answer'}</td>
            <td>{page.score === null ? '–' : `${page.score} / 100`}</td>
            {page.tokens ? <>
              <td>{formatCount(page.tokens.rawTokens)}</td>
              <td>{formatCount(page.tokens.mainTokens)}</td>
              <td>{shareText(page.tokens.contentSharePercent)}</td>
              <td>{startsAtText(page.tokens)}</td>
              <td>{markdownText(page.tokens)}</td>
            </> : <td colSpan={5}>{page.error ?? 'Not measured.'}</td>}
            <td>{page.actionability ? `${page.actionability.counts.named} of ${page.actionability.counts.controls}` : '–'}</td>
            <td>{count(page, 'fail')} · {count(page, 'warn')}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
    <p className="poll-hint">Worst first: pages that could not be read, then the smallest share of content. {TOKEN_NOTE} “As Markdown” is the main content plus 10% for Markdown syntax. The page score covers that page’s own findings only.</p>
  </section>;
}

/**
 * The report, or a plain notice when the server answered in the shape from before pages were sampled (the page and
 * the API are deployed separately, so for a moment one can be ahead of the other).
 */
export function Report({ report, onAgain }: { report: SiteReport; onAgain: () => void }) {
  if (!Array.isArray(report.dimensions) || !Array.isArray(report.pages) || !Array.isArray(report.topFixes)) {
    return <p className="poll-error" role="alert" data-testid="text-check-outdated">The checker’s server answered in an older report format than this page understands. Reload the page in a minute and run the check again.</p>;
  }
  return <FullReport report={report} onAgain={onAgain} />;
}

function FullReport({ report, onAgain }: { report: SiteReport; onAgain: () => void }) {
  const link = shareLink(window.location.origin, import.meta.env.BASE_URL, report.url);
  const markdown = reportMarkdown(report, link, WHY);
  const { state: copyState, copy } = useCopy();
  // 'auto' leaves the groups shut: what needs attention opens from Top fixes above them. The button flips everything
  // open or shut. `round` remounts the list so a finding the person toggled by hand follows the button too.
  const [expand, setExpand] = useState<{ mode: 'auto' | 'all' | 'none'; round: number }>({ mode: 'auto', round: 0 });
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Bring the result into view and tell assistive technology it is there.
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [report]);
  const isOpen = expand.mode === 'all';

  return <section className="check-report" aria-labelledby="check-report-title" data-testid="check-report">
    <div className="check-summary">
      <div className="check-score" data-testid="text-check-score">
        <b>{report.score}</b>
        <span>overall, out of 100</span>
        <em>{scoreVerdict(report.score)}</em>
      </div>
      <div className="check-summary-main">
        <span className="poll-panel-kicker">AGENT-READINESS REPORT</span>
        <h2 id="check-report-title" ref={title} tabIndex={-1}>{hostOf(report.finalUrl ?? report.url)}</h2>
        <p className="check-summary-meta">
          {report.finalUrl && report.finalUrl !== report.url ? <>Checked <code>{report.url}</code>, which ends at <code>{report.finalUrl}</code>. </> : <>Checked <code>{report.url}</code>. </>}
          Pages sampled: {samplingText(report.sampling)}. {report.requests.used} of {report.requests.max} requests, {(report.durationMs / 1000).toFixed(1)} s, {new Date(report.checkedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.
        </p>
        <div className="poll-actions">
          <button type="button" className="site-button" onClick={() => copy(markdown)} data-testid="button-copy-check-markdown">
            {copyState === 'copied' ? <Check size={13} /> : <Copy size={13} />} {copyState === 'copied' ? 'Copied' : 'Copy report as Markdown'}
          </button>
          <button type="button" className="site-button secondary" onClick={onAgain} data-testid="button-check-again"><RotateCcw size={13} /> Check again</button>
          <button type="button" className="poll-ghost" onClick={() => setExpand({ mode: expand.mode === 'all' ? 'none' : 'all', round: expand.round + 1 })} data-testid="button-check-expand">
            <ChevronsUpDown size={13} /> {expand.mode === 'all' ? 'Collapse all' : 'Expand all'}
          </button>
        </div>
        {copyState === 'failed' && <label className="poll-field">
          <span className="poll-field-label" role="alert">Couldn’t copy automatically. Select the text and copy it by hand.</span>
          <textarea className="check-markdown" readOnly value={markdown} rows={8} onFocus={event => event.currentTarget.select()} />
        </label>}
        <CopyField label="Shareable link — opens this page and runs the check again" value={link} testId="text-check-share-link" />
      </div>
    </div>

    <ul className="check-scores" aria-label="The three scores">
      {report.dimensions.map(dimension => <li key={dimension.id} data-testid={`score-${dimension.id}`}>
        <a href={`#check-dimension-${dimension.id}`}>
          <span>{dimension.label} <i>{dimension.weight}% of overall</i></span>
          <b>{dimension.score === null ? '–' : dimension.score}<i>{dimension.score === null ? ' not scored' : ' / 100'}</i></b>
          <p>{dimension.summary}</p>
          <small>{dimension.pass} pass · {dimension.warn} warning{dimension.warn === 1 ? '' : 's'} · {dimension.fail} fail{dimension.info ? ` · ${dimension.info} info` : ''}</small>
        </a>
      </li>)}
    </ul>
    <details className="check-formula">
      <summary><b>How the scores are worked out.</b> {NOT_A_PREDICTION}</summary>
      <p>{report.formula}</p>
      <ul>{report.limits.map(limit => <li key={limit}>{limit}</li>)}</ul>
    </details>

    <TopFixes report={report} />

    {report.dimensions.map(dimension => <section className="check-dimension" key={dimension.id} id={`check-dimension-${dimension.id}`} aria-labelledby={`check-dimension-title-${dimension.id}`}>
      <h3 id={`check-dimension-title-${dimension.id}`}>{dimension.label} <span>{dimension.score === null ? 'not scored' : `${dimension.score} / 100`}</span></h3>
      {report.groups.filter(group => group.dimension === dimension.id).map(group => <section className="check-group" key={group.id} id={`check-group-${group.id}`} aria-labelledby={`check-group-title-${group.id}`}>
        <h4 id={`check-group-title-${group.id}`}>{group.label} <span>{group.score === null ? 'not scored' : `${group.score} / 100`}</span></h4>
        <div className="check-findings">
          {worstFirst(report.checks.filter(check => check.group === group.id)).map(check => <Finding key={`${check.id}-${expand.round}`} check={check} open={isOpen} />)}
        </div>
        {group.id === 'crawl' && <BotTable report={report} />}
        {group.id === 'tokens' && <TokenCost report={report} />}
        {group.id === 'controls' && <AgentView report={report} />}
        {group.id === 'protocols' && <AgentFiles report={report} />}
      </section>)}
    </section>)}

    <PageTable report={report} />
  </section>;
}
