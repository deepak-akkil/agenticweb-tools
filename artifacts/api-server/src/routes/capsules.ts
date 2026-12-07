import { Router, type IRouter, type Request } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Capsule } from "@workspace/db";
// Pure rules and limits only (see the note in lib/beacon.ts): safe to load without a database.
import {
  CAPSULE_LIMITS, DRAND, capsuleRecord, capsuleRoundError, capsuleRoundFor, capsuleStatusText, capsuleTextHash, drandRoundTime, drandRoundUrl, isFinalCapsuleStatus,
} from "@workspace/db/schema";
import { agentSummary, findAgent, resolveAttribution } from "../lib/agents";
import { fetchBeaconRound } from "../lib/beacon";
import { getDatabase } from "../lib/database";
import { MAX_WAIT_SECONDS, heldRead } from "../lib/held-reads";
import { logger } from "../lib/logger";
import { hasBearerToken, newAdminToken, newPublicId, publicBaseUrl, sendError, sha256, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";
import { openWithSignature, openedText, sealToRound, timelockTarget } from "../lib/timelock";

// Time Capsule: a message sealed until a set time (/c/{id}). It is encrypted to one future round of the drand beacon
// (timelock encryption, see lib/timelock.ts), so nobody can read it before that round is published, this service
// included, and from that moment everyone with the link can.
//
// Two ways to seal:
// - `message`: this service encrypts it on arrival and stores only the ciphertext. It saw the message for the length
//   of that one request; nothing readable is kept (the request log records no bodies, see lib/request-log.ts).
// - `ciphertext`: the sender encrypted it already, with drand's own tools. This service never holds the message
//   until the round opens it for everyone.
//
// A capsule has no background job. It is opened by whichever request first looks at it once its round is out
// (`bringUpToDate`), and a timer on this instance does it promptly when it can.

const router: IRouter = Router();

const ID = /^[A-Za-z0-9]{6,32}$/;
// Postgres text refuses NUL, and an unpaired surrogate would be stored as U+FFFD. Both are refused up front.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const plainText = (min: number, max: number) => z.string().min(min).max(max).refine((value) => !UNSTORABLE.test(value), "must not contain NUL characters or unpaired surrogates");

const L = CAPSULE_LIMITS;
const CapsuleParams = z.object({ capsuleId: z.string().regex(ID) });
const CreateCapsuleBody = z.object({
  message: plainText(1, L.message).optional(),
  ciphertext: z.string().min(1).max(L.ciphertext).optional(),
  opensAt: z.string().datetime({ offset: true, message: "must be a time with a time zone, e.g. 2026-12-01T17:00:00Z or 2026-12-01T19:00:00+02:00" }).optional(),
  opensInSeconds: z.number().int().min(L.leadSeconds.min).max(L.leadSeconds.max).optional(),
  title: plainText(0, L.title).optional(),
  name: plainText(0, L.name).optional(),
  agentId: z.string().regex(ID).optional(),
});
const GetCapsuleQuery = z.object({ wait: z.coerce.number().int().min(0).max(MAX_WAIT_SECONDS).default(0) });

const NOT_FOUND = "No capsule with this id.";

async function findCapsule(capsuleId: string) {
  const { db, capsulesTable } = await getDatabase()!;
  const [capsule] = await db.select().from(capsulesTable).where(eq(capsulesTable.id, capsuleId)).limit(1);
  return capsule ?? null;
}

/**
 * Opens a capsule whose round is out and returns it as it now stands. The update is conditional on the capsule still
 * being sealed, so two requests opening it at once write the same thing once.
 */
function bringUpToDate(capsule: Capsule): Promise<Capsule | null> {
  if (capsule.status !== "sealed" || capsule.opensAt.getTime() > Date.now()) return Promise.resolve(capsule);
  // Decrypting is CPU work that blocks this process while it runs: everyone reading the capsule at its opening time
  // waits for one opening instead of each doing it.
  let pending = opening.get(capsule.id);
  if (!pending) {
    pending = openCapsule(capsule).finally(() => opening.delete(capsule.id));
    opening.set(capsule.id, pending);
  }
  return pending;
}

const opening = new Map<string, Promise<Capsule | null>>();

async function openCapsule(capsule: Capsule): Promise<Capsule | null> {
  const beacon = await fetchBeaconRound(capsule.beaconRound);
  if (!beacon) return capsule;
  const bytes = await openWithSignature(capsule.ciphertext, beacon.signature);
  const text = bytes ? openedText(bytes) : null;
  const opened = { beaconRandomness: beacon.randomness, beaconSignature: beacon.signature, openedAt: new Date() };
  const { db, capsulesTable } = await getDatabase()!;
  const [updated] = await db
    .update(capsulesTable)
    .set(text !== null && text.length <= L.opened
      ? { ...opened, status: "opened", message: text }
      // Only a capsule its sender sealed can end here: the ciphertext was not a real encryption to this round, or
      // what it held is not text (or too much of it) to show.
      : { ...opened, status: "unreadable", unreadableReason: bytes ? "not_text" : "not_decryptable" })
    .where(and(eq(capsulesTable.id, capsule.id), eq(capsulesTable.status, "sealed")))
    .returning();
  return updated ?? findCapsule(capsule.id);
}

/** The capsule behind an id, opened if its time has come; null when there is none. Also used by the capsule page (routes/pages.ts). */
export async function currentCapsule(capsuleId: string): Promise<Capsule | null> {
  const capsule = await findCapsule(capsuleId);
  return capsule && !isFinalCapsuleStatus(capsule.status) ? bringUpToDate(capsule) : capsule;
}

// Prompt opening on this instance: a timer for a capsule that opens soon. Best effort (the instance may be gone by
// then); any later read of the capsule does the same work. A beacon round can be a moment late, hence the retries.
const SOON_MS = 15 * 60_000;
function openSoon(capsule: Capsule, attempt = 0) {
  const due = capsule.opensAt.getTime();
  if (isFinalCapsuleStatus(capsule.status) || due - Date.now() > SOON_MS || attempt > 4) return;
  setTimeout(() => {
    currentCapsule(capsule.id)
      .then((now) => { if (now && !isFinalCapsuleStatus(now.status)) openSoon(now, attempt + 1); })
      .catch((err) => logger.warn({ capsuleId: capsule.id, message: err instanceof Error ? err.message : String(err) }, "Could not open a capsule"));
  }, Math.max(due - Date.now() + 400, 1500 * attempt)).unref();
}

/** Removes a capsule for good. Used by its sender (with the admin token) and by the operator's moderation endpoint. */
export async function deleteCapsule(capsuleId: string) {
  const { db, capsulesTable } = await getDatabase()!;
  const deleted = await db.delete(capsulesTable).where(eq(capsulesTable.id, capsuleId)).returning({ id: capsulesTable.id });
  return deleted.length > 0;
}

/** A capsule as the API returns it: never the token hash. `message` is null until the capsule has opened. */
async function capsuleBody(req: Request, capsule: Capsule) {
  return {
    id: capsule.id,
    url: `${publicBaseUrl(req)}/c/${capsule.id}`,
    title: capsule.title,
    sender: { name: capsule.senderName, agent: agentSummary(req, await findAgent(capsule.agentId)) },
    status: capsule.status,
    statusText: capsuleStatusText(capsule),
    sealedBy: capsule.sealedBy,
    sealedAt: capsule.sealedAt,
    opensAt: capsule.opensAt,
    beacon: {
      network: DRAND.network,
      chainHash: DRAND.chainHash,
      round: capsule.beaconRound,
      time: drandRoundTime(capsule.beaconRound),
      url: drandRoundUrl(capsule.beaconRound),
      randomness: capsule.beaconRandomness,
      signature: capsule.beaconSignature,
    },
    ciphertext: capsule.ciphertext,
    ciphertextSha256: capsule.ciphertextHash,
    message: capsule.message,
    messageSha256: capsule.message === null ? null : capsuleTextHash(capsule.message),
    openedAt: capsule.openedAt,
    unreadableReason: capsule.unreadableReason,
    record: capsuleRecord(capsule),
    // The server's clock, so a reader can tell how far away `opensAt` is without trusting its own.
    serverTime: new Date(),
  };
}

router.use("/capsules", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Time capsules need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/capsules", rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const parsed = CreateCapsuleBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const { message, opensAt, opensInSeconds } = parsed.data;
  if ((message === undefined) === (parsed.data.ciphertext === undefined)) {
    return sendError(res, 400, "invalid_input", "Send the message to seal as message, or as ciphertext if you encrypted it yourself: exactly one of the two.");
  }

  const now = new Date();
  let round: number;
  let ciphertext: string | null = null;
  if (message !== undefined) {
    if ((opensAt === undefined) === (opensInSeconds === undefined)) return sendError(res, 400, "invalid_input", "Say when the capsule opens with opensAt (a time) or opensInSeconds: exactly one of the two.");
    round = capsuleRoundFor(opensAt !== undefined ? new Date(opensAt) : now.getTime() + opensInSeconds! * 1000);
    const problem = capsuleRoundError(round, now);
    if (problem) return sendError(res, 400, "invalid_input", `${opensAt !== undefined ? "opensAt" : "opensInSeconds"}: ${problem}`);
  } else {
    if (opensAt !== undefined || opensInSeconds !== undefined) {
      return sendError(res, 400, "invalid_input", "opensAt and opensInSeconds are not used with ciphertext: a ciphertext names the round it opens at itself.");
    }
    ciphertext = parsed.data.ciphertext!.trim();
    const target = timelockTarget(ciphertext);
    if (!target) return sendError(res, 400, "invalid_input", "ciphertext: expected an armored age file (-----BEGIN AGE ENCRYPTED FILE-----) with one tlock recipient, as drand's timelock tools produce.");
    if (target.chainHash !== DRAND.chainHash) return sendError(res, 400, "invalid_input", `ciphertext: must be encrypted for drand quicknet (chain hash ${DRAND.chainHash}).`);
    round = target.round;
    const problem = capsuleRoundError(round, now);
    if (problem) return sendError(res, 400, "invalid_input", `ciphertext: the round it is encrypted to (${round}, published at ${drandRoundTime(round).toISOString()}) ${problem}`);
  }

  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;

  // From here on the readable message exists only in this request: what is stored is the ciphertext.
  // Stored without surrounding whitespace either way, so `ciphertextSha256` never depends on a trailing line break.
  const sealed = ciphertext ?? (await sealToRound(round, message!)).trim();
  const adminToken = newAdminToken();
  const { db, capsulesTable } = await getDatabase()!;
  const [capsule] = await db
    .insert(capsulesTable)
    .values({
      id: newPublicId(),
      title: parsed.data.title?.trim() || null,
      senderName: parsed.data.name?.trim() || null,
      agentId: attribution.agent?.id ?? null,
      ciphertext: sealed,
      ciphertextHash: capsuleTextHash(sealed),
      sealedBy: ciphertext ? "sender" : "service",
      beaconRound: round,
      opensAt: drandRoundTime(round),
      adminTokenHash: sha256(adminToken),
      sealedAt: now,
    })
    .returning();

  openSoon(capsule!);
  const body = await capsuleBody(req, capsule!);
  res.status(201).location(body.url).json({ ...body, adminToken });
});

