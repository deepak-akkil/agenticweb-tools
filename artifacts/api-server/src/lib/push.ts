import { createECDH } from "node:crypto";
import { sendNotification } from "web-push";
import { z } from "zod";

// Web Push for the tools that notify people's browsers (today: followers of a run page). Everything here needs no
// database. The endpoint allowlist, the subscription check and the VAPID config check are pure (unit tested in
// html-presentation-studio/tests/push-validation.test.cjs); sendPush is the only function that touches the network.

// ---------------------------------------------------------------------------------------------------------------
// Push endpoints
// ---------------------------------------------------------------------------------------------------------------

// The server POSTs to whatever endpoint a subscription names, and that value comes from the browser, so anyone can
// forge it. Without this list a "subscription" pointing at an internal address would turn every notification into a
// server-side request to it. Only the push services browsers really use are accepted: an exact host, or any host
// under a suffix.
const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
const PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];
export const MAX_ENDPOINT_LENGTH = 1024;

function pushHost(endpoint: unknown): string | null {
  // Printable ASCII only, and no backslash: no spaces, control characters, raw unicode or "\" (which URL parsers
  // read as "/") for two parsers to disagree about.
  if (typeof endpoint !== "string" || endpoint.length > MAX_ENDPOINT_LENGTH || !/^https:\/\/[\x21-\x5b\x5d-\x7e]+$/.test(endpoint)) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  // The default port only, and no user:password@ part (which reads like a host to a person skimming a log).
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ? host : null;
}

/** True only for an https URL on a known browser push service. Everything else must be refused. */
export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  return pushHost(endpoint) !== null;
}

/** Which browser family a subscription belongs to. Derived from the host, so no endpoint is ever shown or stored for it. */
export function pushServiceName(endpoint: string) {
  const host = pushHost(endpoint) ?? "";
  if (host === "fcm.googleapis.com") return "Chrome or Android";
  if (host.endsWith(".push.services.mozilla.com")) return "Firefox";
  if (host.endsWith(".notify.windows.com")) return "Edge";
  if (host.endsWith(".push.apple.com")) return "Safari, iPhone or iPad";
  return "Browser";
}

// ---------------------------------------------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------------------------------------------

