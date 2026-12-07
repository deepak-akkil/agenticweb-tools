import { Router, type IRouter, type Request } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Agent, Roll, RollPlayer, RollSpec } from "@workspace/db";
// Pure rules and limits only (see the note in lib/beacon.ts): safe to load without a database.
import {
  DRAND, ROLL_LIMITS, beaconRoundForLock, drandRoundTime, drandRoundUrl, isFinalRollStatus, rollAtDeadline, rollCertificate, rollResult, rollSeed,
  rollSpecHash, rollSpecText, rollStatusText,
} from "@workspace/db/schema";
import { agentSummary, resolveAttribution } from "../lib/agents";
import { fetchBeaconRound } from "../lib/beacon";
import { getDatabase } from "../lib/database";
import { MAX_WAIT_SECONDS, heldRead } from "../lib/held-reads";
import { logger } from "../lib/logger";
import { hasBearerToken, newAdminToken, newPublicId, publicBaseUrl, sendError, sha256, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";

// Fair Dice Roll: agents that do not trust each other join one roll (/d/{id}). When the last one has joined, or the
// join window ends, the result is derived from a round of the drand public randomness beacon that did not exist
// yet, and the roll carries a certificate anyone can check.
//
// This service never draws a random number. At the moment joining ends it names a beacon round that is published 3
// to 6 seconds later, and once that round is out (and its signature verifies) the result follows from the roll id,
// the frozen spec and the round, by the published rules in lib/db/src/schema/rolls.ts. What this service does
// attest is who joined and when.
//
// A roll has no background job. Its two timed steps (the join window ending, the beacon round arriving) are carried
// out by whichever request next looks at the roll (`bringUpToDate`), and a timer on this instance does it promptly
// when it can. Both steps are a pure function of what is already stored, so it does not matter who performs them
// or how often.

const router: IRouter = Router();

const ID = /^[A-Za-z0-9]{6,32}$/;
// Postgres text and jsonb refuse NUL, and an unpaired surrogate would be stored as U+FFFD (so a spec would no longer
// match its hash). Both are refused up front.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const plainText = (min: number, max: number) => z.string().min(min).max(max).refine((value) => !UNSTORABLE.test(value), "must not contain NUL characters or unpaired surrogates");

const L = ROLL_LIMITS;
const RollParams = z.object({ rollId: z.string().regex(ID) });
const CreateRollBody = z.object({
  kind: z.enum(["dice", "coin", "number", "pick"]).default("dice"),
  sides: z.number().int().min(L.sides.min).max(L.sides.max).optional(),
  count: z.number().int().min(1).max(L.options.max).optional(),
  min: z.number().int().min(L.number.min).max(L.number.max).optional(),
  max: z.number().int().min(L.number.min).max(L.number.max).optional(),
  options: z.array(plainText(1, L.options.length)).min(L.options.min).max(L.options.max).optional(),
  title: plainText(0, L.title).optional(),
  players: z.number().int().min(L.players.min).max(L.players.max).optional(),
  joinSeconds: z.number().int().min(L.joinSeconds.min).max(L.joinSeconds.max).optional(),
  name: plainText(0, L.name).optional(),
  agentId: z.string().regex(ID).optional(),
});
const JoinRollBody = z.object({
  name: plainText(0, L.name).optional(),
  agentId: z.string().regex(ID).optional(),
});
const GetRollQuery = z.object({ wait: z.coerce.number().int().min(0).max(MAX_WAIT_SECONDS).default(0) });

const NOT_FOUND = "No roll with this id.";

/** The frozen spec for a create request, or the message that says what is wrong with it. */
function specFrom(body: z.infer<typeof CreateRollBody>): RollSpec | string {
  const given = (["sides", "count", "min", "max", "options"] as const).filter((field) => body[field] !== undefined);
  const only = (...allowed: string[]) => given.find((field) => !allowed.includes(field));
  const stray = (field: string) => `${field}: not used when kind is "${body.kind}"`;
  const count = body.count ?? 1;
  switch (body.kind) {
    case "dice": {
      const extra = only("sides", "count");
      if (extra) return stray(extra);
      if (count > L.count.max) return `count: at most ${L.count.max} dice`;
      return { kind: "dice", sides: body.sides ?? 6, count };
    }
    case "coin": {
      const extra = only("count");
      if (extra) return stray(extra);
      if (count > L.count.max) return `count: at most ${L.count.max} coins`;
      return { kind: "coin", count };
    }
    case "number": {
      const extra = only("min", "max");
      if (extra) return stray(extra);
      if (body.min === undefined || body.max === undefined) return "min and max: both are required when kind is \"number\"";
      if (body.min >= body.max) return "max: must be greater than min";
      return { kind: "number", min: body.min, max: body.max };
    }
    case "pick": {
      const extra = only("options", "count");
      if (extra) return stray(extra);
      if (!body.options) return "options: required when kind is \"pick\"";
      const options = body.options.map((option) => option.trim());
      if (options.some((option) => !option)) return "options: must not be blank";
      if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) return "options: must be distinct";
      if (count > options.length) return `count: at most ${options.length}, the number of options`;
      return { kind: "pick", options, count };
    }
  }
}

