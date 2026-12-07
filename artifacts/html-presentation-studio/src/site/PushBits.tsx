import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { apiErrorMessage } from '@/polls/pollFormat';
import { sitePath } from './created';
import { PushSetupError, type PushSupport } from './push';
import { systemNotificationHelp } from './pushFormat';
import './push.css';

// React pieces for pages that offer browser notifications (today: following a run).

/** A permission or subscription problem explains itself; anything else is an API error. */
export const setupErrorMessage = (error: unknown) => (error instanceof PushSetupError ? error.message : apiErrorMessage(error));

/** Why notifications can't be turned on here, or null when they can. The page works either way. */
export function pushUnavailableReason(support: PushSupport, serverPush: boolean | undefined) {
  if (serverPush === false) return 'This server has no push keys set up, so it can’t send notifications. This page still updates live while it is open.';
  if (support === 'ios-home-screen') return 'On iPhone and iPad, notifications work only for sites on the Home Screen. Tap Share, then “Add to Home Screen”, open the site from the new icon, and turn notifications on there.';
  if (support === 'unsupported') return 'This browser can’t receive notifications from websites (private windows and in-app browsers often can’t). This page still updates live while it is open, and you can turn notifications on from another device.';
  return null;
}

/**
 * Counts the pushes for one run that reached this browser while the page was open, and calls `onArrival` for each.
 * The service worker posts a message for every push it receives, so the page can refresh at once, and can tell "the
 * push never got here" from "it got here and the operating system didn't show it" — which the browser itself
 * reports as success either way.
 */
export function usePushArrivals(runId: string, onArrival?: () => void) {
  const [arrivals, setArrivals] = useState(0);
  // Kept in a ref so a new callback each render doesn't re-subscribe.
  const callback = useRef(onArrival);
  callback.current = onArrival;
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const message = event.data as { type?: unknown; runId?: unknown } | null;
      if (message?.type !== 'ab-run' || message.runId !== runId) return;
      setArrivals(count => count + 1);
      callback.current?.();
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [runId]);
  return arrivals;
}

/** What to switch on when a notification was shown and nothing appeared, for the browser and system in use. */
export function SystemNotificationHelp({ lead }: { lead: string }) {
  const help = useMemo(() => systemNotificationHelp(navigator.userAgent, navigator.maxTouchPoints), []);
  return <div className="push-help" data-testid="text-system-help">
    <p><b>{lead}</b> Then {help.system} is hiding notifications from {help.browser}. The browser can’t see or change that; you can:</p>
    <ol className="push-steps">{help.steps.map(step => <li key={step}>{step}</li>)}</ol>
    <p>Then try the test again.</p>
  </div>;
}

/**
 * A notification raised by the page itself, with no server or push service involved: the quickest way to find out
 * whether the system shows this browser's notifications at all. `enableLabel` is the name of the button that turns
 * notifications on, for the advice when the browser refuses.
 */
export function LocalNotificationTest({ enableLabel }: { enableLabel: string }) {
  const [state, setState] = useState<'idle' | 'shown' | 'failed'>('idle');
  const show = async () => {
    try {
      const registration = await navigator.serviceWorker.ready;
      await registration.showNotification('Test notification from agenticweb.tools', {
        body: 'If you can see this, notifications work on this device.',
        icon: sitePath('/icon-192.png'),
        tag: 'ab-push-test',
      });
      setState('shown');
    } catch {
      setState('failed');
    }
  };
  return <div className="push-local-test">
    <button type="button" className="poll-ghost" onClick={() => void show()} data-testid="button-local-notification-test"><Bell size={13} /> Not seeing notifications? Show a test one</button>
    {/* The fix-it steps are long and only matter when nothing appeared, so they stay folded until asked for. */}
    {state === 'shown' && <div role="status">
      <details className="push-test-details">
        <summary><span className="push-result">A test notification was just shown on this device.</span> Didn’t see it?</summary>
        <SystemNotificationHelp lead="Nothing appeared?" />
      </details>
    </div>}
    {state === 'failed' && <p className="poll-error" role="alert">This browser refused to show a notification. Allow notifications for this site (the icon next to the address), then press “{enableLabel}” again.</p>}
  </div>;
}
