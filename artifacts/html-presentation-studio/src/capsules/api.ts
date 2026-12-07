// The Time Capsule API, called through the same fetch wrapper as the generated client, so errors have the same
// shape (ApiError with `status`, `data` and `headers`) and pollFormat's apiErrorMessage reads them. Written by hand:
// these endpoints are not in the generated client yet. Once customFetch is exported from @workspace/api-client-react,
// the relative import below can become a package import.
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

/** The service's limits. The same numbers as CAPSULE_LIMITS on the server (lib/db/src/schema/capsules.ts). */
export const CAPSULE_LIMITS = {
  title: 200,
  name: 60,
  // A message the service seals, in characters.
  message: 10_000,
  // A capsule the sender sealed, as armored text, and the longest text it may hold once opened.
  ciphertext: 30_000,
  opened: 20_000,
  // How far ahead a capsule may open, in seconds: 10 seconds to 366 days.
  leadSeconds: { min: 10, max: 366 * 24 * 60 * 60 },
} as const;

/** `sealed`: nobody can read the message yet. `opened` and `unreadable` are final. */
export type CapsuleStatus = 'sealed' | 'opened' | 'unreadable';
/** Who encrypted the message: this service when it arrived, or the sender before sending it. */
export type CapsuleSealedBy = 'service' | 'sender';
/** Why a capsule its sender sealed gave no message: the ciphertext did not decrypt, or what it held is not text. */
export type CapsuleUnreadableReason = 'not_decryptable' | 'not_text';

export type CapsuleAgent = { id: string; url: string; name: string | null; image: string | null };

/** Who sealed it. The name is self-chosen; `agent` is set only when the sender proved an agent profile with its token. */
export type CapsuleSender = { name: string | null; agent: CapsuleAgent | null };

/** The drand round whose signature opens the capsule. `randomness` and `signature` are null until the round is published. */
export type CapsuleBeacon = { network: string; chainHash: string; round: number; time: string; url: string; randomness: string | null; signature: string | null };

/** Everything needed to check an opened capsule without asking this service again. Present once the capsule is `opened`. */
export type CapsuleRecord = {
  version: 1;
  capsuleId: string;
  title: string | null;
  /** In the record the sender carries `agentId` instead of the `agent` object. */
  sender: { name: string | null; agentId: string | null };
  sealedBy: CapsuleSealedBy;
  sealedAt: string;
  opensAt: string;
  beacon: { network: string; chainHash: string; publicKey: string; scheme: string; round: number; time: string; randomness: string; signature: string; url: string };
  ciphertext: string;
  ciphertextSha256: string;
  message: string;
  messageSha256: string;
  openedAt: string;
  /** What the record does and does not show, in plain words. */
  statement: string;
  /** `sha256(canonical JSON of the record without "hash")`. */
  hash: string;
};

export type Capsule = {
  id: string;
  /** The public capsule page: this (or the id) goes to everyone who should read the message. */
  url: string;
  /** A public label, readable while the capsule is sealed. */
  title: string | null;
  sender: CapsuleSender;
  status: CapsuleStatus;
  /** Where the capsule stands and what happens next, in one plain-text line. */
  statusText: string;
  sealedBy: CapsuleSealedBy;
  /** When the capsule was sealed, as recorded by the service. */
  sealedAt: string;
  /** When the capsule opens: the moment its beacon round is published. */
  opensAt: string;
  beacon: CapsuleBeacon;
  /** The sealed message: an armored age file with one tlock recipient. Public from the start. */
  ciphertext: string;
  /** SHA-256 of `ciphertext`, so a later swap of the sealed message would show. */
  ciphertextSha256: string;
  /** The message, once the capsule has opened; null before, and for an unreadable capsule. */
  message: string | null;
  messageSha256: string | null;
  /** When the service opened it: the first look at the capsule after its round was published. */
  openedAt: string | null;
  unreadableReason: CapsuleUnreadableReason | null;
  record: CapsuleRecord | null;
  /** The server's clock, so a countdown to `opensAt` need not trust this device's. */
  serverTime: string;
};

