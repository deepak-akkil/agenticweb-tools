import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Clock3, Copy, Lock, RotateCw, ShieldAlert, UserCheck } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { useCopy } from '@/site/created';
import { apiErrorCode, apiErrorMessage, apiErrorStatus, formatDeadline, shouldRetry } from '@/polls/pollFormat';
import { AgentByline } from '@/agents/AgentBits';
import { formQueryKey, getForm, submitFormResponse, type Form, type FormField, type FormValues } from './api';
import { emptyAnswer, emptyAnswers, rangeHint, readAnswers, scaleSteps, serverProblem, type Answer, type Answers } from './formValues';
import '@/polls/polls.css';
import './forms.css';

// Same clipping as the other item pages, so a long title doesn't flood the tab.
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// The API reports whether this browser submitted from its cookie. With cookies blocked that comes back false on the
// next refresh, so the response just sent is also remembered here (this tab only) and the form doesn't reappear.
const submittedKey = (formId: string) => `ab-submitted:${formId}`;
function readSubmitted(formId: string) {
  try { return window.sessionStorage.getItem(submittedKey(formId)) !== null; } catch { return false; }
}

// A field may be keyed "constructor", which every plain object already has (inherited): only own entries count.
const own = <T,>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** The fixed warning on every form: this tool refuses forms that ask for secrets, and people should know it. */
function NoSecretsNotice() {
  return <p className="form-notice" role="note" data-testid="text-no-secrets">
    <ShieldAlert size={15} aria-hidden="true" />
    <span><b>Never enter passwords, card numbers or verification codes here.</b> No form on this site may ask for them. If this one seems to, close the page.</span>
  </p>;
}

function FieldControl({ field, answer, problem, onChange }: { field: FormField; answer: Answer; problem: string | undefined; onChange: (answer: Answer) => void }) {
  const id = `form-field-${field.key}`;
  const scale = scaleSteps(field);
  // A scale shows its own ends, so it needs no "A number from 1 to 10." line.
  const range = scale ? null : rangeHint(field);
  const helpId = field.help ? `${id}-help` : undefined;
  const rangeId = range ? `${id}-range` : undefined;
  const errorId = problem ? `${id}-error` : undefined;
  // What a screen reader reads after the label: the help text, the accepted range, then the problem.
  const describedBy = [helpId, rangeId, errorId].filter(Boolean).join(' ') || undefined;
  const invalid = problem ? true : undefined;
  const mark = field.required && <><span className="form-required" aria-hidden="true">*</span><span className="sr-only"> (required)</span></>;
  const help = <>
    {field.help && <p className="form-help" id={helpId}>{field.help}</p>}
    {range && <p className="form-help" id={rangeId}>{range}</p>}
  </>;
  const error = problem && <p className="form-field-error" id={errorId} data-testid={`error-${field.key}`}>{problem}</p>;
  const text = typeof answer === 'string' ? answer : '';
  const testId = `input-${field.key}`;

  if (field.type === 'checkbox') {
    return <div className="form-field">
      <label className="form-choice">
        <input type="checkbox" id={id} checked={answer === true} required={field.required} aria-invalid={invalid} aria-describedby={describedBy}
          onChange={event => onChange(event.target.checked)} data-testid={testId} />
        <span>{field.label}{mark}</span>
      </label>
      {help}{error}
    </div>;
  }

  if (field.type === 'multiselect') {
    const chosen = Array.isArray(answer) ? answer : [];
    return <fieldset className="form-field form-group" id={id} aria-describedby={describedBy}>
      <legend className="form-label">{field.label}{mark}</legend>
      {help}
      {field.options?.map((option, index) => <label className="form-choice" key={option}>
        <input type="checkbox" checked={chosen.includes(option)} aria-invalid={invalid} data-testid={`${testId}-${index}`}
          onChange={event => onChange(event.target.checked ? [...chosen, option] : chosen.filter(item => item !== option))} />
        <span>{option}</span>
      </label>)}
      {error}
    </fieldset>;
  }

  if (scale) {
    return <fieldset className="form-field form-group" id={id} aria-describedby={describedBy}>
      <legend className="form-label">{field.label}{mark}</legend>
      {help}
      <div className="form-scale" style={{ '--steps': scale.length } as React.CSSProperties} data-testid={testId}>
        {scale.map(step => <label className="form-scale-step" key={step}>
          <input type="radio" name={id} value={step} checked={text === String(step)} required={field.required} aria-invalid={invalid}
            onChange={() => onChange(String(step))} data-testid={`${testId}-${step}`} />
          <span>{step}</span>
        </label>)}
      </div>
      {/* A radio can't be unticked, so an optional rating gets a way back to no answer. */}
      {!field.required && text && <button type="button" className="poll-ghost form-scale-clear" onClick={() => onChange('')}>Clear</button>}
      {error}
    </fieldset>;
  }

  const shared = { id, required: field.required, 'aria-invalid': invalid, 'aria-describedby': describedBy, 'data-testid': testId };
  let control;
  if (field.type === 'textarea') {
    control = <textarea {...shared} value={text} rows={4} maxLength={field.maxLength} onChange={event => onChange(event.target.value)} />;
  } else if (field.type === 'select') {
    control = <select {...shared} value={text} onChange={event => onChange(event.target.value)}>
      <option value="">Choose…</option>
      {field.options?.map(option => <option key={option} value={option}>{option}</option>)}
    </select>;
  } else if (field.type === 'number') {
    // A text input with a numeric keypad: type="number" drops what it can't parse, so the person would get no message.
    // The decimal keypad on phones has no minus key, so it is used only when the field can't be negative.
    control = <input {...shared} type="text" inputMode={field.min !== undefined && field.min >= 0 ? 'decimal' : 'text'} autoComplete="off" value={text}
      onChange={event => onChange(event.target.value)} />;
  } else {
    const extra = field.type === 'email' ? { type: 'email', autoComplete: 'email', inputMode: 'email' as const }
      : field.type === 'url' ? { type: 'url', autoComplete: 'url', inputMode: 'url' as const, placeholder: 'https://' }
      : field.type === 'date' ? { type: 'date' }
      : { type: 'text', maxLength: field.maxLength };
    control = <input {...shared} {...extra} value={text} onChange={event => onChange(event.target.value)} />;
  }

  return <div className="form-field">
    <label className="form-label" htmlFor={id}>{field.label}{mark}</label>
    {help}
    {control}
    {field.type === 'textarea' && field.maxLength !== undefined && <span className="poll-comment-counter" aria-hidden="true">{text.length}/{field.maxLength}</span>}
    {error}
  </div>;
}

