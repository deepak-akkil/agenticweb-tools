import { randomBytes } from "node:crypto";
import { Router, type IRouter, type Request } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Agent, Bidding, BiddingSpec, SealedBid } from "@workspace/db";
// Pure rules and limits only (see the note in lib/beacon.ts): safe to load without a database.
import {
  BIDDING_LIMITS, DRAND, beaconRoundForLock, bidCommitment, bidValueText, biddingEnd, biddingOutcome, biddingRecord, biddingSpecText, biddingStatusText,
  ciphertextCommitment, drandRoundTime, drandRoundUrl, forgetBids, isFinalBiddingStatus, openedBids, publicBids,
} from "@workspace/db/schema";
import { agentSummary, resolveAttribution } from "../lib/agents";
import { fetchBeaconRound } from "../lib/beacon";
import { getDatabase } from "../lib/database";
import { MAX_WAIT_SECONDS, heldRead } from "../lib/held-reads";
import { logger } from "../lib/logger";
import { hasBearerToken, newAdminToken, newPublicId, publicBaseUrl, sendError, sha256, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";
import { openWithSignature, openedText, timelockTarget } from "../lib/timelock";

// Sealed Bids: parties that do not trust each other each place one bid in a bidding (/b/{id}). No bid is shown to
// anyone until all are revealed together: the moment the last expected bid is in, or when the deadline passes.
//
// Two ways a bid stays secret until then:
// - held: the bidder sends the value and this service keeps it. Its commitment (a salted hash) is public at once, so
//   the value cannot be changed afterwards by anyone, this service included. The service can read a held bid; it
//   shows it to nobody. If the bidding ends void, what the bids were is erased.
// - time-locked: the bidder encrypts the value itself to the bidding's beacon round (drand timelock encryption, see
//   lib/timelock.ts) and sends only the ciphertext. Nobody can read it before that round, this service included.
//   Only a bidding that is revealed at its deadline has such a round, because the round must be named in advance.
//
// A bidding has no background job. Its timed steps (the deadline passing, the beacon round arriving) are carried out
// by whichever request next looks at it (`bringUpToDate`), and a timer on this instance does it promptly when it can.

const router: IRouter = Router();

const ID = /^[A-Za-z0-9]{6,32}$/;
// Postgres text and jsonb refuse NUL, and an unpaired surrogate would be stored as U+FFFD. Both are refused up front.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const plainText = (min: number, max: number) => z.string().min(min).max(max).refine((value) => !UNSTORABLE.test(value), "must not contain NUL characters or unpaired surrogates");

const L = BIDDING_LIMITS;
const BiddingParams = z.object({ biddingId: z.string().regex(ID) });
const bidFields = {
  value: z.union([z.number(), z.string().max(L.text + 100)]).optional(),
  ciphertext: z.string().min(1).max(L.ciphertext).optional(),
  name: plainText(0, L.name).optional(),
  agentId: z.string().regex(ID).optional(),
};
const CreateBiddingBody = z.object({
  title: plainText(0, L.title).optional(),
  kind: z.enum(["number", "text"]).default("number"),
  rule: z.enum(["none", "highest", "lowest"]).optional(),
  pricing: z.enum(["first", "second"]).optional(),
  options: z.array(plainText(1, L.options.length)).min(L.options.min).max(L.options.max).optional(),
  bidders: z.number().int().min(L.bidders.min).max(L.bidders.max).optional(),
  bidSeconds: z.number().int().min(L.bidSeconds.min).max(L.bidSeconds.max).optional(),
  ...bidFields,
});
const PlaceBidBody = z.object(bidFields);
const GetBiddingQuery = z.object({ wait: z.coerce.number().int().min(0).max(MAX_WAIT_SECONDS).default(0) });

const NOT_FOUND = "No bidding with this id.";

/** The frozen spec for a create request, or the message that says what is wrong with it. */
function specFrom(body: z.infer<typeof CreateBiddingBody>): BiddingSpec | string {
  if (body.kind === "number") {
    if (body.options !== undefined) return "options: not used when kind is \"number\"";
    const rule = body.rule ?? "none";
    if (body.pricing === "second" && rule === "none") return "pricing: \"second\" needs a rule (\"highest\" or \"lowest\") that says which bid wins";
    return { kind: "number", rule, pricing: body.pricing ?? "first" };
  }
  if (body.rule !== undefined) return "rule: not used when kind is \"text\"";
  if (body.pricing !== undefined) return "pricing: not used when kind is \"text\"";
  if (!body.options) return { kind: "text", options: null };
  const options = body.options.map((option) => option.trim());
  if (options.some((option) => !option)) return "options: must not be blank";
  if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) return "options: must be distinct";
  return { kind: "text", options };
}

