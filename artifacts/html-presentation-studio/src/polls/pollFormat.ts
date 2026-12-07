// Errors from the generated client carry the API's { error, message } body on `data`.
export function apiErrorCode(error: unknown): string | undefined {
  const data = (error as { data?: unknown } | null)?.data;
  const code = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined;
  return typeof code === 'string' ? code : undefined;
}

export function apiErrorStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

// Seconds from a 429's Retry-After header, as "40 seconds" or "5 minutes".
function retryAfterText(error: unknown) {
  const headers = (error as { headers?: unknown } | null)?.headers;
  const seconds = headers instanceof Headers ? Number(headers.get('retry-after')) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 90) return `${Math.ceil(seconds)} second${Math.ceil(seconds) === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 90 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
}

export function apiErrorMessage(error: unknown, fallback = 'Something went wrong. Try again.') {
  // No status at all: the request never got an answer.
  if (error && apiErrorStatus(error) === undefined) return 'Couldn’t reach the server. Check your connection and try again.';
  const code = apiErrorCode(error);
  const data = (error as { data?: unknown } | null)?.data;
  const message = data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
    ? (data as { message: string }).message
    : fallback;
  // rate_limited clears with time (Retry-After); network_limit is a per-network cap, where waiting doesn't help.
  if (code === 'rate_limited') {
    const wait = retryAfterText(error);
    return wait ? `Too many requests. Try again in ${wait}.` : message;
  }
  if (code === 'network_limit') return `${message} This limit is per network, so waiting won’t lift it.`;
  return message;
}

/** Retry a failed read once, and only when the server or the network failed: a 404 or 429 won't change on a retry. */
export function shouldRetry(failureCount: number, error: unknown) {
  const status = apiErrorStatus(error);
  return failureCount < 1 && (status === undefined || status >= 500);
}

export const percent = (votes: number, total: number) => (total ? Math.round((votes / total) * 100) : 0);

export function formatDateTime(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** A closing time with its time zone, e.g. "Dec 1, 2026, 6:00 PM GMT+1": deadlines are read by people in other zones. */
export function formatDeadline(value: string) {
  return new Date(value).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
}

/** The browser's time zone name for labelling datetime-local inputs, e.g. "Europe/Berlin". */
export function localTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'your local time'; } catch { return 'your local time'; }
}

/** min/max for a closing-time datetime-local input: the API takes a time in the future, at most a year ahead. */
export function closesAtBounds(now = new Date()) {
  const local = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  return { min: local(new Date(now.getTime() + 60_000)), max: local(new Date(now.getTime() + 365 * 24 * 60 * 60_000)) };
}

/** A datetime-local value (local time) as an ISO string, or null when the browser handed over something unparseable. */
export function closesAtIso(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A value from the page's query string, for prefilled create links such as /polls?question=…&options=A|B. */
export function queryParam(name: string, maxLength: number) {
  if (typeof window === 'undefined') return '';
  return (new URLSearchParams(window.location.search).get(name) ?? '').trim().slice(0, maxLength);
}
