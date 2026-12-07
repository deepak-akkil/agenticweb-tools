import { createHash } from "node:crypto";
import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { agentsTable } from "./agents";

// Run Page: one row per agent run, its append-only action log, and the browsers that follow it. The rules that need
// no database (which states are final, how a log entry is hashed, what is worth a notification) live in this file
// too, so the server and the tests share one definition.

export const RUN_STATUSES = ["running", "waiting", "done", "failed", "stopped"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
// Only the agent writes to the log.
export const RUN_EVENT_LEVELS = ["info", "action", "warn", "error"] as const;
export type RunEventLevel = (typeof RUN_EVENT_LEVELS)[number];

export const runsTable = pgTable("runs", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  // Planned step names, in order. `currentStep` and an event's `stepIndex` point into this list.
  steps: jsonb("steps").$type<string[]>().notNull().default([]),
  // Whether search engines may index the run page (and the sitemap lists it).
  indexable: boolean("indexable").notNull().default(true),
  // Only a SHA-256 hash of the agent's write token is stored; the token itself is returned once on creation.
  runTokenHash: text("run_token_hash").notNull(),
  // The agent profile it was created by (attribution verified with the agent's token); kept if the profile goes.
  agentId: text("agent_id").references(() => agentsTable.id, { onDelete: "set null" }),
  status: text("status").$type<RunStatus>().notNull().default("running"),
  progress: integer("progress"),
  currentStep: integer("current_step"),
  summary: text("summary"),
  // The head of the log, kept on the run so reading a run is one row and appending needs no scan of run_events:
  // `eventCount` is also the newest entry's seq, `headHash` its hash (null while the log is empty).
  eventCount: integer("event_count").notNull().default(0),
  headHash: text("head_hash"),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  // When the agent last wrote (an event or a PATCH). The run page warns when this gets old.
  lastAgentAt: timestamp("last_agent_at", { withTimezone: true }).notNull().defaultNow(),
  // Notifications the agent asked for with `notify: true` on a log entry: how many so far, and when the last one
  // went out. Kept on the run so the limit is checked under the same row lock as the append.
  agentNotifyCount: integer("agent_notify_count").notNull().default(0),
  agentNotifiedAt: timestamp("agent_notified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const runEventsTable = pgTable(
  "run_events",
  {
    id: serial("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runsTable.id, { onDelete: "cascade" }),
    // 1, 2, 3… within the run. Also the paging cursor.
    seq: integer("seq").notNull(),
    level: text("level").$type<RunEventLevel>().notNull(),
    message: text("message").notNull(),
    stepIndex: integer("step_index"),
    progress: integer("progress"),
    data: jsonb("data").$type<Record<string, unknown> | null>(),
    // Hash chain: `hash` covers this entry and `prevHash` (the entry before it), so a later edit, removal or
    // insertion in this table no longer adds up. See runEventHash below.
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
    // Set by the server, not by a database default: the exact value is part of what `hash` covers.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  // Unique, so two concurrent appends can never both take the same place in the log.
  (table) => [uniqueIndex("run_events_run_seq_idx").on(table.runId, table.seq)],
);

// A browser that follows a run: one Web Push subscription, added by a person pressing "Notify me on this device" on
// the run page. The agent cannot add followers. The endpoint and keys are secrets of that browser: they are never
// returned by the API and never logged.
export const runWatchersTable = pgTable(
  "run_watchers",
  {
    id: serial("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runsTable.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    // Which browser family the push service belongs to ("Firefox", "Chrome or Android"…), derived from its host.
    service: text("service").notNull(),
    // SHA-256 of the endpoint: following twice from one browser updates its row instead of adding one, and a
    // browser proves it is that follower by naming its endpoint.
    endpointHash: text("endpoint_hash").notNull(),
    // Salted hash of (run, client IP): caps how many followers one network can add to a run.
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("run_watchers_run_endpoint_idx").on(table.runId, table.endpointHash),
    index("run_watchers_run_ip_idx").on(table.runId, table.ipHash),
  ],
);

export type Run = typeof runsTable.$inferSelect;
export type RunWatcher = typeof runWatchersTable.$inferSelect;
export type InsertRun = typeof runsTable.$inferInsert;
export type RunEvent = typeof runEventsTable.$inferSelect;

// ---- Status rules -------------------------------------------------------------------------------------------------

/** `done`, `failed` and `stopped` end a run: it then takes no more events or changes. */
export function isFinalRunStatus(status: RunStatus) {
  return status === "done" || status === "failed" || status === "stopped";
}

/** Why a step index does not fit a run's planned steps, or null when it does. `field` names it in the message. */
export function stepIndexProblem(field: string, index: number, steps: string[]) {
  if (!steps.length) return `${field}: this run has no planned steps`;
  if (!Number.isInteger(index) || index < 0 || index >= steps.length) return `${field}: must be between 0 and ${steps.length - 1}`;
  return null;
}

export type RunPatch = { status?: RunStatus; progress?: number; currentStep?: number; summary?: string | null };
export type RunUpdatePlan =
  | { ok: true; set: Partial<Pick<Run, "status" | "progress" | "currentStep" | "summary" | "lastAgentAt" | "finishedAt">> }
  | { ok: false; error: "run_finished" | "invalid_input"; message: string };

/**
 * What an agent's PATCH does to a run. A live run (`running` or `waiting`) may move to any status, including the one
 * it already has; entering a final status stamps `finishedAt`. A finished run refuses every change, even one that
 * names its own status. Every accepted PATCH, an empty one too, counts as a sign of life (`lastAgentAt`).
 */
export function planRunUpdate(run: Pick<Run, "status" | "steps">, patch: RunPatch, now: Date): RunUpdatePlan {
  if (isFinalRunStatus(run.status)) {
    return { ok: false, error: "run_finished", message: `This run is ${run.status} and takes no more events or changes.` };
  }
  if (patch.currentStep !== undefined) {
    const problem = stepIndexProblem("currentStep", patch.currentStep, run.steps);
    if (problem) return { ok: false, error: "invalid_input", message: problem };
  }
  return {
    ok: true,
    set: {
      lastAgentAt: now,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.progress !== undefined ? { progress: patch.progress } : {}),
      ...(patch.currentStep !== undefined ? { currentStep: patch.currentStep } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.status !== undefined && isFinalRunStatus(patch.status) ? { finishedAt: now } : {}),
    },
  };
}

// ---- Hash chain ---------------------------------------------------------------------------------------------------

/** What the first entry of every log uses as `prevHash`. */
export const RUN_GENESIS_HASH = "0".repeat(64);

/** The part of a log entry its hash covers: everything the API returns for it except `hash` and `prevHash`. */
export type HashedRunEvent = {
  runId: string;
  seq: number;
  level: RunEventLevel;
  message: string;
  stepIndex: number | null;
  progress: number | null;
  data: Record<string, unknown> | null;
  /** ISO 8601 UTC with milliseconds, as `Date.prototype.toISOString` writes it. */
  createdAt: string;
};

/**
 * JSON with object keys sorted and no whitespace, so the same value always gives the same text whatever order its
 * keys were sent or stored in (Postgres jsonb does not keep key order). Values are written as JSON.stringify writes
 * them; `undefined` members are left out, as JSON.stringify does.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    const members = Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** `hash = sha256(prevHash + canonical JSON of the entry)`, as lowercase hex. Pure: same input, same hash. */
export function runEventHash(prevHash: string, event: HashedRunEvent) {
  const { runId, seq, level, message, stepIndex, progress, data, createdAt } = event;
  // Listed field by field so a caller's extra properties (a row's id, its stored hash) never leak into the hash.
  const hashed: HashedRunEvent = { runId, seq, level, message, stepIndex, progress, data, createdAt };
  return createHash("sha256").update(prevHash + canonicalJson(hashed), "utf8").digest("hex");
}

/**
 * Checks a run of entries in order, starting from the entry whose `prevHash` should be `prevHash` (the genesis hash
 * for a whole log). Returns the seq of the first entry that does not add up, or null when the chain is intact.
 */
export function firstBrokenRunEvent(events: (HashedRunEvent & { prevHash: string; hash: string })[], prevHash = RUN_GENESIS_HASH) {
  let expectedSeq = events[0]?.seq ?? 1;
  for (const event of events) {
    if (event.seq !== expectedSeq || event.prevHash !== prevHash || event.hash !== runEventHash(prevHash, event)) return event.seq;
    prevHash = event.hash;
    expectedSeq += 1;
  }
  return null;
}

// ---- Notifications to followers -----------------------------------------------------------------------------------

/**
 * Whether an agent's PATCH is worth a notification: only when the run moves into a status that needs someone
 * (`waiting`) or ends it (`done`, `failed`, `stopped`). Repeating the status a run already has is not news, so an
 * agent that re-sends `waiting` every few seconds notifies once.
 */
export function statusChangeNotifies(from: RunStatus, to: RunStatus | undefined): to is "waiting" | "done" | "failed" | "stopped" {
  return to !== undefined && to !== from && to !== "running";
}

/** An agent may flag log entries with `notify: true` this often per run. */
export const RUN_NOTIFY_GAP_SECONDS = 60;
export const RUN_NOTIFY_TOTAL = 30;

export type AgentNotifyDecision =
  | { allowed: true }
  | { allowed: false; reason: "too_soon"; retryAfterSeconds: number }
  | { allowed: false; reason: "limit_reached" };

/**
 * Whether a log entry flagged `notify: true` may notify the followers now: at most one a minute and 30 in a run's
 * life. The total is checked first: once it is used up, waiting does not help.
 */
export function agentNotifyDecision(run: Pick<Run, "agentNotifyCount" | "agentNotifiedAt">, now: Date): AgentNotifyDecision {
  if (run.agentNotifyCount >= RUN_NOTIFY_TOTAL) return { allowed: false, reason: "limit_reached" };
  if (run.agentNotifiedAt) {
    const waited = (now.getTime() - run.agentNotifiedAt.getTime()) / 1000;
    if (waited < RUN_NOTIFY_GAP_SECONDS) {
      return { allowed: false, reason: "too_soon", retryAfterSeconds: Math.max(1, Math.ceil(RUN_NOTIFY_GAP_SECONDS - waited)) };
    }
  }
  return { allowed: true };
}

/** What happened, as far as a notification is concerned. */
export type RunNotice =
  | { kind: "status"; status: "waiting" | "done" | "failed" | "stopped"; summary: string | null }
  | { kind: "event"; level: RunEventLevel; message: string };

/** `waiting` and `failed` want someone now; the push service is asked to deliver those promptly. */
export function runNoticeIsUrgent(notice: RunNotice) {
  return notice.kind === "status" && (notice.status === "waiting" || notice.status === "failed");
}

// Counted in characters, not UTF-16 units, so an emoji is never cut in half.
const clip = (text: string, max: number) => {
  const characters = Array.from(text);
  return characters.length > max ? `${characters.slice(0, max - 1).join("")}…` : text;
};
// Control characters have no place in a notification. The body keeps its line breaks.
const singleLine = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
const multiLine = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").trim();

const STATUS_NOTICE = {
  waiting: ["Waiting", "The agent is waiting. Open the run to see what it needs."],
  done: ["Done", "The run finished."],
  failed: ["Failed", "The run failed. Open the run to see what happened."],
  stopped: ["Stopped", "The agent stopped the run."],
} as const;
const EVENT_NOTICE: Record<RunEventLevel, string> = { info: "Update", action: "Update", warn: "Warning", error: "Error" };

export type RunPushPayload = { kind: "run"; runId: string; title: string; body: string };

/**
 * What travels through the push service for one notice: the run id (so a click can open /r/{id}) and the two lines
 * the notification shows, nothing else. The title is what happened plus the run's title; the body is the agent's
 * summary or the log entry. Both are plain text, cut to a length every push service accepts.
 */
export function runPushPayload(run: Pick<Run, "id" | "title">, notice: RunNotice): RunPushPayload {
  let what: string;
  let text: string | null;
  let fallback = "";
  if (notice.kind === "status") {
    [what, fallback] = STATUS_NOTICE[notice.status];
    text = notice.summary;
  } else {
    what = EVENT_NOTICE[notice.level];
    text = notice.message;
  }
  return {
    kind: "run",
    runId: run.id,
    title: clip(`${what}: ${singleLine(run.title)}`, 130),
    body: clip((text && multiLine(text)) || fallback, 200),
  };
}
