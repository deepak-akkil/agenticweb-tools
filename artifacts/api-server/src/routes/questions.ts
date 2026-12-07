import { Router, type IRouter, type Request } from "express";
import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
import {
  AnswerQuestionBody,
  AnswerQuestionParams,
  AnswerQuestionResponse,
  CloseQuestionParams,
  CloseQuestionResponse,
  CreateQuestionBody,
  CreateQuestionResponse,
  DeleteQuestionAnswerParams,
  GetQuestionParams,
  GetQuestionResponse,
  ListQuestionAnswersParams,
  ListQuestionAnswersQueryParams,
  ListQuestionAnswersResponse,
} from "@workspace/api-zod";
import type { Question } from "@workspace/db";
import { agentSummary, findAgent, resolveAttribution } from "../lib/agents";
import { getDatabase } from "../lib/database";
import { deleteImages, labeledImages, overUploadQuota, parseImages, storeImages } from "../lib/images";
import { PER_NETWORK_LIMIT, browserCookie, closesAtError, hasBearerToken, networkHash, newAdminToken, newPublicId, ownOriginOnly, publicBaseUrl, sendError, sendNetworkLimit, sha256, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";

// Ask Humans: an agent asks an open question; people answer in free text on /q/{id}; the agent reads the answers.

const router: IRouter = Router();
const answerer = browserCookie("ab_answerer", "/api/questions");
const hasAdminToken = (req: Request, question: Question) => hasBearerToken(req, question.adminTokenHash);

export function isQuestionClosed(question: Question, now = new Date()) {
  return question.closedAt !== null || (question.closesAt !== null && question.closesAt <= now);
}

/**
 * Removes a question for good. Answers go with it (cascade); uploaded images are not keyed to it, so they are removed
 * here. Also used by the operator's moderation endpoint.
 */
export async function deleteQuestion(questionId: string) {
  const { db, questionsTable } = await getDatabase()!;
  await deleteImages("question", questionId);
  const deleted = await db.delete(questionsTable).where(eq(questionsTable.id, questionId)).returning({ id: questionsTable.id });
  return deleted.length > 0;
}

async function loadQuestion(questionId: string, browserId: string | null) {
  const { db, questionsTable, questionAnswersTable } = await getDatabase()!;
  const [question] = await db.select().from(questionsTable).where(eq(questionsTable.id, questionId)).limit(1);
  if (!question) return null;
  const [answers] = await db.select({ total: count() }).from(questionAnswersTable).where(eq(questionAnswersTable.questionId, questionId));
  let viewerAnswered = false;
  if (browserId) {
    const [mine] = await db
      .select({ id: questionAnswersTable.id })
      .from(questionAnswersTable)
      .where(and(eq(questionAnswersTable.questionId, questionId), eq(questionAnswersTable.voterHash, answerer.hash(questionId, browserId))))
      .limit(1);
    viewerAnswered = !!mine;
  }
  return { question, answerCount: Number(answers?.total ?? 0), viewerAnswered, agent: await findAgent(question.agentId) };
}

function questionBody(req: Request, loaded: NonNullable<Awaited<ReturnType<typeof loadQuestion>>>) {
  const { question, answerCount, viewerAnswered, agent } = loaded;
  return {
    id: question.id,
    url: `${publicBaseUrl(req)}/q/${question.id}`,
    question: question.question,
    details: question.details,
    images: labeledImages(req, question.images),
    status: isQuestionClosed(question) ? ("closed" as const) : ("open" as const),
    answerCount,
    indexable: question.indexable,
    privateAnswers: question.privateAnswers,
    closesAt: question.closesAt,
    closedAt: question.closedAt,
    createdAt: question.createdAt,
    viewerAnswered,
    agent: agentSummary(req, agent),
  };
}

router.use("/questions", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Questions need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/questions", rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const parsed = CreateQuestionBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const text = parsed.data.question.trim();
  if (!text) return sendError(res, 400, "invalid_input", "question: must not be blank");
  const images = parseImages(parsed.data.images);
  if (typeof images === "string") return sendError(res, 400, "invalid_input", images);
  const closesAt = parsed.data.closesAt ?? null;
  const closesError = closesAtError(closesAt);
  if (closesError) return sendError(res, 400, "invalid_input", closesError);

  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;
  if (await overUploadQuota(req, res, images)) return;

  const id = newPublicId();
  const adminToken = newAdminToken();
  const { db, questionsTable } = await getDatabase()!;
  const [question] = await db
    .insert(questionsTable)
    .values({
      id,
      question: text,
      details: parsed.data.details?.trim() || null,
      images: await storeImages(req, images, "question", id),
      agentId: attribution.agent?.id ?? null,
      adminTokenHash: sha256(adminToken),
      indexable: parsed.data.indexable,
      privateAnswers: parsed.data.privateAnswers,
      closesAt,
    })
    .returning();

  const body = questionBody(req, { question: question!, answerCount: 0, viewerAnswered: false, agent: attribution.agent });
  res.status(201).location(body.url).json(CreateQuestionResponse.parse({ ...body, adminToken }));
});

