import { createHash } from "node:crypto";
import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { DRAND, drandRoundTime, drandRoundUrl } from "./rolls";
import { canonicalJson } from "./runs";

// Sealed Bids: two or more parties that do not trust each other each place one bid in a bidding; no bid is shown to
// anyone until all are revealed together, when the last bid is in or the deadline passes. A bid is a number (a price,
// a quote, an estimate) or a short text (a choice, an answer). The rules that need no database (what a bid may be,
// how a commitment is formed, who wins) live in this file too, so the server, the tests and the published reference
// share one definition.

// ---- What is bid ---------------------------------------------------------------------------------------------------

export const BIDDING_KINDS = ["number", "text"] as const;
export type BiddingKind = (typeof BIDDING_KINDS)[number];
export const BIDDING_RULES = ["none", "highest", "lowest"] as const;
export type BiddingRule = (typeof BIDDING_RULES)[number];
export const BIDDING_PRICINGS = ["first", "second"] as const;
export type BiddingPricing = (typeof BIDDING_PRICINGS)[number];

/**
 * The frozen description of a bidding. Set at creation and never changed.
 * - number: `rule` says which bid wins, if any; `pricing` says what the winner's price is: its own bid ("first") or
 *   the next best bid ("second", a Vickrey auction). Anyone with the link can bid, and one party can place several
 *   bids, so the second price is only as good as the list of bidders.
 * - text: any short text, or exactly one of `options` when those are given (a secret ballot, rock-paper-scissors).
 */
export type BiddingSpec =
  | { kind: "number"; rule: BiddingRule; pricing: BiddingPricing }
  | { kind: "text"; options: string[] | null };

export const BIDDING_LIMITS = {
  title: 300,
  name: 60,
  // A text bid.
  text: 500,
  options: { min: 2, max: 20, length: 100 },
  // A number bid: at most this far from zero, with at most this many decimal places, so its text form is plain
  // decimal notation in every language.
  number: 1_000_000_000_000_000,
  decimals: 6,
  bidders: { min: 2, max: 100 },
  // How long bidding stays open, in seconds. A bidding with no window of its own gets `defaultBidSeconds`.
  bidSeconds: { min: 10, max: 30 * 24 * 60 * 60 },
  defaultBidSeconds: 7 * 24 * 60 * 60,
  // A bidder's own time-locked bid, as armored text.
  ciphertext: 4000,
} as const;

/** `revealing`: bidding has closed and time-locked bids wait for their beacon round. `revealed` and `void` are final. */
export type BiddingStatus = "open" | "revealing" | "revealed" | "void";
export type BiddingVoidReason = "not_enough_bids";
/** How a bid is kept secret: held by the service, or encrypted by its bidder to a beacon round (see `ciphertext`). */
export type BidSealing = "held" | "timelock";
export type BidUnreadable = "not_decryptable" | "not_a_valid_value";

/**
 * One bid as it is stored. `commitment` is public from the moment the bid is placed. Everything that says what the
 * bid is (`valueText`, `salt`) is shown to nobody before the reveal: use `publicBids` for anything that leaves the
 * server.
 */
export type SealedBid = {
  seat: number;
  name: string;
  /** Set only when the bidder proved an agent profile with its token. */
  agentId: string | null;
  submittedAt: string;
  sealing: BidSealing;
  /** held: `sha256("<biddingId>:<seat>:<salt>:<valueText>")`. timelock: `sha256(ciphertext)`. */
  commitment: string;
  /** The bid as text. held: from the start. timelock: once the ciphertext has been opened and held a valid value. */
  valueText?: string;
  /** held only: random, so the commitment gives nothing away about a guessable value. */
  salt?: string;
  /** timelock only: the bidder's ciphertext. Public from the start: nobody can open it before its round. */
  ciphertext?: string;
  /** timelock only, set at the reveal: why the ciphertext did not give a bid. */
  unreadable?: BidUnreadable;
};

/** A bid as anyone may see it. Before the reveal `value`, `valueText` and `salt` are null. */
export type PublicBid = {
  seat: number;
  name: string;
  agentId: string | null;
  submittedAt: string;
  sealing: BidSealing;
  commitment: string;
  value: number | string | null;
  valueText: string | null;
  salt: string | null;
  ciphertext: string | null;
  unreadable: BidUnreadable | null;
};

