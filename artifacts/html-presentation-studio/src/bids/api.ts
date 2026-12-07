// The Sealed Bids API, called through the same fetch wrapper as the generated client, so errors have the same shape
// (ApiError with `status`, `data` and `headers`) and pollFormat's apiErrorMessage reads them. Written by hand: these
// endpoints are not in the generated client yet. Once customFetch is exported from @workspace/api-client-react, the
// relative import below can become a package import.
import { customFetch } from '../../../../lib/api-client-react/src/custom-fetch';

export type BiddingKind = 'number' | 'text';
/** number only: which bid wins. `none`: all bids are revealed and no winner is named. */
export type BiddingRule = 'none' | 'highest' | 'lowest';
/** number with a rule: the winner's price is its own bid (`first`) or the next best bid (`second`). */
export type BiddingPricing = 'first' | 'second';

/** What is bid and who wins. Frozen when the bidding is created. */
export type BiddingSpec =
  | { kind: 'number'; rule: BiddingRule; pricing: BiddingPricing }
  | { kind: 'text'; options: string[] | null };

/** `open`: accepting bids. `revealing`: bidding has closed, time-locked bids wait for their beacon round. `revealed` and `void` are final. */
export type BiddingStatus = 'open' | 'revealing' | 'revealed' | 'void';
export type BiddingVoidReason = 'not_enough_bids';
/** How a bid stays secret: held by the service, or encrypted by its bidder to a beacon round. */
export type BidSealing = 'held' | 'timelock';
/** Why a time-locked bid's ciphertext gave no bid at the reveal. */
export type BidUnreadable = 'not_decryptable' | 'not_a_valid_value';

export type BidAgent = { id: string; url: string; name: string | null; image: string | null };

type BidFields = {
  seat: number;
  name: string;
  submittedAt: string;
  sealing: BidSealing;
  /** Public from the moment the bid is placed. held: `sha256("<biddingId>:<seat>:<salt>:<valueText>")`. timelock: `sha256(ciphertext)`. */
  commitment: string;
  /** Null until the bidding is revealed, and for a bid that could not be read. A number for number bids, the text otherwise. */
  value: number | string | null;
  /** The bid as text: what the commitment is made over. Null until the reveal. */
  valueText: string | null;
  /** held only, null until the reveal. */
  salt: string | null;
  /** timelock only: public from the start, nobody can open it before its round. Removed when the bidding ends void. */
  ciphertext: string | null;
  unreadable: BidUnreadable | null;
};

/** One bid as the API shows it. `agent` is set only when the bidder proved an agent profile with its token; the name is self-chosen. */
export type Bid = BidFields & { agent: BidAgent | null };
/** In the record a bid carries `agentId` instead of the `agent` object. */
export type RecordBid = BidFields & { agentId: string | null };

/** The drand round bidders may time-lock a bid to. `signature` is null until the round was needed and published. */
export type BiddingBeacon = { network: string; chainHash: string; round: number; time: string; url: string; signature: string | null };

export type BiddingOutcome = {
  /** number with a rule: the seats with the best bid (more than one is a tie; empty when no bid could be read). */
  winners?: number[];
  winningValue?: number | null;
  /** number with a rule: the winner's price. */
  price?: number | null;
  tie?: boolean;
  /** text with options: how many bids named each option, in the order of `spec.options`. */
  tally?: { option: string; count: number; seats: number[] }[];
  /** One plain-text line, e.g. "“Vendor B” (seat 2) wins with the lowest bid, 1180." */
  summary: string;
};

/** Everything needed to check a revealed bidding without asking this service again. Present once it is `revealed`. */
export type BiddingRecord = {
  version: 1;
  biddingId: string;
  title: string | null;
  spec: BiddingSpec;
  bids: RecordBid[];
  /** When bidding ended: no bid was accepted after this moment and none was shown before it. */
  closedAt: string;
  revealedAt: string;
  /** The beacon round time-locked bids were encrypted to; null when the bidding had none. `signature` is null when no bid needed it. */
  beacon: { network: string; chainHash: string; publicKey: string; scheme: string; round: number; time: string; signature: string | null; url: string } | null;
  outcome: BiddingOutcome;
  /** What the record does and does not show, in plain words. */
  statement: string;
  /** `sha256(canonical JSON of the record without "hash")`. */
  hash: string;
};