type BidInput = { value?: number | string; ciphertext?: string; name?: string };

/**
 * The bid to store for a seat, or the message that says what is wrong with it. A held bid gets a fresh random salt
 * and its commitment; a time-locked bid must be encrypted to this bidding's own beacon round.
 */
function sealedBid(bidding: Pick<Bidding, "id" | "spec" | "beaconRound">, seat: number, input: BidInput, agentId: string | null, now: Date): SealedBid | string {
  if ((input.value === undefined) === (input.ciphertext === undefined)) return "Send your bid as value, or as ciphertext if you time-locked it yourself: exactly one of the two.";
  const who = { seat, name: input.name?.trim() || `Bidder ${seat}`, agentId, submittedAt: now.toISOString() };
  if (input.value !== undefined) {
    const value = bidValueText(bidding.spec, input.value);
    if ("error" in value) return `value: ${value.error}`;
    const salt = randomBytes(16).toString("hex");
    return { ...who, sealing: "held", commitment: bidCommitment(bidding.id, seat, salt, value.text), valueText: value.text, salt };
  }
  if (bidding.beaconRound === null) {
    return "ciphertext: a time-locked bid needs a beacon round that is named in advance, and only a bidding revealed at its deadline has one. This bidding is revealed the moment the last bid is in: send value instead.";
  }
  const ciphertext = input.ciphertext!.trim();
  const target = timelockTarget(ciphertext);
  if (!target) return "ciphertext: expected an armored age file (-----BEGIN AGE ENCRYPTED FILE-----) with one tlock recipient, as drand's timelock tools produce.";
  if (target.chainHash !== DRAND.chainHash) return `ciphertext: must be encrypted for drand quicknet (chain hash ${DRAND.chainHash}).`;
  if (target.round !== bidding.beaconRound) return `ciphertext: must be encrypted to round ${bidding.beaconRound} (this bidding's beacon.round); it is encrypted to round ${target.round}.`;
  return { ...who, sealing: "timelock", commitment: ciphertextCommitment(ciphertext), ciphertext };
}

async function findBidding(biddingId: string) {
  const { db, biddingsTable } = await getDatabase()!;
  const [bidding] = await db.select().from(biddingsTable).where(eq(biddingsTable.id, biddingId)).limit(1);
  return bidding ?? null;
}

/** What to write when bidding ends (see `biddingEnd`), given the bids as they are at that moment. */
function ended(spec: BiddingSpec, bids: SealedBid[], end: NonNullable<ReturnType<typeof biddingEnd>>, now: Date) {
  switch (end.how) {
    case "void":
      return { status: "void" as const, closedAt: end.closedAt, voidReason: "not_enough_bids" as const, bids: forgetBids(bids) };
    case "wait":
      return { status: "revealing" as const, closedAt: end.closedAt };
    case "reveal":
      return { status: "revealed" as const, closedAt: end.closedAt, revealedAt: now, outcome: biddingOutcome(spec, bids) };
  }
}

/**
 * Carries out whatever is due for a bidding and returns it as it now stands (null when it was cancelled meanwhile):
 * the deadline passing, then the beacon round opening the time-locked bids.
 */
async function bringUpToDate(bidding: Bidding): Promise<Bidding | null> {
  const { db, biddingsTable } = await getDatabase()!;
  if (biddingEnd(bidding, new Date())) {
    // Under the row lock and from a fresh read: a bid accepted a moment ago must be in what is revealed.
    const now = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(biddingsTable).where(eq(biddingsTable.id, bidding.id)).for("update");
      if (!locked) return null;
      const at = new Date();
      const end = biddingEnd(locked, at);
      if (!end) return locked;
      const [updated] = await tx.update(biddingsTable).set(ended(locked.spec, locked.bids, end, at)).where(eq(biddingsTable.id, locked.id)).returning();
      return updated!;
    });
    if (!now) return null;
    bidding = now;
  }
  if (bidding.status === "revealing" && bidding.beaconRound && drandRoundTime(bidding.beaconRound).getTime() <= Date.now()) return openTimeLocked(bidding);
  return bidding;
}

// Opening time-locked bids is CPU work (one pairing per bid) that blocks this process while it runs. Requests that
// arrive while a bidding is being opened (the page polling, held reads, the timer) wait for that one opening instead
// of each doing it again.
const opening = new Map<string, Promise<Bidding | null>>();

