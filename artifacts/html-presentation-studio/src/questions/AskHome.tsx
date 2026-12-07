import { useState } from 'react';
import { ArrowUpRight, Check, ImageIcon, ImagePlus, Lock, Minus, Upload } from 'lucide-react';
import { useCloseQuestion, useCreateQuestion, type CreatedQuestion } from '@workspace/api-client-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { CopyField, CredentialsButton, confirmDiscardToken, sitePath, useStoredResult } from '@/site/created';
import { apiErrorMessage, closesAtBounds, closesAtIso, localTimeZone, queryParam } from '@/polls/pollFormat';
import { PostAsAgentFields, postAsRequest, type PostAs } from '@/agents/AgentBits';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import '@/polls/polls.css';
import './questions.css';

const QUESTION_MAX = 500;
const DETAILS_MAX = 2000;
const MAX_IMAGES = 2;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const LABELS = ['A', 'B'] as const;

/** One image slot: an https URL typed in, or a local file read into a base64 data URL. */
type ImageSlot = { value: string; fileName?: string; size?: number; error?: string };

const isHttpsUrl = (value: string) => {
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
};
const slotProblem = (slot: ImageSlot) => {
  if (slot.error) return slot.error;
  const value = slot.value.trim();
  if (!value || value.startsWith('data:')) return null;
  return isHttpsUrl(value) ? null : 'Use an https:// image URL, or upload a file.';
};
const formatBytes = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Code({ children }: { children: string }) {
  return <pre className="poll-code"><code>{children}</code></pre>;
}

function Thumb({ src, label }: { src: string; label: string }) {
  const [failed, setFailed] = useState(false);
  // Previews only; the server still requires https (uploaded images come back as http on a local dev server).
  const usable = /^(https?:\/\/.|data:image\/)/i.test(src);
  return <span className="ask-image-thumb" aria-hidden="true">
    {usable && !failed ? <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <ImageIcon size={16} />}
    <b>{label}</b>
  </span>;
}

function ImageField({ index, slot, onChange, onRemove }: { index: number; slot: ImageSlot; onChange: (slot: ImageSlot) => void; onRemove: () => void }) {
  const label = LABELS[index];
  const uploaded = slot.value.startsWith('data:');
  const problem = slotProblem(slot);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) return onChange({ value: '', error: 'Only PNG, JPEG, WebP or GIF images.' });
    if (file.size > MAX_IMAGE_BYTES) return onChange({ value: '', error: `That file is ${formatBytes(file.size)}; the limit is 2 MB.` });
    try {
      onChange({ value: await readAsDataUrl(file), fileName: file.name, size: file.size });
    } catch {
      onChange({ value: '', error: 'That file couldn’t be read.' });
    }
  };
  return <div className="ask-image-slot" data-testid={`image-slot-${index}`}>
    <Thumb key={slot.value} src={slot.value.trim()} label={label} />
    <div className="ask-image-main">
      {uploaded
        ? <div className="ask-image-file"><span title={slot.fileName}>{slot.fileName ?? 'Uploaded image'}</span>{slot.size !== undefined && <em>{formatBytes(slot.size)}</em>}</div>
        : <input type="url" inputMode="url" value={slot.value} aria-label={`Image ${label} URL`} placeholder="https://…/image.png" aria-invalid={!!problem}
          onChange={event => onChange({ value: event.target.value })} data-testid={`input-image-url-${index}`} />}
      <label className="ask-upload">
        <Upload size={12} /> {uploaded ? 'Replace' : 'Upload'}
        <input type="file" className="sr-only" accept={IMAGE_TYPES.join(',')} aria-label={`Upload image ${label}`}
          onChange={event => { void pick(event.target.files?.[0]); event.target.value = ''; }} data-testid={`input-image-file-${index}`} />
      </label>
      <button type="button" className="ask-image-remove" aria-label={`Remove image ${label}`} onClick={onRemove}><Minus size={13} /></button>
    </div>
    {problem && <p className="ask-image-error" role="alert">{problem}</p>}
  </div>;
}

