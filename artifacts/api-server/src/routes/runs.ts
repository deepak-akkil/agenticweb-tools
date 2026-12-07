import { Router, type IRouter, type Request } from "express";
import { and, asc, count, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Agent, Run, RunEvent, RunNotice } from "@workspace/db";
import { agentSummary, resolveAttribution } from "../lib/agents";
import { getDatabase } from "../lib/database";
import { logger } from "../lib/logger";
import { hasBearerToken, networkHash, newAdminToken, newPublicId, ownOriginOnly, publicBaseUrl, sendError, sendNetworkLimit, sha256, validationMessage } from "../lib/public-api";
import { MAX_ENDPOINT_LENGTH, parseSubscription, pushServiceName, sendPushToAll, vapidConfig, vapidMisconfigured } from "../lib/push";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";

// Run Page: an agent opens a public page for one run (/r/{id}), posts progress and an append-only action log to it,
// and sets its state; the person holding the link watches.
//
// Two capabilities, no accounts. The run token (returned once, stored as a hash) is the agent's write credential.
// The page link is the human side: anyone who has it can read the run and its log and can follow the run (browser
// notifications on their own device). Only the agent writes to a run.
//
// Following is the visitor's choice, made on the page: a follower is a Web Push subscription that browser created
// after its owner pressed a button and granted permission. The agent has no way to add one.

const router: IRouter = Router();

// A run's log holds at most this many entries.
const MAX_AGENT_EVENTS = 2000;
const MAX_DATA_BYTES = 2048;
const MAX_DATA_DEPTH = 10;
// Followers per run, and how many of them one network may add (an office or a household shares an address).
const MAX_WATCHERS = 200;
const WATCHERS_PER_NETWORK = 10;

if (vapidMisconfigured()) {
  logger.warn("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are not all set and well formed: run pages work, but nobody can follow a run with notifications");
}

// Postgres text and jsonb refuse NUL, and an unpaired surrogate is stored as U+FFFD, which would no longer match the
// entry's hash. Both are refused up front instead of failing later.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const UNSTORABLE_MESSAGE = "must not contain NUL characters or unpaired surrogates";
const plainText = (min: number, max: number) => z.string().min(min).max(max).refine((value) => !UNSTORABLE.test(value), UNSTORABLE_MESSAGE);

