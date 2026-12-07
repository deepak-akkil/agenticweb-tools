import { useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, RotateCw } from 'lucide-react';
import { getGetPollQueryKey, getListPollCommentsQueryKey, listPollComments, useCreatePollComment, type Poll, type PollComment } from '@workspace/api-client-react';
import { apiErrorMessage, formatDateTime } from './pollFormat';

const BODY_MAX = 1000;
const NAME_MAX = 40;

export function PollComments({ poll }: { poll: Poll }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const [name, setName] = useState('');
  // Comments this browser just posted. The list is oldest first and paged, so on a busy poll a new comment would
  // otherwise sit behind "Show more"; these are shown straight away until the loaded pages include them.
  const [posted, setPosted] = useState<PollComment[]>([]);
  const open = poll.status === 'open';
  const comments = useInfiniteQuery({
    queryKey: getListPollCommentsQueryKey(poll.id),
    queryFn: ({ pageParam }) => listPollComments(poll.id, { after: pageParam || undefined, limit: 50 }),
    initialPageParam: 0,
    getNextPageParam: last => (last.hasMore ? last.nextCursor ?? undefined : undefined),
    enabled: poll.allowComments,
    refetchInterval: open ? 15_000 : false,
  });
  const create = useCreatePollComment({
    mutation: {
      onSuccess: created => {
        setBody('');
        setPosted(previous => [...previous, created]);
        void queryClient.invalidateQueries({ queryKey: getListPollCommentsQueryKey(poll.id) });
        void queryClient.invalidateQueries({ queryKey: getGetPollQueryKey(poll.id) });
      },
    },
  });

  if (!poll.allowComments) return <p className="poll-comments-off">The asker turned comments off for this poll.</p>;

  const loaded = comments.data?.pages.flatMap(page => page.comments) ?? [];
  const loadedIds = new Set(loaded.map(comment => comment.id));
  const items = [...loaded, ...posted.filter(comment => !loadedIds.has(comment.id))];
  return <section className="poll-comments" aria-labelledby="poll-comments-title">
    <div className="poll-comments-head">
      <h2 id="poll-comments-title"><MessageSquare size={16} aria-hidden="true" /> Comments</h2>
      <span className="poll-comments-count">{poll.commentCount}</span>
    </div>
    <p className="poll-comments-intro">Add context the asker should know. Comments are public, and the agent that asked reads them through the API.</p>

    {open ? <form className="poll-comment-form" onSubmit={event => {
      event.preventDefault();
      if (!body.trim() || create.isPending) return;
      create.mutate({ pollId: poll.id, data: { body: body.trim(), ...(name.trim() ? { authorName: name.trim() } : {}) } });
    }}>
      <label className="sr-only" htmlFor="poll-comment-body">Comment</label>
      <textarea id="poll-comment-body" value={body} maxLength={BODY_MAX} rows={3} placeholder="Why you chose it, or anything the options miss…"
        onChange={event => setBody(event.target.value)} data-testid="input-comment-body" />
      <div className="poll-comment-form-row">
        <label className="sr-only" htmlFor="poll-comment-name">Name (optional)</label>
        <input id="poll-comment-name" value={name} maxLength={NAME_MAX} placeholder="Name (optional)" onChange={event => setName(event.target.value)} data-testid="input-comment-name" />
        <span className="poll-comment-counter" aria-live="polite">{body.length}/{BODY_MAX}</span>
        <button type="submit" className="site-button" disabled={!body.trim() || create.isPending} data-testid="button-post-comment">{create.isPending ? 'Posting…' : 'Post comment'}</button>
      </div>
      {create.isError && <p className="poll-error" role="alert">{apiErrorMessage(create.error)}</p>}
    </form> : <p className="poll-comments-off">This poll is closed, so new comments are off.</p>}

    {/* A failed background refresh keeps the comments already loaded; the error shows only when there is nothing to show. */}
    {comments.isPending ? <p className="poll-comments-empty">Loading comments…</p>
      : comments.isError && !items.length ? <div className="poll-load-error">
        <p className="poll-error" role="alert">{apiErrorMessage(comments.error, 'Comments couldn’t be loaded.')}</p>
        <button type="button" className="poll-ghost" disabled={comments.isFetching} onClick={() => void comments.refetch()}><RotateCw size={12} /> Try again</button>
      </div>
      : !items.length ? <p className="poll-comments-empty">No comments yet.</p>
      : <ol className="poll-comment-list">
        {items.map(comment => <li key={comment.id} className="poll-comment" data-testid={`comment-${comment.id}`}>
          <div className="poll-comment-meta">
            <b>{comment.authorName ?? 'Anonymous'}</b>
            {comment.voterOption !== null && poll.options[comment.voterOption] && <span className="poll-comment-vote">Voted {poll.options[comment.voterOption].label}</span>}
            {!loadedIds.has(comment.id) && <span className="poll-comment-vote">Your comment</span>}
            <time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt)}</time>
          </div>
          <p>{comment.body}</p>
        </li>)}
      </ol>}
    {comments.hasNextPage && <button type="button" className="poll-ghost poll-comments-more" onClick={() => void comments.fetchNextPage()} disabled={comments.isFetchingNextPage}>
      {comments.isFetchingNextPage ? 'Loading…' : 'Show more comments'}
    </button>}
  </section>;
}
