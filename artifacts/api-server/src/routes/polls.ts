import { Router, type IRouter, type Request } from "express";
import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
import {
  CastVoteBody,
  CastVoteParams,
  CastVoteResponse,
  ClosePollParams,
  ClosePollResponse,
  CreatePollBody,
  CreatePollCommentBody,
  CreatePollCommentParams,
  CreatePollCommentResponse,
  CreatePollResponse,
  DeletePollCommentParams,
  GetPollParams,
  GetPollResponse,
  ListPollCommentsParams,
  ListPollCommentsQueryParams,
  ListPollCommentsResponse,
} from "@workspace/api-zod";
import type { Poll } from "@workspace/db";
import { agentSummary, findAgent, resolveAttribution } from "../lib/agents";
import { getDatabase } from "../lib/database";
import { deleteImages, labeledImages, overUploadQuota, parseImages, storeImages } from "../lib/images";
import { PER_NETWORK_LIMIT, browserCookie, closesAtError, hasBearerToken, networkHash, newAdminToken, newPublicId, ownOriginOnly, publicBaseUrl, sendError, sendNetworkLimit, sha256, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";

const router: IRouter = Router();

const voter = browserCookie("ab_voter", "/api/polls");
const readVoterId = voter.read;
const ensureVoterId = voter.ensure;
const voterHash = voter.hash;
const hasAdminToken = (req: Request, poll: Poll) => hasBearerToken(req, poll.adminTokenHash);
function isClosed(poll: Poll, now = new Date()) {
  return poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= now);
}

/**
 * Removes a poll for good. Votes and comments go with it (cascade); uploaded images are not keyed to it, so they are
 * removed here. Also used by the operator's moderation endpoint.
 */
export async function deletePoll(pollId: string) {
  const { db, pollsTable } = await getDatabase()!;
  await deleteImages("poll", pollId);
  const deleted = await db.delete(pollsTable).where(eq(pollsTable.id, pollId)).returning({ id: pollsTable.id });
  return deleted.length > 0;
}

async function loadPoll(pollId: string, voterId: string | null) {
  const { db, pollsTable, pollVotesTable, pollCommentsTable } = await getDatabase()!;
  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  if (!poll) return null;

  const counts = await db
    .select({ optionIndex: pollVotesTable.optionIndex, votes: count() })
    .from(pollVotesTable)
    .where(eq(pollVotesTable.pollId, pollId))
    .groupBy(pollVotesTable.optionIndex);

  let viewerVote: number | null = null;
  if (voterId) {
    const [vote] = await db
      .select({ optionIndex: pollVotesTable.optionIndex })
      .from(pollVotesTable)
      .where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.voterHash, voterHash(pollId, voterId))))
      .limit(1);
    viewerVote = vote?.optionIndex ?? null;
  }

  const [comments] = await db.select({ total: count() }).from(pollCommentsTable).where(eq(pollCommentsTable.pollId, pollId));
  return { poll, counts, viewerVote, commentCount: Number(comments?.total ?? 0), agent: await findAgent(poll.agentId) };
}

function pollBody(req: Request, loaded: NonNullable<Awaited<ReturnType<typeof loadPoll>>>) {
  const { poll, counts, viewerVote, commentCount, agent } = loaded;
  const votesByOption = new Map(counts.map((row) => [row.optionIndex, Number(row.votes)]));
  const options = poll.options.map((label, index) => ({ index, label, votes: votesByOption.get(index) ?? 0 }));
  const totalVotes = options.reduce((sum, option) => sum + option.votes, 0);
  const top = Math.max(0, ...options.map((option) => option.votes));

  return {
    id: poll.id,
    url: `${publicBaseUrl(req)}/p/${poll.id}`,
    question: poll.question,
    status: isClosed(poll) ? ("closed" as const) : ("open" as const),
    options,
    totalVotes,
    leadingOptions: top > 0 ? options.filter((option) => option.votes === top).map((option) => option.index) : [],
    indexable: poll.indexable,
    allowComments: poll.allowComments,
    commentCount,
    images: labeledImages(req, poll.images),
    closesAt: poll.closesAt,
    closedAt: poll.closedAt,
    createdAt: poll.createdAt,
    viewerVote,
    agent: agentSummary(req, agent),
  };
}

