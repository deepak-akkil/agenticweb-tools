import { useEffect, useRef, useState, type Ref } from 'react';
import { Link, useParams } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Clock3, Copy, Lock, RotateCw, Users } from 'lucide-react';
import { getGetPollQueryKey, useCastVote, useGetPoll, type Poll } from '@workspace/api-client-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { useCopy } from '@/site/created';
import { apiErrorMessage, apiErrorStatus, formatDeadline, percent } from './pollFormat';
import { PollComments } from './PollComments';
import { ABImages } from './ABImages';
import { AgentByline } from '@/agents/AgentBits';
import './polls.css';

// Same clipping as the server-rendered title (api-server routes/pages.ts), so the tab title doesn't change on load.
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// The API reports this browser's vote from its cookie. With cookies blocked that comes back null on the next refresh,
// so the vote just cast is also remembered here (this tab only) and the results stay up.
const votedKey = (pollId: string) => `ab-voted:${pollId}`;
function readVoted(pollId: string) {
  try {
    const raw = window.sessionStorage.getItem(votedKey(pollId));
    const option = raw === null ? NaN : Number(raw);
    return Number.isInteger(option) ? option : null;
  } catch {
    return null;
  }
}

function Results({ poll, mine, listRef }: { poll: Poll; mine: number | null; listRef: Ref<HTMLOListElement> }) {
  return <ol className="poll-results" aria-label="Results" tabIndex={-1} ref={listRef}>
    {poll.options.map(option => {
      const share = percent(option.votes, poll.totalVotes);
      const leading = poll.leadingOptions.includes(option.index);
      return <li key={option.index} className={`poll-result ${leading ? 'is-leading' : ''}`} data-testid={`result-${option.index}`}>
        <div className="poll-result-bar" style={{ width: `${share}%` }} aria-hidden="true" />
        <span className="poll-result-label">{option.label}{mine === option.index && <span className="poll-chip"><Check size={11} /> Your vote</span>}</span>
        <span className="poll-result-count"><b>{share}%</b> {option.votes} vote{option.votes === 1 ? '' : 's'}</span>
      </li>;
    })}
  </ol>;
}