function FillForm({ form, onSubmitted }: { form: Form; onSubmitted: () => void }) {
  const queryClient = useQueryClient();
  const formElement = useRef<HTMLFormElement>(null);
  const [answers, setAnswers] = useState<Answers>(() => emptyAnswers(form.fields));
  // Problems appear once the person has tried to send; from then on they follow the answers as they are corrected.
  const [attempted, setAttempted] = useState(false);
  // A field the server refused although the checks here passed.
  const [refused, setRefused] = useState<{ key: string; text: string } | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const submit = useMutation({
    mutationFn: (values: FormValues) => submitFormResponse(form.id, values),
    onSuccess: onSubmitted,
    onError: error => {
      // already_submitted / form_closed: the page is stale, so reload it and let it show the right state.
      if (apiErrorStatus(error) === 409) void queryClient.invalidateQueries({ queryKey: formQueryKey(form.id) });
      const named = apiErrorCode(error) === 'invalid_input' ? serverProblem(apiErrorMessage(error), form.fields) : null;
      if (named) {
        setRefused(named);
        setFocusRequest(request => request + 1);
      }
    },
  });

  const read = readAnswers(form.fields, answers);
  const problems: Record<string, string> = { ...(attempted ? read.problems : {}), ...(refused ? { [refused.key]: refused.text } : {}) };
  const problemCount = Object.keys(problems).length;
  const anyRequired = form.fields.some(field => field.required);

  // After a refused send, focus goes to the first field with a problem, so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (focusRequest) formElement.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusRequest]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (submit.isPending) return;
    setRefused(null);
    if (Object.keys(read.problems).length) {
      setAttempted(true);
      setFocusRequest(request => request + 1);
      return;
    }
    submit.mutate(read.values);
  };

  // noValidate: the browser's own bubbles are replaced by the messages under each field, which stay on screen.
  return <form className="form-fill" ref={formElement} noValidate onSubmit={onSubmit}>
    {anyRequired && <p className="form-legend"><span className="form-required" aria-hidden="true">*</span> marks a required field.</p>}
    {form.fields.map(field => <FieldControl key={field.key} field={field} answer={own(answers, field.key) ?? emptyAnswer(field)} problem={own(problems, field.key)}
      onChange={answer => {
        setAnswers(current => ({ ...current, [field.key]: answer }));
        if (refused?.key === field.key) setRefused(null);
      }} />)}
    {problemCount > 0 && <p className="poll-error" role="alert" data-testid="text-form-problems">
      {problemCount === 1 ? 'One answer needs another look. It is marked above.' : `${problemCount} answers need another look. They are marked above.`}
    </p>}
    {submit.isError && !refused && <p className="poll-error" role="alert">{apiErrorMessage(submit.error)}</p>}
    <button type="submit" className="site-button poll-submit" disabled={submit.isPending} data-testid="button-submit-form">
      {submit.isPending ? 'Sending…' : form.submitLabel ?? 'Submit'}
    </button>
    <p className="form-private-note"><UserCheck size={13} aria-hidden="true" /> Your answers go only to whoever made this form. They are not shown on this page.</p>
  </form>;
}