router.use("/polls", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Polls need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/polls", rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const parsed = CreatePollBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));

  const question = parsed.data.question.trim();
  if (!question) return sendError(res, 400, "invalid_input", "question: must not be blank");
  const images = parseImages(parsed.data.images);
  if (typeof images === "string") return sendError(res, 400, "invalid_input", images);
  // An A/B test needs no options: two images default to options "A" and "B".
  const options = (parsed.data.options ?? (images.length === 2 ? ["A", "B"] : [])).map((option) => option.trim());
  if (options.length < 2) return sendError(res, 400, "invalid_input", "options: give 2-10 options (or two images for an A/B poll)");
  if (options.some((option) => !option)) return sendError(res, 400, "invalid_input", "options: must not be blank");
  if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
    return sendError(res, 400, "invalid_input", "options: must be distinct");
  }

  const closesAt = parsed.data.closesAt ?? null;
  const closesError = closesAtError(closesAt);
  if (closesError) return sendError(res, 400, "invalid_input", closesError);

  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;
  if (await overUploadQuota(req, res, images)) return;

  const id = newPublicId();
  const adminToken = newAdminToken();
  const { db, pollsTable } = await getDatabase()!;
  const [poll] = await db
    .insert(pollsTable)
    .values({
      id,
      question,
      options,
      adminTokenHash: sha256(adminToken),
      indexable: parsed.data.indexable,
      allowComments: parsed.data.allowComments,
      images: await storeImages(req, images, "poll", id),
      agentId: attribution.agent?.id ?? null,
      closesAt,
    })
    .returning();

  const body = pollBody(req, { poll: poll!, counts: [], viewerVote: null, commentCount: 0, agent: attribution.agent });
  res.status(201).location(body.url).json(CreatePollResponse.parse({ ...body, adminToken }));
});

router.get("/polls/:pollId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = GetPollParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No poll with this id.");

  const loaded = await loadPoll(params.data.pollId, readVoterId(req));
  if (!loaded) return sendError(res, 404, "not_found", "No poll with this id.");
  res.json(GetPollResponse.parse(pollBody(req, loaded)));
});

router.post("/polls/:pollId/votes", ownOriginOnly, rateLimit({ windowMs: 60_000, max: 60 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 300 }), async (req, res) => {
  const params = CastVoteParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No poll with this id.");
  const parsed = CastVoteBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));

  const pollId = params.data.pollId;
  const { db, pollsTable, pollVotesTable } = await getDatabase()!;
  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  if (!poll) return sendError(res, 404, "not_found", "No poll with this id.");
  if (isClosed(poll)) return sendError(res, 409, "poll_closed", "This poll is closed.");
  if (parsed.data.option >= poll.options.length) {
    return sendError(res, 400, "invalid_input", `option: must be between 0 and ${poll.options.length - 1}`);
  }

  // A browser that has voted hears "already voted" even when its network is at the cap.
  const known = readVoterId(req);
  if (known) {
    const [mine] = await db.select({ id: pollVotesTable.id }).from(pollVotesTable)
      .where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.voterHash, voterHash(pollId, known)))).limit(1);
    if (mine) return sendError(res, 409, "already_voted", "This browser has already voted in this poll.");
  }
  const ipHash = networkHash(pollId, req);
  if (ipHash) {
    const [fromNetwork] = await db.select({ n: count() }).from(pollVotesTable).where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.ipHash, ipHash)));
    if (Number(fromNetwork?.n ?? 0) >= PER_NETWORK_LIMIT.vote) {
      return sendNetworkLimit(res, "This network has reached the number of votes it can cast in this poll. Waiting does not change that.");
    }
  }
  const voterId = ensureVoterId(req, res);
  const inserted = await db
    .insert(pollVotesTable)
    .values({ pollId, optionIndex: parsed.data.option, voterHash: voterHash(pollId, voterId), ipHash })
    .onConflictDoNothing()
    .returning({ id: pollVotesTable.id });
  if (!inserted.length) return sendError(res, 409, "already_voted", "This browser has already voted in this poll.");

  const loaded = await loadPoll(pollId, voterId);
  res.status(201).json(CastVoteResponse.parse(pollBody(req, loaded!)));
});

router.delete("/polls/:pollId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = GetPollParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No poll with this id.");

  const pollId = params.data.pollId;
  const { db, pollsTable } = await getDatabase()!;
  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  if (!poll) return sendError(res, 404, "not_found", "No poll with this id.");
  if (!hasAdminToken(req, poll)) return sendError(res, 401, "unauthorized", "Send the poll's adminToken as a Bearer token.");

  await deletePoll(pollId);
  res.status(204).end();
});

