import { Router, type IRouter, type RequestHandler } from "express";
import { eq } from "drizzle-orm";
import { deleteImages } from "../lib/images";
import { getDatabase } from "../lib/database";
import { hasBearerToken, sendError, sha256 } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { deleteForm } from "./forms";
import { deletePoll } from "./polls";
import { deleteQuestion } from "./questions";
import { deleteRoll } from "./rolls";
import { deleteBidding } from "./bids";
import { deleteCapsule } from "./capsules";

// The operator's moderation endpoints: remove an abusive or impersonating poll, question, form, run, roll, bidding, capsule, agent profile or
// uploaded image. Creators can delete their own polls and questions with their admin token; profiles are permanent for their
// owner on purpose, so this is the only way one goes away. Private: not in the OpenAPI spec or the public docs, and
// switched off (404, like any unknown path) unless ADMIN_TOKEN is set to a long random secret.

const router: IRouter = Router();
const ID = /^[A-Za-z0-9]{6,32}$/;

const operatorOnly: RequestHandler = (req, res, next) => {
  const token = process.env["ADMIN_TOKEN"];
  if (!token || token.length < 32) return sendError(res, 404, "not_found", "No such endpoint.");
  if (!getDatabase()) return sendError(res, 503, "unavailable", "Moderation needs a database. Set DATABASE_URL on this server.");
  if (!hasBearerToken(req, sha256(token))) return sendError(res, 401, "unauthorized", "Send the operator's ADMIN_TOKEN as a Bearer token.");
  next();
};

// Few and slow on purpose: a wrong token gets 20 tries per ten minutes per client.
router.use("/admin", rateLimit({ windowMs: 10 * 60_000, max: 20 }), operatorOnly, (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

async function deleteAgent(agentId: string) {
  const { db, agentsTable } = await getDatabase()!;
  await deleteImages("agent", agentId);
  // Hearts go with the profile (cascade); its polls and questions stay and lose the attribution (set null).
  const deleted = await db.delete(agentsTable).where(eq(agentsTable.id, agentId)).returning({ id: agentsTable.id });
  return deleted.length > 0;
}

async function deleteRun(runId: string) {
  const { db, runsTable } = await getDatabase()!;
  // The log and the followers go with the run (cascade).
  const deleted = await db.delete(runsTable).where(eq(runsTable.id, runId)).returning({ id: runsTable.id });
  return deleted.length > 0;
}

async function deleteImage(imageId: string) {
  const { db, imagesTable } = await getDatabase()!;
  const deleted = await db.delete(imagesTable).where(eq(imagesTable.id, imageId)).returning({ id: imagesTable.id });
  return deleted.length > 0;
}

const REMOVERS: Record<string, (id: string) => Promise<boolean>> = {
  polls: deletePoll,
  questions: deleteQuestion,
  forms: deleteForm,
  runs: deleteRun,
  rolls: deleteRoll,
  biddings: deleteBidding,
  capsules: deleteCapsule,
  agents: deleteAgent,
  images: deleteImage,
};

router.delete("/admin/:kind/:id", async (req, res) => {
  const kind = String(req.params.kind), id = String(req.params.id);
  const remove = Object.hasOwn(REMOVERS, kind) ? REMOVERS[kind]! : null;
  if (!remove || !ID.test(id)) return sendError(res, 404, "not_found", "Nothing with this id.");
  if (!(await remove(id))) return sendError(res, 404, "not_found", "Nothing with this id.");
  req.log.warn({ kind, id }, "Removed by the operator");
  res.status(204).end();
});

export default router;