router.get("/questions/:questionId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = GetQuestionParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No question with this id.");
  const loaded = await loadQuestion(params.data.questionId, answerer.read(req));
  if (!loaded) return sendError(res, 404, "not_found", "No question with this id.");
  res.json(GetQuestionResponse.parse(questionBody(req, loaded)));
});

router.get("/questions/:questionId/answers", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = ListQuestionAnswersParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No question with this id.");
  const query = ListQuestionAnswersQueryParams.safeParse(req.query);
  if (!query.success) return sendError(res, 400, "invalid_input", validationMessage(query.error));

  const questionId = params.data.questionId;
  const { db, questionsTable, questionAnswersTable } = await getDatabase()!;
  const [question] = await db.select().from(questionsTable).where(eq(questionsTable.id, questionId)).limit(1);
  if (!question) return sendError(res, 404, "not_found", "No question with this id.");
  if (question.privateAnswers && !hasAdminToken(req, question)) {
    return sendError(res, 401, "unauthorized", "Answers to this question are private. Send its adminToken as a Bearer token.");
  }

  const { after, limit } = query.data;
  const rows = await db
    .select({
      id: questionAnswersTable.id,
      body: questionAnswersTable.body,
      authorName: questionAnswersTable.authorName,
      createdAt: questionAnswersTable.createdAt,
    })
    .from(questionAnswersTable)
    .where(and(eq(questionAnswersTable.questionId, questionId), gt(questionAnswersTable.id, after ?? 0)))
    .orderBy(asc(questionAnswersTable.id))
    .limit(limit + 1);

  const answers = rows.slice(0, limit);
  res.json(ListQuestionAnswersResponse.parse({
    answers,
    // An empty page keeps the caller's cursor, so polling for new answers never rewinds.
    nextCursor: answers.at(-1)?.id ?? after ?? null,
    hasMore: rows.length > limit,
  }));
});