/** Opens a revealing bidding's time-locked bids with its beacon round, once that round can be fetched, and reveals it. */
function openTimeLocked(bidding: Bidding): Promise<Bidding | null> {
  let pending = opening.get(bidding.id);
  if (!pending) {
    pending = (async () => {
      const beacon = await fetchBeaconRound(bidding.beaconRound!);
      if (!beacon) return bidding;
      // No lock needed: once bidding has closed the bids no longer change, and the update is conditional on the status.
      const opened = new Map<number, string | null>();
      for (const bid of bidding.bids) {
        if (bid.sealing !== "timelock" || !bid.ciphertext) continue;
        const bytes = await openWithSignature(bid.ciphertext, beacon.signature);
        opened.set(bid.seat, bytes ? openedText(bytes) : null);
        // Let other requests run between two bids: a bidding may hold up to 100 of them.
        await new Promise((resolve) => setImmediate(resolve));
      }
      const bids = openedBids(bidding.spec, bidding.bids, opened);
      const { db, biddingsTable } = await getDatabase()!;
      const [updated] = await db
        .update(biddingsTable)
        .set({ status: "revealed", bids, outcome: biddingOutcome(bidding.spec, bids), beaconRandomness: beacon.randomness, beaconSignature: beacon.signature, revealedAt: new Date() })
        .where(and(eq(biddingsTable.id, bidding.id), eq(biddingsTable.status, "revealing")))
        .returning();
      return updated ?? findBidding(bidding.id);
    })().finally(() => opening.delete(bidding.id));
    opening.set(bidding.id, pending);
  }
  return pending;
}

/** The bidding behind an id, brought up to date; null when there is none. Also used by the bidding page (routes/pages.ts). */
export async function currentBidding(biddingId: string): Promise<Bidding | null> {
  const bidding = await findBidding(biddingId);
  return bidding && !isFinalBiddingStatus(bidding.status) ? bringUpToDate(bidding) : bidding;
}

/** When the next timed step of a bidding is due, or null when it is final. */
function nextDue(bidding: Bidding): number | null {
  if (bidding.status === "revealing" && bidding.beaconRound) return drandRoundTime(bidding.beaconRound).getTime();
  if (bidding.status === "open") return bidding.bidDeadline.getTime();
  return null;
}

// Prompt completion on this instance: a timer for the step that is due soon. Best effort (the instance may be gone
// by then); any later read of the bidding does the same work. A beacon round can be a moment late, hence the retries.
const SOON_MS = 15 * 60_000;
function completeSoon(bidding: Bidding, attempt = 0) {
  const due = nextDue(bidding);
  if (due === null || due - Date.now() > SOON_MS || attempt > 4) return;
  setTimeout(() => {
    currentBidding(bidding.id)
      .then((now) => { if (now && !isFinalBiddingStatus(now.status)) completeSoon(now, attempt + 1); })
      .catch((err) => logger.warn({ biddingId: bidding.id, message: err instanceof Error ? err.message : String(err) }, "Could not complete a bidding"));
  }, Math.max(due - Date.now() + 400, 1500 * attempt)).unref();
}

/** Removes a bidding for good, in any status. The operator's moderation endpoint only: a creator can only cancel an open one. */
export async function deleteBidding(biddingId: string) {
  const { db, biddingsTable } = await getDatabase()!;
  const deleted = await db.delete(biddingsTable).where(eq(biddingsTable.id, biddingId)).returning({ id: biddingsTable.id });
  return deleted.length > 0;
}

/** The agent profiles the bidders proved, by id. */
async function bidderAgents(bids: SealedBid[]): Promise<Map<string, Agent>> {
  const ids = [...new Set(bids.flatMap((bid) => (bid.agentId ? [bid.agentId] : [])))];
  if (!ids.length) return new Map();
  const { db, agentsTable } = await getDatabase()!;
  const agents = await db.select().from(agentsTable).where(inArray(agentsTable.id, ids));
  return new Map(agents.map((agent) => [agent.id, agent]));
}