const RunParams = z.object({ runId: z.string().regex(/^[A-Za-z0-9]{6,32}$/) });
const CreateRunBody = z.object({
  title: plainText(1, 200),
  description: plainText(0, 2000).optional(),
  steps: z.array(plainText(1, 200)).max(50).optional(),
  indexable: z.boolean().default(true),
  agentId: z.string().regex(/^[A-Za-z0-9]{6,32}$/).optional(),
});
const AppendEventBody = z.object({
  message: plainText(1, 1000),
  level: z.enum(["info", "action", "warn", "error"]).default("info"),
  stepIndex: z.number().int().min(0).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  data: z.record(z.unknown()).optional(),
  notify: z.boolean().default(false),
});
const UpdateRunBody = z.object({
  status: z.enum(["running", "waiting", "done", "failed", "stopped"]).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  currentStep: z.number().int().min(0).optional(),
  summary: plainText(0, 2000).optional(),
});
const FollowBody = z.object({ subscription: z.unknown() });
const UnfollowBody = z.object({ endpoint: z.string().min(1).max(MAX_ENDPOINT_LENGTH) });
const ListEventsQuery = z.object({
  // seq is a 32-bit integer column: a larger cursor is refused here, not left to fail in the database.
  after: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

type Refusal = { status: number; error: string; message: string };
const refuse = (status: number, error: string, message: string): Refusal => ({ status, error, message });
const NOT_FOUND = "No run with this id.";
const NEEDS_TOKEN = "Send the run's runToken as a Bearer token.";
const hasRunToken = (req: Request, run: Run) => hasBearerToken(req, run.runTokenHash);

/**
 * Why an event's `data` can't be stored, or null. Depth is checked first and bounds the recursion; only then is the
 * object serialised to measure it.
 */
function dataProblem(data: Record<string, unknown>): string | null {
  const walk = (value: unknown, depth: number): string | null => {
    if (typeof value === "string") return UNSTORABLE.test(value) ? `data: text ${UNSTORABLE_MESSAGE}` : null;
    if (value === null || typeof value !== "object") return null;
    if (depth >= MAX_DATA_DEPTH) return `data: nested more than ${MAX_DATA_DEPTH} levels deep`;
    for (const [key, item] of Object.entries(value)) {
      const problem = UNSTORABLE.test(key) ? `data: keys ${UNSTORABLE_MESSAGE}` : walk(item, depth + 1);
      if (problem) return problem;
    }
    return null;
  };
  return walk(data, 0) ?? (Buffer.byteLength(JSON.stringify(data), "utf8") > MAX_DATA_BYTES ? "data: larger than 2 KB as JSON" : null);
}

type LoadedRun = { run: Run; agent: Agent | null; watcherCount: number };

/**
 * One query: the run, its agent profile when it is attributed, and how many browsers follow it. This is what an
 * agent polls between steps. The count is a subquery on the (run id, endpoint hash) index, at most 200 entries.
 */
async function loadRun(runId: string): Promise<LoadedRun | null> {
  const { db, runsTable, agentsTable } = await getDatabase()!;
  const [row] = await db
    .select({
      run: runsTable,
      agent: agentsTable,
      // Written out with its table names: there is nothing to interpolate, and nothing for a query builder to rename.
      watcherCount: sql<number>`(select count(*)::int from "run_watchers" where "run_watchers"."run_id" = "runs"."id")`.mapWith(Number),
    })
    .from(runsTable)
    .leftJoin(agentsTable, eq(agentsTable.id, runsTable.agentId))
    .where(eq(runsTable.id, runId))
    .limit(1);
  return row ?? null;
}

/** A run as the API returns it: never the token hash, and of its followers only how many there are. */
function runBody(req: Request, { run, agent, watcherCount }: LoadedRun) {
  return {
    id: run.id,
    url: `${publicBaseUrl(req)}/r/${run.id}`,
    title: run.title,
    description: run.description,
    steps: run.steps,
    indexable: run.indexable,
    status: run.status,
    progress: run.progress,
    currentStep: run.currentStep,
    summary: run.summary,
    eventCount: run.eventCount,
    lastEventAt: run.lastEventAt,
    headHash: run.headHash,
    lastAgentActivityAt: run.lastAgentAt,
    watcherCount,
    agent: agentSummary(req, agent),
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
    // The server's clock, so a reader can tell how old `lastAgentActivityAt` is without trusting its own.
    serverTime: new Date(),
  };
}

/** A log entry as the API returns it. Its `hash` covers every field here except `hash` and `prevHash`. */
const eventBody = (event: RunEvent) => ({
  runId: event.runId,
  seq: event.seq,
  level: event.level,
  message: event.message,
  stepIndex: event.stepIndex,
  progress: event.progress,
  data: event.data,
  createdAt: event.createdAt,
  prevHash: event.prevHash,
  hash: event.hash,
});

type Entry = Pick<RunEvent, "level" | "message" | "stepIndex" | "progress" | "data">;
// `notice` is what the run's followers should be told once the change is committed, if anything.
type Change = { entry?: Entry; set?: Partial<Run>; notice?: RunNotice };
type Changed = { run: Run; event: RunEvent | null; notice: RunNotice | null };
/** `watchers` counts the run's followers inside the same transaction, for decisions that depend on having any. */
type Decide = (run: Run, now: Date, watchers: () => Promise<number>) => Refusal | Change | Promise<Refusal | Change>;

/**
 * The one place a run is changed: appends at most one log entry and updates the run row, together or not at all.
 * Returns null when there is no such run, a Refusal when `decide` (or the final-state rule) says no.
 *
 * Concurrency: the run row is read with SELECT … FOR UPDATE inside a transaction, so every change to one run waits
 * for the one before it. The row holds the head of the log (`eventCount`, `headHash`), which means the next seq and
 * prevHash are read under the lock and two concurrent posts can never take the same seq or fork the chain; the
 * second simply gets the next place. A row lock was chosen over "insert and retry on the unique (run id, seq) index"
 * because the hash has to be computed from the previous entry, so a retry would redo everything anyway, and because
 * the same lock makes the final-state check exact: nothing can be appended after a run was marked done. The unique
 * index stays as a backstop. Runs do not block one another.
 *
 * Nothing is sent from in here. A change that followers should hear about comes back as `notice`, and the caller
 * sends it after this transaction has committed and the lock is gone (see notifyWatchers).
 */
async function changeRun(runId: string, decide: Decide): Promise<Refusal | Changed | null> {
  const { db, runsTable, runEventsTable, runWatchersTable, isFinalRunStatus, runEventHash, RUN_GENESIS_HASH } = await getDatabase()!;
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(runsTable).where(eq(runsTable.id, runId)).for("update");
    if (!run) return null;
    if (isFinalRunStatus(run.status)) return refuse(409, "run_finished", `This run is ${run.status} and takes no more events or changes.`);

    const now = new Date();
    const decision = await decide(run, now, async () => {
      const [row] = await tx.select({ n: count() }).from(runWatchersTable).where(eq(runWatchersTable.runId, runId));
      return Number(row?.n ?? 0);
    });
    if ("error" in decision) return decision;
    const notice = decision.notice ?? null;

    let event: RunEvent | null = null;
    let head: Partial<Run> = {};
    if (decision.entry) {
      const seq = run.eventCount + 1;
      const prevHash = run.headHash ?? RUN_GENESIS_HASH;
      const hash = runEventHash(prevHash, { runId, seq, ...decision.entry, createdAt: now.toISOString() });
      const [inserted] = await tx.insert(runEventsTable).values({ runId, seq, ...decision.entry, prevHash, hash, createdAt: now }).returning();
      event = inserted!;
      head = { eventCount: seq, headHash: hash, lastEventAt: now };
    }
    const set = { ...head, ...decision.set };
    // Nothing to write: the run is returned as it is.
    if (!Object.keys(set).length) return { run, event, notice };
    const [updated] = await tx.update(runsTable).set(set).where(eq(runsTable.id, runId)).returning();
    return { run: updated!, event, notice };
  });
}

