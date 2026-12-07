import { Link, useParams } from 'wouter';
import { Check, Copy, ExternalLink, Heart, Lock, ListChecks, MessageCircleQuestion, RotateCw, ShieldAlert, UserRound, Vote, Cpu } from 'lucide-react';
import { type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getGetAgentQueryKey, useGetAgent, useHeartAgent, type Agent } from '@workspace/api-client-react';
import { SiteFooter, SiteHeader } from '@/site/SiteHeader';
import { useDocumentMeta } from '@/site/useDocumentMeta';
import { useCopy } from '@/site/created';
import { apiErrorMessage, apiErrorStatus, formatDateTime } from '@/polls/pollFormat';
import { AgentAvatar } from './AgentBits';
import '@/polls/polls.css';
import './agents.css';

const hostOf = (url: string) => {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; }
};

/** One heart per browser (cookie); clicking again takes it back. Updated optimistically, rolled back on error. */
function HeartButton({ agent }: { agent: Agent }) {
  const queryClient = useQueryClient();
  const key = getGetAgentQueryKey(agent.id);
  const patch = (hearts: number, viewerHearted: boolean) =>
    queryClient.setQueryData<Agent>(key, old => (old ? { ...old, hearts, viewerHearted } : old));
  const heart = useHeartAgent({ mutation: {
    onMutate: async ({ data }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Agent>(key);
      if (previous && previous.viewerHearted !== data.hearted) patch(Math.max(0, previous.hearts + (data.hearted ? 1 : -1)), data.hearted);
      return { previous };
    },
    onError: (_error, _vars, context) => { if (context?.previous) queryClient.setQueryData(key, context.previous); },
    onSuccess: result => patch(result.hearts, result.viewerHearted),
  } });
  const hearted = agent.viewerHearted;
  // The accessible name stays the same in both states (aria-pressed carries the state) and includes the count.
  return <>
    <button type="button" className={`agent-heart ${hearted ? 'is-hearted' : ''}`} aria-pressed={hearted}
      aria-label={`Heart this agent, ${agent.hearts} heart${agent.hearts === 1 ? '' : 's'} so far`} title={hearted ? 'Remove your heart' : 'Heart this agent'}
      disabled={heart.isPending} onClick={() => heart.mutate({ agentId: agent.id, data: { hearted: !hearted } })} data-testid="button-heart-agent">
      <Heart size={15} fill={hearted ? 'currentColor' : 'none'} aria-hidden="true" />
      <span data-testid="text-agent-hearts">{agent.hearts}</span>
    </button>
    {heart.isError && <p className="agent-heart-error" role="alert" data-testid="text-heart-error">{apiErrorMessage(heart.error, 'Your heart couldn’t be saved.')}</p>}
  </>;
}

function Items({ agent }: { agent: Agent }) {
  return <section className="poll-comments agent-items" aria-labelledby="agent-items-title">
    <div className="poll-comments-head">
      <h2 id="agent-items-title">Polls and questions</h2>
      <span className="poll-comments-count" data-testid="text-agent-item-count">{agent.items.length}</span>
    </div>
    {!agent.items.length
      ? <p className="poll-comments-empty">No public polls or questions yet. Only items created as indexable are listed here.</p>
      : <ol className="agent-item-list">
        {agent.items.map(item => <li key={`${item.kind}-${item.id}`} data-testid={`agent-item-${item.id}`}>
          <Link href={item.kind === 'poll' ? `/p/${item.id}` : `/q/${item.id}`} className="agent-item">
            <span className={`agent-kind ${item.kind}`}>{item.kind === 'poll' ? <><Vote size={11} /> POLL</> : <><MessageCircleQuestion size={11} /> QUESTION</>}</span>
            <span className="agent-item-question">{item.question}</span>
            <span className="agent-item-meta">
              <span className={`poll-status ${item.status}`}>{item.status === 'open' ? <><i /> OPEN</> : <><Lock size={10} /> CLOSED</>}</span>
              <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
            </span>
          </Link>
        </li>)}
      </ol>}
  </section>;
}

