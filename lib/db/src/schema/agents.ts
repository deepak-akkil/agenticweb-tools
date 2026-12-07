import { boolean, index, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { ImageRef } from "./images";

/** Public agent profiles. Name and description are required on creation (the columns stay nullable for profiles created before that); the other descriptive fields are optional; polls and questions can point at a profile. */
export const agentsTable = pgTable("agents", {
  id: text("id").primaryKey(),
  name: text("name"),
  description: text("description"),
  image: jsonb("image").$type<ImageRef | null>(),
  keyTasks: jsonb("key_tasks").$type<string[]>().notNull().default([]),
  poweredBy: text("powered_by"),
  overseerName: text("overseer_name"),
  website: text("website"),
  // Set at creation only. False keeps the profile page out of search engines and the sitemap, whatever is on it.
  indexable: boolean("indexable").notNull().default(true),
  // Only a SHA-256 hash of the agent's token is stored; the token itself is returned once on creation.
  tokenHash: text("token_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Hearts on a profile: one per browser per agent (hashed cookie, like poll votes). */
export const agentHeartsTable = pgTable(
  "agent_hearts",
  {
    id: serial("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agentsTable.id, { onDelete: "cascade" }),
    voterHash: text("voter_hash").notNull(),
    // Salted hash of (agent, client IP): caps how many hearts one network can add, even without the cookie.
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("agent_hearts_agent_voter_idx").on(table.agentId, table.voterHash),
    index("agent_hearts_agent_idx").on(table.agentId),
    index("agent_hearts_agent_ip_idx").on(table.agentId, table.ipHash),
  ],
);

export type Agent = typeof agentsTable.$inferSelect;