const base64url = (bytes: number) => new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 8) / 6)}}$`);
const P256DH_PATTERN = base64url(65);
const AUTH_PATTERN = base64url(16);

const SubscriptionInput = z.object({
  endpoint: z.string().max(MAX_ENDPOINT_LENGTH),
  keys: z.object({ p256dh: z.string().max(128), auth: z.string().max(64) }),
});

function firstIssue(error: z.ZodError, prefix = "") {
  const issue = error.issues[0];
  if (!issue) return "Invalid input.";
  const path = [prefix, ...issue.path].filter((part) => part !== "").join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

export type PushSubscriptionKeys = { endpoint: string; p256dh: string; auth: string };

/**
 * Checks a browser's PushSubscription (the object `subscription.toJSON()` gives). Returns the three values to store,
 * or a message saying what is wrong. The keys must be exactly what a browser produces: a 65-byte uncompressed P-256
 * point and a 16-byte secret, base64url without padding.
 */
export function parseSubscription(value: unknown): PushSubscriptionKeys | string {
  const parsed = SubscriptionInput.safeParse(value);
  if (!parsed.success) return firstIssue(parsed.error, "subscription");
  const { endpoint } = parsed.data;
  if (!isAllowedPushEndpoint(endpoint)) {
    return "subscription.endpoint: must be the https endpoint of a browser push service (Chrome/FCM, Firefox, Edge/Windows or Safari/Apple)";
  }
  // Some clients pad their base64; browsers don't. The padding carries nothing, so it is dropped.
  const p256dh = parsed.data.keys.p256dh.replace(/=+$/, "");
  const auth = parsed.data.keys.auth.replace(/=+$/, "");
  if (!P256DH_PATTERN.test(p256dh) || !isP256Point(Buffer.from(p256dh, "base64url"))) {
    return "subscription.keys.p256dh: must be a base64url P-256 public key (65 bytes)";
  }
  if (!AUTH_PATTERN.test(auth)) return "subscription.keys.auth: must be a base64url 16-byte secret";
  return { endpoint, p256dh, auth };
}

// A key of the right length that is not a point on the curve would only fail later, when a payload is encrypted for it.
function isP256Point(key: Buffer) {
  if (key.length !== 65 || key[0] !== 4) return false;
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    ecdh.computeSecret(key);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------------------------

export type VapidConfig = { publicKey: string; privateKey: string; subject: string };

/**
 * The server's VAPID identity, or null when push is off. All three variables must be set and well formed; a
 * half-configured server leaves notifications off instead of failing every send.
 */
export function vapidConfig(env: Record<string, string | undefined> = process.env): VapidConfig | null {
  const publicKey = env["VAPID_PUBLIC_KEY"]?.trim();
  const privateKey = env["VAPID_PRIVATE_KEY"]?.trim();
  const subject = env["VAPID_SUBJECT"]?.trim();
  if (!publicKey || !privateKey || !subject) return null;
  if (!P256DH_PATTERN.test(publicKey) || !base64url(32).test(privateKey) || !/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

/** True when the variables are present but unusable, so the operator can be told once at startup. */
export function vapidMisconfigured(env: Record<string, string | undefined> = process.env) {
  const set = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"].filter((name) => env[name]?.trim()).length;
  return set > 0 && vapidConfig(env) === null;
}

export type PushOutcome = { result: "sent" } | { result: "gone" | "failed"; status: number | null };

/**
 * Sends one notification. Never throws and never returns the error itself: web-push errors carry the subscription
 * endpoint, which must stay out of the logs. "gone" means the push service no longer knows the subscription (404 or
 * 410) and it should be removed.
 */
export async function sendPush(vapid: VapidConfig, device: PushSubscriptionKeys, payload: string, urgent = false): Promise<PushOutcome> {
  // Checked again here, not only when the subscription was stored: nothing stored may make this server call a host
  // off the list.
  if (!isAllowedPushEndpoint(device.endpoint)) return { result: "gone", status: null };
  try {
    await sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      payload,
      // A day is long enough for a phone that was off overnight; older news is better read on the page.
      { vapidDetails: vapid, TTL: 24 * 60 * 60, urgency: urgent ? "high" : "normal", timeout: 5000 },
    );
    return { result: "sent" };
  } catch (err) {
    const code = (err as { statusCode?: unknown } | null)?.statusCode;
    const status = typeof code === "number" ? code : null;
    return { result: status === 404 || status === 410 ? "gone" : "failed", status };
  }
}

export type FanOutOutcome = PushOutcome | { result: "skipped" };

/**
 * Sends the same payload to many subscriptions, a few at a time, and returns one outcome per subscription in the
 * same order. Never throws. At most `concurrency` sends are in flight at once, so 200 followers don't open 200
 * sockets; and once `budgetMs` has passed no new send is started (the rest are "skipped"), so a push service that
 * has stopped answering can hold a request for about the budget plus one send's timeout, not for minutes.
 */
export async function sendPushToAll(
  vapid: VapidConfig,
  devices: readonly PushSubscriptionKeys[],
  payload: string,
  { urgent = false, concurrency = 16, budgetMs = 8000, now = Date.now }: { urgent?: boolean; concurrency?: number; budgetMs?: number; now?: () => number } = {},
): Promise<FanOutOutcome[]> {
  const outcomes: FanOutOutcome[] = devices.map(() => ({ result: "skipped" }));
  const deadline = now() + budgetMs;
  let next = 0;
  const worker = async () => {
    while (next < devices.length && now() < deadline) {
      const index = next++;
      outcomes[index] = await sendPush(vapid, devices[index]!, payload, urgent);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, devices.length)) }, worker));
  return outcomes;
}
