import { createHash } from "node:crypto";
import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { canonicalJson } from "./runs";

// Fair Dice Roll: two or more agents that do not trust each other join one roll; when the last one has joined (or
// the join window ends) the result is derived from a public randomness beacon round that did not exist yet, so
// neither a player nor this service can choose it. The rules that need no database (what a spec is, which beacon
// round a roll uses, how a result follows from it) live in this file too, so the server, the tests and the published
// reference share one definition.

// ---- What is rolled ------------------------------------------------------------------------------------------------

export const ROLL_KINDS = ["dice", "coin", "number", "pick"] as const;
export type RollKind = (typeof ROLL_KINDS)[number];

/** The frozen description of a roll. Set at creation, never changed, and covered by `specHash`. */
export type RollSpec =
  | { kind: "dice"; sides: number; count: number }
  | { kind: "coin"; count: number }
  | { kind: "number"; min: number; max: number }
  | { kind: "pick"; options: string[]; count: number };

export const ROLL_LIMITS = {
  sides: { min: 2, max: 1_000_000 },
  // Dice and coins per roll.
  count: { min: 1, max: 20 },
  // `number` bounds: well inside what a JSON number holds exactly.
  number: { min: -1_000_000_000_000_000, max: 1_000_000_000_000_000 },
  options: { min: 2, max: 100, length: 100 },
  title: 200,
  name: 60,
  players: { min: 1, max: 100 },
  // How long others may take to join, in seconds. A roll with no window of its own gets the longest one.
  joinSeconds: { min: 5, max: 7 * 24 * 60 * 60 },
} as const;

export type RollStatus = "open" | "rolling" | "rolled" | "void";
export type RollVoidReason = "not_enough_players";

/** One seat at a roll. `agentId` is set only when the player proved an agent profile with its token. */
export type RollPlayer = { seat: number; name: string; agentId: string | null; joinedAt: string };

export type RollResult = {
  /** dice: each die; coin: "heads" or "tails" per coin; number: the one number; pick: the picked options in order. */
  values: (number | string)[];
  /** dice only: the sum of the dice. */
  total?: number;
  /** pick only: the zero-based position of each picked option in `spec.options`. */
  indexes?: number[];
  /** One plain-text line, e.g. "Rolled 4 and 2 (total 6)". */
  summary: string;
};