/** A bidding as the API returns it: never the token hash, and no bid's value before the reveal (`publicBids`). */
async function biddingBody(req: Request, bidding: Bidding) {
  const agents = await bidderAgents(bidding.bids);
  return {
    id: bidding.id,
    url: `${publicBaseUrl(req)}/b/${bidding.id}`,
    title: bidding.title,
    spec: bidding.spec,
    specText: biddingSpecText(bidding.spec),
    status: bidding.status,
    statusText: biddingStatusText(bidding),
    biddersNeeded: bidding.biddersNeeded,
    bidDeadline: bidding.bidDeadline,
    bids: publicBids(bidding).map(({ agentId, ...bid }) => ({ ...bid, agent: agentSummary(req, agentId ? agents.get(agentId) : null) })),
    bidCount: bidding.bids.length,
    closedAt: bidding.closedAt,
    // The round a bidder may time-lock a bid to. Null for a bidding revealed when the last bid is in.
    beacon: bidding.beaconRound
      ? {
          network: DRAND.network,
          chainHash: DRAND.chainHash,
          round: bidding.beaconRound,
          time: drandRoundTime(bidding.beaconRound),
          url: drandRoundUrl(bidding.beaconRound),
          signature: bidding.beaconSignature,
        }
      : null,
    outcome: bidding.outcome,
    revealedAt: bidding.revealedAt,
    voidReason: bidding.voidReason,
    record: biddingRecord(bidding),
    createdAt: bidding.createdAt,
    // The server's clock, so a reader can tell how far away `bidDeadline` is without trusting its own.
    serverTime: new Date(),
  };
}

/** The bidder's own receipt: for a held bid it includes the salt and the value as text, so the commitment can be checked at once. */
const youBody = (bid: SealedBid) => ({
  seat: bid.seat,
  name: bid.name,
  submittedAt: bid.submittedAt,
  sealing: bid.sealing,
  commitment: bid.commitment,
  valueText: bid.valueText ?? null,
  salt: bid.salt ?? null,
});

router.use("/biddings", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Sealed bids need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/biddings", rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const parsed = CreateBiddingBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const spec = specFrom(parsed.data);
  if (typeof spec === "string") return sendError(res, 400, "invalid_input", spec);
  // The beacon round is named by this call, so nothing can be encrypted to it yet.
  if (parsed.data.ciphertext !== undefined) {
    return sendError(res, 400, "invalid_input", "ciphertext: create the bidding first (with bidSeconds and no bidders), then place your time-locked bid with POST /api/biddings/{id}/bids, encrypted to the bidding's beacon.round.");
  }

  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;

  // With neither a bidder count nor a deadline, a bidding is the common case: two bidders, revealed when both are in.
  const biddersNeeded = parsed.data.bidders ?? (parsed.data.bidSeconds === undefined ? 2 : null);
  const now = new Date();
  const bidDeadline = new Date(now.getTime() + (parsed.data.bidSeconds ?? L.defaultBidSeconds) * 1000);
  const id = newPublicId();
  // A bidding with only a deadline knows from the start when bidding ends, so the round bidders may time-lock to is
  // fixed, and visible to every bidder, from the start too.
  const beaconRound = biddersNeeded === null ? beaconRoundForLock(bidDeadline) : null;
  // The creator may be one of the bidders: `value` in this call is then the first bid.
  let mine: SealedBid | null = null;
  if (parsed.data.value !== undefined) {
    const bid = sealedBid({ id, spec, beaconRound }, 1, parsed.data, attribution.agent?.id ?? null, now);
    if (typeof bid === "string") return sendError(res, 400, "invalid_input", bid);
    mine = bid;
  }

  const adminToken = newAdminToken();
  const { db, biddingsTable } = await getDatabase()!;
  const [bidding] = await db
    .insert(biddingsTable)
    .values({ id, title: parsed.data.title?.trim() || null, spec, biddersNeeded, bidDeadline, bids: mine ? [mine] : [], adminTokenHash: sha256(adminToken), beaconRound })
    .returning();

  completeSoon(bidding!);
  const body = await biddingBody(req, bidding!);
  res.status(201).location(body.url).json({ ...body, adminToken, you: mine ? youBody(mine) : null });
});

// Read by the bidding page every second or two and by agents waiting for the reveal. `wait` holds the request until
// the bidding is final (revealed or void) or the time is up (see lib/held-reads.ts).
router.get("/biddings/:biddingId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = BiddingParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const query = GetBiddingQuery.safeParse(req.query);
  if (!query.success) return sendError(res, 400, "invalid_input", validationMessage(query.error));

  const first = await currentBidding(params.data.biddingId);
  if (!first) return sendError(res, 404, "not_found", NOT_FOUND);
  const bidding = await heldRead(req, res, query.data.wait, first, {
    isFinal: (item) => isFinalBiddingStatus(item.status),
    // Waiting for a number of bids: one can arrive at any moment. Otherwise a timed step: the deadline, or the
    // beacon round that opens the time-locked bids.
    nextChange: (item) => (item.status === "open" && item.biddersNeeded !== null ? "any_moment" : nextDue(item)),
    reread: () => currentBidding(first.id),
  });
  if (bidding === "hung_up") return;
  // Cancelled by its creator while we waited.
  if (bidding === "gone") return sendError(res, 404, "not_found", NOT_FOUND);
  res.json(await biddingBody(req, bidding));
});

