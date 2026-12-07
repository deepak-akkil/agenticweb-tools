// Pure helpers for the run page: no React, no network. Unit-tested in tests/runs-format.test.cjs, where the hash
// check below is also compared with the server's (lib/db/src/schema/runs.ts): the two must stay in step.

type Status = 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

export const isFinalStatus = (status: Status) => status === 'done' || status === 'failed' || status === 'stopped';

/** An agent that has written nothing for this long gets a warning on the page. */
export const STALE_AFTER_MS = 2 * 60_000;

/** "12 seconds", "4 minutes", "3 hours", "2 days": how long ago, for "last update … ago". */
export function ageText(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? '' : 's'}`;
  if (seconds < 90) return unit(seconds, 'second');
  const minutes = Math.floor(seconds / 60);
  if (minutes < 90) return unit(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? unit(hours, 'hour') : unit(Math.floor(hours / 24), 'day');
}

/** The run's clock is the server's: `skewMs` is server time minus this device's time when the run was last read. */
export function agentSilenceMs(lastAgentActivityAt: string, nowMs: number, skewMs: number) {
  const last = Date.parse(lastAgentActivityAt);
  return Number.isNaN(last) ? 0 : Math.max(0, nowMs + skewMs - last);
}

export type StepState = 'done' | 'current' | 'failed' | 'stopped' | 'todo';

/**
 * The checklist state of each planned step. Steps before `currentStep` are done; a run that ended `done` has
 * finished them all; one that failed or was stopped shows where it ended. With no `currentStep` nothing is ticked.
 */
export function stepStates(stepCount: number, currentStep: number | null, status: Status): StepState[] {
  return Array.from({ length: stepCount }, (_, index) => {
    if (status === 'done') return 'done';
    if (currentStep === null || index > currentStep) return 'todo';
    if (index < currentStep) return 'done';
    return status === 'failed' ? 'failed' : status === 'stopped' ? 'stopped' : 'current';
  });
}

// ---- Following ------------------------------------------------------------------------------------------------------

/**
 * This browser follows a run when the push endpoint it followed with is still the one its subscription has. A
 * remembered endpoint alone is not enough: the browser may have dropped the subscription or been given a new one.
 */
export const isFollowing = (followedEndpoint: string | null, currentEndpoint: string | null | undefined) =>
  !!followedEndpoint && followedEndpoint === currentEndpoint;

/** "1 person following", "12 people following"; empty when nobody is. */
export const followerText = (count: number) => (count > 0 ? `${count} ${count === 1 ? 'person' : 'people'} following` : '');

// ---- Hash chain ---------------------------------------------------------------------------------------------------

export const GENESIS_HASH = '0'.repeat(64);

type ChainedEvent = {
  runId: string;
  seq: number;
  level: string;
  message: string;
  stepIndex: number | null;
  progress: number | null;
  data: Record<string, unknown> | null;
  createdAt: string;
  prevHash: string;
  hash: string;
};

/** JSON with object keys sorted and no whitespace: the same text the server hashed, whatever order keys arrive in. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).filter(key => object[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** `sha256(prevHash + canonical JSON of the entry without hash and prevHash)`, as lowercase hex. */
export async function eventHash(prevHash: string, event: ChainedEvent) {
  const { runId, seq, level, message, stepIndex, progress, data, createdAt } = event;
  const text = prevHash + canonicalJson({ runId, seq, level, message, stepIndex, progress, data, createdAt });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export type ChainCheck = { ok: true; count: number } | { ok: false; seq: number };

/**
 * Recomputes every entry's hash, oldest first, and checks each one points at the entry before it. `events` must be
 * the whole log from seq 1. Reports the first entry that does not add up.
 *
 * What this shows: no entry was edited, removed or inserted without redoing every hash after it. It cannot show
 * that the whole log was not rewritten; for that, compare the newest hash with one kept from an earlier look.
 */
export async function verifyChain(events: ChainedEvent[]): Promise<ChainCheck> {
  let prevHash = GENESIS_HASH;
  let seq = 1;
  for (const event of events) {
    if (event.seq !== seq || event.prevHash !== prevHash || event.hash !== await eventHash(prevHash, event)) return { ok: false, seq: event.seq };
    prevHash = event.hash;
    seq += 1;
  }
  return { ok: true, count: events.length };
}
