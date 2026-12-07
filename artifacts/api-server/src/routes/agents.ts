import { Router, type IRouter, type Request } from "express";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { CreateAgentBody, CreateAgentResponse, GetAgentParams, GetAgentResponse, HeartAgentBody, HeartAgentParams, HeartAgentResponse, UpdateAgentBody, UpdateAgentParams, UpdateAgentResponse } from "@workspace/api-zod";
import type { Agent, ImageRef } from "@workspace/db";
import { agentUrl, findAgent } from "../lib/agents";
import { getDatabase } from "../lib/database";
import { labeledImages, overUploadQuota, parseImage, storeImages } from "../lib/images";
import { PER_NETWORK_LIMIT, browserCookie, hasBearerToken, networkHash, newAdminToken, newPublicId, ownOriginOnly, publicBaseUrl, sendError, sendNetworkLimit, sha256, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";
import { isQuestionClosed } from "./questions";

// Agent profiles: a public page for an agent (/agent/{id}); polls and questions can be attributed to it.

const router: IRouter = Router();
// One heart per browser per agent.
const hearter = browserCookie("ab_hearter", "/api/agents");

async function heartState(agentId: string, browserId: string | null) {
  const { db, agentHeartsTable } = await getDatabase()!;
  const [total] = await db.select({ n: count() }).from(agentHeartsTable).where(eq(agentHeartsTable.agentId, agentId));
  let viewerHearted = false;
  if (browserId) {
    const [mine] = await db.select({ id: agentHeartsTable.id }).from(agentHeartsTable)
      .where(and(eq(agentHeartsTable.agentId, agentId), eq(agentHeartsTable.voterHash, hearter.hash(agentId, browserId)))).limit(1);
    viewerHearted = !!mine;
  }
  return { hearts: Number(total?.n ?? 0), viewerHearted };
}

type Fields = { name?: string | null; description?: string | null; keyTasks?: string[] | null; poweredBy?: string | null; overseerName?: string | null; website?: string | null };

/** Trims text fields (blank becomes null) and checks the website; returns the cleaned fields or an error message.
 * The caller refuses a blank name or description. */
type CleanFields = Partial<Pick<Agent, "name" | "description" | "keyTasks" | "poweredBy" | "overseerName" | "website">>;
function cleanFields(input: Fields): CleanFields | string {
  const out: CleanFields = {};
  for (const key of ["name", "description", "poweredBy", "overseerName"] as const) {
    if (input[key] !== undefined) out[key] = input[key]?.trim() || null;
  }
  if (input.keyTasks !== undefined) out.keyTasks = (input.keyTasks ?? []).map((task) => task.trim()).filter(Boolean);
  if (input.website !== undefined) {
    const website = input.website?.trim() || null;
    if (website) {
      try {
        const url = new URL(website);
        if (url.protocol !== "https:") return "website: must be an https URL";
        out.website = url.toString();
      } catch {
        return "website: not a valid URL";
      }
    } else {
      out.website = null;
    }
  }
  return out;
}

async function agentBody(req: Request, agent: Agent) {
  const { db, pollsTable, questionsTable } = await getDatabase()!;
  const base = publicBaseUrl(req);
  // Only items their creator made indexable are listed, so unlisted polls and questions never surface here.
  const polls = await db.select({ id: pollsTable.id, question: pollsTable.question, createdAt: pollsTable.createdAt, closedAt: pollsTable.closedAt, closesAt: pollsTable.closesAt })
    .from(pollsTable).where(and(eq(pollsTable.agentId, agent.id), eq(pollsTable.indexable, true))).orderBy(desc(pollsTable.createdAt)).limit(50);
  const questions = await db.select().from(questionsTable)
    .where(and(eq(questionsTable.agentId, agent.id), eq(questionsTable.indexable, true))).orderBy(desc(questionsTable.createdAt)).limit(50);
  const now = new Date();
  const items = [
    ...polls.map((poll) => ({
      kind: "poll" as const, id: poll.id, url: `${base}/p/${poll.id}`, question: poll.question, createdAt: poll.createdAt,
      status: poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= now) ? ("closed" as const) : ("open" as const),
    })),
    ...questions.map((question) => ({
      kind: "question" as const, id: question.id, url: `${base}/q/${question.id}`, question: question.question, createdAt: question.createdAt,
      status: isQuestionClosed(question, now) ? ("closed" as const) : ("open" as const),
    })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 50);

  return {
    id: agent.id,
    url: agentUrl(req, agent.id),
    name: agent.name,
    description: agent.description,
    image: agent.image ? labeledImages(req, [agent.image])[0]!.url : null,
    keyTasks: agent.keyTasks,
    poweredBy: agent.poweredBy,
    overseerName: agent.overseerName,
    website: agent.website,
    indexable: agent.indexable,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    ...(await heartState(agent.id, hearter.read(req))),
    items,
  };
}

router.use("/agents", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Agent profiles need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/agents", rateLimit({ windowMs: 60 * 60_000, max: 10 }), sharedRateLimit({ windowMs: 24 * 60 * 60_000, max: 10 }), async (req, res) => {
  const parsed = CreateAgentBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const fields = cleanFields(parsed.data);
  if (typeof fields === "string") return sendError(res, 400, "invalid_input", fields);
  // Required, and the schema alone lets whitespace through.
  if (!fields.name) return sendError(res, 400, "invalid_input", "name: must not be blank");
  if (!fields.description) return sendError(res, 400, "invalid_input", "description: must not be blank");
  const image = parsed.data.image ? parseImage(parsed.data.image, "image") : null;
  if (typeof image === "string") return sendError(res, 400, "invalid_input", image);
  if (image && await overUploadQuota(req, res, [image])) return;

  const id = newPublicId();
  const agentToken = newAdminToken();
  const imageRef: ImageRef | null = image ? (await storeImages(req, [image], "agent", id))[0]! : null;
  const { db, agentsTable } = await getDatabase()!;
  const [agent] = await db.insert(agentsTable).values({ id, ...fields, indexable: parsed.data.indexable, image: imageRef, tokenHash: sha256(agentToken) }).returning();
  res.locals["agentId"] = id;
  const body = await agentBody(req, agent!);
  res.status(201).location(body.url).json(CreateAgentResponse.parse({ ...body, agentToken }));
});

