import { createHash } from "node:crypto";
import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { agentsTable } from "./agents";
import { DRAND, drandRoundTime, drandRoundUrl } from "./rolls";
import { canonicalJson } from "./runs";

// Time Capsule: a message sealed until a set time. It is encrypted to one future round of the drand public
// randomness beacon ("timelock encryption"): the round's signature is the only key that opens it, and that signature
// does not exist until the beacon publishes the round. So nobody can read the message earlier, this service
// included, and at that moment everyone with the link can. The rules that need no database live in this file too,
// so the server, the tests and the published reference share one definition.

export const CAPSULE_LIMITS = {
  title: 200,
  name: 60,
  // A message the service seals, in characters.
  message: 10_000,
  // A capsule the sender sealed, as armored text, and the longest text it may hold once opened.
  ciphertext: 30_000,
  opened: 20_000,
  // How far ahead a capsule may open, in seconds. The least leaves the round safely in the future; the most is a
  // year, because a capsule opens only if the beacon is still running then.
  leadSeconds: { min: 10, max: 366 * 24 * 60 * 60 },
} as const;

/** `opened` and `unreadable` are final. */
export type CapsuleStatus = "sealed" | "opened" | "unreadable";
/** Who encrypted the message: this service on arrival, or the sender before sending it. */
export type CapsuleSealedBy = "service" | "sender";
/** Why a sender-sealed capsule gave no message: the ciphertext did not decrypt, or what it held is not text. */
export type CapsuleUnreadableReason = "not_decryptable" | "not_text";