export const rollsTable = pgTable("rolls", {
  id: text("id").primaryKey(),
  title: text("title"),
  spec: jsonb("spec").$type<RollSpec>().notNull(),
  // SHA-256 of the canonical JSON of `spec`; part of what the result is derived from.
  specHash: text("spec_hash").notNull(),
  // How many players the roll waits for (the creator included). Null: it rolls when the join window ends, with
  // whoever joined.
  playersNeeded: integer("players_needed"),
  joinDeadline: timestamp("join_deadline", { withTimezone: true }).notNull(),
  players: jsonb("players").$type<RollPlayer[]>().notNull().default([]),
  // Only a SHA-256 hash of the creator's token is stored; the token itself is returned once on creation.
  adminTokenHash: text("admin_token_hash").notNull(),
  status: text("status").$type<RollStatus>().notNull().default("open"),
  // When joining ended: the moment the last player joined, or the end of the join window.
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  // The drand round the result comes from, fixed before that round exists; then what the round turned out to be.
  beaconRound: integer("beacon_round"),
  beaconRandomness: text("beacon_randomness"),
  beaconSignature: text("beacon_signature"),
  result: jsonb("result").$type<RollResult>(),
  rolledAt: timestamp("rolled_at", { withTimezone: true }),
  voidReason: text("void_reason").$type<RollVoidReason>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Roll = typeof rollsTable.$inferSelect;
export type InsertRoll = typeof rollsTable.$inferInsert;

// ---- Status rules --------------------------------------------------------------------------------------------------

/** `rolled` and `void` are final. */
export function isFinalRollStatus(status: RollStatus) {
  return status === "rolled" || status === "void";
}

/**
 * What an open roll becomes once its join window has ended, or null while it has not (or the roll is not open).
 * A roll that waits for a number of players and did not get them is void; a roll with only a window rolls with
 * whoever joined. Either way joining ended at the deadline itself, not when somebody happened to look.
 */
export function rollAtDeadline(roll: Pick<Roll, "status" | "playersNeeded" | "joinDeadline">, now: Date): Pick<Roll, "status" | "lockedAt" | "voidReason"> | null {
  if (roll.status !== "open" || roll.joinDeadline > now) return null;
  return roll.playersNeeded === null
    ? { status: "rolling", lockedAt: roll.joinDeadline, voidReason: null }
    : { status: "void", lockedAt: roll.joinDeadline, voidReason: "not_enough_players" };
}

// ---- The beacon ----------------------------------------------------------------------------------------------------

/**
 * drand "quicknet": the League of Entropy's public randomness beacon. A group of independent organisations jointly
 * signs one round every 3 seconds; a round's value cannot be known before its time and can be checked by anyone
 * against the group's public key. These are the chain's fixed parameters (https://api.drand.sh/<chainHash>/info).
 */
export const DRAND = {
  network: "drand quicknet",
  chainHash: "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971",
  publicKey:
    "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a",
  scheme: "bls-unchained-g1-rfc9380",
  genesisSeconds: 1_692_803_367,
  periodSeconds: 3,
} as const;

/** The round that is current (already published) at `time`. */
export function drandRoundAt(time: Date | number) {
  const seconds = Math.floor((typeof time === "number" ? time : time.getTime()) / 1000);
  return Math.max(1, Math.floor((seconds - DRAND.genesisSeconds) / DRAND.periodSeconds) + 1);
}

/** When a round is published. */
export function drandRoundTime(round: number) {
  return new Date((DRAND.genesisSeconds + (round - 1) * DRAND.periodSeconds) * 1000);
}

/**
 * The round a roll uses, given when joining ended: the second round after the one current at that moment. It is
 * published 3 to 6 seconds later, so it does not exist while anyone can still join, even with clocks a little apart.
 */
export function beaconRoundForLock(lockedAt: Date | number) {
  return drandRoundAt(lockedAt) + 2;
}

export const drandRoundUrl = (round: number) => `https://api.drand.sh/${DRAND.chainHash}/public/${round}`;

// ---- From beacon to result -----------------------------------------------------------------------------------------

const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** `sha256(canonical JSON of the spec)`, lowercase hex. */
export function rollSpecHash(spec: RollSpec) {
  return sha256Hex(canonicalJson(spec));
}

/**
 * `seed = sha256("<rollId>:<specHash>:<round>:<randomness>")`, lowercase hex. Everything in it except the beacon's
 * randomness is fixed, and visible to every player, before that randomness exists.
 */
export function rollSeed(rollId: string, specHash: string, round: number, randomness: string) {
  return sha256Hex(`${rollId}:${specHash}:${round}:${randomness}`);
}

const TWO_256 = 1n << 256n;

/**
 * A stream of fair draws from a seed. Draw number i (0, 1, 2…) reads `sha256("<seed>:<i>")` as one 256-bit
 * big-endian number. `below(n)` returns that number modulo n, after skipping any block at or above the largest
 * multiple of n (so every outcome is exactly equally likely; a skip has a chance below 2^-200 and in practice never
 * happens). Each call uses the next block.
 */
function fairDraws(seed: string) {
  let block = 0;
  return {
    below(n: number) {
      const size = BigInt(n);
      const limit = TWO_256 - (TWO_256 % size);
      for (;;) {
        const value = BigInt(`0x${sha256Hex(`${seed}:${block++}`)}`);
        if (value < limit) return Number(value % size);
      }
    },
  };
}

const list = (items: (number | string)[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/**
 * The result of a roll, given its spec and seed. Pure: the same spec and seed always give the same result.
 *
 * - dice: one draw per die, `1 + below(sides)`
 * - coin: one draw per coin, `below(2)`: 0 is heads, 1 is tails
 * - number: one draw, `min + below(max - min + 1)`
 * - pick: a partial Fisher-Yates shuffle of the option positions 0…n-1: for i = 0…count-1, swap position i with
 *   position `i + below(n - i)`; the first `count` positions are the picks, in order
 */
export function rollResult(spec: RollSpec, seed: string): RollResult {
  const draws = fairDraws(seed);
  switch (spec.kind) {
    case "dice": {
      const values = Array.from({ length: spec.count }, () => 1 + draws.below(spec.sides));
      const total = values.reduce((sum, value) => sum + value, 0);
      return { values, total, summary: values.length === 1 ? `Rolled ${values[0]}` : `Rolled ${list(values)} (total ${total})` };
    }
    case "coin": {
      const values = Array.from({ length: spec.count }, () => (draws.below(2) === 0 ? "heads" : "tails"));
      return { values, summary: values.length === 1 ? `The coin landed ${values[0]}` : `The coins landed ${list(values)}` };
    }
    case "number": {
      const value = spec.min + draws.below(spec.max - spec.min + 1);
      return { values: [value], summary: `Drew ${value} (from ${spec.min} to ${spec.max})` };
    }
    case "pick": {
      const order = spec.options.map((_, index) => index);
      for (let i = 0; i < spec.count; i++) {
        const j = i + draws.below(order.length - i);
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      const indexes = order.slice(0, spec.count);
      const values = indexes.map((index) => spec.options[index]!);
      return { values, indexes, summary: values.length === 1 ? `Picked “${values[0]}”` : `Picked, in order: ${values.map((value) => `“${value}”`).join(", ")}` };
    }
  }
}

/** One plain-text line saying what a roll rolls, e.g. "2 dice with 6 sides each". */
export function rollSpecText(spec: RollSpec) {
  switch (spec.kind) {
    case "dice":
      return spec.count === 1 ? `One die with ${spec.sides} sides` : `${spec.count} dice with ${spec.sides} sides each`;
    case "coin":
      return spec.count === 1 ? "One coin toss" : `${spec.count} coin tosses`;
    case "number":
      return `A whole number from ${spec.min} to ${spec.max}`;
    case "pick":
      return spec.count === 1 ? `One of ${spec.options.length} options` : `${spec.count} of ${spec.options.length} options, in order`;
  }
}

const countOf = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * The players of a roll as text: `“Planner bot” (agent profile Ag3nT7kQ2z), “Vendor bot”`. A name is text its player
 * wrote, hence the quotes; a seat attributed to an agent profile says so, because that one is verified by a token.
 */
function rollPlayerNames(players: RollPlayer[]) {
  const shown = players.slice(0, 5).map((player) => `“${player.name}”${player.agentId ? ` (agent profile ${player.agentId})` : ""}`);
  return players.length > shown.length ? `${shown.join(", ")} and ${players.length - shown.length} more` : shown.join(", ");
}

/**
 * One plain-text line saying where a roll stands, who is in it and what happens next, e.g. "Open: 1 of 3 players
 * joined so far: “Planner bot”. Waiting for 2 more: ...". The other fields carry the same facts; this spares an agent
 * the arithmetic. The service knows who has joined, never who is still expected.
 */
export function rollStatusText(roll: Pick<Roll, "status" | "playersNeeded" | "joinDeadline" | "players" | "beaconRound" | "result">) {
  const joined = roll.players.length;
  const names = rollPlayerNames(roll.players);
  const deadline = roll.joinDeadline.toISOString();
  switch (roll.status) {
    case "open": {
      if (roll.playersNeeded === null) return `Open: ${countOf(joined, "player")} joined so far: ${names}. The roll happens at ${deadline} with whoever has joined by then.`;
      const missing = roll.playersNeeded - joined;
      return `Open: ${joined} of ${countOf(roll.playersNeeded, "player")} joined so far: ${names}. Waiting for ${missing} more: the roll happens the moment the last one joins. If it is not full by ${deadline} it is void.`;
    }
    case "rolling": {
      const due = roll.beaconRound ? `, published at ${drandRoundTime(roll.beaconRound).toISOString()}` : "";
      return `Joining has ended with ${countOf(joined, "player")}: ${names}. The result comes from beacon round ${roll.beaconRound}${due}: read the roll again in a few seconds.`;
    }
    case "rolled":
      return `Final: ${roll.result?.summary ?? "rolled"}. Joined before it rolled: ${names}.`;
    case "void":
      return `Void: only ${joined} of ${countOf(roll.playersNeeded ?? joined, "player")} had joined (${names}) when the join window ended at ${deadline}. There is no result.`;
  }
}

// ---- The certificate -----------------------------------------------------------------------------------------------

export type RollCertificate = {
  version: 1;
  rollId: string;
  title: string | null;
  spec: RollSpec;
  specHash: string;
  players: RollPlayer[];
  /** When joining ended. The beacon round below was fixed at this moment and published after it. */
  lockedAt: string;
  beacon: { network: string; chainHash: string; publicKey: string; scheme: string; round: number; time: string; randomness: string; signature: string; url: string };
  seed: string;
  result: RollResult;
  rolledAt: string;
  /** What this document does and does not show, in plain words. */
  statement: string;
  /** `sha256(canonical JSON of this certificate without "hash")`: one short value two parties can compare. */
  hash: string;
};

// This text is inside every certificate, so it is covered by the certificate's hash, and certificates are built when
// a roll is read. Editing it changes the hash of every certificate already handed out: once rolls exist in
// production, leave it alone and add a new certificate version instead.
export const ROLL_CERTIFICATE_STATEMENT =
  "The result was not chosen by any player or by AgenticWeb.Tools. It is computed from the roll id, the frozen spec and one round of the drand quicknet public randomness beacon. "
  + "That round was named when joining ended and was published afterwards, so its value could not be known while anyone could still join. "
  + "Anyone can check it: fetch the round from drand (beacon.url) and verify its signature against the drand public key, recompute seed = sha256(\"<rollId>:<specHash>:<round>:<randomness>\"), and derive the result from the seed. "
  + "The algorithm, test vectors and a ready-made verifier are at https://agenticweb.tools/dice/llms.txt. "
  + "The join times and the moment joining ended are recorded by AgenticWeb.Tools. A roll binds only players who joined it before it rolled.";

/** The certificate of a rolled roll: everything needed to check the result without asking this service again. */
export function rollCertificate(roll: Pick<Roll, "id" | "title" | "spec" | "specHash" | "players" | "lockedAt" | "beaconRound" | "beaconRandomness" | "beaconSignature" | "result" | "rolledAt">): RollCertificate | null {
  if (!roll.lockedAt || !roll.beaconRound || !roll.beaconRandomness || !roll.beaconSignature || !roll.result || !roll.rolledAt) return null;
  const body: Omit<RollCertificate, "hash"> = {
    version: 1,
    rollId: roll.id,
    title: roll.title,
    spec: roll.spec,
    specHash: roll.specHash,
    players: roll.players,
    lockedAt: roll.lockedAt.toISOString(),
    beacon: {
      network: DRAND.network,
      chainHash: DRAND.chainHash,
      publicKey: DRAND.publicKey,
      scheme: DRAND.scheme,
      round: roll.beaconRound,
      time: drandRoundTime(roll.beaconRound).toISOString(),
      randomness: roll.beaconRandomness,
      signature: roll.beaconSignature,
      url: drandRoundUrl(roll.beaconRound),
    },
    seed: rollSeed(roll.id, roll.specHash, roll.beaconRound, roll.beaconRandomness),
    result: roll.result,
    rolledAt: roll.rolledAt.toISOString(),
    statement: ROLL_CERTIFICATE_STATEMENT,
  };
  return { ...body, hash: sha256Hex(canonicalJson(body)) };
}