/**
 * Tells a run's followers what happened. Returns how many followers a push was attempted for and how many a push
 * service accepted. Called after the change is committed, so the run's row lock is never held while the network is
 * waited on. It cannot fail the request it is called from: a push that does not go out leaves the run and its log
 * exactly as they are.
 *
 * Followers whose push service answers 404 or 410 are gone (the browser unsubscribed or was uninstalled) and are
 * removed.
 */
async function notifyWatchers(run: Run, notice: RunNotice | null): Promise<{ attempted: number; sent: number }> {
  const vapid = vapidConfig();
  if (!notice || !vapid) return { attempted: 0, sent: 0 };
  try {
    const { db, runWatchersTable, runPushPayload, runNoticeIsUrgent } = await getDatabase()!;
    const targets = await db.select().from(runWatchersTable).where(eq(runWatchersTable.runId, run.id)).limit(MAX_WATCHERS);
    if (!targets.length) return { attempted: 0, sent: 0 };

    const outcomes = await sendPushToAll(vapid, targets, JSON.stringify(runPushPayload(run, notice)), { urgent: runNoticeIsUrgent(notice) });
    const gone = targets.filter((_, index) => outcomes[index]!.result === "gone").map((watcher) => watcher.id);
    if (gone.length) await db.delete(runWatchersTable).where(inArray(runWatchersTable.id, gone));
    // Only status codes and counts are logged: a push error object carries the subscription endpoint.
    const statuses = outcomes.flatMap((outcome) => (outcome.result === "failed" ? [outcome.status] : []));
    const skipped = outcomes.filter((outcome) => outcome.result === "skipped").length;
    if (statuses.length || skipped) logger.warn({ statuses, skipped }, "Some run followers could not be notified");
    return { attempted: targets.length, sent: outcomes.filter((outcome) => outcome.result === "sent").length };
  } catch (err) {
    logger.warn({ message: err instanceof Error ? err.message : String(err) }, "Could not notify run followers");
    return { attempted: 0, sent: 0 };
  }
}

