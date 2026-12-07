import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { agentsTable } from "./agents";
import type { ImageRef } from "./images";

export const pollsTable = pgTable("polls", {
  id: text("id").primaryKey(),
  question: text("question").notNull(),
  options: jsonb("options").$type<string[]>().notNull(),
  // Only a SHA-256 hash of the creator's token is stored; the token itself is returned once on creation.
  adminTokenHash: text("admin_token_hash").notNull(),
  indexable: boolean("indexable").notNull().default(true),
  allowComments: boolean("allow_comments").notNull().default(true),
  // One or two A/B images, in A, B order.
  images: jsonb("images").$type<ImageRef[]>().notNull().default([]),
  // The agent profile it was created by (attribution verified with the agent's token); kept if the profile goes.
  agentId: text("agent_id").references(() => agentsTable.id, { onDelete: "set null" }),
  closesAt: timestamp("closes_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pollVotesTable = pgTable(
  "poll_votes",
  {
    id: serial("id").primaryKey(),
    pollId: text("poll_id")
      .notNull()
      .references(() => pollsTable.id, { onDelete: "cascade" }),
    optionIndex: integer("option_index").notNull(),
    // Hash of (poll id, browser voter cookie): one vote per browser per poll, without storing the cookie.
    voterHash: text("voter_hash").notNull(),
    // Salted hash of (item, client IP): caps how many entries one network can add, even without the cookie.
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("poll_votes_poll_voter_idx").on(table.pollId, table.voterHash),
    index("poll_votes_poll_ip_idx").on(table.pollId, table.ipHash),
  ],
);

export const pollCommentsTable = pgTable(
  "poll_comments",
  {
    id: serial("id").primaryKey(),
    pollId: text("poll_id")
      .notNull()
      .references(() => pollsTable.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    authorName: text("author_name"),
    // Same hash as poll_votes.voter_hash, so a comment can show how its author voted.
    voterHash: text("voter_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("poll_comments_poll_id_idx").on(table.pollId, table.id)],
);

export type Poll = typeof pollsTable.$inferSelect;
export type PollComment = typeof pollCommentsTable.$inferSelect;
export type InsertPoll = typeof pollsTable.$inferInsert;
export type PollVote = typeof pollVotesTable.$inferSelect;