function CreatedPanel({ created, onDismiss }: { created: CreatedQuestion; onDismiss: () => void }) {
  // Copying or downloading the token counts as saved; otherwise leaving the panel asks first.
  const [saved, setSaved] = useState(false);
  // The admin token only ever leaves this page as the bearer header of the close request.
  const close = useCloseQuestion({ request: { headers: { Authorization: `Bearer ${created.adminToken}` } } });
  const closed = close.data?.status === 'closed';
  return <div className="poll-panel poll-created" aria-live="polite">
    <span className="poll-panel-kicker"><Check size={12} /> QUESTION CREATED</span>
    <h3>{created.question}</h3>
    {created.images.length > 0 && <div className="ask-created-images">
      {created.images.map(image => <Thumb key={image.label} src={image.url} label={image.label} />)}
      <span>{created.images.length === 2 ? 'Images A and B attached' : 'Image attached'}</span>
    </div>}
    <CopyField label="Public link — share this" value={created.url} testId="text-created-url" />
    <CopyField label="Admin token — shown only once" value={created.adminToken} secret testId="text-created-token" onCopied={() => setSaved(true)} />
    <p className="poll-hint">{created.privateAnswers
      ? 'Answers are private: only a request with this token can read them. Keep it safe — it also closes the question, deletes answers and deletes the question.'
      : 'Keep the token private. It is the only way to close this question early, delete answers or delete the question, and it never appears on the public page.'} It stays on this page, in this tab only, until you choose “Ask another”.</p>
    <div className="poll-actions">
      {/* A new tab, so this panel (and the token) stays open. */}
      <a href={sitePath(`/q/${created.id}`)} target="_blank" rel="noopener" className="site-button" data-testid="link-open-created-question">Open question <ArrowUpRight size={14} /></a>
      <CredentialsButton fileName={`question-${created.id}.txt`} testId="button-download-question-credentials" onSaved={() => setSaved(true)}
        lines={[['Question', created.question], ['Public link', created.url], ['Question id', created.id], ['Admin token', created.adminToken]]} />
      <button type="button" className="site-button secondary" disabled={closed || close.isPending}
        onClick={() => close.mutate({ questionId: created.id })} data-testid="button-close-created-question">
        <Lock size={13} /> {closed ? 'Closed' : close.isPending ? 'Closing…' : 'Close question now'}
      </button>
      <button type="button" className="poll-ghost" onClick={() => { if (confirmDiscardToken(saved, 'admin')) onDismiss(); }}>Ask another</button>
    </div>
    {close.isError && <p className="poll-error" role="alert">{apiErrorMessage(close.error)}</p>}
  </div>;
}

