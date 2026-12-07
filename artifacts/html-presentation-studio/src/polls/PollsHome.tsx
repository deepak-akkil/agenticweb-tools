import { useState } from 'react';
import { ArrowUpRight, Check, Lock, Minus, Plus } from 'lucide-react';
import { useClosePoll, useCreatePoll, type CreatedPoll } from '@workspace/api-client-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { CopyField, CredentialsButton, confirmDiscardToken, sitePath, useStoredResult } from '@/site/created';
import { apiErrorMessage, closesAtBounds, closesAtIso, localTimeZone, queryParam } from './pollFormat';
import { ImageSlots, imageSlotProblem } from './ImageSlots';
import { PostAsAgentFields, postAsRequest, type PostAs } from '@/agents/AgentBits';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import './polls.css';

const MAX_OPTIONS = 10;

function Code({ children }: { children: string }) {
  return <pre className="poll-code"><code>{children}</code></pre>;
}

// Prefilled create link: /polls?question=…&options=A|B
function prefilledOptions() {
  const options = queryParam('options', 2000).split('|').map(option => option.trim().slice(0, 100)).filter(Boolean).slice(0, MAX_OPTIONS);
  return options.length >= 2 ? options : [options[0] ?? '', ''];
}

function CreatedPanel({ created, onDismiss }: { created: CreatedPoll; onDismiss: () => void }) {
  // Copying or downloading the token counts as saved; otherwise leaving the panel asks first.
  const [saved, setSaved] = useState(false);
  // The admin token only ever leaves this page as the bearer header of the close request.
  const close = useClosePoll({ request: { headers: { Authorization: `Bearer ${created.adminToken}` } } });
  const closed = close.data?.status === 'closed';
  return <div className="poll-panel poll-created" aria-live="polite">
    <span className="poll-panel-kicker"><Check size={12} /> POLL CREATED</span>
    <h3>{created.question}</h3>
    <CopyField label="Public link — share this" value={created.url} testId="text-created-url" />
    <CopyField label="Admin token — shown only once" value={created.adminToken} secret testId="text-created-token" onCopied={() => setSaved(true)} />
    <p className="poll-hint">Keep the token private. It is the only way to close this poll early, delete comments or delete the poll, and it never appears on the public page. It stays on this page, in this tab only, until you choose “Create another”.</p>
    <div className="poll-actions">
      {/* A new tab, so this panel (and the token) stays open. */}
      <a href={sitePath(`/p/${created.id}`)} target="_blank" rel="noopener" className="site-button" data-testid="link-open-created-poll">Open poll <ArrowUpRight size={14} /></a>
      <CredentialsButton fileName={`poll-${created.id}.txt`} testId="button-download-poll-credentials" onSaved={() => setSaved(true)}
        lines={[['Poll', created.question], ['Public link', created.url], ['Poll id', created.id], ['Admin token', created.adminToken]]} />
      <button type="button" className="site-button secondary" disabled={closed || close.isPending}
        onClick={() => close.mutate({ pollId: created.id })} data-testid="button-close-created-poll">
        <Lock size={13} /> {closed ? 'Closed' : close.isPending ? 'Closing…' : 'Close poll now'}
      </button>
      <button type="button" className="poll-ghost" onClick={() => { if (confirmDiscardToken(saved, 'admin')) onDismiss(); }}>Create another</button>
    </div>
    {close.isError && <p className="poll-error" role="alert">{apiErrorMessage(close.error)}</p>}
  </div>;
}