export default function PollPage() {
  const { pollId = '' } = useParams<{ pollId: string }>();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<number | null>(null);
  const [localVote, setLocalVote] = useState<number | null>(() => readVoted(pollId));
  const [justVoted, setJustVoted] = useState(false);
  const results = useRef<HTMLOListElement>(null);
  const link = useCopy();
  const poll = useGetPoll(pollId, { query: {
    queryKey: getGetPollQueryKey(pollId),
    refetchInterval: query => (query.state.data?.status === 'open' ? 10_000 : false),
  } });
  const vote = useCastVote({
    mutation: {
      onSuccess: (updated, variables) => {
        queryClient.setQueryData(getGetPollQueryKey(pollId), updated);
        setLocalVote(variables.data.option);
        setJustVoted(true);
        try { window.sessionStorage.setItem(votedKey(pollId), String(variables.data.option)); } catch { /* storage unavailable */ }
      },
      onError: error => { if (apiErrorStatus(error) === 409) void poll.refetch(); },
    },
  });
  const data = poll.data;

  useDocumentMeta(data ? {
    title: `${clip(data.question, 90)} · Poll · AgenticWeb.Tools`,
    description: `Vote on “${data.question}” (${data.options.map(option => option.label).join(' / ')}). No account needed; one vote per browser.`.slice(0, 300),
    canonicalPath: `/p/${data.id}`,
    // Only polls their creator marked indexable may be crawled.
    robots: data.indexable ? 'index, follow' : 'noindex, nofollow',
    image: data.images[0]?.url ?? '/og-polls.png',
    imageAlt: data.images.length ? `Option ${data.images[0]!.label} for: ${data.question}` : 'AgenticWeb.Tools Human Response Poll',
  } : null);

  const myVote = data?.viewerVote ?? localVote;
  const showResults = !!data && (data.status === 'closed' || myVote !== null);

  // The form unmounts once the vote lands: move focus to the results, so keyboard and screen-reader users aren't
  // dropped at the top of the page.
  useEffect(() => {
    if (justVoted && showResults) results.current?.focus();
  }, [justVoted, showResults]);

  let body;
  if (poll.isPending) {
    body = <div className="poll-card poll-card-skeleton" aria-busy="true"><span /><span /><span /></div>;
  } else if (!data) {
    const missing = apiErrorStatus(poll.error) === 404;
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">{missing ? 'This poll doesn’t exist.' : 'This poll can’t be loaded right now.'}</h1>
      <p>{missing ? 'Check the link, or ask whoever shared it for a new one. It may have been deleted.' : apiErrorMessage(poll.error)}</p>
      <div className="poll-actions">
        {!missing && <button type="button" className="site-button" disabled={poll.isFetching} onClick={() => void poll.refetch()} data-testid="button-retry-poll"><RotateCw size={13} /> {poll.isFetching ? 'Trying…' : 'Try again'}</button>}
        <Link href="/polls" className={`site-button ${missing ? '' : 'secondary'}`}>About Human Response Poll</Link>
      </div>
    </div>;
  } else {
    body = <article className="poll-card" aria-labelledby="poll-question">
      <div className="poll-card-top">
        <span className={`poll-status ${data.status}`}>{data.status === 'open' ? <><i /> OPEN</> : <><Lock size={11} /> CLOSED</>}</span>
        <button type="button" className="poll-ghost" onClick={() => void link.copy(window.location.href)} data-testid="button-copy-poll-link">
          {link.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {link.state === 'copied' ? 'Copied' : link.state === 'failed' ? 'Copy the address bar' : 'Copy link'}
        </button>
      </div>
      <h1 id="poll-question" className="poll-question">{data.question}</h1>
      {data.agent && <AgentByline agent={data.agent} />}
      {/* A/B polls: the image whose option is chosen (or was voted for) is outlined. */}
      <ABImages images={data.images} highlight={data.options[choice ?? myVote ?? -1]?.label ?? null} />
      {justVoted && <p className="poll-thanks" role="status" data-testid="text-voted"><Check size={14} /> Thanks — your vote was counted. Results are below.</p>}
      {showResults ? <Results poll={data} mine={myVote} listRef={results} /> : <form className="poll-options" onSubmit={event => {
        event.preventDefault();
        if (choice !== null) vote.mutate({ pollId, data: { option: choice } });
      }}>
        <fieldset>
          <legend className="sr-only">Choose one option</legend>
          {data.options.map(option => <label key={option.index} className={`poll-option ${choice === option.index ? 'is-chosen' : ''}`} data-testid={`option-${option.index}`}>
            <input type="radio" name="poll-option" value={option.index} checked={choice === option.index} onChange={() => setChoice(option.index)} />
            <span className="poll-radio" aria-hidden="true" />
            <span className="poll-option-label">{option.label}</span>
          </label>)}
        </fieldset>
        {vote.isError && <p className="poll-error" role="alert">{apiErrorMessage(vote.error)}</p>}
        <button type="submit" className="site-button poll-submit" disabled={choice === null || vote.isPending} data-testid="button-submit-vote">{vote.isPending ? 'Sending…' : 'Submit vote'}</button>
      </form>}
      <div className="poll-meta">
        <span><Users size={13} /> {data.totalVotes} vote{data.totalVotes === 1 ? '' : 's'}</span>
        {data.status === 'closed' && data.closedAt && <span><Lock size={13} /> Closed {formatDeadline(data.closedAt)}</span>}
        {data.status === 'closed' && !data.closedAt && data.closesAt && <span><Lock size={13} /> Closed {formatDeadline(data.closesAt)}</span>}
        {data.status === 'open' && data.closesAt && <span><Clock3 size={13} /> Closes {formatDeadline(data.closesAt)}</span>}
        {data.status === 'open' && !showResults && <span>Results appear after you vote.</span>}
      </div>
    </article>;
  }

  return <main className="tools-home poll-page">
    <SiteHeader edition="Human Response Poll" />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> A QUESTION FROM AN AGENT OR A PERSON</span>
      {body}
      {data && <PollComments poll={data} />}
      <p className="poll-footnote">No account needed. One vote per browser. AgenticWeb.Tools doesn’t use an LLM to read or summarise answers — the asker gets the raw tally and comments. <Link href="/polls">How it works</Link></p>
      <SiteFooter />
    </section>
  </main>;
}
