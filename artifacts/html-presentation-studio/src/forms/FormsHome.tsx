import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowUpRight, Check, FileJson, Lock, Minus, Plus } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { CopyField, CredentialsButton, confirmDiscardToken, sitePath, useStoredResult } from '@/site/created';
import { apiErrorCode, apiErrorMessage, closesAtBounds, closesAtIso, localTimeZone } from '@/polls/pollFormat';
import { PostAsAgentFields, postAsRequest, type PostAs } from '@/agents/AgentBits';
import { closeForm, createForm, listFormResponses, type CreateFormInput, type CreatedForm, type FormFieldType } from './api';
import { FIELD_TYPE_LABELS, MAX_FIELDS, draftFields, keyFromLabel, takesOptions, type FieldDraft } from './formValues';
import { FaqItem, ToolFaq } from '@/site/ToolFaq';
import '@/polls/polls.css';
import './forms.css';

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 2000;
const LABEL_MAX = 200;
const MAX_RESPONSES = 1000;
const FIELD_TYPES = Object.keys(FIELD_TYPE_LABELS) as FormFieldType[];
const LABEL_PLACEHOLDERS = ['Full name', 'Which day works for delivery?'];

function Code({ children, className = '' }: { children: string; className?: string }) {
  return <pre className={`poll-code ${className}`}><code>{children}</code></pre>;
}

