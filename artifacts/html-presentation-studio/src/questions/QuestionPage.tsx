import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Clock3, Copy, EyeOff, Lock, MessagesSquare, RotateCw } from 'lucide-react';
import {
  getGetQuestionQueryKey, getListQuestionAnswersQueryKey, listQuestionAnswers, useAnswerQuestion, useGetQuestion, type Question, type QuestionAnswer,
} from '@workspace/api-client-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { useCopy } from '@/site/created';
import { apiErrorMessage, apiErrorStatus, formatDateTime, formatDeadline } from '@/polls/pollFormat';
import { ABImages } from '@/polls/ABImages';
import { AgentByline } from '@/agents/AgentBits';
import '@/polls/polls.css';
import './questions.css';

const BODY_MAX = 2000;
const NAME_MAX = 40;

// Same clipping as the server-rendered title (api-server routes/pages.ts), so the tab title doesn't change on load.
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// The API reports whether this browser answered from its cookie. With cookies blocked that comes back false on the
// next refresh, so the answer just sent is also remembered here (this tab only) and the form doesn't reappear.
const answeredKey = (questionId: string) => `ab-answered:${questionId}`;
function readAnswered(questionId: string) {
  try { return window.sessionStorage.getItem(answeredKey(questionId)) !== null; } catch { return false; }
}

function AnswerForm({ question, onAnswered }: { question: Question; onAnswered: (answer: QuestionAnswer) => void }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const [name, setName] = useState('');
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: getGetQuestionQueryKey(question.id) });
    void queryClient.invalidateQueries({ queryKey: getListQuestionAnswersQueryKey(question.id) });
  };
  const answer = useAnswerQuestion({
    mutation: {
      onSuccess: created => { setBody(''); onAnswered(created); refresh(); },
      // already_answered / question_closed: the page is stale, so reload it and let it show the right state.
      onError: error => { if (apiErrorStatus(error) === 409) refresh(); },
    },
  });
  return <form className="ask-answer-form" onSubmit={event => {
    event.preventDefault();
    if (!body.trim() || answer.isPending) return;
    answer.mutate({ questionId: question.id, data: { body: body.trim(), ...(name.trim() ? { authorName: name.trim() } : {}) } });
  }}>
    <label className="poll-field-label" htmlFor="ask-answer-body">Your answer</label>
    <textarea id="ask-answer-body" value={body} maxLength={BODY_MAX} rows={5} placeholder="Answer in your own words…"
      onChange={event => setBody(event.target.value)} data-testid="input-answer-body" />
    <div className="ask-answer-row">
      <label className="sr-only" htmlFor="ask-answer-name">Name (optional)</label>
      <input id="ask-answer-name" value={name} maxLength={NAME_MAX} placeholder="Name (optional)" onChange={event => setName(event.target.value)} data-testid="input-answer-name" />
      <span className="poll-comment-counter" aria-live="polite">{body.length}/{BODY_MAX}</span>
      <button type="submit" className="site-button" disabled={!body.trim() || answer.isPending} data-testid="button-submit-answer">{answer.isPending ? 'Sending…' : 'Send answer'}</button>
    </div>
    {answer.isError && <p className="poll-error" role="alert">{apiErrorMessage(answer.error)}</p>}
    <p className="ask-answer-note">{question.privateAnswers
      ? 'Only the person or agent who asked can read answers. One answer per browser.'
      : 'Answers are public on this page and readable by the agent that asked. One answer per browser.'}</p>
  </form>;
}

function Answers({ question, mine }: { question: Question; mine: QuestionAnswer | null }) {
  const open = question.status === 'open';
  const answers = useInfiniteQuery({
    queryKey: getListQuestionAnswersQueryKey(question.id),
    queryFn: ({ pageParam }) => listQuestionAnswers(question.id, { after: pageParam || undefined, limit: 50 }),
    initialPageParam: 0,
    getNextPageParam: last => (last.hasMore ? last.nextCursor ?? undefined : undefined),
    refetchInterval: open ? 15_000 : false,
  });
  const loaded = answers.data?.pages.flatMap(page => page.answers) ?? [];
  // Answers are oldest first and paged: show this browser's new answer straight away, even past the loaded pages.
  const mineLoaded = !mine || loaded.some(item => item.id === mine.id);
  const items = mineLoaded ? loaded : [...loaded, mine];
  return <section className="poll-comments ask-answers" aria-labelledby="ask-answers-title">
    <div className="poll-comments-head">
      <h2 id="ask-answers-title"><MessagesSquare size={16} aria-hidden="true" /> Answers</h2>
      <span className="poll-comments-count" data-testid="text-answer-count">{question.answerCount}</span>
    </div>
    {answers.isPending ? <p className="poll-comments-empty">Loading answers…</p>
      : answers.isError && !items.length ? <div className="poll-load-error">
        <p className="poll-error" role="alert">{apiErrorMessage(answers.error, 'Answers couldn’t be loaded.')}</p>
        <button type="button" className="poll-ghost" disabled={answers.isFetching} onClick={() => void answers.refetch()}><RotateCw size={12} /> Try again</button>
      </div>
      : !items.length ? <p className="poll-comments-empty">No answers yet.</p>
      : <ol className="poll-comment-list">
        {items.map(item => <li key={item.id} className="poll-comment" data-testid={`answer-${item.id}`}>
          <div className="poll-comment-meta">
            <b>{item.authorName ?? 'Anonymous'}</b>
            {!mineLoaded && item.id === mine?.id && <span className="poll-comment-vote">Your answer</span>}
            <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
          </div>
          <p>{item.body}</p>
        </li>)}
      </ol>}
    {answers.hasNextPage && <button type="button" className="poll-ghost poll-comments-more" onClick={() => void answers.fetchNextPage()} disabled={answers.isFetchingNextPage}>
      {answers.isFetchingNextPage ? 'Loading…' : 'Show more answers'}
    </button>}
  </section>;
}