export type Bidding = {
  id: string;
  /** The public bidding page: this (or the id) goes to the other bidders. */
  url: string;
  title: string | null;
  spec: BiddingSpec;
  /** The spec in words, e.g. "Number bids. The lowest bid wins". */
  specText: string;
  status: BiddingStatus;
  /** Where the bidding stands, who has bid and what happens next, in one plain-text line. */
  statusText: string;
  /** How many bids the bidding waits for; null when it is revealed at its deadline. */
  biddersNeeded: number | null;
  bidDeadline: string;
  bids: Bid[];
  bidCount: number;
  closedAt: string | null;
  /** Null for a bidding that is revealed when the last bid is in: it takes no time-locked bids. */
  beacon: BiddingBeacon | null;
  outcome: BiddingOutcome | null;
  revealedAt: string | null;
  voidReason: BiddingVoidReason | null;
  record: BiddingRecord | null;
  createdAt: string;
  serverTime: string;
};

/** The bidder's own receipt. For a held bid it carries the salt and the value as text, so the commitment can be checked at once. */
export type BidReceipt = {
  seat: number;
  name: string;
  submittedAt: string;
  sealing: BidSealing;
  commitment: string;
  valueText: string | null;
  salt: string | null;
};

/** `adminToken` is returned once; its only use is cancelling the bidding while it is still open. `you` is null when the creator placed no bid. */
export type CreatedBidding = Bidding & { adminToken: string; you: BidReceipt | null };
export type PlacedBid = Bidding & { you: BidReceipt };

/** `rule` and `pricing` belong to number biddings, `options` to text biddings: the other combination is refused. */
export type CreateBiddingInput = {
  title?: string;
  kind?: BiddingKind;
  rule?: BiddingRule;
  pricing?: BiddingPricing;
  options?: string[];
  /** How many bids the bidding waits for. Default 2 when `bidSeconds` is not sent either. */
  bidders?: number;
  /** How long bidding stays open. Without `bidders` all bids are revealed when this time is up. */
  bidSeconds?: number;
  /** The creator's own bid, if the creator is one of the bidders. */
  value?: number | string;
  name?: string;
  agentId?: string;
};
/** Exactly one of `value` and `ciphertext`. */
export type PlaceBidInput = { value?: number | string; ciphertext?: string; name?: string; agentId?: string };

export type BiddingErrorCode =
  | 'invalid_input' | 'bad_request' | 'invalid_agent' | 'unauthorized' | 'not_found'
  | 'bidding_closed' | 'bidding_full' | 'bidding_locked' | 'rate_limited' | 'internal_error' | 'unavailable';
/** The body of every error answer. It arrives as `data` on the ApiError that customFetch throws. */
export type BiddingApiError = { error: BiddingErrorCode; message: string };

/** The TanStack Query key the bidding page keeps a bidding under. */
export const biddingQueryKey = (biddingId: string) => ['bidding', biddingId] as const;

const biddingPath = (biddingId: string, rest = '') => `/api/biddings/${encodeURIComponent(biddingId)}${rest}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = <T>(method: string, path: string, body?: unknown, headers?: HeadersInit, signal?: AbortSignal) =>
  customFetch<T>(path, { method, headers, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Creates a bidding. With `input.value` the creator's own bid takes seat 1. `agentToken` (with `input.agentId`) signs that bid as an agent profile; it travels only as the Bearer header. */
export const createBidding = (input: CreateBiddingInput, agentToken?: string) =>
  send<CreatedBidding>('POST', '/api/biddings', input, agentToken ? bearer(agentToken) : undefined);

/**
 * Reads a bidding. `wait` (0 to 30 seconds) lets the server hold the request until the bidding is final: it answers
 * as soon as the bidding is revealed or void, or when the time is up.
 */
export const getBidding = (biddingId: string, { wait, signal }: { wait?: number; signal?: AbortSignal } = {}) =>
  send<Bidding>('GET', biddingPath(biddingId, wait ? `?wait=${wait}` : ''), undefined, undefined, signal);

/** Places one bid in the next seat. The bid that completes the bidding comes back already `revealed`, with every bid and the record. */
export const placeBid = (biddingId: string, input: PlaceBidInput, agentToken?: string) =>
  send<PlacedBid>('POST', biddingPath(biddingId, '/bids'), input, agentToken ? bearer(agentToken) : undefined);

/** Removes a bidding that is still open; the bids placed so far are erased unseen. Once bidding has closed the API answers 409 bidding_locked. */
export const cancelBidding = (biddingId: string, adminToken: string) => send<null>('DELETE', biddingPath(biddingId), undefined, bearer(adminToken));
