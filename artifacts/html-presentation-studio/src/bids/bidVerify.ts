// Checks a Sealed Bids record in the browser, without asking AgenticWeb.Tools anything. The rules are the published
// ones (lib/db/src/schema/bids.ts, /bids/llms.txt), written again with WebCrypto so they run in a page: no React, no
// Node. The hashing, the canonical JSON and the drand beacon check are the ones the roll page uses.
import type { BidReceipt, BiddingOutcome, BiddingRecord, BiddingSpec, RecordBid } from './api';
import { DRAND, beaconRoundForLock, canonicalJson, drandRoundTime, sha256Hex, verifyBeaconSignature, type CheckStatus } from '../rolls/rollVerify';

export { canonicalJson };
export type { CheckStatus };

/** The service's limits. The same numbers as BIDDING_LIMITS on the server. */
export const BID_LIMITS = {
  title: 300,
  name: 60,
  // A text bid.
  text: 500,
  options: { min: 2, max: 20, length: 100 },
  // A number bid: at most this far from zero, with at most this many decimal places.
  number: 1_000_000_000_000_000,
  decimals: 6,
  bidders: { min: 2, max: 100 },
  // How long bidding stays open, in seconds.
  bidSeconds: { min: 10, max: 30 * 24 * 60 * 60 },
  defaultBidSeconds: 7 * 24 * 60 * 60,
  // A bidder's own time-locked bid, as armored text.
  ciphertext: 4000,
} as const;

// ---- A bid's value -------------------------------------------------------------------------------------------------

const NUMBER_TEXT = /^-?\d+(?:\.\d+)?$/;

/**
 * A number bid as the service writes it: plain decimal notation, e.g. "1250.5". Null when the text is not a number
 * the service accepts (not plain decimal, too far from zero, or more than 6 decimal places).
 */
export function numberBidText(input: string): string | null {
  const trimmed = input.trim();
  if (!NUMBER_TEXT.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || Math.abs(value) > BID_LIMITS.number) return null;
  const text = String(value === 0 ? 0 : value);
  const decimals = text.split('.')[1]?.length ?? 0;
  return NUMBER_TEXT.test(text) && decimals <= BID_LIMITS.decimals ? text : null;
}

export type BidDraft = { value?: number | string; problem?: string };

/**
 * What a typed bid says, by the API's own rules: `value` when it is a bid the API accepts, `problem` when it is
 * not, and neither while the field is empty.
 */
export function bidDraft(spec: BiddingSpec, input: string): BidDraft {
  if (!input.trim()) return {};
  if (spec.kind === 'number') {
    const text = numberBidText(input);
    return text === null
      ? { problem: `Write the bid as a plain number, such as 1250.5: digits with a point for decimals, at most ${BID_LIMITS.decimals} decimal places, and no further than 1,000,000,000,000,000 from zero.` }
      : { value: Number(text) };
  }
  const text = input.trim();
  if (text.length > BID_LIMITS.text) return { problem: `A text bid has at most ${BID_LIMITS.text} characters. This one has ${text.length}.` };
  if (!spec.options) return { value: text };
  const option = spec.options.find(candidate => candidate.toLowerCase() === text.toLowerCase());
  return option === undefined ? { problem: 'A bid here must be one of the options.' } : { value: option };
}

// ---- Who wins ------------------------------------------------------------------------------------------------------

type OutcomeBid = Pick<RecordBid, 'seat' | 'name' | 'valueText'>;
type ReadBid = OutcomeBid & { valueText: string };

const quoted = (bid: Pick<RecordBid, 'name' | 'seat'>) => `“${bid.name}” (seat ${bid.seat})`;
const list = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const countOf = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The outcome of a bidding, given its spec and its bids at the reveal. Pure: the same rules, and the same summary
 * line, as the server's.
 *
 * - number, rule "highest" or "lowest": the best readable bid wins; equal best bids are a tie, reported as a tie.
 *   `price` is the winning bid ("first") or the best bid among the other seats ("second"); on a tie, or when there
 *   is no other bid, it is the winning bid.
 * - number, rule "none": the bids are listed, nobody wins.
 * - text with options: how many bids named each option.
 * - text without options: nothing is counted.
 */