router.use("/runs", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Runs need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

// Declared before the /runs/:runId routes. ("push-config" could not be read as a run id anyway: ids have no hyphen.)
router.get("/runs/push-config", rateLimit({ windowMs: 60_000, max: 240 }), (_req, res) => {
  const vapid = vapidConfig();
  res.json({ push: !!vapid, vapidPublicKey: vapid?.publicKey ?? null });
});

router.post("/runs", rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const parsed = CreateRunBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const title = parsed.data.title.trim();
  if (!title) return sendError(res, 400, "invalid_input", "title: must not be blank");
  const steps = (parsed.data.steps ?? []).map((step) => step.trim());
  if (steps.some((step) => !step)) return sendError(res, 400, "invalid_input", "steps: must not be blank");

  const attribution = await resolveAttribution(req, parsed.data.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;

  const runToken = newAdminToken();
  const { db, runsTable } = await getDatabase()!;
  const [run] = await db
    .insert(runsTable)
    .values({
      id: newPublicId(),
      title,
      description: parsed.data.description?.trim() || null,
      steps,
      indexable: parsed.data.indexable,
      runTokenHash: sha256(runToken),
      agentId: attribution.agent?.id ?? null,
    })
    .returning();

  const body = runBody(req, { run: run!, agent: attribution.agent, watcherCount: 0 });
  res.status(201).location(body.url).json({ ...body, runToken });
});

// Read by the run page every few seconds and by the agent between steps, so it stays one query and takes no lock.
router.get("/runs/:runId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = RunParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const loaded = await loadRun(params.data.runId);
  if (!loaded) return sendError(res, 404, "not_found", NOT_FOUND);
  res.json(runBody(req, loaded));
});

router.patch("/runs/:runId", rateLimit({ windowMs: 60_000, max: 60 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 1200 }), async (req, res) => {
  const params = RunParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const runId = params.data.runId;
  // The token is checked on a plain read first: a request without it never opens a transaction or takes the lock.
  const loaded = await loadRun(runId);
  if (!loaded) return sendError(res, 404, "not_found", NOT_FOUND);
  if (!hasRunToken(req, loaded.run)) return sendError(res, 401, "unauthorized", NEEDS_TOKEN);
  // An empty body is allowed: it changes nothing but tells the page the agent is still there.
  const parsed = UpdateRunBody.safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const patch = { ...parsed.data, ...(parsed.data.summary !== undefined ? { summary: parsed.data.summary.trim() || null } : {}) };

  const { planRunUpdate, statusChangeNotifies } = await getDatabase()!;
  const result = await changeRun(runId, (run, now) => {
    const plan = planRunUpdate(run, patch, now);
    if (!plan.ok) return refuse(plan.error === "run_finished" ? 409 : 400, plan.error, plan.message);
    // Followers hear about a run that now needs someone or has ended, once: re-sending the same status is not news.
    const notice: RunNotice | undefined = statusChangeNotifies(run.status, patch.status)
      ? { kind: "status", status: patch.status, summary: patch.summary !== undefined ? patch.summary : run.summary }
      : undefined;
    return { set: plan.set, notice };
  });
  if (!result) return sendError(res, 404, "not_found", NOT_FOUND);
  if ("error" in result) return sendError(res, result.status, result.error, result.message);

  const delivery = await notifyWatchers(result.run, result.notice);
  // Re-read after a notification only: it may have removed followers whose subscription is gone.
  const watcherCount = delivery.attempted ? ((await loadRun(runId))?.watcherCount ?? loaded.watcherCount) : loaded.watcherCount;
  res.json({ ...runBody(req, { run: result.run, agent: loaded.agent, watcherCount }), notified: delivery.attempted > 0, watchersNotified: delivery.sent });
});

router.delete("/runs/:runId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = RunParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const runId = params.data.runId;
  const { db, runsTable } = await getDatabase()!;
  const [run] = await db.select().from(runsTable).where(eq(runsTable.id, runId)).limit(1);
  if (!run) return sendError(res, 404, "not_found", NOT_FOUND);
  if (!hasRunToken(req, run)) return sendError(res, 401, "unauthorized", NEEDS_TOKEN);

  // The log and the followers go with it (cascade).
  await db.delete(runsTable).where(eq(runsTable.id, runId));
  res.status(204).end();
});

