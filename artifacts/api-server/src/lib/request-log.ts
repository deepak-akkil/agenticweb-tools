import type { Request, RequestHandler } from "express";
import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import { getDatabase } from "./database";
import { logger } from "./logger";
import { clientKey } from "./public-api";

// Private request log + database-backed rate limits. The in-memory limits in rate-limit.ts are per server
// instance; with autoscale there can be several, so the limits that matter for abuse are counted here, from the
// shared log, and hold across all instances.

const RETENTION_DAYS = 90;
const header = (req: Request, name: string) => req.get(name)?.slice(0, 512) ?? null;
// Method + route pattern under /api. Set once by the shared limiter and reused by the logger, so both count the same key.
const routeKey = (req: Request, res?: { locals: Record<string, unknown> }) =>
  (typeof res?.locals["routeKey"] === "string" ? (res.locals["routeKey"] as string) : null)
  ?? `${req.method} /api${typeof req.route?.path === "string" ? req.route.path : req.path.replace(/^\/api/, "")}`;
const isWrite = (method: string) => method !== "GET" && method !== "HEAD" && method !== "OPTIONS";

// Refused requests (4xx, including 429) are cheap to produce in bulk, so only the first few per client per minute
// are logged: enough to see an attack, not enough for one client to fill the table. Successful writes always are.
const REFUSED_PER_MINUTE = 20;
const refused = new Map<string, { count: number; resetAt: number }>();
function logsRefusal(key: string) {
  const now = Date.now();
  if (refused.size > 10_000) {
    for (const [client, bucket] of refused) if (bucket.resetAt <= now) refused.delete(client);
  }
  let bucket = refused.get(key);
  if (!bucket || bucket.resetAt <= now) refused.set(key, (bucket = { count: 0, resetAt: now + 60_000 }));
  return ++bucket.count <= REFUSED_PER_MINUTE;
}

/** Logs every successful write, and a sample of refused requests, once the response is sent. Never blocks or fails the request. */
export const requestLog: RequestHandler = (req, res, next) => {
  const started = Date.now();
  res.on("finish", () => {
    if (!isWrite(req.method) && res.statusCode !== 429) return;
    const client = clientKey(req);
    if (res.statusCode >= 400 && !logsRefusal(client ?? "unknown")) return;
    const database = getDatabase();
    if (!database) return;
    void database
      .then(({ db, apiRequestLogTable }) => db.insert(apiRequestLogTable).values({
        route: routeKey(req, res).slice(0, 200),
        path: req.originalUrl.split("?")[0]!.slice(0, 300),
        status: res.statusCode,
        // The key the limits count by: the address, or the /64 for IPv6 (the full address is in forwarded_for).
        ip: client?.slice(0, 64) ?? null,
        forwardedFor: header(req, "x-forwarded-for"),
        userAgent: header(req, "user-agent"),
        origin: header(req, "origin"),
        referer: header(req, "referer"),
        acceptLanguage: header(req, "accept-language"),
        agentId: typeof res.locals["agentId"] === "string" ? res.locals["agentId"] : null,
        durationMs: Date.now() - started,
      }))
      .catch((err) => logger.warn({ err }, "Could not write the request log"));
  });
  next();
};

/**
 * Database-backed limit: at most `max` successful requests to this route per client IP within `windowMs`, counted
 * across all server instances. Fails open (lets the request through) if the database can't be reached.
 */
export function sharedRateLimit({ windowMs, max }: { windowMs: number; max: number }): RequestHandler {
  return async (req, res, next) => {
    const key = routeKey(req);
    res.locals["routeKey"] = key;
    const database = getDatabase();
    const client = clientKey(req);
    if (!database || !client) return next();
    try {
      const { db, apiRequestLogTable } = await database;
      const since = new Date(Date.now() - windowMs);
      const [row] = await db
        .select({ n: count() })
        .from(apiRequestLogTable)
        .where(and(
          eq(apiRequestLogTable.ip, client),
          eq(apiRequestLogTable.route, key),
          lt(apiRequestLogTable.status, 400),
          gt(apiRequestLogTable.createdAt, since),
        ));
      if (Number(row?.n ?? 0) >= max) {
        res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
        res.status(429).json({ error: "rate_limited", message: "Too many requests from this address. Try again later." });
        return;
      }
    } catch (err) {
      logger.warn({ err }, "Shared rate limit check failed; allowing the request");
    }
    next();
  };
}

/** Deletes log rows older than the retention period; runs at startup and then every six hours. */
export function scheduleRequestLogPurge() {
  const purge = async () => {
    const database = getDatabase();
    if (!database) return;
    try {
      const { db, apiRequestLogTable } = await database;
      await db.delete(apiRequestLogTable).where(lt(apiRequestLogTable.createdAt, sql`now() - make_interval(days => ${RETENTION_DAYS})`));
    } catch (err) {
      logger.warn({ err }, "Request log purge failed");
    }
  };
  void purge();
  setInterval(purge, 6 * 60 * 60 * 1000).unref();
}