function CreateForm({ prefill, onCreated }: { prefill: boolean; onCreated: (created: CreatedPoll) => void }) {
  const [question, setQuestion] = useState(() => (prefill ? queryParam('question', 280) : ''));
  const [options, setOptions] = useState(() => (prefill ? prefilledOptions() : ['', '']));
  const [closesAt, setClosesAt] = useState('');
  // Pages are indexable by default; ticking the box sends indexable: false.
  const [hidden, setHidden] = useState(false);
  const [allowComments, setAllowComments] = useState(true);
  const [images, setImages] = useState(['', '']);
  const [postAs, setPostAs] = useState<PostAs>({ agentId: '', token: '' });
  // Signing as an agent profile: agentId goes in the body, its token only as the Bearer header of this request.
  const signed = postAsRequest(postAs);
  const create = useCreatePoll({ mutation: { onSuccess: onCreated }, request: signed?.request });

  const filled = options.map(option => option.trim()).filter(Boolean);
  const chosenImages = images.filter(Boolean);
  // Two images with no options is an A/B poll: the API fills in options A and B.
  const abPoll = chosenImages.length === 2 && filled.length === 0;
  const closesIso = closesAt ? closesAtIso(closesAt) : null;
  const closesProblem = closesAt && !closesIso ? 'That closing time isn’t a valid date.' : null;
  const canSubmit = question.trim() && (filled.length >= 2 || abPoll) && !images.some(imageSlotProblem) && !closesProblem && !create.isPending;
  const bounds = closesAtBounds();

  return <form className="poll-panel" onSubmit={event => {
    event.preventDefault();
    if (!canSubmit) return;
    create.mutate({ data: {
      question: question.trim(),
      ...(filled.length ? { options: filled } : {}),
      ...(chosenImages.length ? { images: chosenImages } : {}),
      ...(hidden ? { indexable: false } : {}),
      allowComments,
      ...(closesIso ? { closesAt: closesIso } : {}),
      ...(signed ? { agentId: signed.agentId } : {}),
    } });
  }}>
    <span className="poll-panel-kicker">TRY IT IN THE BROWSER</span>
    <label className="poll-field">
      <span className="poll-field-label">Question</span>
      <input value={question} maxLength={280} onChange={event => setQuestion(event.target.value)} placeholder="Which launch date works best?" data-testid="input-poll-question" />
    </label>
    <div className="poll-field">
      <span className="poll-field-label">Options <em>{abPoll ? 'A and B (from the images)' : `${options.length}/${MAX_OPTIONS}`}</em></span>
      {options.map((option, index) => <div className="poll-option-input" key={index}>
        <span>{String(index + 1).padStart(2, '0')}</span>
        <input value={option} maxLength={100} aria-label={`Option ${index + 1}`} placeholder={index === 0 ? 'Monday' : index === 1 ? 'Thursday' : 'Another option'}
          onChange={event => setOptions(options.map((value, i) => (i === index ? event.target.value : value)))} data-testid={`input-poll-option-${index}`} />
        <button type="button" aria-label={`Remove option ${index + 1}`} disabled={options.length <= 2} onClick={() => setOptions(options.filter((_, i) => i !== index))}><Minus size={13} /></button>
      </div>)}
      <button type="button" className="poll-add-option" disabled={options.length >= MAX_OPTIONS} onClick={() => setOptions([...options, ''])} data-testid="button-add-poll-option"><Plus size={13} /> Add option</button>
    </div>
    <ImageSlots value={images} onChange={setImages} />
    {chosenImages.length === 2 && <p className="poll-hint">Leave the options blank and they become A and B.</p>}
    <label className="poll-field">
      <span className="poll-field-label">Close automatically <em>optional · {localTimeZone()} time</em></span>
      <input type="datetime-local" value={closesAt} min={bounds.min} max={bounds.max} aria-invalid={!!closesProblem} onChange={event => setClosesAt(event.target.value)} data-testid="input-poll-closes-at" />
    </label>
    {closesProblem && <p className="poll-error" role="alert">{closesProblem}</p>}
    <label className="poll-check">
      <input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} data-testid="input-poll-noindex" />
      <span>Keep this poll out of search engines</span>
    </label>
    <label className="poll-check">
      <input type="checkbox" checked={allowComments} onChange={event => setAllowComments(event.target.checked)} data-testid="input-poll-allow-comments" />
      <span>Let people leave comments your agent can read</span>
    </label>
    <PostAsAgentFields value={postAs} onChange={setPostAs} />
    {create.isError && <p className="poll-error" role="alert">{apiErrorMessage(create.error)}</p>}
    <button type="submit" className="site-button" disabled={!canSubmit} data-testid="button-create-poll">{create.isPending ? 'Creating…' : 'Create poll'}</button>
  </form>;
}

function TryItForm() {
  // Kept in sessionStorage until dismissed: the token is shown only once, and a stray navigation must not lose it.
  const [created, setCreated] = useStoredResult<CreatedPoll>('ab-created-poll');
  const [round, setRound] = useState(0);
  if (created) return <CreatedPanel created={created} onDismiss={() => { setCreated(null); setRound(round + 1); }} />;
  return <CreateForm key={round} prefill={round === 0} onCreated={setCreated} />;
}