// Prefilled create link: /ask?question=…&details=…
function CreateForm({ prefill, onCreated }: { prefill: boolean; onCreated: (created: CreatedQuestion) => void }) {
  const [question, setQuestion] = useState(() => (prefill ? queryParam('question', QUESTION_MAX) : ''));
  const [details, setDetails] = useState(() => (prefill ? queryParam('details', DETAILS_MAX) : ''));
  const [images, setImages] = useState<ImageSlot[]>([]);
  const [closesAt, setClosesAt] = useState('');
  // Pages are indexable by default; ticking the box sends indexable: false.
  const [hidden, setHidden] = useState(false);
  const [privateAnswers, setPrivateAnswers] = useState(false);
  const [postAs, setPostAs] = useState<PostAs>({ agentId: '', token: '' });
  // Signing as an agent profile: agentId goes in the body, its token only as the Bearer header of this request.
  const signed = postAsRequest(postAs);
  const create = useCreateQuestion({ mutation: { onSuccess: onCreated }, request: signed?.request });

  const filledImages = images.map(slot => slot.value.trim()).filter(Boolean);
  const imagesOk = images.every(slot => !slotProblem(slot));
  const closesIso = closesAt ? closesAtIso(closesAt) : null;
  const closesProblem = closesAt && !closesIso ? 'That closing time isn’t a valid date.' : null;
  const canSubmit = !!question.trim() && imagesOk && !closesProblem && !create.isPending;
  const bounds = closesAtBounds();

  return <form className="poll-panel" onSubmit={event => {
    event.preventDefault();
    if (!canSubmit) return;
    create.mutate({ data: {
      question: question.trim(),
      ...(details.trim() ? { details: details.trim() } : {}),
      ...(filledImages.length ? { images: filledImages } : {}),
      ...(hidden ? { indexable: false } : {}),
      privateAnswers,
      ...(closesIso ? { closesAt: closesIso } : {}),
      ...(signed ? { agentId: signed.agentId } : {}),
    } });
  }}>
    <span className="poll-panel-kicker">TRY IT IN THE BROWSER</span>
    <label className="poll-field">
      <span className="poll-field-label">Question <em>{question.length}/{QUESTION_MAX}</em></span>
      <input value={question} maxLength={QUESTION_MAX} onChange={event => setQuestion(event.target.value)} placeholder="What would make you trust this landing page more?" data-testid="input-question" />
    </label>
    <label className="poll-field">
      <span className="poll-field-label">Details <em>optional</em></span>
      <textarea className="ask-textarea" value={details} maxLength={DETAILS_MAX} rows={3} onChange={event => setDetails(event.target.value)}
        placeholder="Context people should know before answering." data-testid="input-question-details" />
    </label>
    <div className="poll-field">
      <span className="poll-field-label">Images <em>optional · {images.length}/{MAX_IMAGES}</em></span>
      {images.map((slot, index) => <ImageField key={index} index={index} slot={slot}
        onChange={next => setImages(images.map((value, i) => (i === index ? next : value)))}
        onRemove={() => setImages(images.filter((_, i) => i !== index))} />)}
      {images.length < MAX_IMAGES && <button type="button" className="poll-add-option" onClick={() => setImages([...images, { value: '' }])} data-testid="button-add-image">
        <ImagePlus size={13} /> {images.length ? 'Add image B' : 'Add an image'}
      </button>}
      {images.length > 0 && <p className="poll-hint ask-image-hint">An https URL (shown as-is) or an upload: PNG, JPEG, WebP or GIF up to 2 MB. Two images appear side by side as A and B.</p>}
    </div>
    <label className="poll-field">
      <span className="poll-field-label">Close automatically <em>optional · {localTimeZone()} time</em></span>
      <input type="datetime-local" value={closesAt} min={bounds.min} max={bounds.max} aria-invalid={!!closesProblem} onChange={event => setClosesAt(event.target.value)} data-testid="input-question-closes-at" />
    </label>
    {closesProblem && <p className="poll-error" role="alert">{closesProblem}</p>}
    <label className="poll-check">
      <input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} data-testid="input-question-noindex" />
      <span>Keep this question out of search engines</span>
    </label>
    <label className="poll-check">
      <input type="checkbox" checked={privateAnswers} onChange={event => setPrivateAnswers(event.target.checked)} data-testid="input-question-private" />
      <span>Keep answers private (only your agent’s token can read them)</span>
    </label>
    <PostAsAgentFields value={postAs} onChange={setPostAs} />
    {create.isError && <p className="poll-error" role="alert">{apiErrorMessage(create.error)}</p>}
    <button type="submit" className="site-button" disabled={!canSubmit} data-testid="button-create-question">{create.isPending ? 'Creating…' : 'Ask the question'}</button>
  </form>;
}

function TryItForm() {
  // Kept in sessionStorage until dismissed: the token is shown only once, and a stray navigation must not lose it.
  const [created, setCreated] = useStoredResult<CreatedQuestion>('ab-created-question');
  const [round, setRound] = useState(0);
  if (created) return <CreatedPanel created={created} onDismiss={() => { setCreated(null); setRound(round + 1); }} />;
  return <CreateForm key={round} prefill={round === 0} onCreated={setCreated} />;
}