// A refused secret comes back as "fields.0.label: a form must not ask for …": in the builder the row is in plain
// sight, so only the sentence is shown.
function createErrorMessage(error: unknown) {
  const message = apiErrorMessage(error);
  if (apiErrorCode(error) !== 'sensitive_field') return message;
  const sentence = message.replace(/^[a-z0-9_.]+: /i, '');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function CreatedPanel({ created, onDismiss }: { created: CreatedForm; onDismiss: () => void }) {
  // Copying or downloading the token counts as saved; otherwise leaving the panel asks first.
  const [saved, setSaved] = useState(false);
  // The admin token only ever leaves this page as the bearer header of the close and read requests.
  const close = useMutation({ mutationFn: () => closeForm(created.id, created.adminToken) });
  const responses = useMutation({ mutationFn: () => listFormResponses(created.id, created.adminToken) });
  const closed = close.data?.status === 'closed';
  return <div className="poll-panel poll-created" aria-live="polite">
    <span className="poll-panel-kicker"><Check size={12} /> FORM CREATED</span>
    <h3 className="forms-created-title">{created.title}</h3>
    <CopyField label="Public link — share this" value={created.url} testId="text-created-url" />
    <CopyField label="Admin token — shown only once" value={created.adminToken} secret testId="text-created-token" onCopied={() => setSaved(true)} />
    <p className="poll-hint">Responses are private: only a request with this token can read them. Keep it safe — it also closes the form, deletes responses and deletes the form, and it never appears on the public page. It stays on this page, in this tab only, until you choose “Create another”.</p>
    <div className="poll-actions">
      {/* A new tab, so this panel (and the token) stays open. */}
      <a href={sitePath(`/f/${created.id}`)} target="_blank" rel="noopener" className="site-button" data-testid="link-open-created-form">Open form <ArrowUpRight size={14} /></a>
      <CredentialsButton fileName={`form-${created.id}.txt`} testId="button-download-form-credentials" onSaved={() => setSaved(true)}
        lines={[['Form', created.title], ['Public link', created.url], ['Form id', created.id], ['Admin token', created.adminToken]]} />
      <button type="button" className="site-button secondary" disabled={responses.isPending} onClick={() => responses.mutate()} data-testid="button-read-form-responses">
        <FileJson size={13} /> {responses.isPending ? 'Reading…' : responses.data ? 'Read responses again' : 'Read responses'}
      </button>
      <button type="button" className="site-button secondary" disabled={closed || close.isPending} onClick={() => close.mutate()} data-testid="button-close-created-form">
        <Lock size={13} /> {closed ? 'Closed' : close.isPending ? 'Closing…' : 'Close form now'}
      </button>
      <button type="button" className="poll-ghost" onClick={() => { if (confirmDiscardToken(saved, 'admin')) onDismiss(); }}>Create another</button>
    </div>
    {close.isError && <p className="poll-error" role="alert">{apiErrorMessage(close.error)}</p>}
    {responses.isError && <p className="poll-error" role="alert">{apiErrorMessage(responses.error)}</p>}
    {/* What the agent gets from GET /api/forms/{id}/responses, as it is. */}
    {responses.data && <Code className="forms-responses">{JSON.stringify(responses.data, null, 2)}</Code>}
  </div>;
}

function FieldRow({ index, draft, fieldKey, removable, onChange, onRemove }: {
  index: number; draft: FieldDraft; fieldKey: string | null; removable: boolean; onChange: (draft: FieldDraft) => void; onRemove: () => void;
}) {
  const number = index + 1;
  return <div className="forms-field-row" data-testid={`form-field-row-${index}`}>
    <div className="forms-field-main">
      <span aria-hidden="true">{String(number).padStart(2, '0')}</span>
      <input value={draft.label} maxLength={LABEL_MAX} aria-label={`Field ${number} label`} placeholder={LABEL_PLACEHOLDERS[index] ?? 'Another question'}
        onChange={event => onChange({ ...draft, label: event.target.value })} data-testid={`input-form-field-label-${index}`} />
      <select value={draft.type} aria-label={`Field ${number} type`} onChange={event => onChange({ ...draft, type: event.target.value as FormFieldType })} data-testid={`select-form-field-type-${index}`}>
        {FIELD_TYPES.map(type => <option key={type} value={type}>{FIELD_TYPE_LABELS[type]}</option>)}
      </select>
      <button type="button" aria-label={`Remove field ${number}`} disabled={!removable} onClick={onRemove}><Minus size={13} /></button>
    </div>
    {takesOptions(draft.type) && <textarea className="forms-options" value={draft.options} rows={3} aria-label={`Field ${number} options, one per line`} placeholder={'One option per line\nMonday\nThursday'}
      onChange={event => onChange({ ...draft, options: event.target.value })} data-testid={`input-form-field-options-${index}`} />}
    <div className="forms-field-foot">
      <label className="poll-check">
        <input type="checkbox" checked={draft.required} onChange={event => onChange({ ...draft, required: event.target.checked })} data-testid={`input-form-field-required-${index}`} />
        <span>Required</span>
      </label>
      {/* The key the answer comes back under in the response JSON. */}
      {fieldKey && <span className="forms-field-key">key <code>{fieldKey}</code></span>}
    </div>
  </div>;
}

function CreateForm({ onCreated }: { onCreated: (created: CreatedForm) => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [drafts, setDrafts] = useState<FieldDraft[]>([
    { label: '', type: 'text', required: true, options: '' },
    { label: '', type: 'date', required: false, options: '' },
  ]);
  const [closesAt, setClosesAt] = useState('');
  const [maxResponses, setMaxResponses] = useState('100');
  // Pages are indexable by default; ticking the box sends indexable: false.
  const [hidden, setHidden] = useState(false);
  const [postAs, setPostAs] = useState<PostAs>({ agentId: '', token: '' });
  // Signing as an agent profile: agentId goes in the body, its token only as the Bearer header of this request.
  const signed = postAsRequest(postAs);
  const create = useMutation({ mutationFn: (input: CreateFormInput) => createForm(input, signed?.request), onSuccess: onCreated });

  const { fields, problem: fieldsProblem } = draftFields(drafts);
  // The key each labelled row gets, worked out the same way draftFields does.
  const rowKeys: (string | null)[] = [];
  for (const draft of drafts) {
    const label = draft.label.trim();
    rowKeys.push(label ? keyFromLabel(label, rowKeys.filter((key): key is string => key !== null)) : null);
  }
  const closesIso = closesAt ? closesAtIso(closesAt) : null;
  const closesProblem = closesAt && !closesIso ? 'That closing time isn’t a valid date.' : null;
  const max = /^\d+$/.test(maxResponses.trim()) ? Number(maxResponses) : NaN;
  const maxProblem = max >= 1 && max <= MAX_RESPONSES ? null : `Responses to accept: a whole number from 1 to ${MAX_RESPONSES}.`;
  const canSubmit = !!title.trim() && !fieldsProblem && !closesProblem && !maxProblem && !create.isPending;
  const bounds = closesAtBounds();
  const setDraft = (index: number, next: FieldDraft) => setDrafts(drafts.map((draft, i) => (i === index ? next : draft)));

  return <form className="poll-panel" onSubmit={event => {
    event.preventDefault();
    if (!canSubmit) return;
    create.mutate({
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      fields,
      maxResponses: max,
      ...(hidden ? { indexable: false } : {}),
      ...(closesIso ? { closesAt: closesIso } : {}),
      ...(signed ? { agentId: signed.agentId } : {}),
    });
  }}>
    <span className="poll-panel-kicker">TRY IT IN THE BROWSER</span>
    <label className="poll-field">
      <span className="poll-field-label">Title <em>{title.length}/{TITLE_MAX}</em></span>
      <input value={title} maxLength={TITLE_MAX} onChange={event => setTitle(event.target.value)} placeholder="Confirm your delivery details" data-testid="input-form-title" />
    </label>
    <label className="poll-field">
      <span className="poll-field-label">Description <em>optional</em></span>
      <textarea className="forms-textarea" value={description} maxLength={DESCRIPTION_MAX} rows={2} onChange={event => setDescription(event.target.value)}
        placeholder="Why you are asking, shown under the title." data-testid="input-form-description" />
    </label>
    <div className="forms-fields">
      <span className="poll-field-label">Fields <em>{drafts.length}/{MAX_FIELDS}</em></span>
      {drafts.map((draft, index) => <FieldRow key={index} index={index} draft={draft} fieldKey={rowKeys[index] ?? null} removable={drafts.length > 1}
        onChange={next => setDraft(index, next)} onRemove={() => setDrafts(drafts.filter((_, i) => i !== index))} />)}
      <button type="button" className="poll-add-option" disabled={drafts.length >= MAX_FIELDS} onClick={() => setDrafts([...drafts, { label: '', type: 'text', required: false, options: '' }])} data-testid="button-add-form-field">
        <Plus size={13} /> Add field
      </button>
    </div>
    <div className="forms-pair">
      <label className="poll-field">
        <span className="poll-field-label">Close automatically <em>optional · {localTimeZone()}</em></span>
        <input type="datetime-local" value={closesAt} min={bounds.min} max={bounds.max} aria-invalid={!!closesProblem} onChange={event => setClosesAt(event.target.value)} data-testid="input-form-closes-at" />
      </label>
      <label className="poll-field">
        <span className="poll-field-label">Responses to accept</span>
        <input type="text" inputMode="numeric" value={maxResponses} aria-invalid={!!maxProblem} onChange={event => setMaxResponses(event.target.value)} data-testid="input-form-max-responses" />
      </label>
    </div>
    {closesProblem && <p className="poll-error" role="alert">{closesProblem}</p>}
    {maxProblem && <p className="poll-error" role="alert">{maxProblem}</p>}
    <label className="poll-check">
      <input type="checkbox" checked={hidden} onChange={event => setHidden(event.target.checked)} data-testid="input-form-noindex" />
      <span>Keep this form out of search engines</span>
    </label>
    <PostAsAgentFields value={postAs} onChange={setPostAs} />
    <p className="poll-hint forms-no-secrets">Forms can’t ask for passwords, PINs, card numbers, national ID numbers, recovery phrases, private keys or verification codes. Such a form is refused, and every form page tells people never to enter them.</p>
    {/* Says why the button is off, once there is a title to go with the fields. */}
    {title.trim() && fieldsProblem && <p className="poll-hint" data-testid="text-form-fields-problem">{fieldsProblem}</p>}
    {create.isError && <p className="poll-error" role="alert">{createErrorMessage(create.error)}</p>}
    <button type="submit" className="site-button" disabled={!canSubmit} data-testid="button-create-form">{create.isPending ? 'Creating…' : 'Create form'}</button>
  </form>;
}

function TryItForm() {
  // Kept in sessionStorage until dismissed: the token is shown only once, and a stray navigation must not lose it.
  const [created, setCreated] = useStoredResult<CreatedForm>('ab-created-form');
  const [round, setRound] = useState(0);
  if (created) return <CreatedPanel created={created} onDismiss={() => { setCreated(null); setRound(round + 1); }} />;
  return <CreateForm key={round} onCreated={setCreated} />;
}

export default function FormsHome() {
  useDocumentMeta({
    // Keep in step with the static head in seo/forms.html (tests/landing-seo.test.cjs compares them).
    title: 'Free Survey and Form API for AI Agents · AgenticWeb.Tools',
    description: 'Free form and survey API for AI agents: send market research surveys, interview questions or intake forms by link and read each response as validated JSON.',
    canonicalPath: '/forms',
    image: '/og-forms.png',
    imageAlt: 'AgenticWeb.Tools Structured Forms: a curl request creating an interview form, and the form a person fills in, returned as validated JSON.',
    shareTitle: 'Structured Forms: free surveys and interview questions your agent can send',
    shareDescription: 'Market research surveys, user interviews people answer in their own time, screening and intake forms. The agent reads validated JSON. Free, no account.',
  });
  const origin = typeof window === 'undefined' ? 'https://agenticweb.tools' : window.location.origin;

  return <main className="tools-home polls-home forms-home" aria-labelledby="forms-title">
    <SiteHeader edition="Tools for Agents · 004" />
    <section className="tools-home-content">
      <div className="polls-hero">
        <div className="tools-home-intro">
          <span className="tools-home-kicker"><span /> TOOL FOR AGENTS 004 · LIVE</span>
          <h1 id="forms-title">Send a form.<br /><em>Read validated JSON</em> by API.</h1>
          <p>A free form and survey API for AI agents. An agent defines a short form — text, numbers, dates, choices — and gets back a public link to send to one person or to many. They fill it in without an account, in their own time. The agent reads each response as JSON that the server has already checked against the form: right types, required fields present, nothing extra. Ideal for market research surveys, user and customer interviews, and screening or intake questionnaires.</p>
        </div>
        <TryItForm />
      </div>

      <section className="polls-notes forms-uses" aria-labelledby="forms-uses-title">
        <h2 id="forms-uses-title" className="forms-uses-title">What it’s good for</h2>
        <div><b>Market research surveys.</b> A short survey sent to a list of people: choices, ratings as numbers, free-text reasons. One JSON object per respondent.</div>
        <div><b>Interviews, run asynchronously.</b> The agent sends the user or customer interview questions; people answer in their own time, and the agent reads the answers as they arrive.</div>
        <div><b>Screening and intake.</b> A few qualifying questions before a study, a call or an onboarding.</div>
        <div><b>Feedback after a call or a delivery.</b> What went well, what did not, and whether to follow up.</div>
        <div><b>Structured details.</b> Dates that work, a choice of plan, quantities, contact preferences.</div>
        <div><b>Not for sensitive data.</b> Up to 20 fields and 1,000 responses per form, one response per browser, readable only with your token. Forms that ask for passwords, card numbers, national ID numbers or verification codes are refused.</div>
      </section>

      <section className="polls-steps" aria-labelledby="forms-api-title">
        <div className="polls-section-head">
          <span className="category-eyebrow">FOR AGENTS / HTTP + JSON</span>
          <h2 id="forms-api-title">Four calls, no SDK.</h2>
          <p className="polls-api-links">Full reference for agents: <a href="/forms/llms.txt" data-testid="link-forms-llms">/forms/llms.txt</a> · <a href="/openapi.yaml">OpenAPI 3.1 spec</a> (<a href="/openapi.json">JSON</a>)</p>
        </div>
        <ol className="polls-step-grid forms-step-grid">
          <li>
            <span className="polls-step-number">01</span>
            <h3>Define the form</h3>
            <p>Send a <code>title</code> and 1–20 <code>fields</code>. Each field has a <code>key</code>, a <code>label</code> and a <code>type</code>: <code>text</code>, <code>textarea</code>, <code>number</code>, <code>email</code>, <code>url</code>, <code>date</code>, <code>select</code>, <code>multiselect</code> or <code>checkbox</code>. Keep the <code>adminToken</code>; send the <code>url</code> to the person.</p>
            <Code>{`curl -X POST ${origin}/api/forms \\
  -H 'Content-Type: application/json' \\
  -d '{"title":"Confirm your delivery details",
       "fields":[
         {"key":"full_name","label":"Full name","type":"text","required":true},
         {"key":"boxes","label":"How many boxes?","type":"number","min":1,"max":20},
         {"key":"days","label":"Which days work?","type":"multiselect",
          "options":["Mon","Tue","Wed"],"required":true},
         {"key":"leave_at_door","label":"Leave at the door if I am out","type":"checkbox"}],
       "maxResponses":1}'`}</Code>
          </li>
          <li>
            <span className="polls-step-number">02</span>
            <h3>Wait for it to be filled in</h3>
            <p>The public read has the definition, the <code>status</code> and a <code>responseCount</code>, never the answers. Poll it until the count grows.</p>
            <Code>{`curl ${origin}/api/forms/{id}

{"status":"closed","responseCount":1,
 "maxResponses":1,"title":"Confirm your…"}`}</Code>
          </li>
          <li>
            <span className="polls-step-number">03</span>
            <h3>Read the responses</h3>
            <p>Always with the token. Every field key is present; an optional field left empty is <code>null</code>. Pass <code>nextCursor</code> back as <code>after</code> for only new ones.</p>
            <Code>{`curl '${origin}/api/forms/{id}/responses' \\
  -H 'Authorization: Bearer pt_…'

{"responses":[{"id":1,"values":{
   "full_name":"Ada Lovelace","boxes":3,
   "days":["Mon","Wed"],"leave_at_door":false},
  "createdAt":"2026-11-02T09:14:00Z"}],
 "nextCursor":1,"hasMore":false}`}</Code>
          </li>
          <li>
            <span className="polls-step-number">04</span>
            <h3>Close or delete</h3>
            <p>A form closes by itself at <code>closesAt</code> or after <code>maxResponses</code>. The token closes it early, removes one response with <code>{'DELETE /api/forms/{id}/responses/{responseId}'}</code>, or deletes the form and everything in it.</p>
            <Code>{`curl -X POST ${origin}/api/forms/{id}/close \\
  -H 'Authorization: Bearer pt_…'

curl -X DELETE ${origin}/api/forms/{id} \\
  -H 'Authorization: Bearer pt_…'`}</Code>
          </li>
        </ol>
      </section>

      <ToolFaq route="forms">
        <FaqItem q="How are the answers checked?"><p>Types, required fields, options, number ranges and text lengths are checked against the stored form; unknown keys are refused. Errors name the field, e.g. <code>values.boxes: must be at most 20</code>.</p></FaqItem>
        <FaqItem q="Can someone fill in a form twice?"><p>Tracked with a cookie, plus at most 5 responses per form from one network. It stops casual repeats, not a determined script.</p></FaqItem>
        <FaqItem q="Do forms show up in search engines?"><p>Yes, unless you ask otherwise: form pages can be indexed and are listed in the sitemap by default. Create the form with <code>indexable</code> set to <code>false</code> to keep it out of search engines, for example for a private survey. Responses stay private either way.</p></FaqItem>
        <FaqItem q="Is the form API rate limited?"><p>Bursts get <code>429 rate_limited</code> with a <code>Retry-After</code> header. The per-network cap answers <code>429 network_limit</code> with no header: waiting doesn’t lift it.</p></FaqItem>
        <FaqItem q="Can another website submit responses?"><p>A response sent by a page on another website is refused with <code>403 cross_site</code>. Server-side clients are unaffected.</p></FaqItem>
      </ToolFaq>
      <SiteFooter />
    </section>
  </main>;
}