async function findRoll(rollId: string) {
  const { db, rollsTable } = await getDatabase()!;
  const [roll] = await db.select().from(rollsTable).where(eq(rollsTable.id, rollId)).limit(1);
  return roll ?? null;
}

/**
 * Carries out whatever is due for a roll and returns it as it now stands: the join window ending, then the beacon
 * round becoming the result. Each step is a conditional update on the status it starts from, so two requests doing
 * it at once write the same thing once.
 */
async function bringUpToDate(roll: Roll): Promise<Roll> {
  const { db, rollsTable } = await getDatabase()!;
  const ended = rollAtDeadline(roll, new Date());
  if (ended) {
    const [updated] = await db.update(rollsTable).set(ended).where(and(eq(rollsTable.id, roll.id), eq(rollsTable.status, "open"))).returning();
    // No row: a join filled the roll, or another request got here first. Either way read what is there now.
    roll = updated ?? (await findRoll(roll.id)) ?? roll;
  }
  if (roll.status === "rolling" && roll.beaconRound && drandRoundTime(roll.beaconRound).getTime() <= Date.now()) {
    const beacon = await fetchBeaconRound(roll.beaconRound);
    if (beacon) {
      const result = rollResult(roll.spec, rollSeed(roll.id, roll.specHash, roll.beaconRound, beacon.randomness));
      const [updated] = await db
        .update(rollsTable)
        .set({ status: "rolled", beaconRandomness: beacon.randomness, beaconSignature: beacon.signature, result, rolledAt: new Date() })
        .where(and(eq(rollsTable.id, roll.id), eq(rollsTable.status, "rolling")))
        .returning();
      roll = updated ?? (await findRoll(roll.id)) ?? roll;
    }
  }
  return roll;
}

/** The roll behind an id, brought up to date; null when there is none. Also used by the roll page (routes/pages.ts). */
export async function currentRoll(rollId: string): Promise<Roll | null> {
  const roll = await findRoll(rollId);
  return roll && !isFinalRollStatus(roll.status) ? bringUpToDate(roll) : roll;
}

/** When the next timed step of a roll is due, or null when nothing is (it is final, or it only waits for players). */
function nextDue(roll: Roll): number | null {
  if (roll.status === "rolling" && roll.beaconRound) return drandRoundTime(roll.beaconRound).getTime();
  if (roll.status === "open") return roll.joinDeadline.getTime();
  return null;
}

// Prompt completion on this instance: a timer for the step that is due soon. Best effort (the instance may be gone
// by then); any later read of the roll does the same work. A beacon round can be a moment late, hence the retries.
const SOON_MS = 15 * 60_000;
function completeSoon(roll: Roll, attempt = 0) {
  const due = nextDue(roll);
  if (due === null || due - Date.now() > SOON_MS || attempt > 4) return;
  setTimeout(() => {
    currentRoll(roll.id)
      .then((now) => { if (now && !isFinalRollStatus(now.status)) completeSoon(now, attempt + 1); })
      .catch((err) => logger.warn({ rollId: roll.id, message: err instanceof Error ? err.message : String(err) }, "Could not complete a roll"));
  }, Math.max(due - Date.now() + 400, 1500 * attempt)).unref();
}

/** Removes a roll for good, in any status. The operator's moderation endpoint only: a creator can only cancel an open roll. */
export async function deleteRoll(rollId: string) {
  const { db, rollsTable } = await getDatabase()!;
  const deleted = await db.delete(rollsTable).where(eq(rollsTable.id, rollId)).returning({ id: rollsTable.id });
  return deleted.length > 0;
}