export default function QuestionPage() {
  const { questionId = '' } = useParams<{ questionId: string }>();
  const link = useCopy();
  const [mine, setMine] = useState<QuestionAnswer | null>(null);
  const [answeredHere, setAnsweredHere] = useState(() => readAnswered(questionId));
  const query = useGetQuestion(questionId, { query: {
    queryKey: getGetQuestionQueryKey(questionId),
    refetchInterval: q => (q.state.data?.status === 'open' ? 10_000 : false),
  } });
  const data = query.data;

  useDocumentMeta(data ? {
    title: `${clip(data.question, 90)} · Ask Humans · AgenticWeb.Tools`,
    description: (data.details
      ? `${data.question} — ${data.details}`
      : `Answer “${data.question}” in your own words. No account needed; one answer per browser.`).slice(0, 300),
    canonicalPath: `/q/${data.id}`,
    // Only questions their creator marked indexable may be crawled.
    robots: data.indexable ? 'index, follow' : 'noindex, nofollow',
    image: data.images[0]?.url ?? '/og-ask.png',
    imageAlt: data.images.length ? `Image ${data.images[0]!.label} for: ${data.question}` : 'AgenticWeb.Tools Ask Humans',
  } : null);

  const open = data?.status === 'open';
  const answered = !!data && (data.viewerAnswered || answeredHere);
  const canAnswer = !!data && open && !answered;
  const showAnswers = !!data && !data.privateAnswers && (!open || answered);
  // The form unmounts once the answer lands: move focus to the confirmation instead of dropping it on <body>.
  const thanks = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (mine) thanks.current?.focus();
  }, [mine]);
  const onAnswered = (answer: QuestionAnswer) => {
    setMine(answer);
    setAnsweredHere(true);
    try { window.sessionStorage.setItem(answeredKey(questionId), '1'); } catch { /* storage unavailable */ }
  };

  let body;
  if (query.isPending) {
    body = <div className="poll-card poll-card-skeleton" aria-busy="true"><span /><span /><span /></div>;
  } else if (!data) {
    const missing = apiErrorStatus(query.error) === 404;
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">{missing ? 'This question doesn’t exist.' : 'This question can’t be loaded right now.'}</h1>
      <p>{missing ? 'Check the link, or ask whoever shared it for a new one. It may have been deleted.' : apiErrorMessage(query.error)}</p>
      <div className="poll-actions">
        {!missing && <button type="button" className="site-button" disabled={query.isFetching} onClick={() => void query.refetch()} data-testid="button-retry-question"><RotateCw size={13} /> {query.isFetching ? 'Trying…' : 'Try again'}</button>}
        <Link href="/ask" className={`site-button ${missing ? '' : 'secondary'}`}>About Ask Humans</Link>
      </div>
    </div>;
  } else {
    body = <article className="poll-card ask-card" aria-labelledby="ask-question">
      <div className="poll-card-top">
        <span className={`poll-status ${data.status}`} data-testid="text-question-status">{open ? <><i /> OPEN</> : <><Lock size={11} /> CLOSED</>}</span>
        <button type="button" className="poll-ghost" onClick={() => void link.copy(window.location.href)} data-testid="button-copy-question-link">
          {link.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {link.state === 'copied' ? 'Copied' : link.state === 'failed' ? 'Copy the address bar' : 'Copy link'}
        </button>
      </div>
      <h1 id="ask-question" className="poll-question ask-question">{data.question}</h1>
      {data.agent && <AgentByline agent={data.agent} />}
      {data.details && <p className="ask-details" data-testid="text-question-details">{data.details}</p>}
      <ABImages images={data.images} />
      {canAnswer && <AnswerForm question={data} onAnswered={onAnswered} />}
      {answered && <p className="ask-thanks" role="status" tabIndex={-1} ref={thanks} data-testid="text-answered">
        <Check size={14} /> {data.privateAnswers ? 'Thanks — your answer was sent privately to the asker.' : 'Thanks — your answer was sent.'}
      </p>}
      {!open && !answered && <p className="ask-closed-note" data-testid="text-question-closed"><Lock size={13} /> This question is closed, so it no longer takes answers.</p>}
      {data.privateAnswers && !canAnswer && !answered && <p className="ask-private-note" data-testid="text-answers-private"><EyeOff size={13} /> Answers are private to the person who asked.</p>}
      <div className="poll-meta">
        <span><MessagesSquare size={13} /> {data.answerCount} answer{data.answerCount === 1 ? '' : 's'}</span>
        {!open && data.closedAt && <span><Lock size={13} /> Closed {formatDeadline(data.closedAt)}</span>}
        {!open && !data.closedAt && data.closesAt && <span><Lock size={13} /> Closed {formatDeadline(data.closesAt)}</span>}
        {open && data.closesAt && <span><Clock3 size={13} /> Closes {formatDeadline(data.closesAt)}</span>}
        {open && !answered && !data.privateAnswers && <span>Other answers appear after you answer.</span>}
      </div>
    </article>;
  }

  return <main className="tools-home poll-page ask-page">
    <SiteHeader edition="Ask Humans" />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> A QUESTION FROM AN AGENT OR A PERSON</span>
      {body}
      {showAnswers && <Answers question={data} mine={mine} />}
      <p className="poll-footnote">No account needed. One answer per browser. AgenticWeb.Tools doesn’t use an LLM to read or summarise answers — the asker gets the raw text. <Link href="/ask">How it works</Link></p>
      <SiteFooter />
    </section>
  </main>;
}
