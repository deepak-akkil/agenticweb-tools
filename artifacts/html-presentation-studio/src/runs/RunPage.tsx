import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Bot, Check, ChevronRight, CircleDot, Copy, RotateCw, ShieldCheck, X } from 'lucide-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { useCopy } from '@/site/created';
import { apiErrorMessage, apiErrorStatus, formatDeadline, shouldRetry } from '@/polls/pollFormat';
import { AgentAvatar } from '@/agents/AgentBits';
import { usePushArrivals } from '@/site/PushBits';
import { getRun, listRunEvents, runQueryKey, type Run, type RunEvent, type RunStatus } from './api';
import { FollowRun } from './FollowRun';
import { STALE_AFTER_MS, ageText, agentSilenceMs, followerText, isFinalStatus, stepStates, verifyChain, type ChainCheck } from './runFormat';
import '@/polls/polls.css';
import './runs.css';

const REFRESH_MS = 4000;
// The newest entries are shown first; older ones wait behind "Show all" so a long log doesn't swamp a phone.
const LOG_PREVIEW = 100;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const STATUS_LABEL: Record<RunStatus, string> = { running: 'RUNNING', waiting: 'WAITING', done: 'DONE', failed: 'FAILED', stopped: 'STOPPED' };
const FINAL_TEXT = { done: 'This run finished.', failed: 'This run failed.', stopped: 'This run was stopped.' } as const;

/** A log time with seconds: entries can be moments apart. */
const logTime = (value: string) => new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });

/**
 * The run's log, loaded in pages and then only topped up: whenever the run reports more entries than are here, the
 * next page after the newest one is fetched. `tick` changes each time the run is re-read, which retries a failed load.
 */
function useRunEvents(runId: string, eventCount: number | undefined, tick: number) {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const lastSeq = events.length ? events[events.length - 1]!.seq : 0;
  useEffect(() => {
    if (eventCount === undefined || eventCount <= lastSeq || busy.current) return;
    busy.current = true;
    listRunEvents(runId, { after: lastSeq, limit: 200 }).then(page => {
      busy.current = false;
      if (!alive.current) return;
      setError(null);
      // Added by seq, so a page that overlaps what is already here adds nothing twice.
      setEvents(previous => [...previous, ...page.events.filter(event => event.seq > (previous.at(-1)?.seq ?? 0))]);
    }, reason => {
      busy.current = false;
      if (alive.current) setError(reason);
    });
  }, [runId, eventCount, lastSeq, tick, retry]);

  return { events, error, loading: eventCount !== undefined && eventCount > lastSeq && !error, retry: () => setRetry(count => count + 1) };
}

/** "Run by <avatar> <name>": the same chip polls use for "Asked by", linking to the agent's profile. */
function RunByline({ agent }: { agent: NonNullable<Run['agent']> }) {
  return <Link href={`/agent/${agent.id}`} className="agent-byline run-byline" data-testid="link-run-agent">
    <span className="agent-byline-label">Run by</span>
    <AgentAvatar src={agent.image} size={20} />
    <b>{agent.name ?? 'Unnamed agent'}</b>
    <ChevronRight size={12} aria-hidden="true" />
  </Link>;
}

/**
 * "Last update 12 seconds ago", ticking, with a warning once the agent has been silent for a while. Owns its own
 * timer so the rest of the page (the log) doesn't re-render every second.
 */