export function biddingOutcome(spec: BiddingSpec, bids: OutcomeBid[]): BiddingOutcome {
  const readable = bids.filter((bid): bid is ReadBid => bid.valueText !== null);
  const unread = bids.length - readable.length;
  const note = unread ? ` ${countOf(unread, 'bid')} could not be read.` : '';
  const NONE = 'No bid could be read.';

  if (spec.kind === 'text') {
    if (!spec.options) return { summary: readable.length ? `${countOf(readable.length, 'bid')} revealed.${note}` : NONE };
    // Always present for a bidding with options, also when no bid could be read.
    const tally = spec.options.map(option => {
      const seats = readable.filter(bid => bid.valueText === option).map(bid => bid.seat);
      return { option, count: seats.length, seats };
    });
    return { tally, summary: readable.length ? `${tally.map(entry => `${entry.option}: ${entry.count}`).join(', ')}.${note}` : NONE };
  }

  const { rule, pricing } = spec;
  if (!readable.length) return { ...(rule !== 'none' ? { winners: [], winningValue: null, price: null, tie: false } : {}), summary: NONE };
  const values = readable.map(bid => ({ bid, value: Number(bid.valueText) }));
  if (rule === 'none') return { summary: `${countOf(readable.length, 'bid')} revealed: ${list(values.map(({ bid, value }) => `${quoted(bid)} ${value}`))}.${note}` };

  const better = (a: number, b: number) => (rule === 'highest' ? a > b : a < b);
  const best = values.reduce((top, entry) => (better(entry.value, top) ? entry.value : top), values[0]!.value);
  const winners = values.filter(entry => entry.value === best);
  const others = values.filter(entry => entry.value !== best);
  const tie = winners.length > 1;
  const second = others.length ? others.reduce((top, entry) => (better(entry.value, top) ? entry.value : top), others[0]!.value) : null;
  const price = pricing === 'second' && !tie && second !== null ? second : best;
  const summary = tie
    ? `Tie for the ${rule} bid, ${best}, between ${list(winners.map(({ bid }) => quoted(bid)))}.${note}`
    : `${quoted(winners[0]!.bid)} wins with the ${rule} bid, ${best}.${pricing === 'second' ? (second !== null ? ` The price is the second-${rule} bid, ${second}.` : ` There was no other bid, so the price is ${best}.`) : ''}${note}`;
  return { winners: winners.map(({ bid }) => bid.seat), winningValue: best, price, tie, summary };
}

/** Why a spec is not one the service accepts, or null when it is. A record's spec is checked before an outcome is derived from it. */
function specProblem(spec: unknown): string | null {
  if (spec === null || typeof spec !== 'object') return 'it is not an object';
  const given = spec as Record<string, unknown>;
  if (given['kind'] === 'number') {
    if (given['rule'] !== 'none' && given['rule'] !== 'highest' && given['rule'] !== 'lowest') return 'rule must be none, highest or lowest';
    return given['pricing'] === 'first' || given['pricing'] === 'second' ? null : 'pricing must be first or second';
  }
  if (given['kind'] === 'text') {
    const options = given['options'];
    if (options === null) return null;
    return Array.isArray(options) && options.length >= BID_LIMITS.options.min && options.every(option => typeof option === 'string')
      ? null : 'options must be null or a list of texts';
  }
  return 'kind must be number or text';
}

// ---- The record ----------------------------------------------------------------------------------------------------

export type RecordCheck = {
  id: 'held-commitments' | 'timelock-commitments' | 'beacon-round' | 'beacon-signature' | 'bid-times' | 'outcome' | 'own-bids' | 'record-hash';
  /** What the check establishes when it passes. */
  name: string;
  status: CheckStatus;
  /** One plain sentence or two: what was found. */
  detail: string;
};

type Outcome = Pick<RecordCheck, 'status' | 'detail'>;
const passed = (detail: string): Outcome => ({ status: 'passed', detail });
const failed = (detail: string): Outcome => ({ status: 'failed', detail });
const unavailable = (detail: string): Outcome => ({ status: 'unavailable', detail });
const short = (hex: string) => `${hex.slice(0, 16)}…`;
const each = (count: number, one: string, many: string) => (count === 1 ? `the one ${one}` : `each of the ${count} ${many}`);

/**
 * Checks a record, step by step, the way anyone can. Returns one entry per check, in reading order. `receipts` are
 * the receipts this browser got for the bids it placed in this bidding; with none, that check is left out.
 *
 * What it shows when everything passes: every revealed bid hashes to the commitment the record carries for it, the
 * outcome follows from those bids by the published rules, and the record is the one its hash names. With a receipt
 * it also shows that the bidder's own bid is in the record as it was placed. What it cannot show: that the bid
 * times and the closing moment are true (AgenticWeb.Tools records them), who is behind a name, and what a
 * time-locked ciphertext holds, which this page does not open.
 */