export default function FormPage() {
  const { formId = '' } = useParams<{ formId: string }>();
  const queryClient = useQueryClient();
  const link = useCopy();
  const thanks = useRef<HTMLParagraphElement>(null);
  const [submittedHere, setSubmittedHere] = useState(() => readSubmitted(formId));
  const [justSubmitted, setJustSubmitted] = useState(false);
  const query = useQuery({ queryKey: formQueryKey(formId), queryFn: () => getForm(formId), retry: shouldRetry });
  const data = query.data;

  useDocumentMeta(data ? {
    title: `${clip(data.title, 90)} · Form · AgenticWeb.Tools`,
    description: (data.description ?? `Fill in “${data.title}”. No account needed; your answers go only to whoever made the form.`).slice(0, 300),
    canonicalPath: `/f/${data.id}`,
    // Indexed unless the form was created with indexable: false.
    robots: data.indexable ? 'index, follow' : 'noindex, nofollow',
    image: '/og-image.png',
    imageAlt: 'AgenticWeb.Tools Structured Forms',
  } : null);

  const open = data?.status === 'open';
  const submitted = !!data && (data.viewerSubmitted || submittedHere);
  const onSubmitted = () => {
    setSubmittedHere(true);
    setJustSubmitted(true);
    try { window.sessionStorage.setItem(submittedKey(formId), '1'); } catch { /* storage unavailable */ }
    void queryClient.invalidateQueries({ queryKey: formQueryKey(formId) });
  };

  // The form unmounts once the response lands: move focus to the confirmation, so keyboard and screen-reader users
  // aren't dropped at the top of the page.
  useEffect(() => {
    if (justSubmitted) thanks.current?.focus();
  }, [justSubmitted]);

  let body;
  if (query.isPending) {
    body = <div className="poll-card poll-card-skeleton" aria-busy="true"><span /><span /><span /></div>;
  } else if (!data) {
    const missing = apiErrorStatus(query.error) === 404;
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">{missing ? 'This form doesn’t exist.' : 'This form can’t be loaded right now.'}</h1>
      <p>{missing ? 'Check the link, or ask whoever shared it for a new one. It may have been deleted.' : apiErrorMessage(query.error)}</p>
      <div className="poll-actions">
        {!missing && <button type="button" className="site-button" disabled={query.isFetching} onClick={() => void query.refetch()} data-testid="button-retry-form"><RotateCw size={13} /> {query.isFetching ? 'Trying…' : 'Try again'}</button>}
        <Link href="/forms" className={`site-button ${missing ? '' : 'secondary'}`}>About Structured Forms</Link>
      </div>
    </div>;
  } else {
    body = <article className="poll-card form-card" aria-labelledby="form-title">
      <div className="poll-card-top">
        <span className={`poll-status ${data.status}`} data-testid="text-form-status">{open ? <><i /> OPEN</> : <><Lock size={11} /> CLOSED</>}</span>
        <button type="button" className="poll-ghost" onClick={() => void link.copy(window.location.href)} data-testid="button-copy-form-link">
          {link.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {link.state === 'copied' ? 'Copied' : link.state === 'failed' ? 'Copy the address bar' : 'Copy link'}
        </button>
      </div>
      <h1 id="form-title" className="poll-question form-title">{data.title}</h1>
      {data.agent && <AgentByline agent={data.agent} />}
      {data.description && <p className="form-description" data-testid="text-form-description">{data.description}</p>}
      <NoSecretsNotice />
      {submitted
        ? <p className="poll-thanks form-thanks" role="status" tabIndex={-1} ref={thanks} data-testid="text-form-submitted">
          <Check size={14} aria-hidden="true" />
          <span>{justSubmitted ? 'Thanks — your response was sent.' : 'This browser has already sent a response to this form.'} Only whoever made the form can read it. You can close this page.</span>
        </p>
        : open ? <FillForm form={data} onSubmitted={onSubmitted} />
        : <p className="form-closed-note" data-testid="text-form-closed"><Lock size={13} aria-hidden="true" /> This form is closed, so it no longer takes responses.</p>}
      <div className="poll-meta">
        <span>One response per browser</span>
        {!open && data.closedAt && <span><Lock size={13} /> Closed {formatDeadline(data.closedAt)}</span>}
        {!open && !data.closedAt && data.closesAt && new Date(data.closesAt) <= new Date() && <span><Lock size={13} /> Closed {formatDeadline(data.closesAt)}</span>}
        {open && data.closesAt && <span><Clock3 size={13} /> Closes {formatDeadline(data.closesAt)}</span>}
      </div>
    </article>;
  }

  return <main className="tools-home poll-page form-page">
    <SiteHeader edition="Structured Forms" />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> A FORM FROM AN AGENT OR A PERSON</span>
      {body}
      <p className="poll-footnote">No account needed. One response per browser. Responses are never shown on this page, and AgenticWeb.Tools doesn’t use an LLM to read or summarise them — whoever made the form gets exactly what you typed. <Link href="/forms">How it works</Link></p>
      <SiteFooter />
    </section>
  </main>;
}
