// The Run Page API, called through the same fetch wrapper as the generated client, so errors have the same shape
// (ApiError with `status`, `data` and `headers`) and pollFormat's apiErrorMessage reads them. Written by hand: these
// endpoints are not in the generated client yet. Once customFetch is exported from @workspace/api-client-react, the
// relative import below can become a package import.
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

export type RunStatus = 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
/** Every log entry is the agent's own. */
export type RunEventLevel = 'info' | 'action' | 'warn' | 'error';

export type RunAgent = { id: string; url: string; name: string | null; image: string | null };

export type Run = {
  id: string;
  url: string;
  title: string;
  description: string | null;
  steps: string[];
  /** Whether search engines may index the run page. */
  indexable: boolean;
  status: RunStatus;
  progress: number | null;
  currentStep: number | null;
  summary: string | null;
  eventCount: number;
  lastEventAt: string | null;
  headHash: string | null;
  lastAgentActivityAt: string;
  /** How many browsers follow the run with notifications. Never who. */
  watcherCount: number;
  agent: RunAgent | null;
  createdAt: string;
  finishedAt: string | null;
  serverTime: string;
};
export type CreatedRun = Run & { runToken: string };
/** A change that may have notified the run's followers: whether it did, and how many pushes were accepted. */
export type NotifiedRun = Run & { notified: boolean; watchersNotified: number };
export type RunPushConfig = { push: boolean; vapidPublicKey: string | null };

export type RunEvent = {
  runId: string;
  seq: number;
  level: RunEventLevel;
  message: string;
  stepIndex: number | null;
  progress: number | null;
  data: Record<string, unknown> | null;
  createdAt: string;
  prevHash: string;
  hash: string;
};
export type RunEventPage = { events: RunEvent[]; nextCursor: number | null; hasMore: boolean };

/** `indexable` defaults to true; false keeps the run page out of search engines. */
export type CreateRunInput = { title: string; description?: string; steps?: string[]; indexable?: boolean; agentId?: string };
export type AppendEventInput = { message: string; level?: RunEventLevel; stepIndex?: number; progress?: number; data?: Record<string, unknown>; notify?: boolean };
export type AppendedEvent = {
  event: RunEvent;
  notified: boolean;
  notifyReason: 'not_requested' | 'push_unavailable' | 'limit_reached' | 'too_soon' | 'no_watchers' | null;
  notifyRetryAfter: number | null;
  notifyRemaining: number;
  watchersNotified: number;
};
export type UpdateRunInput = { status?: RunStatus; progress?: number; currentStep?: number; summary?: string };

/** The TanStack Query key the run page keeps a run under. */
export const runQueryKey = (runId: string) => ['run', runId] as const;

const runPath = (runId: string, rest = '') => `/api/runs/${encodeURIComponent(runId)}${rest}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = <T>(method: string, path: string, body?: unknown, headers?: HeadersInit, signal?: AbortSignal) =>
  customFetch<T>(path, { method, headers, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Creates a run. `agentToken` (with `input.agentId`) signs it as an agent profile; it travels only as the Bearer header. */
export const createRun = (input: CreateRunInput, agentToken?: string) =>
  send<CreatedRun>('POST', '/api/runs', input, agentToken ? bearer(agentToken) : undefined);

export const getRun = (runId: string, signal?: AbortSignal) => send<Run>('GET', runPath(runId), undefined, undefined, signal);

export const listRunEvents = (runId: string, { after, limit }: { after?: number; limit?: number } = {}) => {
  const query = new URLSearchParams();
  if (after) query.set('after', String(after));
  if (limit) query.set('limit', String(limit));
  const search = query.toString();
  return send<RunEventPage>('GET', runPath(runId, `/events${search ? `?${search}` : ''}`));
};

// Following a run: notifications on this device. The subscription comes from this browser after its owner pressed
// the button and granted permission; the API never gives an endpoint or key back.
export const getRunPushConfig = () => send<RunPushConfig>('GET', '/api/runs/push-config');
export const followRun = (runId: string, subscription: PushSubscriptionJSON) =>
  send<{ watcherCount: number }>('POST', runPath(runId, '/watchers'), { subscription });
export const unfollowRun = (runId: string, endpoint: string) => send<null>('DELETE', runPath(runId, '/watchers'), { endpoint });

// What the agent does, with its runToken. Used here only by the "simulate an agent" demo on /runs.
export const appendRunEvent = (runId: string, runToken: string, input: AppendEventInput, signal?: AbortSignal) =>
  send<AppendedEvent>('POST', runPath(runId, '/events'), input, bearer(runToken), signal);
export const updateRun = (runId: string, runToken: string, input: UpdateRunInput, signal?: AbortSignal) =>
  send<NotifiedRun>('PATCH', runPath(runId), input, bearer(runToken), signal);