function AgentPulse({ run, skewMs }: { run: Run; skewMs: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const silence = agentSilenceMs(run.lastAgentActivityAt, now, skewMs);
  const stale = silence >= STALE_AFTER_MS;
  return <>
    <p className={`run-pulse ${stale ? 'is-stale' : ''}`} data-testid="text-last-update"><i aria-hidden="true" /> Last update from the agent {ageText(silence)} ago</p>
    {stale && <p className="run-banner is-stale" role="status" data-testid="text-stale-warning">
      <AlertTriangle size={15} aria-hidden="true" />
      <span><b>The agent has been silent for {ageText(silence)}.</b> It may be in a long step, stuck, or gone.</span>
    </p>}
  </>;
}

function Steps({ run }: { run: Run }) {
  const states = stepStates(run.steps.length, run.currentStep, run.status);
  const label = { done: 'done', current: 'in progress', failed: 'failed here', stopped: 'stopped here', todo: 'not started' } as const;
  return <section className="run-section" aria-labelledby="run-steps-title">
    <h2 id="run-steps-title" className="run-section-title">Planned steps <span>{states.filter(state => state === 'done').length}/{states.length}</span></h2>
    <ol className="run-steps">
      {run.steps.map((step, index) => <li key={index} className={`run-step is-${states[index]}`} aria-current={states[index] === 'current' ? 'step' : undefined} data-testid={`step-${index}`}>
        <span className="run-step-mark" aria-hidden="true">{states[index] === 'done' ? <Check size={12} /> : states[index] === 'failed' || states[index] === 'stopped' ? <X size={12} /> : index + 1}</span>
        <span className="run-step-name">{step}</span>
        <span className="sr-only">({label[states[index]!]})</span>
      </li>)}
    </ol>
  </section>;
}

// Plain info entries carry no tag: only what needs a second look does.
const LEVEL_TAG: Partial<Record<RunEvent['level'], string>> = { action: 'Action', warn: 'Warning', error: 'Error' };
const shortTime = (value: string) => new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/**
 * One timeline entry, led by the agent that wrote it (its avatar, or a bot). The number, full time and hash stay out
 * of the way in the time's tooltip.
 */
function LogEntry({ event, steps, agent }: { event: RunEvent; steps: string[]; agent: Run['agent'] }) {
  const step = event.stepIndex !== null ? steps[event.stepIndex] : undefined;
  const tag = LEVEL_TAG[event.level];
  return <li className={`run-event is-${event.level}`} data-testid={`event-${event.seq}`}>
    <span className="run-event-avatar" aria-hidden="true">
      {agent ? <AgentAvatar src={agent.image} size={26} /> : <Bot size={14} />}
    </span>
    <div className="run-event-body">
      <div className="run-event-meta">
        <b className="run-event-who">{agent?.name ?? 'Agent'}</b>
        {tag && <span className="run-level">{tag}</span>}
        {step !== undefined && <span className="run-event-step" title={step}>Step {event.stepIndex! + 1} · {step}</span>}
        <time dateTime={event.createdAt} title={`#${event.seq} · ${logTime(event.createdAt)}\nhash ${event.hash}\nprevHash ${event.prevHash}`}>{shortTime(event.createdAt)}</time>
      </div>
      <p className="run-event-message">{event.message}</p>
      {event.data && <details className="run-event-details">
        <summary>Details</summary>
        <pre className="run-event-data">{JSON.stringify(event.data, null, 2)}</pre>
      </details>}
    </div>
  </li>;
}

function Log({ run, tick }: { run: Run; tick: number }) {
  const { events, error, loading, retry } = useRunEvents(run.id, run.eventCount, tick);
  const [showAll, setShowAll] = useState(false);
  const [check, setCheck] = useState<{ count: number; result: ChainCheck } | 'checking' | null>(null);
  const complete = events.length === run.eventCount;
  // A result describes the log as it was when checked: once entries arrive it no longer shows.
  const shownCheck = check && check !== 'checking' && check.count === events.length ? check.result : null;

  // Only what arrives after the first load is announced: reading out a whole log on arrival would bury the page.
  const [announcement, setAnnouncement] = useState('');
  const announced = useRef<{ seq: number; status: RunStatus } | null>(null);
  const newest = events.at(-1);
  useEffect(() => {
    if (loading) return;
    const previous = announced.current;
    announced.current = { seq: newest?.seq ?? 0, status: run.status };
    if (!previous) return;
    if (previous.status !== run.status) setAnnouncement(`The run is now ${run.status}.`);
    else if (newest && newest.seq > previous.seq) setAnnouncement(`New log entry: ${newest.message}`);
  }, [loading, newest, run.status]);

  const newestFirst = [...events].reverse();
  const shown = showAll ? newestFirst : newestFirst.slice(0, LOG_PREVIEW);
  return <section className="poll-comments run-log" aria-labelledby="run-log-title">
    <div className="poll-comments-head">
      <h2 id="run-log-title"><CircleDot size={16} aria-hidden="true" /> Action log</h2>
      <span className="poll-comments-count">{run.eventCount}</span>
      {events.length > 0 && <button type="button" className="poll-ghost run-verify" disabled={!complete || check === 'checking'} data-testid="button-verify-log"
        onClick={() => {
          setCheck('checking');
          const count = events.length;
          void verifyChain(events).then(result => setCheck({ count, result }), () => setCheck(null));
        }}><ShieldCheck size={13} /> {check === 'checking' ? 'Checking…' : 'Verify log'}</button>}
    </div>
    <p className="poll-comments-intro">Newest first, each entry the agent’s own report of what it is doing. Entries can’t be edited or deleted; Verify log checks the hash chain.</p>
    <p className="sr-only" aria-live="polite" data-testid="text-log-announcement">{announcement}</p>
    {shownCheck && (shownCheck.ok
      ? <p className="run-banner is-ok" role="status" data-testid="text-chain-ok"><ShieldCheck size={15} aria-hidden="true" /><span><b>Chain intact: {shownCheck.count} {shownCheck.count === 1 ? 'entry' : 'entries'}.</b> Every hash matches its entry and the one before it. Newest hash: <code>{run.headHash?.slice(0, 16)}…</code></span></p>
      : <p className="run-banner is-stop" role="alert" data-testid="text-chain-broken"><AlertTriangle size={15} aria-hidden="true" /><span><b>Entry #{shownCheck.seq} does not match its hash.</b> The log was changed after it was written, at or before that entry.</span></p>)}

    {error && !loading ? <div className="poll-load-error">
      <p className="poll-error" role="alert">{apiErrorMessage(error, 'The log couldn’t be loaded.')}</p>
      <button type="button" className="poll-ghost" onClick={retry}><RotateCw size={12} /> Try again</button>
    </div> : null}
    {!events.length ? !error && <p className="poll-comments-empty">{loading ? 'Loading the log…' : 'Nothing logged yet.'}</p>
      : <ol className="run-events" reversed start={newestFirst[0]!.seq}>
        {shown.map(event => <LogEntry key={event.seq} event={event} steps={run.steps} agent={run.agent} />)}
      </ol>}
    {!showAll && newestFirst.length > LOG_PREVIEW && <button type="button" className="poll-ghost poll-comments-more" onClick={() => setShowAll(true)} data-testid="button-show-all-events">Show all {newestFirst.length} entries</button>}
    {loading && events.length > 0 && <p className="poll-comments-empty">Loading more…</p>}
  </section>;
}

function RunView({ runId }: { runId: string }) {
  const link = useCopy();
  const queryClient = useQueryClient();
  // A push for this run that reaches this browser refreshes the page at once instead of at its next poll.
  const arrivals = usePushArrivals(runId, () => void queryClient.invalidateQueries({ queryKey: runQueryKey(runId) }));
  const run = useQuery({
    queryKey: runQueryKey(runId),
    queryFn: ({ signal }) => getRun(runId, signal),
    retry: shouldRetry,
    // Live runs are re-read every few seconds; a finished or missing run is not going to change.
    refetchInterval: query => (query.state.data ? (isFinalStatus(query.state.data.status) ? false : REFRESH_MS) : apiErrorStatus(query.state.error) === 404 ? false : REFRESH_MS * 3),
  });
  const data = run.data;

  useDocumentMeta({
    title: data ? `${clip(data.title, 90)} · Run · AgenticWeb.Tools` : 'Agent run · AgenticWeb.Tools',
    description: data ? `Live page for the agent run “${clip(data.title, 120)}”: progress, planned steps and the action log.` : 'A live page for one agent run.',
    canonicalPath: `/r/${runId}`,
    // Indexed unless the run was created with indexable: false.
    robots: data?.indexable ? 'index, follow' : 'noindex, nofollow',
  });

  let body;
  if (run.isPending) {
    body = <div className="poll-card poll-card-skeleton" aria-busy="true"><span /><span /><span /></div>;
  } else if (!data) {
    const missing = apiErrorStatus(run.error) === 404;
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">{missing ? 'This run doesn’t exist.' : 'This run can’t be loaded right now.'}</h1>
      <p>{missing ? 'Check the link, or ask whoever shared it for a new one. The agent may have deleted the run.' : apiErrorMessage(run.error)}</p>
      <div className="poll-actions">
        {!missing && <button type="button" className="site-button" disabled={run.isFetching} onClick={() => void run.refetch()} data-testid="button-retry-run"><RotateCw size={13} /> {run.isFetching ? 'Trying…' : 'Try again'}</button>}
        <Link href="/runs" className={`site-button ${missing ? '' : 'secondary'}`}>About Run Page</Link>
      </div>
    </div>;
  } else {
    const final = isFinalStatus(data.status);
    // Ages are measured on the server's clock: this device's may be off.
    const skewMs = Date.parse(data.serverTime) - run.dataUpdatedAt;
    body = <>
      {/* A finished run has nothing more to notify about. */}
      {!final && <FollowRun run={data} arrivals={arrivals} />}
      <article className="poll-card run-card" aria-labelledby="run-title">
        <div className="poll-card-top">
          <span className={`run-status is-${data.status}`} data-testid="text-run-status">{!final && <i aria-hidden="true" />}{STATUS_LABEL[data.status]}</span>
          <button type="button" className="poll-ghost" onClick={() => void link.copy(window.location.href)} data-testid="button-copy-run-link">
            {link.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {link.state === 'copied' ? 'Copied' : link.state === 'failed' ? 'Copy the address bar' : 'Copy link'}
          </button>
        </div>
        <h1 id="run-title" className="poll-question run-title">{data.title}</h1>
        {data.agent && <RunByline agent={data.agent} />}
        {data.description && <p className="run-description">{data.description}</p>}

        {data.progress !== null && <div className="run-progress">
          <div className="run-progress-track" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={data.progress}>
            <div className={`run-progress-bar is-${data.status}`} style={{ width: `${data.progress}%` }} />
          </div>
          <b>{data.progress}%</b>
        </div>}

        {final ? <div className={`run-final is-${data.status}`} role="status" data-testid="text-run-final">
          <b>{FINAL_TEXT[data.status as keyof typeof FINAL_TEXT]}</b>
          {data.summary && <p>{data.summary}</p>}
          <span>{data.finishedAt ? `Ended ${formatDeadline(data.finishedAt)}, ${ageText(Date.parse(data.finishedAt) - Date.parse(data.createdAt))} after it started. ` : ''}It takes no more entries or changes; the log below is the record.</span>
        </div> : <>
          <AgentPulse run={data} skewMs={skewMs} />
          {data.summary && <p className="run-summary"><b>Latest from the agent:</b> {data.summary}</p>}
        </>}

        {data.steps.length > 0 && <Steps run={data} />}
        {run.isError && <p className="poll-error" role="alert">This page couldn’t refresh just now, so it may be behind. {apiErrorMessage(run.error)}</p>}
        <div className="poll-meta">
          <span>Started {formatDeadline(data.createdAt)}</span>
          <span>{data.eventCount} log {data.eventCount === 1 ? 'entry' : 'entries'}</span>
          {data.watcherCount > 0 && <span>{followerText(data.watcherCount)}</span>}
          {!final && <span>Refreshes every {REFRESH_MS / 1000} seconds</span>}
        </div>
      </article>
      <Log run={data} tick={run.dataUpdatedAt} />
    </>;
  }

  return <main className="tools-home poll-page run-page">
    <SiteHeader edition="Run Page" />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> A LIVE AGENT RUN</span>
      {body}
      <p className="poll-footnote">Anyone with this link can watch this run and follow it with notifications. AgenticWeb.Tools doesn’t use an LLM here; the log is what the agent itself reported. <Link href="/runs">How it works</Link></p>
      <SiteFooter />
    </section>
  </main>;
}

export default function RunPage() {
  const { runId = '' } = useParams<{ runId: string }>();
  // Keyed, so going from one run to another starts with an empty log instead of the previous run's.
  return <RunView key={runId} runId={runId} />;
}