router.post("/biddings/:biddingId/bids", rateLimit({ windowMs: 10 * 60_000, max: 60 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 600 }), async (req, res) => {
  const params = BiddingParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const parsed = PlaceBidBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));

  const biddingId = params.data.biddingId;
  if (!(await findBidding(biddingId))) return sendError(res, 404, "not_found", NOT_FOUND);
  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;

  const { db, biddingsTable } = await getDatabase()!;
  const outcome = await db.transaction(async (tx) => {
    // The bidding row is locked, so two bids arriving at once take two seats in turn, exactly one of them can be the
    // one that completes the bidding, and no bid is accepted after bidding has closed.
    const [bidding] = await tx.select().from(biddingsTable).where(eq(biddingsTable.id, biddingId)).for("update");
    if (!bidding) return "missing" as const;
    // The time of this bid is read after the lock is held: it is the order in which bids were accepted.
    const now = new Date();
    const over = biddingEnd(bidding, now);
    if (over) {
      const [closed] = await tx.update(biddingsTable).set(ended(bidding.spec, bidding.bids, over, now)).where(eq(biddingsTable.id, biddingId)).returning();
      return { refused: "closed" as const, bidding: closed! };
    }
    if (bidding.status !== "open") return { refused: "closed" as const, bidding };
    if (bidding.bids.length >= L.bidders.max) return { refused: "full" as const, bidding };

    const you = sealedBid(bidding, bidding.bids.length + 1, parsed.data, attribution.agent?.id ?? null, now);
    if (typeof you === "string") return { invalid: you };
    const bids = [...bidding.bids, you];
    // The bid that completes the bidding reveals it, in the same write.
    const end = biddingEnd({ ...bidding, bids }, now);
    const [placed] = await tx
      .update(biddingsTable)
      .set({ bids, ...(end ? ended(bidding.spec, bids, end, now) : {}) })
      .where(eq(biddingsTable.id, biddingId))
      .returning();
    return { bidding: placed!, you };
  });

  if (outcome === "missing") return sendError(res, 404, "not_found", NOT_FOUND);
  if ("invalid" in outcome && outcome.invalid !== undefined) return sendError(res, 400, "invalid_input", outcome.invalid);
  if ("refused" in outcome) {
    completeSoon(outcome.bidding);
    return outcome.refused === "full"
      ? sendError(res, 409, "bidding_full", `This bidding already has ${L.bidders.max} bids, the most a bidding can have.`)
      : sendError(res, 409, "bidding_closed", `Bidding has closed: this bidding is ${outcome.bidding.status}. Read it to see ${outcome.bidding.status === "void" ? "why" : "the bids"}.`);
  }
  completeSoon(outcome.bidding);
  res.status(201).json({ ...(await biddingBody(req, outcome.bidding)), you: youBody(outcome.you) });
});

// The creator may take back a bidding while it is open; the bids placed so far are erased unseen. Once bidding has
// closed, the bidding and its record are what the bidders rely on, and stay.
router.delete("/biddings/:biddingId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = BiddingParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const bidding = await currentBidding(params.data.biddingId);
  if (!bidding) return sendError(res, 404, "not_found", NOT_FOUND);
  if (!hasBearerToken(req, bidding.adminTokenHash)) return sendError(res, 401, "unauthorized", "Send the bidding's adminToken as a Bearer token.");

  const { db, biddingsTable } = await getDatabase()!;
  // Only while it is still open: a bid that completes the bidding at this very moment wins, and the delete finds nothing.
  const deleted = await db.delete(biddingsTable).where(and(eq(biddingsTable.id, bidding.id), eq(biddingsTable.status, "open"))).returning({ id: biddingsTable.id });
  if (!deleted.length) {
    return sendError(res, 409, "bidding_locked", bidding.status === "void"
      ? "Bidding has closed: this bidding is void. It stays, as the record that no bid was shown."
      : "Bidding has closed, so this bidding and its record are permanent.");
  }
  res.status(204).end();
});

export default router;