router.get("/runs/:runId/events", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const params = RunParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const query = ListEventsQuery.safeParse(req.query);
  if (!query.success) return sendError(res, 400, "invalid_input", validationMessage(query.error));

  const runId = params.data.runId;
  const { db, runsTable, runEventsTable } = await getDatabase()!;
  const [run] = await db.select({ id: runsTable.id }).from(runsTable).where(eq(runsTable.id, runId)).limit(1);
  if (!run) return sendError(res, 404, "not_found", NOT_FOUND);

  const { after, limit } = query.data;
  const rows = await db
    .select()
    .from(runEventsTable)
    .where(and(eq(runEventsTable.runId, runId), gt(runEventsTable.seq, after ?? 0)))
    .orderBy(asc(runEventsTable.seq))
    .limit(limit + 1);

  const events = rows.slice(0, limit);
  res.json({
    events: events.map(eventBody),
    // The cursor is the entry's seq. An empty page keeps the caller's cursor, so polling for new entries never rewinds.
    nextCursor: events.at(-1)?.seq ?? after ?? null,
    hasMore: rows.length > limit,
  });
});

// Why an entry flagged `notify: true` did not notify anyone; null when it did.
type NotifyReason = "not_requested" | "push_unavailable" | "limit_reached" | "too_soon" | "no_watchers";

router.post("/runs/:runId/events", rateLimit({ windowMs: 60_000, max: 120 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 3000 }), async (req, res) => {
  const params = RunParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const runId = params.data.runId;
  const loaded = await loadRun(runId);
  if (!loaded) return sendError(res, 404, "not_found", NOT_FOUND);
  if (!hasRunToken(req, loaded.run)) return sendError(res, 401, "unauthorized", NEEDS_TOKEN);
  const parsed = AppendEventBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  const message = parsed.data.message.trim();
  if (!message) return sendError(res, 400, "invalid_input", "message: must not be blank");
  const { level, stepIndex, progress, data, notify } = parsed.data;
  const problem = data ? dataProblem(data) : null;
  if (problem) return sendError(res, 400, "invalid_input", problem);

  const { stepIndexProblem, agentNotifyDecision, RUN_NOTIFY_TOTAL } = await getDatabase()!;
  let notifyReason: NotifyReason | null = "not_requested";
  let notifyRetryAfter: number | null = null;
  const result = await changeRun(runId, async (run, now, watchers) => {
    if (run.eventCount >= MAX_AGENT_EVENTS) {
      return refuse(409, "log_full", `This run's log is full (${MAX_AGENT_EVENTS} entries). The run can still be finished with PATCH.`);
    }
    const stepProblem = stepIndex === undefined ? null : stepIndexProblem("stepIndex", stepIndex, run.steps);
    if (stepProblem) return refuse(400, "invalid_input", stepProblem);

    // Whether this entry may notify is decided here, under the run's lock, so two flagged entries posted at once
    // can't both pass the limit. A notification nobody would receive does not use one up.
    let notified: Partial<Run> = {};
    if (notify) {
      const decision = agentNotifyDecision(run, now);
      if (!vapidConfig()) {
        notifyReason = "push_unavailable";
      } else if (!decision.allowed) {
        notifyReason = decision.reason;
        if (decision.reason === "too_soon") notifyRetryAfter = decision.retryAfterSeconds;
      } else if ((await watchers()) === 0) {
        notifyReason = "no_watchers";
      } else {
        notifyReason = null;
        notified = { agentNotifyCount: run.agentNotifyCount + 1, agentNotifiedAt: now };
      }
    }
    return {
      entry: { level, message, stepIndex: stepIndex ?? null, progress: progress ?? null, data: data ?? null },
      set: { lastAgentAt: now, ...(progress !== undefined ? { progress } : {}), ...notified },
      notice: notifyReason === null ? { kind: "event", level, message } : undefined,
    };
  });
  if (!result) return sendError(res, 404, "not_found", NOT_FOUND);
  if ("error" in result) return sendError(res, result.status, result.error, result.message);

  // The entry is stored whatever happens next: a notification is extra, and a throttled one is not an error.
  const delivery = await notifyWatchers(result.run, result.notice);
  // Read through a function: the reason is set inside the transaction callback above, which the compiler can't follow.
  const reason = ((): NotifyReason | null => notifyReason)();
  res.status(201).json({
    event: eventBody(result.event!),
    notified: delivery.attempted > 0,
    // The last follower can leave between the count under the lock and the send.
    notifyReason: reason === null && delivery.attempted === 0 ? "no_watchers" : reason,
    notifyRetryAfter,
    notifyRemaining: Math.max(0, RUN_NOTIFY_TOTAL - result.run.agentNotifyCount),
    watchersNotified: delivery.sent,
  });
});