export type BiddingOutcome = {
  /** number with a rule: the seats with the best bid (more than one is a tie; empty when no bid could be read). */
  winners?: number[];
  winningValue?: number | null;
  /** number with a rule: the winner's price. "first": the winning bid. "second": the next best bid (the winning bid when there is no other, or on a tie). */
  price?: number | null;
  tie?: boolean;
  /** text with options: how many bids named each option, in the order of `spec.options`. */
  tally?: { option: string; count: number; seats: number[] }[];
  /** One plain-text line, e.g. "“Vendor B” (seat 2) wins with the lowest bid, 120." */
  summary: string;
};

export const biddingsTable = pgTable("biddings", {
  id: text("id").primaryKey(),
  title: text("title"),
  spec: jsonb("spec").$type<BiddingSpec>().notNull(),
  // How many bids the bidding waits for. Null: it is revealed when the deadline passes, with the bids that are in.
  biddersNeeded: integer("bidders_needed"),
  bidDeadline: timestamp("bid_deadline", { withTimezone: true }).notNull(),
  bids: jsonb("bids").$type<SealedBid[]>().notNull().default([]),
  // Only a SHA-256 hash of the creator's token is stored; the token itself is returned once on creation.
  adminTokenHash: text("admin_token_hash").notNull(),
  status: text("status").$type<BiddingStatus>().notNull().default("open"),
  // When bidding ended: the moment the last bid arrived, or the deadline.
  closedAt: timestamp("closed_at", { withTimezone: true }),
  // Only for a bidding revealed at its deadline: the drand round bidders may time-lock their bids to, named at
  // creation and published a few seconds after the deadline; then that round's signature, once it was needed.
  beaconRound: integer("beacon_round"),
  beaconRandomness: text("beacon_randomness"),
  beaconSignature: text("beacon_signature"),
  outcome: jsonb("outcome").$type<BiddingOutcome>(),
  revealedAt: timestamp("revealed_at", { withTimezone: true }),
  voidReason: text("void_reason").$type<BiddingVoidReason>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Bidding = typeof biddingsTable.$inferSelect;
export type InsertBidding = typeof biddingsTable.$inferInsert;

// ---- Status rules --------------------------------------------------------------------------------------------------

/** `revealed` and `void` are final. */
export function isFinalBiddingStatus(status: BiddingStatus) {
  return status === "revealed" || status === "void";
}

/** The fewest bids a bidding revealed at its deadline needs: with one bid there is nobody to reveal it "together" with. */
export const MIN_BIDS_TO_REVEAL = 2;

/**
 * How bidding ends once enough is known, or null while it goes on: "reveal" (every bid can be read now), "wait"
 * (time-locked bids need their beacon round first) or "void" (not enough bids; no bid is ever shown).
 * - A bidding that waits for a number of bids ends the moment that many are in; at its deadline without them it is void.
 * - A bidding with only a deadline ends at the deadline: void with fewer than two bids.
 */
export function biddingEnd(bidding: Pick<Bidding, "status" | "biddersNeeded" | "bidDeadline" | "bids">, now: Date): { how: "reveal" | "wait" | "void"; closedAt: Date } | null {
  if (bidding.status !== "open") return null;
  const timeLocked = bidding.bids.some((bid) => bid.sealing === "timelock");
  if (bidding.biddersNeeded !== null) {
    if (bidding.bids.length >= bidding.biddersNeeded) return { how: "reveal", closedAt: now };
    return bidding.bidDeadline <= now ? { how: "void", closedAt: bidding.bidDeadline } : null;
  }
  if (bidding.bidDeadline > now) return null;
  if (bidding.bids.length < MIN_BIDS_TO_REVEAL) return { how: "void", closedAt: bidding.bidDeadline };
  return { how: timeLocked ? "wait" : "reveal", closedAt: bidding.bidDeadline };
}

// ---- A bid's value -------------------------------------------------------------------------------------------------

const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const NUMBER_TEXT = /^-?\d+(?:\.\d+)?$/;
// Postgres text refuses NUL, and an unpaired surrogate would be stored as U+FFFD (so a bid would no longer match its
// commitment).
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A number bid as text: plain decimal notation, e.g. "1250.5". The one form a commitment is made over. */
function numberText(value: number): string | null {
  if (!Number.isFinite(value) || Math.abs(value) > BIDDING_LIMITS.number) return null;
  const text = String(value === 0 ? 0 : value);
  const decimals = text.split(".")[1]?.length ?? 0;
  return NUMBER_TEXT.test(text) && decimals <= BIDDING_LIMITS.decimals ? text : null;
}

/**
 * The text form of a bid (what its commitment is made over and what is revealed), or the message that says what is
 * wrong with it. `value` is a number or a string: a time-locked bid arrives as the text its bidder encrypted, so a
 * number may come as "1250.5".
 */
export function bidValueText(spec: BiddingSpec, value: unknown): { text: string } | { error: string } {
  if (spec.kind === "number") {
    const number = typeof value === "number" ? value : typeof value === "string" && NUMBER_TEXT.test(value.trim()) ? Number(value.trim()) : NaN;
    const text = numberText(number);
    return text === null
      ? { error: `a number bid must be a number between -${BIDDING_LIMITS.number} and ${BIDDING_LIMITS.number} with at most ${BIDDING_LIMITS.decimals} decimal places` }
      : { text };
  }
  if (typeof value !== "string") return { error: "a text bid must be a string" };
  const text = value.trim();
  if (!text) return { error: "a text bid must not be blank" };
  if (text.length > BIDDING_LIMITS.text) return { error: `a text bid has at most ${BIDDING_LIMITS.text} characters` };
  if (UNSTORABLE.test(text)) return { error: "a text bid must not contain NUL characters or unpaired surrogates" };
  if (!spec.options) return { text };
  const option = spec.options.find((candidate) => candidate.toLowerCase() === text.toLowerCase());
  return option === undefined ? { error: `a bid here must be one of: ${spec.options.join(", ")}` } : { text: option };
}

/** A revealed bid's value from its text form: a number for number bids, the text itself otherwise. */
export function bidValue(spec: BiddingSpec, valueText: string): number | string {
  return spec.kind === "number" ? Number(valueText) : valueText;
}

/**
 * The commitment of a bid the service holds: `sha256("<biddingId>:<seat>:<salt>:<valueText>")`, lowercase hex. It is
 * public while the value is not; once `salt` and `valueText` are revealed anyone can recompute it.
 */
export function bidCommitment(biddingId: string, seat: number, salt: string, valueText: string) {
  return sha256Hex(`${biddingId}:${seat}:${salt}:${valueText}`);
}

/** The commitment of a time-locked bid: `sha256(ciphertext)`, lowercase hex, over the ciphertext exactly as published. */
export function ciphertextCommitment(ciphertext: string) {
  return sha256Hex(ciphertext);
}

/** The bids as anyone may see them: values only once the bidding is revealed. */
export function publicBids(bidding: Pick<Bidding, "status" | "spec" | "bids">): PublicBid[] {
  const revealed = bidding.status === "revealed";
  return bidding.bids.map((bid) => {
    const valueText = revealed && bid.valueText !== undefined ? bid.valueText : null;
    return {
      seat: bid.seat,
      name: bid.name,
      agentId: bid.agentId,
      submittedAt: bid.submittedAt,
      sealing: bid.sealing,
      commitment: bid.commitment,
      value: valueText === null ? null : bidValue(bidding.spec, valueText),
      valueText,
      salt: revealed ? bid.salt ?? null : null,
      ciphertext: bid.ciphertext ?? null,
      unreadable: revealed ? bid.unreadable ?? null : null,
    };
  });
}

/**
 * The stored bids of a void bidding: what each bid was is removed for good, so a bid that was never revealed cannot
 * be read later either. (A time-locked bid's ciphertext was public and is removed from here too, but anyone who
 * copied it can open it once its round is out.)
 */
export function forgetBids(bids: SealedBid[]): SealedBid[] {
  return bids.map(({ seat, name, agentId, submittedAt, sealing, commitment }) => ({ seat, name, agentId, submittedAt, sealing, commitment }));
}

/**
 * The stored bids at the reveal. `opened` holds, per seat of a time-locked bid, the text its ciphertext contained, or
 * null when it could not be decrypted. A ciphertext that opens to something that is not a valid bid is unreadable too.
 */
export function openedBids(spec: BiddingSpec, bids: SealedBid[], opened: Map<number, string | null>): SealedBid[] {
  return bids.map((bid) => {
    if (bid.sealing !== "timelock") return bid;
    const text = opened.get(bid.seat);
    if (text === null || text === undefined) return { ...bid, unreadable: "not_decryptable" as const };
    const value = bidValueText(spec, text);
    return "error" in value ? { ...bid, unreadable: "not_a_valid_value" as const } : { ...bid, valueText: value.text };
  });
}

// ---- Who wins ------------------------------------------------------------------------------------------------------

const quoted = (bid: Pick<SealedBid, "name" | "seat">) => `“${bid.name}” (seat ${bid.seat})`;
const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const countOf = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * The outcome of a bidding, given its spec and its bids at the reveal (after `openedBids`). Pure.
 *
 * - number, rule "highest" or "lowest": the best readable bid wins; equal best bids are a tie, reported as a tie.
 *   `price` is the winning bid ("first") or the best bid among the other seats ("second"); on a tie, or when there
 *   is no other bid, it is the winning bid.
 * - number, rule "none": the bids are listed, nobody wins.
 * - text with options: how many bids named each option.
 * - text without options: the bids are listed in the bidding, nothing is counted.
 */
export function biddingOutcome(spec: BiddingSpec, bids: SealedBid[]): BiddingOutcome {
  const readable = bids.filter((bid) => bid.valueText !== undefined);
  const unread = bids.length - readable.length;
  const note = unread ? ` ${countOf(unread, "bid")} could not be read.` : "";
  const NONE = "No bid could be read.";

  if (spec.kind === "text") {
    if (!spec.options) return { summary: readable.length ? `${countOf(readable.length, "bid")} revealed.${note}` : NONE };
    // Always present for a bidding with options, so a reader need not ask whether it exists.
    const tally = spec.options.map((option) => {
      const seats = readable.filter((bid) => bid.valueText === option).map((bid) => bid.seat);
      return { option, count: seats.length, seats };
    });
    return { tally, summary: readable.length ? `${tally.map((entry) => `${entry.option}: ${entry.count}`).join(", ")}.${note}` : NONE };
  }
  if (!readable.length) return { ...(spec.rule !== "none" ? { winners: [], winningValue: null, price: null, tie: false } : {}), summary: NONE };

  const values = readable.map((bid) => ({ bid, value: Number(bid.valueText) }));
  if (spec.rule === "none") return { summary: `${countOf(readable.length, "bid")} revealed: ${list(values.map(({ bid, value }) => `${quoted(bid)} ${value}`))}.${note}` };

  const better = (a: number, b: number) => (spec.rule === "highest" ? a > b : a < b);
  const best = values.reduce((top, entry) => (better(entry.value, top) ? entry.value : top), values[0]!.value);
  const winners = values.filter((entry) => entry.value === best);
  const others = values.filter((entry) => entry.value !== best);
  const tie = winners.length > 1;
  const second = others.length ? others.reduce((top, entry) => (better(entry.value, top) ? entry.value : top), others[0]!.value) : null;
  const price = spec.pricing === "second" && !tie && second !== null ? second : best;
  const which = spec.rule;
  const summary = tie
    ? `Tie for the ${which} bid, ${best}, between ${list(winners.map(({ bid }) => quoted(bid)))}.${note}`
    : `${quoted(winners[0]!.bid)} wins with the ${which} bid, ${best}.${spec.pricing === "second" ? (second !== null ? ` The price is the second-${which} bid, ${second}.` : ` There was no other bid, so the price is ${best}.`) : ""}${note}`;
  return { winners: winners.map(({ bid }) => bid.seat), winningValue: best, price, tie, summary };
}

// ---- In words ------------------------------------------------------------------------------------------------------

/** One plain-text line saying what is bid and who wins, e.g. "Number bids. The lowest bid wins". */
export function biddingSpecText(spec: BiddingSpec) {
  if (spec.kind === "text") return spec.options ? `One of ${spec.options.length} options: ${spec.options.join(", ")}` : "Text bids";
  if (spec.rule === "none") return "Number bids. All are revealed; no winner is named";
  return `Number bids. The ${spec.rule} bid wins${spec.pricing === "second" ? ` and the price is the second-${spec.rule} bid` : ""}`;
}

/** The bidders as text: `“Vendor A” (agent profile Ag3nT7kQ2z), “Vendor B”`. A name is text its bidder wrote, hence the quotes. */
function bidderNames(bids: SealedBid[]) {
  const shown = bids.slice(0, 5).map((bid) => `“${bid.name}”${bid.agentId ? ` (agent profile ${bid.agentId})` : ""}`);
  return bids.length > shown.length ? `${shown.join(", ")} and ${bids.length - shown.length} more` : shown.join(", ");
}

/**
 * One plain-text line saying where a bidding stands, who has bid and what happens next. The other fields carry the
 * same facts; this spares an agent the arithmetic. The service knows who has bid, never who is still expected.
 */
export function biddingStatusText(bidding: Pick<Bidding, "status" | "biddersNeeded" | "bidDeadline" | "bids" | "beaconRound" | "outcome">) {
  const count = bidding.bids.length;
  const from = count ? `, from ${bidderNames(bidding.bids)}` : "";
  const deadline = bidding.bidDeadline.toISOString();
  switch (bidding.status) {
    case "open": {
      if (bidding.biddersNeeded === null) {
        return `Open: ${count === 0 ? "no bids are" : count === 1 ? "1 bid is" : `${count} bids are`} in so far${from}. No bid is shown to anyone until all are revealed together at ${deadline}. With fewer than ${MIN_BIDS_TO_REVEAL} bids by then the bidding is void and no bid is ever shown.`;
      }
      const missing = bidding.biddersNeeded - count;
      return `Open: ${count} of ${countOf(bidding.biddersNeeded, "bid")} ${count === 1 ? "is" : "are"} in${from}. Waiting for ${missing} more: all bids are revealed together the moment the last one is in. If it is not full by ${deadline} it is void and no bid is ever shown.`;
    }
    case "revealing": {
      const due = bidding.beaconRound ? `beacon round ${bidding.beaconRound}, published at ${drandRoundTime(bidding.beaconRound).toISOString()}` : "their beacon round";
      return `Bidding has closed with ${countOf(count, "bid")}${from}. Time-locked bids open with ${due}: read the bidding again in a few seconds.`;
    }
    case "revealed":
      return `Revealed: ${bidding.outcome?.summary ?? `${countOf(count, "bid")} revealed.`}${count ? ` Bidders: ${bidderNames(bidding.bids)}.` : ""}`;
    case "void":
      return `Void: only ${count} ${bidding.biddersNeeded === null ? `bid${count === 1 ? " was" : "s were"}` : `of ${countOf(bidding.biddersNeeded, "bid")} ${count === 1 ? "was" : "were"}`} in when bidding closed at ${deadline}. No bid was shown and none will be.`;
  }
}

// ---- The record ----------------------------------------------------------------------------------------------------

export type BiddingRecord = {
  version: 1;
  biddingId: string;
  title: string | null;
  spec: BiddingSpec;
  bids: PublicBid[];
  /** When bidding ended: no bid was accepted after this moment and none was shown before it. */
  closedAt: string;
  revealedAt: string;
  /** The beacon round time-locked bids were encrypted to; null when the bidding had none. */
  beacon: { network: string; chainHash: string; publicKey: string; scheme: string; round: number; time: string; signature: string | null; url: string } | null;
  outcome: BiddingOutcome;
  /** What this document does and does not show, in plain words. */
  statement: string;
  /** `sha256(canonical JSON of this record without "hash")`: one short value two parties can compare. */
  hash: string;
};

// This text is inside every record, so it is covered by the record's hash, and records are built when a bidding is
// read. Editing it changes the hash of every record already handed out: once biddings exist in production, leave it
// alone and add a new record version instead.
export const BIDDING_RECORD_STATEMENT =
  "Every bid was placed before any bid was shown, and all were revealed together. "
  + "Each bid's commitment was public from the moment the bid was placed: for a held bid it is sha256(\"<biddingId>:<seat>:<salt>:<valueText>\"), for a time-locked bid it is sha256 of its ciphertext. "
  + "So no bid could be changed after it was placed, by its bidder or by AgenticWeb.Tools, without the commitment no longer matching. "
  + "Held bids were kept by AgenticWeb.Tools, which could read them and showed them to nobody before the reveal. "
  + "Time-locked bids were encrypted by their bidders to the drand quicknet round in beacon, which was published after bidding closed, so nobody, AgenticWeb.Tools included, could read them earlier; anyone can open such a ciphertext again with that round's signature. "
  + "How to check a record is at https://agenticweb.tools/bids/llms.txt. "
  + "The bid times and the moment bidding closed are recorded by AgenticWeb.Tools. A bidding binds only those who placed a bid in it.";

/** The record of a revealed bidding: everything needed to check it without asking this service again. */
export function biddingRecord(bidding: Pick<Bidding, "id" | "title" | "spec" | "status" | "bids" | "closedAt" | "beaconRound" | "beaconSignature" | "outcome" | "revealedAt">): BiddingRecord | null {
  if (bidding.status !== "revealed" || !bidding.closedAt || !bidding.revealedAt || !bidding.outcome) return null;
  const body: Omit<BiddingRecord, "hash"> = {
    version: 1,
    biddingId: bidding.id,
    title: bidding.title,
    spec: bidding.spec,
    bids: publicBids(bidding),
    closedAt: bidding.closedAt.toISOString(),
    revealedAt: bidding.revealedAt.toISOString(),
    beacon: bidding.beaconRound
      ? {
          network: DRAND.network,
          chainHash: DRAND.chainHash,
          publicKey: DRAND.publicKey,
          scheme: DRAND.scheme,
          round: bidding.beaconRound,
          time: drandRoundTime(bidding.beaconRound).toISOString(),
          signature: bidding.beaconSignature,
          url: drandRoundUrl(bidding.beaconRound),
        }
      : null,
    outcome: bidding.outcome,
    statement: BIDDING_RECORD_STATEMENT,
  };
  return { ...body, hash: sha256Hex(canonicalJson(body)) };
}