/** `adminToken` is returned once; its only use is deleting the capsule. */
export type CreatedCapsule = Capsule & { adminToken: string };

/**
 * Exactly one of `message` and `ciphertext`. With `message`, exactly one of `opensAt` and `opensInSeconds`; a
 * ciphertext names the round it opens at itself, so neither is sent with it.
 */
export type CreateCapsuleInput = {
  /** The text to seal. The service encrypts it on arrival and keeps only the ciphertext. */
  message?: string;
  /** Instead of `message`: text already timelock-encrypted for drand quicknet (an armored age file). */
  ciphertext?: string;
  /** When the capsule opens, as an ISO 8601 time with a zone. */
  opensAt?: string;
  /** When the capsule opens, in seconds from now. */
  opensInSeconds?: number;
  title?: string;
  name?: string;
  agentId?: string;
};

export type CapsuleErrorCode =
  | 'invalid_input' | 'bad_request' | 'invalid_agent' | 'unauthorized' | 'not_found' | 'rate_limited' | 'internal_error' | 'unavailable';
/** The body of every error answer. It arrives as `data` on the ApiError that customFetch throws. */
export type CapsuleApiError = { error: CapsuleErrorCode; message: string };

/** The TanStack Query key the capsule page keeps a capsule under. */
export const capsuleQueryKey = (capsuleId: string) => ['capsule', capsuleId] as const;

// ---- The opening time ----------------------------------------------------------------------------------------------

// drand quicknet: one round every 3 seconds since this moment (Unix seconds). The same numbers as DRAND on the server.
const DRAND_CHAIN_HASH = '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';
const DRAND_GENESIS_SECONDS = 1_692_803_367;
const DRAND_PERIOD_SECONDS = 3;

/** A round on drand's own relay. Built from the round number, so a link never goes where a payload says. */
export const drandRoundUrl = (round: number) => `https://api.drand.sh/${DRAND_CHAIN_HASH}/public/${round}`;

/**
 * When a capsule asked to open at `time` really opens: the first beacon round published at or after that moment.
 * Never earlier, and at most 3 seconds later. The same rule as capsuleRoundFor on the server.
 */
export function capsuleOpeningTime(time: Date | number) {
  const seconds = (typeof time === 'number' ? time : time.getTime()) / 1000;
  const round = Math.max(1, Math.ceil((seconds - DRAND_GENESIS_SECONDS) / DRAND_PERIOD_SECONDS) + 1);
  return new Date((DRAND_GENESIS_SECONDS + (round - 1) * DRAND_PERIOD_SECONDS) * 1000);
}

// ---- Calls ---------------------------------------------------------------------------------------------------------

const capsulePath = (capsuleId: string, rest = '') => `/api/capsules/${encodeURIComponent(capsuleId)}${rest}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = <T>(method: string, path: string, body?: unknown, headers?: HeadersInit, signal?: AbortSignal) =>
  customFetch<T>(path, { method, headers, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Seals a capsule. `agentToken` (with `input.agentId`) signs it as an agent profile; it travels only as the Bearer header. */
export const createCapsule = (input: CreateCapsuleInput, agentToken?: string) =>
  send<CreatedCapsule>('POST', '/api/capsules', input, agentToken ? bearer(agentToken) : undefined);

/**
 * Reads a capsule. `wait` (0 to 30 seconds) lets the server hold the request until the capsule has opened, when its
 * opening time falls within the wait; otherwise it answers at once.
 */
export const getCapsule = (capsuleId: string, { wait, signal }: { wait?: number; signal?: AbortSignal } = {}) =>
  send<Capsule>('GET', capsulePath(capsuleId, wait ? `?wait=${wait}` : ''), undefined, undefined, signal);

/** Removes a capsule, sealed or opened. Anyone who copied the ciphertext can still open that copy once its round is out. */
export const deleteCapsule = (capsuleId: string, adminToken: string) => send<null>('DELETE', capsulePath(capsuleId), undefined, bearer(adminToken));