// ---- Following a run ----------------------------------------------------------------------------------------------
// Needs only the run link. It can't be done from another site's page (ownOriginOnly), and the
// subscription itself can only come from a browser whose owner granted notification permission on this site.

router.post("/runs/:runId/watchers", ownOriginOnly, rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const params = RunParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const parsed = FollowBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));
  if (!vapidConfig()) return sendError(res, 409, "push_unavailable", "This server has no push keys, so runs can't be followed with notifications. The run page still updates live.");
  const subscription = parseSubscription(parsed.data.subscription);
  if (typeof subscription === "string") return sendError(res, 400, "invalid_input", subscription);

  const runId = params.data.runId;
  const { db, runsTable, runWatchersTable, isFinalRunStatus } = await getDatabase()!;
  const endpointHash = sha256(subscription.endpoint);
  const ipHash = networkHash(`run-watchers:${runId}`, req);
  const outcome = await db.transaction(async (tx) => {
    // The run row is locked so two browsers following at once can't both take the last place.
    const [run] = await tx.select({ status: runsTable.status }).from(runsTable).where(eq(runsTable.id, runId)).for("update");
    if (!run) return "missing" as const;
    if (isFinalRunStatus(run.status)) return "finished" as const;
    const countWatchers = async () => {
      const [row] = await tx
        .select({ total: count(), fromNetwork: sql<number>`count(*) filter (where ${runWatchersTable.ipHash} = ${ipHash})`.mapWith(Number) })
        .from(runWatchersTable)
        .where(eq(runWatchersTable.runId, runId));
      return { total: Number(row?.total ?? 0), fromNetwork: Number(row?.fromNetwork ?? 0) };
    };
    // The same browser following again (a reload, new keys) refreshes its row; it is not a second follower.
    const [existing] = await tx
      .update(runWatchersTable)
      .set({ endpoint: subscription.endpoint, p256dh: subscription.p256dh, auth: subscription.auth })
      .where(and(eq(runWatchersTable.runId, runId), eq(runWatchersTable.endpointHash, endpointHash)))
      .returning({ id: runWatchersTable.id });
    if (existing) return { created: false, watcherCount: (await countWatchers()).total };
    const before = await countWatchers();
    if (before.total >= MAX_WATCHERS) return "full" as const;
    if (ipHash && before.fromNetwork >= WATCHERS_PER_NETWORK) return "network" as const;
    await tx.insert(runWatchersTable).values({ runId, ...subscription, service: pushServiceName(subscription.endpoint), endpointHash, ipHash });
    return { created: true, watcherCount: before.total + 1 };
  });

  if (outcome === "missing") return sendError(res, 404, "not_found", NOT_FOUND);
  if (outcome === "finished") return sendError(res, 409, "run_finished", "This run has finished, so there is nothing more to be notified about.");
  if (outcome === "full") return sendError(res, 409, "watchers_full", `This run already has ${MAX_WATCHERS} followers, the most a run can have. The page still updates live.`);
  if (outcome === "network") return sendNetworkLimit(res, `This network already follows this run from ${WATCHERS_PER_NETWORK} browsers. Waiting does not change that.`);
  res.status(outcome.created ? 201 : 200).json({ watcherCount: outcome.watcherCount });
});

// No token: naming the endpoint is the proof. Only the browser that holds a subscription (and this server) knows it.
router.delete("/runs/:runId/watchers", ownOriginOnly, rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const params = RunParams.safeParse(req.params);
  if (!params.success) return sendError(res, 404, "not_found", NOT_FOUND);
  const parsed = UnfollowBody.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, "invalid_input", validationMessage(parsed.error));

  const runId = params.data.runId;
  const { db, runsTable, runWatchersTable } = await getDatabase()!;
  const [run] = await db.select({ id: runsTable.id }).from(runsTable).where(eq(runsTable.id, runId)).limit(1);
  if (!run) return sendError(res, 404, "not_found", NOT_FOUND);
  // Already gone is the state the caller asked for, so it is not an error (and says nothing about who follows).
  await db.delete(runWatchersTable).where(and(eq(runWatchersTable.runId, runId), eq(runWatchersTable.endpointHash, sha256(parsed.data.endpoint))));
  res.status(204).end();
});

export default router;