export async function verifyRecord(record: BiddingRecord, receipts: BidReceipt[] = []): Promise<RecordCheck[]> {
  const run = async (id: RecordCheck['id'], name: string, check: () => Outcome | Promise<Outcome>): Promise<RecordCheck> => {
    try {
      return { id, name, ...(await check()) };
    } catch {
      return { id, name, ...failed('This check could not be run: the record is not in the expected form.') };
    }
  };
  const bids = Array.isArray(record.bids) ? record.bids : [];
  const held = bids.filter(bid => bid.sealing === 'held');
  const locked = bids.filter(bid => bid.sealing === 'timelock');
  const { beacon } = record;
  const closedMs = Date.parse(record.closedAt);
  const checks: Promise<RecordCheck>[] = [];

  if (held.length) {
    checks.push(run('held-commitments', held.length === 1 ? 'The held bid matches its commitment' : 'Every held bid matches its commitment', async () => {
      for (const bid of held) {
        if (bid.salt === null || bid.valueText === null) return failed(`Seat ${bid.seat} is a bid the service held, but the record does not give its value and salt.`);
        const actual = await sha256Hex(`${record.biddingId}:${bid.seat}:${bid.salt}:${bid.valueText}`);
        if (actual !== bid.commitment) return failed(`Seat ${bid.seat}: the revealed value and salt hash to ${short(actual)}, not to the commitment the record carries for this bid.`);
      }
      return passed(`SHA-256 of “bidding id:seat:salt:value” gives the commitment of ${each(held.length, 'held bid', 'held bids')}. A bidder can compare that commitment with the one on its receipt.`);
    }));
  }

  if (locked.length) {
    checks.push(run('timelock-commitments', locked.length === 1 ? 'The time-locked bid matches its commitment' : 'Every time-locked bid matches its commitment', async () => {
      for (const bid of locked) {
        if (bid.ciphertext === null) return failed(`Seat ${bid.seat} is a time-locked bid, but the record does not carry its ciphertext.`);
        const actual = await sha256Hex(bid.ciphertext);
        if (actual !== bid.commitment) return failed(`Seat ${bid.seat}: the ciphertext hashes to ${short(actual)}, not to the commitment the record carries for this bid.`);
      }
      return passed(`SHA-256 of the ciphertext gives the commitment of ${each(locked.length, 'time-locked bid', 'time-locked bids')}. This page does not open the ciphertexts: to check what they hold, decrypt them yourself with the round’s signature, as /bids/llms.txt describes.`);
    }));
  }

  if (beacon || locked.length) {
    checks.push(run('beacon-round', 'The beacon round was published after bidding closed', () => {
      if (!beacon) return failed('The record has time-locked bids but names no beacon round.');
      if (beacon.chainHash !== DRAND.chainHash || beacon.publicKey !== DRAND.publicKey || beacon.scheme !== DRAND.scheme) {
        return failed('The record names a chain hash, public key or scheme that is not drand quicknet’s.');
      }
      if (Number.isNaN(closedMs)) return failed('The time bidding closed is not a valid date.');
      if (!Number.isSafeInteger(beacon.round) || beacon.round < 1) return failed('The round is not a round number.');
      const expected = beaconRoundForLock(closedMs);
      if (beacon.round !== expected) return failed(`Bidding closed at ${record.closedAt}, which gives round ${expected}. The record names round ${beacon.round}.`);
      const publishedMs = drandRoundTime(beacon.round).getTime();
      if (publishedMs <= closedMs) return failed(`Round ${beacon.round} was published before bidding closed.`);
      if (Date.parse(beacon.time) !== publishedMs) return failed(`Round ${beacon.round} was published at ${new Date(publishedMs).toISOString()}, not at the time the record gives.`);
      return passed(`Round ${beacon.round} of drand quicknet is the second round after the one current when bidding closed. It was published ${((publishedMs - closedMs) / 1000).toFixed(1)} seconds later, so a bid encrypted to it could not be opened while bids were still accepted.`);
    }));
  }

  if (beacon && locked.length) {
    checks.push(run('beacon-signature', 'The round’s signature is the drand group’s', async () => {
      if (beacon.signature === null) return failed('The record has time-locked bids but no signature for their round.');
      let valid: boolean;
      try {
        valid = await verifyBeaconSignature(beacon.round, beacon.signature);
      } catch {
        return unavailable('The code that checks the signature could not be loaded, so the signature was not checked. Check your connection and try again.');
      }
      return valid
        ? passed(`The BLS signature verifies against the drand quicknet public key for round ${beacon.round}. It is what opens a bid encrypted to that round, and only the drand group, acting together, can produce it.`)
        : failed(`This is not a valid drand quicknet signature for round ${beacon.round}.`);
    }));
  }

  checks.push(run('bid-times', 'Every bid was placed before bidding closed', () => {
    if (!bids.length) return failed('The record lists no bids.');
    if (Number.isNaN(closedMs)) return failed('The time bidding closed is not a valid date.');
    for (const [index, bid] of bids.entries()) {
      if (bid.seat !== index + 1) return failed(`The seats are not numbered 1 to ${bids.length} in the order the bids were placed.`);
      const placedMs = Date.parse(bid.submittedAt);
      if (Number.isNaN(placedMs)) return failed(`The time of the bid in seat ${bid.seat} is not a valid date.`);
      if (placedMs > closedMs) return failed(`Seat ${bid.seat} placed its bid at ${bid.submittedAt}, after bidding closed at ${record.closedAt}.`);
    }
    const revealedMs = Date.parse(record.revealedAt);
    if (Number.isNaN(revealedMs) || revealedMs < closedMs) return failed('The time of the reveal is before the time bidding closed.');
    return passed(`${bids.length === 1 ? 'The one bid was' : `All ${bids.length} bids were`} placed at or before ${record.closedAt}, when bidding closed, and the reveal is not earlier. These times are recorded by AgenticWeb.Tools.`);
  }));

  checks.push(run('outcome', 'The outcome follows from the bids', () => {
    const problem = specProblem(record.spec);
    if (problem) return failed(`The rules are not ones the service accepts (${problem}), so no outcome follows from them.`);
    const { spec } = record;
    for (const bid of bids) {
      if (bid.valueText === null) {
        if (bid.value !== null) return failed(`Seat ${bid.seat} has a value but no text form of it.`);
        continue;
      }
      if (spec.kind === 'number') {
        if (numberBidText(bid.valueText) !== bid.valueText) return failed(`Seat ${bid.seat}: “${bid.valueText}” is not a number bid in the form the service writes.`);
        if (bid.value !== Number(bid.valueText)) return failed(`Seat ${bid.seat}: the value is not the number its text form gives.`);
      } else {
        if (bid.value !== bid.valueText) return failed(`Seat ${bid.seat}: the value is not its text form.`);
        if (spec.options && !spec.options.includes(bid.valueText)) return failed(`Seat ${bid.seat} bid something that is not one of the options.`);
      }
    }
    const { summary, ...derived } = biddingOutcome(spec, bids);
    const { summary: statedSummary, ...stated } = record.outcome;
    if (canonicalJson(derived) !== canonicalJson(stated)) return failed('By the published rules the revealed bids give a different outcome than the one in the record.');
    if (summary !== statedSummary) return failed('The outcome matches, but the summary line is not the one these bids give.');
    if (spec.kind === 'number' && spec.rule !== 'none') {
      return passed(`By the rule “the ${spec.rule} bid wins”${spec.pricing === 'second' ? `, with the second-${spec.rule} bid as the price,` : ''} the revealed bids give exactly the outcome in the record.`);
    }
    return passed(spec.kind === 'text' && spec.options
      ? 'Counting the revealed bids per option gives exactly the outcome in the record.'
      : 'This bidding names no winner. The summary line is the one the revealed bids give.');
  }));

  if (receipts.length) {
    checks.push(run('own-bids', receipts.length === 1 ? 'Your bid is in the record as you placed it' : 'Your bids are in the record as you placed them', () => {
      for (const receipt of receipts) {
        const bid = bids.find(candidate => candidate.seat === receipt.seat);
        if (!bid) return failed(`This browser has a receipt for seat ${receipt.seat}, and the record has no such seat.`);
        if (bid.commitment !== receipt.commitment) return failed(`Seat ${receipt.seat}: the commitment in the record is not the one on your receipt.`);
        if (receipt.sealing === 'held' && receipt.valueText !== null && bid.valueText !== receipt.valueText) return failed(`Seat ${receipt.seat}: the revealed value is not the one on your receipt.`);
      }
      const seats = receipts.map(receipt => receipt.seat).sort((a, b) => a - b);
      return passed(`${seats.length === 1 ? `Seat ${seats[0]} carries` : `Seats ${list(seats.map(String))} carry`} the commitment from the receipt this browser kept when the bid was placed, so the bid was not changed afterwards.`);
    }));
  }

  checks.push(run('record-hash', 'The record hash recomputes', async () => {
    const { hash, ...body } = record;
    const actual = await sha256Hex(canonicalJson(body));
    return actual === hash
      ? passed(`SHA-256 of the record without its hash is ${short(actual)}. Two parties can compare this one value to see that they hold the same record.`)
      : failed('The record does not hash to the hash it carries.');
  }));

  return Promise.all(checks);
}

/** `failed` when any check failed; `incomplete` when none failed but one could not be run; else `passed`. */
export function checksVerdict(checks: Pick<RecordCheck, 'status'>[]): 'passed' | 'failed' | 'incomplete' {
  if (checks.some(check => check.status === 'failed')) return 'failed';
  return checks.some(check => check.status === 'unavailable') ? 'incomplete' : 'passed';
}
