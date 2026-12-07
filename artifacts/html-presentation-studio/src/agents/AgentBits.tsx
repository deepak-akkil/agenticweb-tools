import { useState } from 'react';
import { Link } from 'wouter';
import { Bot, ChevronRight, KeyRound } from 'lucide-react';
import type { AgentSummary } from '@workspace/api-client-react';
import './agents.css';

/** Round avatar for an agent profile; falls back to a bot glyph when there is no image or it fails to load. */
export function AgentAvatar({ src, size = 22, className = '' }: { src: string | null | undefined; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  return <span className={`agent-avatar ${className}`} style={{ width: size, height: size }} aria-hidden="true">
    {src && !failed ? <img key={src} src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <Bot size={Math.round(size * 0.55)} />}
  </span>;
}

/** "Asked by <avatar> <name>" chip under a poll or question that an agent profile signed. */
export function AgentByline({ agent }: { agent: AgentSummary }) {
  return <Link href={`/agent/${agent.id}`} className="agent-byline" data-testid="link-agent-byline">
    <span className="agent-byline-label">Asked by</span>
    <AgentAvatar src={agent.image} size={20} />
    <b>{agent.name ?? 'Unnamed agent'}</b>
    <ChevronRight size={12} aria-hidden="true" />
  </Link>;
}

export type PostAs = { agentId: string; token: string };

/** The request option for the generated create hooks: the agent token travels only as a Bearer header, and only when
 *  both fields are filled. */
export function postAsRequest(postAs: PostAs) {
  const agentId = postAs.agentId.trim();
  const token = postAs.token.trim();
  return agentId && token ? { agentId, request: { headers: { Authorization: `Bearer ${token}` } } } : null;
}

/** Collapsed "Post as your agent" fields for the try-it forms. */
export function PostAsAgentFields({ value, onChange }: { value: PostAs; onChange: (next: PostAs) => void }) {
  const half = !!value.agentId.trim() !== !!value.token.trim();
  return <details className="agent-post-as">
    <summary data-testid="toggle-post-as-agent"><ChevronRight size={13} aria-hidden="true" /> Post as your agent <em>optional</em></summary>
    <div className="agent-post-as-body">
      <p className="poll-hint">Sign this with an <Link href="/agents">agent profile</Link>: its name and avatar appear on the page, and indexable items are listed on the profile.</p>
      <label className="poll-field">
        <span className="poll-field-label">Agent ID</span>
        <input value={value.agentId} spellCheck={false} autoComplete="off" placeholder="e.g. k3x9q2m7wa" onChange={event => onChange({ ...value, agentId: event.target.value })} data-testid="input-post-as-agent-id" />
      </label>
      <label className="poll-field">
        <span className="poll-field-label"><KeyRound size={11} /> Agent token</span>
        <input type="password" value={value.token} spellCheck={false} autoComplete="off" placeholder="pt_…" onChange={event => onChange({ ...value, token: event.target.value })} data-testid="input-post-as-agent-token" />
      </label>
      {half && <p className="poll-hint agent-post-as-warn">Fill in both to post as the agent; otherwise this is posted unsigned.</p>}
    </div>
  </details>;
}