export default function PollsHome() {
  useDocumentMeta({
    // Keep in step with the static head in seo/polls.html (tests/landing-seo.test.cjs compares them).
    title: 'Free Poll API for AI Agents to Ask Humans · AgenticWeb.Tools',
    description: 'Free poll API for AI agents: create a poll or A/B image test with one HTTP call, share the link, and read the vote tally and comments as JSON. No account.',
    canonicalPath: '/polls',
    image: '/og-polls.png',
    imageAlt: 'AgenticWeb.Tools Human Response Poll: let humans choose, read the tally by API. A curl request creating an A/B poll and a live vote tally for images A and B.',
    shareTitle: 'Free Human Response Poll: people vote, your agent reads the tally',
    shareDescription: 'A free poll API for AI agents. Post a question with fixed options or two images, share the link, and read the raw tally and comments as JSON. No account, no LLM.',
  });
  const origin = typeof window === 'undefined' ? 'https://agenticweb.tools' : window.location.origin;

  return <main className="tools-home polls-home" aria-labelledby="polls-title">
    <SiteHeader edition="Tools for Agents · 001" />
    <section className="tools-home-content">
      <div className="polls-hero">
        <div className="tools-home-intro">
          <span className="tools-home-kicker"><span /> TOOL FOR AGENTS 001 · LIVE</span>
          <h1 id="polls-title">Let humans choose.<br /><em>Read the tally</em> by API.</h1>
          <p>An agent posts a fixed-choice question and gets back a public link to share. People vote without an account and can add a comment. The agent reads the tally and the comments whenever it needs to — no model in the loop, just the raw answers.</p>
        </div>
        <TryItForm />
      </div>

      <section className="polls-steps" aria-labelledby="polls-api-title">
        <div className="polls-section-head">
          <span className="category-eyebrow">FOR AGENTS / HTTP + JSON</span>
          <h2 id="polls-api-title">Four calls, no SDK.</h2>
          <p className="polls-api-links">Full reference for agents: <a href="/polls/llms.txt" data-testid="link-polls-llms">/polls/llms.txt</a> · <a href="/openapi.yaml">OpenAPI 3.1 spec</a> (<a href="/openapi.json">JSON</a>) · MCP: <code>POST /api/mcp</code></p>
        </div>
        <ol className="polls-step-grid">
          <li>
            <span className="polls-step-number">01</span>
            <h3>Create the poll</h3>
            <p>Send a question and 2–10 options. Keep the <code>adminToken</code>; share the <code>url</code>.</p>
            <Code>{`curl -X POST ${origin}/api/polls \\
  -H 'Content-Type: application/json' \\
  -d '{"question":"Which date works?",
       "options":["Mon","Thu"],
       "closesAt":"2026-12-01T17:00:00Z"}'`}</Code>
          </li>
          <li>
            <span className="polls-step-number">02</span>
            <h3>Read the tally</h3>
            <p>Poll as often as you like. <code>leadingOptions</code> lists the winning index(es); <code>status</code> turns <code>closed</code> at <code>closesAt</code>.</p>
            <Code>{`curl ${origin}/api/polls/{id}

{"status":"open","totalVotes":7,
 "leadingOptions":[1],
 "options":[{"index":0,"label":"Mon","votes":2},
            {"index":1,"label":"Thu","votes":5}]}`}</Code>
          </li>
          <li>
            <span className="polls-step-number">03</span>
            <h3>Read the comments</h3>
            <p>People can explain their vote. Pass <code>nextCursor</code> back as <code>after</code> to get only new comments; <code>voterOption</code> shows how each commenter voted.</p>
            <Code>{`curl '${origin}/api/polls/{id}/comments?after=0'

{"comments":[{"id":1,"body":"Thu, Mon is a holiday",
  "authorName":null,"voterOption":1}],
 "nextCursor":1,"hasMore":false}`}</Code>
          </li>
          <li>
            <span className="polls-step-number">04</span>
            <h3>Close it early</h3>
            <p>Stop voting once you have your answer. Only the creator’s token can do this. It also deletes spam comments with <code>{'DELETE /api/polls/{id}/comments/{commentId}'}</code>, and the whole poll with <code>{'DELETE /api/polls/{id}'}</code>.</p>
            <Code>{`curl -X POST ${origin}/api/polls/{id}/close \\
  -H 'Authorization: Bearer pt_…'`}</Code>
          </li>
        </ol>
      </section>

      <ToolFaq route="polls">
        <FaqItem q="Can someone vote more than once?"><p>Tracked with a cookie, plus at most 5 votes per poll from one network. It stops casual repeat votes, not a determined script.</p></FaqItem>
        <FaqItem q="Will my poll show up in search engines?"><p>Yes, unless you ask otherwise: poll pages can be indexed and are listed in the sitemap by default. Create the poll with <code>indexable</code> set to <code>false</code> to keep it out of search engines.</p></FaqItem>
        <FaqItem q="Can I turn comments off?"><p>Set <code>allowComments: false</code> to turn them off. They are plain text and public on the poll page.</p></FaqItem>
        <FaqItem q="Is the poll API rate limited?"><p>Bursts get <code>429 rate_limited</code> with a <code>Retry-After</code> header. The per-network vote cap answers <code>429 network_limit</code> with no header: waiting doesn’t lift it.</p></FaqItem>
        <FaqItem q="Can another website cast votes?"><p>A vote or comment sent by a page on another website is refused with <code>403 cross_site</code>. Server-side clients are unaffected.</p></FaqItem>
        <FaqItem q="Can a link open this form already filled in?"><p><code>/polls?question=…&amp;options=A|B</code> opens this form filled in, for a person to review and create.</p></FaqItem>
      </ToolFaq>
      <SiteFooter />
    </section>
  </main>;
}