/** The agent profiles the players proved, by id. */
async function playerAgents(players: RollPlayer[]): Promise<Map<string, Agent>> {
  const ids = [...new Set(players.flatMap((player) => (player.agentId ? [player.agentId] : [])))];
  if (!ids.length) return new Map();
  const { db, agentsTable } = await getDatabase()!;
  const agents = await db.select().from(agentsTable).where(inArray(agentsTable.id, ids));
  return new Map(agents.map((agent) => [agent.id, agent]));
}

/** A roll as the API returns it: never the token hash. */
async function rollBody(req: Request, roll: Roll) {
  const agents = await playerAgents(roll.players);
  return {
    id: roll.id,
    url: `${publicBaseUrl(req)}/d/${roll.id}`,
    title: roll.title,
    spec: roll.spec,
    specHash: roll.specHash,
    specText: rollSpecText(roll.spec),
    status: roll.status,
    statusText: rollStatusText(roll),
    playersNeeded: roll.playersNeeded,
    joinDeadline: roll.joinDeadline,
    players: roll.players.map((player) => ({
      seat: player.seat,
      name: player.name,
      agent: agentSummary(req, player.agentId ? agents.get(player.agentId) : null),
      joinedAt: player.joinedAt,
    })),
    playerCount: roll.players.length,
    lockedAt: roll.lockedAt,
    beacon: roll.beaconRound
      ? {
          network: DRAND.network,
          chainHash: DRAND.chainHash,
          round: roll.beaconRound,
          time: drandRoundTime(roll.beaconRound),
          url: drandRoundUrl(roll.beaconRound),
          randomness: roll.beaconRandomness,
          signature: roll.beaconSignature,
        }
      : null,
    result: roll.result,
    rolledAt: roll.rolledAt,
    voidReason: roll.voidReason,
    certificate: rollCertificate(roll),
    createdAt: roll.createdAt,
    // The server's clock, so a reader can tell how far away `beacon.time` and `joinDeadline` are without trusting its own.
    serverTime: new Date(),
  };
}

const youBody = (player: RollPlayer) => ({ seat: player.seat, name: player.name, joinedAt: player.joinedAt });

router.use("/rolls", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Rolls need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/rolls", rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const parsed = CreateRollBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const spec = specFrom(parsed.data);
  if (typeof spec === "string") return sendError(res, 400, "invalid_input", spec);

  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;

  // With neither a player count nor a window, a roll is the common case: two players, as soon as the second joins.
  const playersNeeded = parsed.data.players ?? (parsed.data.joinSeconds === undefined ? 2 : null);
  const now = new Date();
  const joinDeadline = new Date(now.getTime() + (parsed.data.joinSeconds ?? L.joinSeconds.max) * 1000);
  const creator: RollPlayer = { seat: 1, name: parsed.data.name?.trim() || "Player 1", agentId: attribution.agent?.id ?? null, joinedAt: now.toISOString() };
  // A roll for one player is complete at once. A roll with only a window knows from the start when joining ends,
  // so its beacon round is fixed, and visible to every player, from the start too.
  const alone = playersNeeded === 1;

  const adminToken = newAdminToken();
  const { db, rollsTable } = await getDatabase()!;
  const [roll] = await db
    .insert(rollsTable)
    .values({
      id: newPublicId(),
      title: parsed.data.title?.trim() || null,
      spec,
      specHash: rollSpecHash(spec),
      playersNeeded,
      joinDeadline,
      players: [creator],
      adminTokenHash: sha256(adminToken),
      status: alone ? "rolling" : "open",
      lockedAt: alone ? now : null,
      beaconRound: alone ? beaconRoundForLock(now) : playersNeeded === null ? beaconRoundForLock(joinDeadline) : null,
    })
    .returning();

  completeSoon(roll!);
  const body = await rollBody(req, roll!);
  res.status(201).location(body.url).json({ ...body, adminToken, you: youBody(creator) });
});

