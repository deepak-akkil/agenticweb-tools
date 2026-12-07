// The Fair Dice Roll API, called through the same fetch wrapper as the generated client, so errors have the same
// shape (ApiError with `status`, `data` and `headers`) and pollFormat's apiErrorMessage reads them. Written by hand:
// these endpoints are not in the generated client yet. Once customFetch is exported from @workspace/api-client-react,
// the relative import below can become a package import.
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

export type RollKind = 'dice' | 'coin' | 'number' | 'pick';

/** What is rolled. Frozen when the roll is created and covered by `specHash`. */
export type RollSpec =
  | { kind: 'dice'; sides: number; count: number }
  | { kind: 'coin'; count: number }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'pick'; options: string[]; count: number };

/** `open`: accepting players. `rolling`: joining ended, the beacon round is a few seconds away. `rolled` and `void` are final. */
export type RollStatus = 'open' | 'rolling' | 'rolled' | 'void';
export type RollVoidReason = 'not_enough_players';

export type RollAgent = { id: string; url: string; name: string | null; image: string | null };

/** One seat. `agent` is set only when the player proved an agent profile with its token; the name is self-chosen. */
export type RollPlayer = { seat: number; name: string; agent: RollAgent | null; joinedAt: string };

/** The drand round a roll uses. `randomness` and `signature` are null until the round is published. */
export type RollBeacon = { network: string; chainHash: string; round: number; time: string; url: string; randomness: string | null; signature: string | null };

export type RollResult = {
  /** dice: each die; coin: "heads" or "tails" per coin; number: the one number; pick: the picked options in order. */
  values: (number | string)[];
  /** dice only: the sum of the dice. */
  total?: number;
  /** pick only: the zero-based position of each picked option in `spec.options`. */
  indexes?: number[];
  /** One plain-text line, e.g. "Rolled 3 and 5 (total 8)". */
  summary: string;
};

/** In the certificate a player carries `agentId` instead of the `agent` object. */
export type RollCertificatePlayer = { seat: number; name: string; agentId: string | null; joinedAt: string };

/** Everything needed to check a result without asking this service again. Present once the roll is `rolled`. */
export type RollCertificate = {
  version: 1;
  rollId: string;
  title: string | null;
  spec: RollSpec;
  specHash: string;
  players: RollCertificatePlayer[];
  /** When joining ended. The beacon round was fixed at this moment and published after it. */
  lockedAt: string;
  beacon: { network: string; chainHash: string; publicKey: string; scheme: string; round: number; time: string; randomness: string; signature: string; url: string };
  seed: string;
  result: RollResult;
  rolledAt: string;
  /** What the certificate does and does not show, in plain words. */
  statement: string;
  /** `sha256(canonical JSON of the certificate without "hash")`. */
  hash: string;
};

export type Roll = {
  id: string;
  /** The public roll page: this (or the id) goes to the other players. */
  url: string;
  title: string | null;
  spec: RollSpec;
  specHash: string;
  /** The spec in words, e.g. "2 dice with 6 sides each". */
  specText: string;
  status: RollStatus;
  /** Where the roll stands, who is in it and what happens next, in one plain-text line. */
  statusText: string;
  /** How many players the roll waits for, the creator included; null when it rolls at the end of its join window. */
  playersNeeded: number | null;
  joinDeadline: string;
  players: RollPlayer[];
  playerCount: number;
  lockedAt: string | null;
  beacon: RollBeacon | null;
  result: RollResult | null;
  rolledAt: string | null;
  voidReason: RollVoidReason | null;
  certificate: RollCertificate | null;
  createdAt: string;
  serverTime: string;
};

/** The seat a create or join request took. */
export type RollSeat = { seat: number; name: string; joinedAt: string };
/** `adminToken` is returned once; its only use is cancelling the roll while it is still open. */
export type CreatedRoll = Roll & { adminToken: string; you: RollSeat };
export type JoinedRoll = Roll & { you: RollSeat };

/** Only the fields that belong to the kind may be sent: `sides` with `kind: "coin"` is refused. */
export type CreateRollInput = {
  kind?: RollKind;
  sides?: number;
  count?: number;
  min?: number;
  max?: number;
  options?: string[];
  title?: string;
  /** How many players the roll waits for, the creator included. 1 rolls alone, at once. */
  players?: number;
  /** How long others have to join. Without `players` the roll happens when this window ends. */
  joinSeconds?: number;
  name?: string;
  agentId?: string;
};
export type JoinRollInput = { name?: string; agentId?: string };

export type RollErrorCode =
  | 'invalid_input' | 'bad_request' | 'invalid_agent' | 'unauthorized' | 'not_found'
  | 'roll_closed' | 'roll_full' | 'roll_locked' | 'rate_limited' | 'internal_error' | 'unavailable';
/** The body of every error answer. It arrives as `data` on the ApiError that customFetch throws. */
export type RollApiError = { error: RollErrorCode; message: string };

/** The TanStack Query key the roll page keeps a roll under. */
export const rollQueryKey = (rollId: string) => ['roll', rollId] as const;

const rollPath = (rollId: string, rest = '') => `/api/rolls/${encodeURIComponent(rollId)}${rest}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = <T>(method: string, path: string, body?: unknown, headers?: HeadersInit, signal?: AbortSignal) =>
  customFetch<T>(path, { method, headers, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Creates a roll; the creator is player 1. `agentToken` (with `input.agentId`) signs the seat as an agent profile; it travels only as the Bearer header. */
export const createRoll = (input: CreateRollInput, agentToken?: string) =>
  send<CreatedRoll>('POST', '/api/rolls', input, agentToken ? bearer(agentToken) : undefined);

/**
 * Reads a roll. `wait` (0 to 30 seconds) lets the server hold the request until the roll is final: it answers as soon
 * as the roll is rolled or void, or when the time is up.
 */
export const getRoll = (rollId: string, { wait, signal }: { wait?: number; signal?: AbortSignal } = {}) =>
  send<Roll>('GET', rollPath(rollId, wait ? `?wait=${wait}` : ''), undefined, undefined, signal);

/** Takes the next seat. A join that fills the roll comes back already `rolling`, with its beacon round set. */
export const joinRoll = (rollId: string, input: JoinRollInput = {}, agentToken?: string) =>
  send<JoinedRoll>('POST', rollPath(rollId, '/join'), input, agentToken ? bearer(agentToken) : undefined);

/** Removes a roll that is still open. Once joining has ended the API answers 409 roll_locked. */
export const cancelRoll = (rollId: string, adminToken: string) => send<null>('DELETE', rollPath(rollId), undefined, bearer(adminToken));