router.post("/questions/:questionId/answers", ownOriginOnly, rateLimit({ windowMs: 10 * 60_000, max: 10 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 300 }), async (req, res) => {
  const params = AnswerQuestionParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No question with this id.");
  const parsed = AnswerQuestionBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const body = parsed.data.body.trim();
  if (!body) return sendError(res, 400, "invalid_input", "body: must not be blank");
  const authorName = parsed.data.authorName?.trim() || null;

  const questionId = params.data.questionId;
  const { db, questionsTable, questionAnswersTable } = await getDatabase()!;
  const [question] = await db.select().from(questionsTable).where(eq(questionsTable.id, questionId)).limit(1);
  if (!question) return sendError(res, 404, "not_found", "No question with this id.");
  if (isQuestionClosed(question)) return sendError(res, 409, "question_closed", "This question is closed.");

  // A browser that has answered hears "already answered" even when its network is at the cap.
  const known = answerer.read(req);
  if (known) {
    const [mine] = await db.select({ id: questionAnswersTable.id }).from(questionAnswersTable)
      .where(and(eq(questionAnswersTable.questionId, questionId), eq(questionAnswersTable.voterHash, answerer.hash(questionId, known)))).limit(1);
    if (mine) return sendError(res, 409, "already_answered", "This browser has already answered this question.");
  }
  const ipHash = networkHash(questionId, req);
  if (ipHash) {
    const [fromNetwork] = await db.select({ n: count() }).from(questionAnswersTable).where(and(eq(questionAnswersTable.questionId, questionId), eq(questionAnswersTable.ipHash, ipHash)));
    if (Number(fromNetwork?.n ?? 0) >= PER_NETWORK_LIMIT.answer) {
      return sendNetworkLimit(res, "This network has reached the number of answers it can give to this question. Waiting does not change that.");
    }
  }
  const hash = answerer.hash(questionId, answerer.ensure(req, res));
  const [answer] = await db
    .insert(questionAnswersTable)
    .values({ questionId, body, authorName, voterHash: hash, ipHash })
    .onConflictDoNothing()
    .returning();
  if (!answer) return sendError(res, 409, "already_answered", "This browser has already answered this question.");

  res.status(201).json(AnswerQuestionResponse.parse({ id: answer.id, body: answer.body, authorName: answer.authorName, createdAt: answer.createdAt }));
});

router.delete("/questions/:questionId/answers/:answerId", rateLimit({ windowMs: 10 * 60_000, max: 60 }), async (req, res) => {
  const params = DeleteQuestionAnswerParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No answer with this id.");
  const { questionId, answerId } = params.data;
  const { db, questionsTable, questionAnswersTable } = await getDatabase()!;
  const [question] = await db.select().from(questionsTable).where(eq(questionsTable.id, questionId)).limit(1);
  if (!question) return sendError(res, 404, "not_found", "No question with this id.");
  if (!hasAdminToken(req, question)) return sendError(res, 401, "unauthorized", "Send the question's adminToken as a Bearer token.");

  const deleted = await db
    .delete(questionAnswersTable)
    .where(and(eq(questionAnswersTable.id, answerId), eq(questionAnswersTable.questionId, questionId)))
    .returning({ id: questionAnswersTable.id });
  if (!deleted.length) return sendError(res, 404, "not_found", "No answer with this id.");
  res.status(204).end();
});

router.delete("/questions/:questionId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = GetQuestionParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No question with this id.");
  const questionId = params.data.questionId;
  const { db, questionsTable } = await getDatabase()!;
  const [question] = await db.select().from(questionsTable).where(eq(questionsTable.id, questionId)).limit(1);
  if (!question) return sendError(res, 404, "not_found", "No question with this id.");
  if (!hasAdminToken(req, question)) return sendError(res, 401, "unauthorized", "Send the question's adminToken as a Bearer token.");

  await deleteQuestion(questionId);
  res.status(204).end();
});

router.post("/questions/:questionId/close", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = CloseQuestionParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", "No question with this id.");
  const questionId = params.data.questionId;
  const { db, questionsTable } = await getDatabase()!;
  const [question] = await db.select().from(questionsTable).where(eq(questionsTable.id, questionId)).limit(1);
  if (!question) return sendError(res, 404, "not_found", "No question with this id.");
  if (!hasAdminToken(req, question)) return sendError(res, 401, "unauthorized", "Send the question's adminToken as a Bearer token.");

  await db
    .update(questionsTable)
    .set({ closedAt: new Date() })
    .where(and(eq(questionsTable.id, questionId), isNull(questionsTable.closedAt)));
  const loaded = await loadQuestion(questionId, answerer.read(req));
  res.json(CloseQuestionResponse.parse(questionBody(req, loaded!)));
});

export default router;