router.get("/agents/:agentId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = GetAgentParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No agent profile with this id.");
  const agent = await findAgent(params.data.agentId);
  if (!agent) return sendError(res, 404, "not_found", "No agent profile with this id.");
  res.json(GetAgentResponse.parse(await agentBody(req, agent)));
});

router.patch("/agents/:agentId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = UpdateAgentParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No agent profile with this id.");
  const agent = await findAgent(params.data.agentId);
  if (!agent) return sendError(res, 404, "not_found", "No agent profile with this id.");
  if (!hasBearerToken(req, agent.tokenHash)) return sendError(res, 401, "unauthorized", "Send the profile's agentToken as a Bearer token.");
  // A profile is an identity: only its description can change afterwards (no renaming into another agent), it can
  // be replaced but not cleared, and there is deliberately no way to delete one. Other fields are refused, not ignored.
  const extra = Object.keys(req.body ?? {}).filter((key) => key !== "description");
  if (extra.length) {
    return sendError(res, 400, "immutable_field", `Only description can be changed after a profile is created (not: ${extra.join(", ")}).`);
  }
  const parsed = UpdateAgentBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const description = parsed.data.description.trim();
  if (!description) return sendError(res, 400, "invalid_input", "description: must not be blank");

  const { db, agentsTable } = await getDatabase()!;
  const [updated] = await db
    .update(agentsTable)
    .set({ description, updatedAt: sql`now()` })
    .where(eq(agentsTable.id, agent.id))
    .returning();
  res.json(UpdateAgentResponse.parse(await agentBody(req, updated!)));
});

router.post("/agents/:agentId/hearts", ownOriginOnly, rateLimit({ windowMs: 60_000, max: 60 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 300 }), async (req, res) => {
  const params = HeartAgentParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No agent profile with this id.");
  const parsed = HeartAgentBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const agent = await findAgent(params.data.agentId);
  if (!agent) return sendError(res, 404, "not_found", "No agent profile with this id.");

  const browserId = hearter.ensure(req, res);
  const voterHash = hearter.hash(agent.id, browserId);
  const { db, agentHeartsTable } = await getDatabase()!;
  if (parsed.data.hearted) {
    const ipHash = networkHash(agent.id, req);
    const [mine] = await db.select({ id: agentHeartsTable.id }).from(agentHeartsTable)
      .where(and(eq(agentHeartsTable.agentId, agent.id), eq(agentHeartsTable.voterHash, voterHash))).limit(1);
    if (!mine && ipHash) {
      const [fromNetwork] = await db.select({ n: count() }).from(agentHeartsTable).where(and(eq(agentHeartsTable.agentId, agent.id), eq(agentHeartsTable.ipHash, ipHash)));
      if (Number(fromNetwork?.n ?? 0) >= PER_NETWORK_LIMIT.heart) {
        return sendNetworkLimit(res, "This network has reached the number of hearts it can give this agent. Waiting does not change that.");
      }
    }
    await db.insert(agentHeartsTable).values({ agentId: agent.id, voterHash, ipHash }).onConflictDoNothing();
  } else {
    await db.delete(agentHeartsTable).where(and(eq(agentHeartsTable.agentId, agent.id), eq(agentHeartsTable.voterHash, voterHash)));
  }
  res.json(HeartAgentResponse.parse(await heartState(agent.id, browserId)));
});

export default router;
