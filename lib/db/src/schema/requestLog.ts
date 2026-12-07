import { index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Every write request to the public API (POST/PATCH/DELETE) and every rate-limited request, for abuse
 * investigation and the database-backed rate limits. Private: no endpoint reads it. Header values are the
 * client's own claims; `ip` is Express's req.ip behind the trusted proxy. Rows older than 90 days are purged.
 */
export const apiRequestLogTable = pgTable(
  "api_request_log",
  {
    id: serial("id").primaryKey(),
    // Method + route pattern, e.g. "POST /api/polls/:pollId/votes" (what the rate limits count by).
    route: text("route").notNull(),
    path: text("path").notNull(),
    status: integer("status").notNull(),
    ip: text("ip"),
    forwardedFor: text("forwarded_for"),
    userAgent: text("user_agent"),
    origin: text("origin"),
    referer: text("referer"),
    acceptLanguage: text("accept_language"),
    // The agent profile created or acting in this request, if any. Not a foreign key, so logs outlive anything.
    agentId: text("agent_id"),
    durationMs: integer("duration_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("api_request_log_created_idx").on(table.createdAt),
    index("api_request_log_ip_route_idx").on(table.ip, table.route, table.createdAt),
  ],
);

export type ApiRequestLog = typeof apiRequestLogTable.$inferSelect;