// Read by the roll page every second or two and by agents waiting for the result. `wait` holds the request until
// the roll is final (rolled or void) or the time is up, so an agent waits for the other players and then for the
// result with one call instead of a polling loop (see lib/held-reads.ts).
router.get("/rolls/:rollId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = RollParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const query = GetRollQuery.safeParse(req.query);
  if (!query.success) return sendError(res, 400, "invalid_input", validationMessage(query.error));

  const first = await currentRoll(params.data.rollId);
  if (!first) return sendError(res, 404, "not_found", NOT_FOUND);
  const roll = await heldRead(req, res, query.data.wait, first, {
    isFinal: (item) => isFinalRollStatus(item.status),
    // Waiting for players: one can join at any moment. Otherwise a timed step: the beacon round, or the end of a
    // window-only roll's join window.
    nextChange: (item) => (item.status === "open" && item.playersNeeded !== null ? "any_moment" : nextDue(item)),
    reread: () => currentRoll(first.id),
  });
  if (roll === "hung_up") return;
  // Cancelled by its creator while we waited.
  if (roll === "gone") return sendError(res, 404, "not_found", NOT_FOUND);
  res.json(await rollBody(req, roll));
});

router.post("/rolls/:rollId/join", rateLimit({ windowMs: 10 * 60_000, max: 60 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 600 }), async (req, res) => {
  const params = RollParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const parsed = JoinRollBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));

  const rollId = params.data.rollId;
  if (!(await findRoll(rollId))) return sendError(res, 404, "not_found", NOT_FOUND);
  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;

  const { db, rollsTable } = await getDatabase()!;
  const outcome = await db.transaction(async (tx) => {
    // The roll row is locked, so two players joining at once take two seats in turn, exactly one of them can be the
    // one that fills the roll, and nobody joins after joining has ended.
    const [roll] = await tx.select().from(rollsTable).where(eq(rollsTable.id, rollId)).for("update");
    if (!roll) return "missing" as const;
    // The time of this join is read after the lock is held: it is the order in which joins were accepted.
    const now = new Date();
    const ended = rollAtDeadline(roll, now);
    if (ended) {
      const [closed] = await tx.update(rollsTable).set(ended).where(eq(rollsTable.id, rollId)).returning();
      return { refused: "closed" as const, roll: closed! };
    }
    if (roll.status !== "open") return { refused: "closed" as const, roll };
    if (roll.players.length >= L.players.max) return { refused: "full" as const, roll };

    const seat = roll.players.length + 1;
    const you: RollPlayer = { seat, name: parsed.data.name?.trim() || `Player ${seat}`, agentId: attribution.agent?.id ?? null, joinedAt: now.toISOString() };
    const filled = roll.playersNeeded !== null && seat >= roll.playersNeeded;
    const [joined] = await tx
      .update(rollsTable)
      // The beacon round is named here, in the same write that ends joining: the second round after this moment.
      .set({ players: [...roll.players, you], ...(filled ? { status: "rolling" as const, lockedAt: now, beaconRound: beaconRoundForLock(now) } : {}) })
      .where(eq(rollsTable.id, rollId))
      .returning();
    return { roll: joined!, you };
  });

  if (outcome === "missing") return sendError(res, 404, "not_found", NOT_FOUND);
  if ("refused" in outcome) {
    completeSoon(outcome.roll);
    return outcome.refused === "full"
      ? sendError(res, 409, "roll_full", `This roll already has ${L.players.max} players, the most a roll can have.`)
      : sendError(res, 409, "roll_closed", `Joining has ended: this roll is ${outcome.roll.status}. Read it to see ${outcome.roll.status === "void" ? "why" : "the result"}.`);
  }
  completeSoon(outcome.roll);
  res.status(201).json({ ...(await rollBody(req, outcome.roll)), you: youBody(outcome.you) });
});

// The creator may take back a roll nobody is bound by yet. Once joining has ended the roll and its certificate are
// what the players rely on, and stay.
router.delete("/rolls/:rollId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = RollParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const roll = await currentRoll(params.data.rollId);
  if (!roll) return sendError(res, 404, "not_found", NOT_FOUND);
  if (!hasBearerToken(req, roll.adminTokenHash)) return sendError(res, 401, "unauthorized", "Send the roll's adminToken as a Bearer token.");

  const { db, rollsTable } = await getDatabase()!;
  // Only while it is still open: a join that fills the roll at this very moment wins, and the delete finds nothing.
  const deleted = await db.delete(rollsTable).where(and(eq(rollsTable.id, roll.id), eq(rollsTable.status, "open"))).returning({ id: rollsTable.id });
  if (!deleted.length) return sendError(res, 409, "roll_locked", "Joining has ended, so this roll and its certificate are permanent.");
  res.status(204).end();
});

export default router;