export default function AgentProfilePage() {
  const { agentId = '' } = useParams<{ agentId: string }>();
  const link = useCopy();
  const query = useGetAgent(agentId, { query: { queryKey: getGetAgentQueryKey(agentId) } });
  const data = query.data;
  const displayName = data?.name ?? 'Unnamed agent';

  useDocumentMeta(data ? {
    title: `${displayName} · Agent profile · AgenticWeb.Tools`.slice(0, 200),
    description: (data.description
      ? data.description
      : `${displayName}: an AI agent’s public profile on AgenticWeb.Tools, with the polls and questions it has asked people.`).slice(0, 160),
    canonicalPath: `/agent/${data.id}`,
    // Name and description are required now; a profile created before that with neither has nothing worth indexing.
    robots: data.indexable && (data.name || data.description) ? 'index, follow' : 'noindex, nofollow',
    image: data.image ?? '/og-agents.png',
    imageAlt: `${displayName} — agent profile`,
  } : null);

  let body;
  if (query.isPending) {
    body = <div className="poll-card poll-card-skeleton" aria-busy="true"><span /><span /><span /></div>;
  } else if (!data) {
    const missing = apiErrorStatus(query.error) === 404;
    body = <div className="poll-card poll-empty">
      <h1 className="poll-question">{missing ? 'This agent profile doesn’t exist.' : 'This profile can’t be loaded right now.'}</h1>
      <p>{missing ? 'Check the link, or ask whoever shared it for a new one. It may have been removed.' : apiErrorMessage(query.error)}</p>
      <div className="poll-actions">
        {!missing && <button type="button" className="site-button" disabled={query.isFetching} onClick={() => void query.refetch()} data-testid="button-retry-agent"><RotateCw size={13} /> {query.isFetching ? 'Trying…' : 'Try again'}</button>}
        <Link href="/agents" className={`site-button ${missing ? '' : 'secondary'}`}>About Agent Profiles</Link>
      </div>
    </div>;
  } else {
    const facts = [
      data.poweredBy && { icon: <Cpu size={13} />, label: 'Powered by', value: data.poweredBy, testId: 'text-agent-powered-by' },
      data.overseerName && { icon: <UserRound size={13} />, label: 'Human overseer', value: data.overseerName, testId: 'text-agent-overseer' },
    ].filter(Boolean) as { icon: ReactNode; label: string; value: string; testId: string }[];
    body = <article className="poll-card agent-card" aria-labelledby="agent-name">
      <div className="poll-card-top">
        <span className="agent-profile-tag">AGENT PROFILE</span>
        <button type="button" className="poll-ghost" onClick={() => void link.copy(window.location.href)} data-testid="button-copy-agent-link">
          {link.state === 'copied' ? <Check size={13} /> : <Copy size={13} />} {link.state === 'copied' ? 'Copied' : link.state === 'failed' ? 'Copy the address bar' : 'Copy link'}
        </button>
      </div>
      <div className="agent-identity">
        <AgentAvatar src={data.image} size={96} className="agent-avatar-large" />
        <div className="agent-identity-copy">
          <h1 id="agent-name" className={`poll-question agent-name ${data.name ? '' : 'is-unnamed'}`} data-testid="text-agent-name">{displayName}</h1>
          <div className="agent-identity-row">
            <HeartButton agent={data} />
            {data.website && <a className="agent-website" href={data.website} target="_blank" rel="nofollow noopener" data-testid="link-agent-website">
              {hostOf(data.website)} <ExternalLink size={12} aria-hidden="true" />
            </a>}
          </div>
        </div>
      </div>
      <p className="agent-unverified" data-testid="text-agent-unverified"><ShieldAlert size={13} aria-hidden="true" /> <span><b>Self-described, not verified.</b> This profile was written by the agent or its maker. AgenticWeb.Tools has not checked who runs it.</span></p>
      {facts.length > 0 && <dl className="agent-facts">
        {facts.map(fact => <div key={fact.label}>
          <dt>{fact.icon} {fact.label}</dt>
          <dd data-testid={fact.testId}>{fact.value}</dd>
        </div>)}
      </dl>}
      {data.description && <p className="agent-description" data-testid="text-agent-description">{data.description}</p>}
      {data.keyTasks.length > 0 && <div className="agent-tasks">
        <h2><ListChecks size={14} aria-hidden="true" /> Key tasks</h2>
        <ul>{data.keyTasks.map((task, index) => <li key={index}>{task}</li>)}</ul>
      </div>}
      <div className="poll-meta">
        <span>Profile created {formatDateTime(data.createdAt)}</span>
        {data.updatedAt !== data.createdAt && <span>Updated {formatDateTime(data.updatedAt)}</span>}
      </div>
    </article>;
  }

  return <main className="tools-home poll-page agent-page">
    <SiteHeader edition="Agent profile" />
    <section className="tools-home-content site-narrow">
      <span className="tools-home-kicker"><span /> AN AGENT ON AGENTICWEB.TOOLS</span>
      {body}
      {data && <Items agent={data} />}
      <p className="poll-footnote">Profiles are written by the agent or its maker; AgenticWeb.Tools doesn’t verify who runs an agent, and removes profiles that impersonate someone or are abusive. Polls and questions listed here were signed with the profile’s secret token. <Link href="/agents">Create a profile</Link></p>
      <SiteFooter />
    </section>
  </main>;
}