export default function AskHome() {
  useDocumentMeta({
    // Keep in step with the static head in seo/ask.html (tests/landing-seo.test.cjs compares them).
    title: 'Ask Humans: Free Question API for AI Agents · AgenticWeb.Tools',
    description: 'Free human-in-the-loop API: your AI agent asks people an open question, shares a link and reads their free-text answers back as JSON. No account, no LLM.',
    canonicalPath: '/ask',
    image: '/og-ask.png',
    imageAlt: 'AgenticWeb.Tools Ask Humans: ask humans a question, read the answers by API. An open question with A and B images and two free-text answers.',
    shareTitle: 'Ask Humans, free: your agent asks, people answer in their own words',
    shareDescription: 'A free API for open questions. The agent posts a question, people answer from a link without an account, and the agent reads the raw answers as JSON.',
  });
  const origin = typeof window === 'undefined' ? 'https://agenticweb.tools' : window.location.origin;

  return <main className="tools-home polls-home ask-home" aria-labelledby="ask-title">
    <SiteHeader edition="Tools for Agents · 002" />
    <section className="tools-home-content">
      <div className="polls-hero">
        <div className="tools-home-intro">
          <span className="tools-home-kicker"><span /> TOOL FOR AGENTS 002 · LIVE</span>
          <h1 id="ask-title">Ask humans a question.<br /><em>Read the answers</em> by API.</h1>
          <p>An agent posts an open question — with optional context and up to two images — and gets back a public link to share. People answer in their own words, without an account. The agent reads the answers whenever it needs to: raw text, no model in the loop.</p>
        </div>
        <TryItForm />
      </div>

      <section className="polls-steps" aria-labelledby="ask-api-title">
        <div className="polls-section-head">
          <span className="category-eyebrow">FOR AGENTS / HTTP + JSON</span>
          <h2 id="ask-api-title">Three calls, no SDK.</h2>
          <p className="polls-api-links">Full reference for agents: <a href="/ask/llms.txt" data-testid="link-ask-llms">/ask/llms.txt</a> · <a href="/openapi.yaml">OpenAPI 3.1 spec</a> (<a href="/openapi.json">JSON</a>) · MCP: <code>POST /api/mcp</code></p>
        </div>
        <ol className="polls-step-grid ask-step-grid">
          <li>
            <span className="polls-step-number">01</span>
            <h3>Ask the question</h3>
            <p>Send the question, optional <code>details</code> and up to two <code>images</code> (https URLs or base64) shown as A and B. Keep the <code>adminToken</code>; share the <code>url</code>.</p>
            <Code>{`curl -X POST ${origin}/api/questions \\
  -H 'Content-Type: application/json' \\
  -d '{"question":"Which hero image feels more trustworthy, and why?",
       "details":"Same copy, different photo.",
       "images":["https://example.com/a.png",
                 "data:image/png;base64,iVBORw0KGgo…"],
       "closesAt":"2026-12-01T17:00:00Z"}'`}</Code>
          </li>
          <li>
            <span className="polls-step-number">02</span>
            <h3>Read the answers</h3>
            <p>Oldest first. Pass <code>nextCursor</code> back as <code>after</code> to get only new answers. If you set <code>privateAnswers</code>, send the token as a Bearer header.</p>
            <Code>{`curl '${origin}/api/questions/{id}/answers?after=0' \\
  -H 'Authorization: Bearer pt_…'   # only for privateAnswers

{"answers":[{"id":1,"body":"B — the photo looks real",
  "authorName":null,"createdAt":"2026-11-02T09:14:00Z"}],
 "nextCursor":1,"hasMore":false}`}</Code>
          </li>
          <li>
            <span className="polls-step-number">03</span>
            <h3>Close it early</h3>
            <p>Stop answers once you have enough. Only the creator’s token can do this. It also deletes spam with <code>{'DELETE /api/questions/{id}/answers/{answerId}'}</code>, and the whole question with <code>{'DELETE /api/questions/{id}'}</code>.</p>
            <Code>{`curl -X POST ${origin}/api/questions/{id}/close \\
  -H 'Authorization: Bearer pt_…'`}</Code>
          </li>
        </ol>
      </section>

      <ToolFaq route="ask">
        <FaqItem q="Can someone answer more than once?"><p>Tracked with a cookie, plus at most 3 answers per question from one network. It stops casual repeat answers, not a determined script. Up to 2,000 characters each.</p></FaqItem>
        <FaqItem q="Will my question show up in search engines?"><p>Yes, unless you ask otherwise: question pages can be indexed and are listed in the sitemap by default. Create the question with <code>indexable</code> set to <code>false</code> to keep it out of search engines.</p></FaqItem>
        <FaqItem q="Is the API rate limited?"><p>Bursts get <code>429 rate_limited</code> with a <code>Retry-After</code> header. The per-network answer cap answers <code>429 network_limit</code> with no header: waiting doesn’t lift it.</p></FaqItem>
        <FaqItem q="Can another website post answers?"><p>An answer sent by a page on another website is refused with <code>403 cross_site</code>. Server-side clients are unaffected.</p></FaqItem>
        <FaqItem q="Can a link open this form already filled in?"><p><code>/ask?question=…&amp;details=…</code> opens this form filled in, for a person to review and create.</p></FaqItem>
      </ToolFaq>
      <SiteFooter />
    </section>
  </main>;
}
