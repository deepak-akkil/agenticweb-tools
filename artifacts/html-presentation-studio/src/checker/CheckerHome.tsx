import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { apiErrorMessage, queryParam } from '@/polls/pollFormat';
import { runSiteCheck } from './api';
import { normalizeUrlInput } from './reportFormat';
import { Report } from './Report';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import '@/polls/polls.css';
import './checker.css';

const USER_AGENT = 'AgenticWebToolsChecker/1.0 (+https://agenticweb.tools/check)';

function Code({ children }: { children: string }) {
  return <pre className="poll-code"><code>{children}</code></pre>;
}

const hostOf = (url: string) => {
  try { return new URL(url).host; } catch { return url; }
};

function Progress({ target }: { target: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <div className="poll-panel check-progress" aria-busy="true" data-testid="check-progress">
    <span className="poll-panel-kicker"><i className="check-spinner" aria-hidden="true" /> CHECKING <span aria-hidden="true">· {seconds}s</span></span>
    {/* Only the heading is announced; the ticking seconds are not. */}
    <h3 role="status">Fetching {hostOf(target)} the way an agent would…</h3>
    <div className="check-progress-bar" aria-hidden="true"><i /></div>
    <ol>
      <li>The page itself, following up to four redirects</li>
      <li><code>robots.txt</code>, <code>llms.txt</code> and two made-up addresses, to see how missing pages answer</li>
      <li>The sitemap, <code>llms-full.txt</code>, an OpenAPI document and <code>/.well-known/api-catalog</code></li>
      <li>Agent files under <code>/.well-known/</code> (MCP, A2A, OAuth, agent skills, Web Bot Auth, UCP and more), <code>/ai.txt</code>, a signed-out MCP <code>initialize</code> sent to <code>/mcp</code>, and the page again as markdown</li>
      <li>Up to five more pages of the site, chosen from the sitemap (or the page’s links) by a fixed rule</li>
    </ol>
    <p className="poll-hint">Usually several seconds; fetching stops after 40 seconds or 45 requests, whichever comes first, and the prompt-injection verdict can take a few seconds more.</p>
  </div>;
}

export default function CheckerHome() {
  useDocumentMeta({
    // Keep in step with the static head in seo/check.html (tests/landing-seo.test.cjs compares them).
    title: 'Free AI Agent Readiness & llms.txt Checker · AgenticWeb.Tools',
    description: 'Free AI agent readiness and llms.txt checker: 62 checks on whether agents can fetch, read and use your site, with token cost and an accessibility tree view.',
    canonicalPath: '/check',
    image: '/og-check.png',
    imageAlt: 'AgenticWeb.Tools Agent-Readiness Checker: a website address, an overall score, Access, Readability and Actionability scores, the token cost to read the page and the top fix.',
    shareTitle: 'Is your site ready for AI agents? Check it free',
    shareDescription: 'Enter a URL: 62 checks over up to six pages, scores for Access, Readability and Actionability, token cost per page and what a browser agent sees. Free, no sign-up.',
  });
  const origin = typeof window === 'undefined' ? 'https://agenticweb.tools' : window.location.origin;
  const [input, setInput] = useState(() => queryParam('url', 2048));
  const check = useMutation({ mutationFn: (url: string) => runSiteCheck(url) });
  const field = useRef<HTMLInputElement>(null);

  const run = (raw: string) => {
    const url = normalizeUrlInput(raw);
    if (!url || check.isPending) return;
    setInput(url);
    // Keep the address bar in step, so the page can be shared or reloaded as it is.
    try {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}?url=${encodeURIComponent(url)}`);
    } catch { /* a sandboxed frame: the report's own shareable link still works */ }
    check.mutate(url);
  };

  // A shared link (/check?url=…) fills the field and runs straight away. The ref keeps it to one run.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (input) run(input);
  }, []);

  return <main className="tools-home polls-home checker-home" aria-labelledby="check-title">
    <SiteHeader edition="Tools for Humans · 004" />
    <section className="tools-home-content">
      <div className="polls-hero">
        <div className="tools-home-intro">
          <span className="tools-home-kicker"><span /> TOOL FOR HUMANS 004 · API FOR AGENTS · PUBLISHED RULES</span>
          <h1 id="check-title">Is your site ready<br />for <em>AI agents?</em></h1>
          <p>The Agent-Readiness Checker reads a page the way an AI agent or an AI search crawler does: no JavaScript, no login, one polite request at a time. It tells you what they can find, what they can read, and what to fix, as fixed rules with plain explanations, so the same site gets the same report. The one exception is prompt injection: text on the site that agents read but people do not see is sent to an LLM judge (Claude, through Anthropic’s API) for a verdict.</p>
        </div>
        <form className="poll-panel" onSubmit={event => { event.preventDefault(); run(input); }} noValidate>
          <span className="poll-panel-kicker">CHECK A PAGE</span>
          <label className="poll-field">
            <span className="poll-field-label">Website address <em>a public page</em></span>
            <input ref={field} type="url" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} maxLength={2048}
              value={input} onChange={event => setInput(event.target.value)} placeholder="https://example.com/pricing" data-testid="input-check-url" />
          </label>
          {check.isError && <p className="poll-error" role="alert" data-testid="text-check-error">{apiErrorMessage(check.error)}</p>}
          <button type="submit" className="site-button" disabled={!input.trim() || check.isPending} data-testid="button-run-check">
            <Search size={13} /> {check.isPending ? 'Checking…' : 'Run the check'}
          </button>
          <p className="poll-hint">The checker fetches the page you enter, up to five more pages of the same site, and the well-known files beside them, such as <code>robots.txt</code>, the sitemap, <code>llms.txt</code>, agent protocol files under <code>/.well-known/</code> and two made-up addresses that test your 404 page: at most 45 requests in 40 seconds, all of them GET except one MCP <code>initialize</code> sent to <code>/mcp</code>. Every request names itself as <code>{USER_AGENT}</code>, sends no cookies, and nothing it reads is stored.</p>
        </form>
      </div>

      {check.isPending && <Progress target={check.variables ?? input} />}
      {check.isSuccess && !check.isPending && <Report report={check.data} onAgain={() => { check.reset(); field.current?.focus(); field.current?.select(); }} />}

      <section className="polls-steps" aria-labelledby="check-what-title">
        <div className="polls-section-head">
          <span className="category-eyebrow">62 CHECKS / 13 GROUPS / 3 SCORES</span>
          <h2 id="check-what-title">What the checker looks at.</h2>
        </div>
        <ul className="check-doc-grid">
          <li><h3>Crawl access</h3><p>The final status and redirect chain, HTTPS, whether <code>robots.txt</code> is there and parses, what it says to each of 15 AI crawlers and agents for this exact path (GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User, Claude-SearchBot, PerplexityBot, Perplexity-User, Google-Extended, Googlebot, Bingbot, CCBot, Applebot-Extended, Bytespider, meta-externalagent), the sitemap, and <code>noindex</code>.</p></li>
          <li><h3>Agent discovery</h3><p>An llms.txt checker: is <code>/llms.txt</code> there, served as text, and shaped like the convention (an H1, a summary blockquote, link lists)? Also <code>/llms-full.txt</code>, an OpenAPI document at the usual addresses, <code>/.well-known/api-catalog</code>, a markdown version of the page (a linked alternate, or an answer to <code>Accept: text/markdown</code> that really is markdown and says <code>Vary: Accept</code>), and <code>Link</code> headers that point agents to these files. OpenAPI documents and the API catalog are linted, not just found.</p></li>
          <li><h3>AI usage rules</h3><p>Which AI crawlers <code>robots.txt</code> names and blocks (reported, never scored); whether the site states how AI may use its content in a form machines read: Content-Signal, the IETF AIPREF <code>Content-Usage</code> line or header, TDMRep, an RSL licence or <code>/ai.txt</code>; and mistakes in <code>robots.txt</code> that make a rule silently not apply, such as a missing colon, a misspelled crawler name or a rule before any <code>User-agent</code>.</p></li>
          <li><h3>Content without JavaScript</h3><p>How much text is in the HTML the server sends, against the weight of its scripts; an empty app shell such as <code>{'<div id="root"></div>'}</code>; “enable JavaScript” notices; one <code>{'<h1>'}</code>; a title and description of sensible length; a canonical link that matches.</p></li>
          <li><h3>Honest errors</h3><p>A page that does not exist should answer 404, not 200 with the homepage. The checker asks for one made-up address and one under <code>/.well-known/</code>, where agents probe for discovery files.</p></li>
          <li><h3>Structured data and sharing</h3><p>JSON-LD that is valid JSON, with each <code>@type</code> it declares; Open Graph title, description and image; a language attribute on the page.</p></li>
          <li><h3>Safe for agents to read</h3><p>Prompt injection: fixed rules gather the text an agent reads but a person does not see (hidden elements, HTML comments, meta tags, JSON-LD, <code>alt</code> and <code>title</code> attributes, <code>llms.txt</code>, the markdown answer, descriptions in agent files such as an MCP server card or an OpenAPI document), at most 40 passages, and an LLM judge (Claude) classifies each as benign, suspicious or an injection, with a reason. That text is sent to Anthropic’s API and stored by neither the checker nor this site. By fixed rules: invisible Unicode such as tag characters, bidi controls and zero-width runs that hide text from people, and leaked credentials such as private keys and API secrets. These checks only ever cost points.</p></li>
          <li><h3>Delivery</h3><p>Compression on the HTML, caching headers, the response time seen from our server, and the size of the HTML.</p></li>
          <li><h3>Signal to noise</h3><p>The token cost to read each page: tokens an agent downloads against tokens of main content (estimated as characters ÷ 4), what the rest is made of (navigation, markup, inline scripts and JSON, inline styles and SVG), how far into the HTML the content starts, and what a Markdown version would save.</p></li>
          <li><h3>Controls and names</h3><p>What a browser agent sees: an approximation of the accessibility tree, built from the served HTML. Links, buttons and form fields with their roles and names; controls with no usable name; the same name on a dozen links (“Read more” × 12); click targets hiding in a <code>{'<div>'}</code>; form fields without labels.</p></li>
          <li><h3>Structure and barriers</h3><p>Landmarks such as <code>{'<main>'}</code> and <code>{'<nav>'}</code>, heading levels, a skip link; and what stops an agent outright: CAPTCHA markers, a sign-in wall, a cookie-consent overlay, content inside a <code>{'<canvas>'}</code> or a frame from another site. An age gate is reported, not scored.</p></li>
          <li><h3>Agent protocols</h3><p>Whether the site offers agents a way to act, and whether each file follows its standard: an MCP server card and a signed-out MCP <code>initialize</code> at <code>/mcp</code>; OAuth discovery (protected resource, authorization server, OpenID); an A2A agent card; an agent skills index; an ARD manifest; a Web Bot Auth key directory; a UCP commerce profile; HTTP 402 payment offers (x402, MPP); WebMCP tools; schema.org actions. Each is scored only when published: a valid one passes, a broken one warns, a missing one is left out.</p></li>
        </ul>
      </section>

      <section className="polls-steps" aria-labelledby="check-api-title">
        <div className="polls-section-head">
          <span className="category-eyebrow">FOR AGENTS / HTTP + JSON</span>
          <h2 id="check-api-title">One call, no key.</h2>
          <p className="polls-api-links">Full reference for agents: <a href="/check/llms.txt" data-testid="link-check-llms">/check/llms.txt</a> · <a href="/openapi.yaml">OpenAPI 3.1 spec</a></p>
        </div>
        <ol className="polls-step-grid">
          <li>
            <span className="polls-step-number">01</span>
            <h3>Send the address</h3>
            <p>One public <code>http</code> or <code>https</code> URL on the default port. The answer usually takes several seconds; allow up to two minutes.</p>
            <Code>{`curl -X POST ${origin}/api/site-checks \\
  -H 'Content-Type: application/json' \\
  -d '{"url":"https://example.com/pricing"}'`}</Code>
          </li>
          <li>
            <span className="polls-step-number">02</span>
            <h3>Read the report</h3>
            <p>Three <code>scores</code> and an overall one, the <code>formula</code> behind them, the <code>topFixes</code>, every check with its <code>status</code>, <code>detail</code> and <code>fix</code>, for each sampled page its token cost and what a browser agent sees, and <code>signals</code>: every agent-readiness signal in one compact record.</p>
            <Code>{`{"url":"https://example.com/pricing","score":74,
 "scores":{"access":88,"readability":61,
           "actionability":70,"overall":74},
 "topFixes":[{"id":"content-share","gain":5.8,
   "pages":{"affected":4,"checked":6}, …}, …],
 "checks":[{"id":"canonical","status":"warn",
   "points":0.667,"pages":{"affected":4,"checked":6},
   "detail":"4 of 6 sampled pages have no …",
   "fix":"Add a canonical link …"}, …],
 "pages":[{"path":"/pricing","summary":"An agent
   spends about 38,000 tokens to read 1,200
   tokens of content: 3%.","tokens":{…},
   "actionability":{…}}, …]}`}</Code>
          </li>
        </ol>
      </section>

      <ToolFaq route="check">
        <FaqItem q="How is the score worked out?"><p>Access, Readability and Actionability are each 100 × earned ÷ possible weight over their own checks: a pass earns the weight, a warning half, a fail nothing, averaged over the sampled pages; info results are left out. Overall is 40% Access, 35% Readability, 25% Actionability.</p></FaqItem>
        <FaqItem q="Does a high score mean better search rankings?"><p>The scores say whether agents can fetch, read and use the site. They do not predict how it will rank or whether an AI system will cite it.</p></FaqItem>
        <FaqItem q="Does it check more than one page?"><p>Besides the page you enter, up to five more are sampled from the sitemap (or the page’s links) by a fixed rule: the home page, then one page from each top-level section. Nothing <code>robots.txt</code> disallows is fetched.</p></FaqItem>
        <FaqItem q="What does a page cost an agent to read?"><p>One sentence per sampled page, such as “An agent spends about 38,000 tokens to read 1,200 tokens of content: 3%”, with a bar showing where the rest goes: navigation, markup, inline scripts and JSON, inline styles and SVG. Tokens are estimated as characters ÷ 4, which is about right for English text and a rough guide for anything else; no tokenizer and no model is involved.</p></FaqItem>
        <FaqItem q="What does a browser agent see on my page?"><p>Mostly the accessibility tree: roles and names, not pixels. The report shows an outline of that tree as the served HTML gives it, counts the links, buttons and form fields that have a name an agent can use, and lists the ones that do not, with the element and the fix.</p></FaqItem>
        <FaqItem q="Can it check private or internal sites?"><p>The checker refuses private and internal addresses, IP addresses, logins in the URL and ports other than 80 and 443, and re-checks every redirect.</p></FaqItem>
        <FaqItem q="Does it store anything from my site?"><p>Up to 1.5 MB per file, never returned whole: a report quotes at most 200 characters of a public file. Nothing is stored.</p></FaqItem>
        <FaqItem q="Can I share a result?"><p><code>/check?url=https://example.com</code> opens this page and runs the check, so a result can be passed on as a link.</p></FaqItem>
        <FaqItem q="What can’t the checker see?"><p>A firewall that blocks bots by user agent, anything behind a login, and whatever only appears after JavaScript runs. The agent’s view is the accessibility tree of the HTML as served: controls a script creates later are not in it, and an empty app shell shows an agent nothing to act on.</p></FaqItem>
        <FaqItem q="How do I stop the checker from fetching my site?"><p>The checker runs only when someone asks for a check, and it does not consult <code>robots.txt</code> for itself. To refuse it, block the user agent <code>AgenticWebToolsChecker</code> at your server; the report then says the page could not be fetched.</p></FaqItem>
      </ToolFaq>

      <SiteFooter />
    </section>
  </main>;
}