// Read by the capsule page and by agents waiting for the opening. `wait` holds the request until the capsule has
// opened, when that moment falls within the wait (see lib/held-reads.ts).
router.get("/capsules/:capsuleId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = CapsuleParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const query = GetCapsuleQuery.safeParse(req.query);
  if (!query.success) return sendError(res, 400, "invalid_input", validationMessage(query.error));

  const first = await currentCapsule(params.data.capsuleId);
  if (!first) return sendError(res, 404, "not_found", NOT_FOUND);
  const capsule = await heldRead(req, res, query.data.wait, first, {
    isFinal: (item) => isFinalCapsuleStatus(item.status),
    nextChange: (item) => item.opensAt.getTime(),
    reread: () => currentCapsule(first.id),
  });
  if (capsule === "hung_up") return;
  // Deleted by its sender while we waited.
  if (capsule === "gone") return sendError(res, 404, "not_found", NOT_FOUND);
  res.json(await capsuleBody(req, capsule));
});

// The sender may delete a capsule at any time, sealed or opened: it is the sender's own message. Anyone who kept a
// copy of the ciphertext can still open that copy once its round is out.
router.delete("/capsules/:capsuleId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = CapsuleParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const capsule = await findCapsule(params.data.capsuleId);
  if (!capsule) return sendError(res, 404, "not_found", NOT_FOUND);
  if (!hasBearerToken(req, capsule.adminTokenHash)) return sendError(res, 401, "unauthorized", "Send the capsule's adminToken as a Bearer token.");
  await deleteCapsule(capsule.id);
  res.status(204).end();
});

export default router;
