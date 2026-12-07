import { sitePath } from './created';
import { sameBytes, urlBase64ToBytes } from './pushFormat';

// The browser side of Web Push: can this browser do it, turn it on, and which subscription it already has.

export type PushSupport = 'supported' | 'ios-home-screen' | 'unsupported';

/** Whether this browser can receive Web Push. iPhone and iPad only offer it to a site added to the Home Screen. */
export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return 'supported';
  // iPadOS reports itself as a Mac; the touch points give it away.
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  return ios && !standalone ? 'ios-home-screen' : 'unsupported';
}

export class PushSetupError extends Error {
  constructor(readonly reason: 'denied' | 'dismissed' | 'failed', message: string) {
    super(message);
  }
}

/**
 * Asks for notification permission and subscribes this browser. Call it only from a click: browsers ignore (and some
 * penalise) a permission prompt the person did not ask for. Returns the subscription to send to the API.
 */
export async function subscribeThisBrowser(vapidPublicKey: string): Promise<PushSubscriptionJSON> {
  const permission = await Notification.requestPermission();
  if (permission === 'denied') {
    throw new PushSetupError('denied', 'Notifications are blocked for this site. Allow them in the browser’s site settings (the icon next to the address), then try again.');
  }
  if (permission !== 'granted') throw new PushSetupError('dismissed', 'The permission prompt was closed, so notifications are still off.');
  try {
    await navigator.serviceWorker.register(sitePath('/push-sw.js'), { scope: sitePath('/') });
    // subscribe() needs an active worker; `ready` waits for one.
    const registration = await navigator.serviceWorker.ready;
    const key = urlBase64ToBytes(vapidPublicKey);
    let subscription = await registration.pushManager.getSubscription();
    // A subscription made for other server keys (the keys were replaced) can't be used with these: start over.
    if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    return subscription.toJSON();
  } catch (error) {
    if (error instanceof PushSetupError) throw error;
    throw new PushSetupError('failed', 'This browser could not subscribe to notifications. Private windows and some embedded browsers don’t support them.');
  }
}

/**
 * The endpoint of the push subscription this browser already has for the site, or null. Never prompts and never
 * registers anything: it only looks. Null also when permission was withdrawn, since such a subscription delivers
 * nothing.
 */
export async function currentPushEndpoint(): Promise<string | null> {
  if (pushSupport() !== 'supported' || Notification.permission !== 'granted') return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration(sitePath('/'));
    return (await registration?.pushManager.getSubscription())?.endpoint ?? null;
  } catch {
    return null;
  }
}