export const capsulesTable = pgTable("capsules", {
  id: text("id").primaryKey(),
  // A public label, readable while the capsule is sealed.
  title: text("title"),
  // Who sealed it, as they called themselves, and the agent profile they proved (kept if the profile goes).
  senderName: text("sender_name"),
  agentId: text("agent_id").references(() => agentsTable.id, { onDelete: "set null" }),
  // The sealed message: an armored age file with one tlock recipient. Public from the start.
  ciphertext: text("ciphertext").notNull(),
  // SHA-256 of `ciphertext`, so a later swap of the ciphertext would show.
  ciphertextHash: text("ciphertext_hash").notNull(),
  sealedBy: text("sealed_by").$type<CapsuleSealedBy>().notNull(),
  // The drand round whose signature opens the capsule, and the moment that round is published.
  beaconRound: integer("beacon_round").notNull(),
  opensAt: timestamp("opens_at", { withTimezone: true }).notNull(),
  status: text("status").$type<CapsuleStatus>().notNull().default("sealed"),
  // What the round turned out to be, and the message it opened. Null while sealed.
  beaconRandomness: text("beacon_randomness"),
  beaconSignature: text("beacon_signature"),
  message: text("message"),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  unreadableReason: text("unreadable_reason").$type<CapsuleUnreadableReason>(),
  // Only a SHA-256 hash of the sender's token is stored; the token itself is returned once on creation.
  adminTokenHash: text("admin_token_hash").notNull(),
  sealedAt: timestamp("sealed_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Capsule = typeof capsulesTable.$inferSelect;
export type InsertCapsule = typeof capsulesTable.$inferInsert;

const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** `sha256(text)`, lowercase hex, over the text's UTF-8 bytes: used for a capsule's ciphertext and its message. */
export function capsuleTextHash(value: string) {
  return sha256Hex(value);
}

export function isFinalCapsuleStatus(status: CapsuleStatus) {
  return status !== "sealed";
}

/**
 * The round a capsule asked to open at `time` is sealed to: the first round published at or after that moment, so a
 * capsule never opens early and opens at most one beacon period (3 seconds) late.
 */
export function capsuleRoundFor(time: Date | number) {
  const seconds = (typeof time === "number" ? time : time.getTime()) / 1000;
  return Math.max(1, Math.ceil((seconds - DRAND.genesisSeconds) / DRAND.periodSeconds) + 1);
}

/** Whether a round is far enough ahead to seal to and near enough to rely on, or the message that says why not. */
export function capsuleRoundError(round: number, now: Date): string | null {
  const ahead = (drandRoundTime(round).getTime() - now.getTime()) / 1000;
  if (ahead < CAPSULE_LIMITS.leadSeconds.min) return `must open at least ${CAPSULE_LIMITS.leadSeconds.min} seconds from now`;
  // One period of slack: a time exactly a year ahead rounds up to the next round.
  if (ahead > CAPSULE_LIMITS.leadSeconds.max + DRAND.periodSeconds) return "must open within a year";
  return null;
}

/**
 * One plain-text line saying where a capsule stands and what happens next. `now` only matters for a sealed capsule
 * whose time has come but whose beacon round has not been fetched yet (published a moment late, or a relay was slow).
 */
export function capsuleStatusText(capsule: Pick<Capsule, "status" | "opensAt" | "beaconRound" | "sealedBy" | "unreadableReason">, now: Date = new Date()) {
  const opens = capsule.opensAt.toISOString();
  switch (capsule.status) {
    case "sealed":
      if (capsule.opensAt <= now) {
        return `Due to open at ${opens} (drand round ${capsule.beaconRound}); the round has not reached this service yet. Nobody has been able to read the message so far, AgenticWeb.Tools included. Read the capsule again in a few seconds.`;
      }
      return `Sealed until ${opens} (drand round ${capsule.beaconRound}). Nobody can read the message before then, AgenticWeb.Tools included. Read the capsule again at that time; everyone with the link can read it from the same moment.`;
    case "opened":
      return `Opened: the message has been readable by everyone with the link since ${opens}, and by nobody before.`;
    case "unreadable":
      return capsule.unreadableReason === "not_text"
        ? `The capsule opened at ${opens}, but what its sender sealed is not text this service can show. The ciphertext is still here: open it yourself with drand round ${capsule.beaconRound}.`
        : `The capsule reached its time at ${opens}, but the ciphertext its sender supplied did not decrypt with drand round ${capsule.beaconRound}. There is no message.`;
  }
}

// ---- The record ----------------------------------------------------------------------------------------------------

export type CapsuleRecord = {
  version: 1;
  capsuleId: string;
  title: string | null;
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
  /** What this document does and does not show, in plain words. */
  statement: string;
  /** `sha256(canonical JSON of this record without "hash")`: one short value two parties can compare. */
  hash: string;
};

// This text is inside every record, so it is covered by the record's hash, and records are built when a capsule is
// read. Editing it changes the hash of every record already handed out: once capsules exist in production, leave it
// alone and add a new record version instead.
export const CAPSULE_RECORD_STATEMENT =
  "The message was sealed with timelock encryption to one round of the drand quicknet public randomness beacon (beacon.round). "
  + "Only that round's signature opens the ciphertext, and the signature did not exist until the beacon published the round at beacon.time, so nobody could read the message earlier, AgenticWeb.Tools included. "
  + "sealedBy says who encrypted it: \"sender\" means it arrived already encrypted and AgenticWeb.Tools never held the message before it opened; \"service\" means AgenticWeb.Tools encrypted the message when it arrived and kept only the ciphertext. "
  + "Anyone can check it: decrypt ciphertext with the round's signature (beacon.signature, or fetch beacon.url from drand) using drand's timelock tools, and compare the result with message. "
  + "How to check is at https://agenticweb.tools/capsule/llms.txt. "
  + "sealedAt is recorded by AgenticWeb.Tools; ciphertextSha256 was returned to the sender when the capsule was sealed.";

/** The record of an opened capsule: everything needed to check it without asking this service again. */
export function capsuleRecord(capsule: Pick<Capsule, "id" | "title" | "senderName" | "agentId" | "sealedBy" | "sealedAt" | "opensAt" | "beaconRound" | "beaconRandomness" | "beaconSignature" | "ciphertext" | "ciphertextHash" | "status" | "message" | "openedAt">): CapsuleRecord | null {
  if (capsule.status !== "opened" || capsule.message === null || !capsule.openedAt || !capsule.beaconRandomness || !capsule.beaconSignature) return null;
  const body: Omit<CapsuleRecord, "hash"> = {
    version: 1,
    capsuleId: capsule.id,
    title: capsule.title,
    sender: { name: capsule.senderName, agentId: capsule.agentId },
    sealedBy: capsule.sealedBy,
    sealedAt: capsule.sealedAt.toISOString(),
    opensAt: capsule.opensAt.toISOString(),
    beacon: {
      network: DRAND.network,
      chainHash: DRAND.chainHash,
      publicKey: DRAND.publicKey,
      scheme: DRAND.scheme,
      round: capsule.beaconRound,
      time: drandRoundTime(capsule.beaconRound).toISOString(),
      randomness: capsule.beaconRandomness,
      signature: capsule.beaconSignature,
      url: drandRoundUrl(capsule.beaconRound),
    },
    ciphertext: capsule.ciphertext,
    ciphertextSha256: capsule.ciphertextHash,
    message: capsule.message,
    messageSha256: sha256Hex(capsule.message),
    openedAt: capsule.openedAt.toISOString(),
    statement: CAPSULE_RECORD_STATEMENT,
  };
  return { ...body, hash: sha256Hex(canonicalJson(body)) };
}