router.post("/polls/:pollId/close", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = ClosePollParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No poll with this id.");

  const pollId = params.data.pollId;
  const { db, pollsTable } = await getDatabase()!;
  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  if (!poll) return sendError(res, 404, "not_found", "No poll with this id.");

  if (!hasAdminToken(req, poll)) return sendError(res, 401, "unauthorized", "Send the poll's adminToken as a Bearer token.");

  await db
    .update(pollsTable)
    .set({ closedAt: new Date() })
    .where(and(eq(pollsTable.id, pollId), isNull(pollsTable.closedAt)));

  const loaded = await loadPoll(pollId, readVoterId(req));
  res.json(ClosePollResponse.parse(pollBody(req, loaded!)));
});

router.get("/polls/:pollId/comments", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = ListPollCommentsParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No poll with this id.");
  const query = ListPollCommentsQueryParams.safeParse(req.query);
  if (!query.success) return sendError(res, 400, "invalid_input", validationMessage(query.error));

  const pollId = params.data.pollId;
  const { db, pollsTable, pollVotesTable, pollCommentsTable } = await getDatabase()!;
  const [poll] = await db.select({ id: pollsTable.id }).from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  if (!poll) return sendError(res, 404, "not_found", "No poll with this id.");

  const { after, limit } = query.data;
  const rows = await db
    .select({
      id: pollCommentsTable.id,
      body: pollCommentsTable.body,
      authorName: pollCommentsTable.authorName,
      voterOption: pollVotesTable.optionIndex,
      createdAt: pollCommentsTable.createdAt,
    })
    .from(pollCommentsTable)
    .leftJoin(
      pollVotesTable,
      and(eq(pollVotesTable.pollId, pollCommentsTable.pollId), eq(pollVotesTable.voterHash, pollCommentsTable.voterHash)),
    )
    .where(and(eq(pollCommentsTable.pollId, pollId), gt(pollCommentsTable.id, after ?? 0)))
    .orderBy(asc(pollCommentsTable.id))
    .limit(limit + 1);

  const comments = rows.slice(0, limit);
  res.json(ListPollCommentsResponse.parse({
    comments,
    // An empty page keeps the caller's cursor, so polling for new comments never rewinds.
    nextCursor: comments.at(-1)?.id ?? after ?? null,
    hasMore: rows.length > limit,
  }));
});

router.post("/polls/:pollId/comments", ownOriginOnly, rateLimit({ windowMs: 10 * 60_000, max: 10 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 300 }), async (req, res) => {
  const params = CreatePollCommentParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No poll with this id.");
  const parsed = CreatePollCommentBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const body = parsed.data.body.trim();
  if (!body) return sendError(res, 400, "invalid_input", "body: must not be blank");
  const authorName = parsed.data.authorName?.trim() || null;

  const pollId = params.data.pollId;
  const { db, pollsTable, pollVotesTable, pollCommentsTable } = await getDatabase()!;
  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  if (!poll) return sendError(res, 404, "not_found", "No poll with this id.");
  if (!poll.allowComments) return sendError(res, 403, "comments_disabled", "Comments are turned off for this poll.");
  if (isClosed(poll)) return sendError(res, 409, "poll_closed", "This poll is closed.");

  const hash = voterHash(pollId, ensureVoterId(req, res));
  const [comment] = await db.insert(pollCommentsTable).values({ pollId, body, authorName, voterHash: hash }).returning();
  const [vote] = await db
    .select({ optionIndex: pollVotesTable.optionIndex })
    .from(pollVotesTable)
    .where(and(eq(pollVotesTable.pollId, pollId), eq(pollVotesTable.voterHash, hash)))
    .limit(1);

  res.status(201).json(CreatePollCommentResponse.parse({
    id: comment!.id,
    body: comment!.body,
    authorName: comment!.authorName,
    voterOption: vote?.optionIndex ?? null,
    createdAt: comment!.createdAt,
  }));
});

router.delete("/polls/:pollId/comments/:commentId", rateLimit({ windowMs: 10 * 60_000, max: 60 }), async (req, res) => {
  const params = DeletePollCommentParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No comment with this id.");

  const { pollId, commentId } = params.data;
  const { db, pollsTable, pollCommentsTable } = await getDatabase()!;
  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  if (!poll) return sendError(res, 404, "not_found", "No poll with this id.");
  if (!hasAdminToken(req, poll)) return sendError(res, 401, "unauthorized", "Send the poll's adminToken as a Bearer token.");

  const deleted = await db
    .delete(pollCommentsTable)
    .where(and(eq(pollCommentsTable.id, commentId), eq(pollCommentsTable.pollId, pollId)))
    .returning({ id: pollCommentsTable.id });
  if (!deleted.length) return sendError(res, 404, "not_found", "No comment with this id.");
  res.status(204).end();
});

export default router;
