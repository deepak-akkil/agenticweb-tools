import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, BellRing } from 'lucide-react';
import { currentPushEndpoint, pushSupport, subscribeThisBrowser } from '@/site/push';
import { LocalNotificationTest, pushUnavailableReason, setupErrorMessage } from '@/site/PushBits';
import { apiErrorMessage } from '@/polls/pollFormat';
import { followRun, getRunPushConfig, runQueryKey, unfollowRun, type Run } from './api';
import { followerText, isFollowing } from './runFormat';

const ENABLE_LABEL = 'Notify me on this device';

// Which push endpoint this browser followed a run with. localStorage, not a cookie: it never travels with a
// request. The server never says who follows, so this is how the page knows it is this browser.
const followKey = (runId: string) => `ab-run-follow:${runId}`;
export function readFollowedEndpoint(runId: string) {
  try {
    return window.localStorage.getItem(followKey(runId));
  } catch {
    return null;
  }
}
function storeFollowedEndpoint(runId: string, endpoint: string | null) {
  try {
    if (endpoint === null) window.localStorage.removeItem(followKey(runId));
    else window.localStorage.setItem(followKey(runId), endpoint);
  } catch { /* storage unavailable (private window): following still works, the page just won't remember it */ }
}

/**
 * The follow banner on a live run: one button to be notified on this device, or "Following" with a way out. The page
 * is a live page without it, so anything that stops notifications (an old browser, iOS outside the Home Screen, a
 * server without push keys) is explained in a line and nothing else changes. `arrivals` is how many pushes for this
 * run reached this browser while the page was open.
 */
export function FollowRun({ run, arrivals }: { run: Run; arrivals: number }) {
  const queryClient = useQueryClient();
  const support = useMemo(pushSupport, []);
  const config = useQuery({ queryKey: ['runs-push-config'], queryFn: getRunPushConfig, staleTime: Infinity });
  // This browser's push subscription, looked up without prompting. undefined while that is still being checked.
  const [endpoint, setEndpoint] = useState<string | null | undefined>(undefined);
  const [followed, setFollowed] = useState(() => readFollowedEndpoint(run.id));
  useEffect(() => {
    let alive = true;
    void currentPushEndpoint().then(found => { if (alive) setEndpoint(found); });
    return () => { alive = false; };
  }, []);

  const setWatcherCount = (watcherCount: number) => queryClient.setQueryData<Run>(runQueryKey(run.id), current => (current ? { ...current, watcherCount } : current));
  const follow = useMutation({
    mutationFn: async (subscribing: Promise<PushSubscriptionJSON>) => {
      const subscription = await subscribing;
      return { endpoint: subscription.endpoint ?? null, ...await followRun(run.id, subscription) };
    },
    onSuccess: result => {
      storeFollowedEndpoint(run.id, result.endpoint);
      setFollowed(result.endpoint);
      setEndpoint(result.endpoint);
      setWatcherCount(result.watcherCount);
    },
  });
  const unfollow = useMutation({
    mutationFn: (current: string) => unfollowRun(run.id, current),
    onSuccess: () => {
      storeFollowedEndpoint(run.id, null);
      setFollowed(null);
      setWatcherCount(Math.max(0, run.watcherCount - 1));
    },
  });

  if (endpoint === undefined) return null;
  const count = followerText(run.watcherCount);

  if (isFollowing(followed, endpoint)) {
    return <section className="run-follow is-on" aria-label="Notifications" data-testid="panel-following">
      <p className="run-follow-title"><BellRing size={15} aria-hidden="true" /> Following on this device</p>
      <p>You’ll get a notification when this run needs someone, finishes or is stopped, even with this page closed.{count && <> <span data-testid="text-watcher-count">{count}.</span></>}</p>
      {arrivals > 0 && <p className="push-result" role="status">A notification for this run just reached this browser.</p>}
      {unfollow.isError && <p className="poll-error" role="alert">{apiErrorMessage(unfollow.error)}</p>}
      <div className="poll-actions">
        <button type="button" className="site-button secondary" disabled={unfollow.isPending} onClick={() => unfollow.mutate(endpoint!)} data-testid="button-unfollow">
          <BellOff size={13} /> {unfollow.isPending ? 'Stopping…' : 'Stop notifying'}
        </button>
      </div>
      <LocalNotificationTest enableLabel={ENABLE_LABEL} />
    </section>;
  }

  const unavailable = pushUnavailableReason(support, config.data?.push);
  const vapidPublicKey = config.data?.vapidPublicKey;
  if (unavailable) {
    return <p className="run-follow is-off" data-testid="text-push-unavailable"><BellOff size={14} aria-hidden="true" /><span><b>Notifications aren’t available here.</b> {unavailable}</span></p>;
  }
  // Still loading the server's key, or it could not be read: the page works without the banner.
  if (!vapidPublicKey) return null;

  return <section className="run-follow" aria-label="Notifications" data-testid="panel-follow">
    <p className="run-follow-title"><Bell size={15} aria-hidden="true" /> Get notified when this run needs someone, finishes or is stopped</p>
    <p>Works with this page closed. Anyone with the link can follow; the agent can’t add followers.{count && <> <span data-testid="text-watcher-count">{count}.</span></>}</p>
    {follow.isError && <p className="poll-error" role="alert">{setupErrorMessage(follow.error)}</p>}
    <div className="poll-actions">
      <button type="button" className="site-button" disabled={follow.isPending} data-testid="button-follow" onClick={() => {
        // Started from the click itself, so the browser shows its permission prompt. Never on load.
        const subscribing = subscribeThisBrowser(vapidPublicKey);
        subscribing.catch(() => { /* reported through the mutation */ });
        follow.mutate(subscribing);
      }}><Bell size={13} /> {follow.isPending ? 'Turning on…' : ENABLE_LABEL}</button>
    </div>
  </section>;
}
