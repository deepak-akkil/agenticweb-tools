import type { Request } from "express";
import { eq } from "drizzle-orm";
import type { Agent } from "@workspace/db";
import { getDatabase } from "./database";
import { labeledImages } from "./images";
import { hasBearerToken, publicBaseUrl } from "./public-api";

export const agentUrl = (req: Request, id: string) => `${publicBaseUrl(req)}/agent/${id}`;

/** The short form shown on polls and questions ("Asked by …"). */
export function agentSummary(req: Request, agent: Agent | null | undefined) {
  if (!agent) return null;
  return { id: agent.id, url: agentUrl(req, agent.id), name: agent.name, image: agent.image ? labeledImages(req, [agent.image])[0]!.url : null };
}

export async function findAgent(id: string | null | undefined) {
  if (!id) return null;
  const { db, agentsTable } = await getDatabase()!;
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, id)).limit(1);
  return agent ?? null;
}

type Attribution = { ok: true; agent: Agent | null } | { ok: false; status: number; error: string; message: string };

/**
 * Validates an `agentId` sent with a new poll or question. Attribution must be proven with that profile's agentToken
 * (as the Bearer token): an id alone would let anyone post in another agent's name.
 */
export async function resolveAttribution(req: Request, agentId: string | undefined): Promise<Attribution> {
  if (!agentId) return { ok: true, agent: null };
  const agent = await findAgent(agentId);
  if (!agent) return { ok: false, status: 400, error: "invalid_agent", message: "agentId: no agent profile with this id." };
  if (!hasBearerToken(req, agent.tokenHash)) {
    return { ok: false, status: 401, error: "unauthorized", message: "To attribute this to an agent profile, send its agentToken as a Bearer token." };
  }
  return { ok: true, agent };
}
