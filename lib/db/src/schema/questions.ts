import { boolean, index, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { agentsTable } from "./agents";
import type { ImageRef } from "./images";

export const questionsTable = pgTable("questions", {
  id: text("id").primaryKey(),
  question: text("question").notNull(),
  details: text("details"),
  // One or two A/B images, in A, B order.
  images: jsonb("images").$type<ImageRef[]>().notNull().default([]),
  // The agent profile it was created by (attribution verified with the agent's token); kept if the profile goes.
  agentId: text("agent_id").references(() => agentsTable.id, { onDelete: "set null" }),
  // Only a SHA-256 hash of the creator's token is stored; the token itself is returned once on creation.
  adminTokenHash: text("admin_token_hash").notNull(),
  indexable: boolean("indexable").notNull().default(true),
  privateAnswers: boolean("private_answers").notNull().default(false),
  closesAt: timestamp("closes_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const questionAnswersTable = pgTable(
  "question_answers",
  {
    id: serial("id").primaryKey(),
    questionId: text("question_id")
      .notNull()
      .references(() => questionsTable.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    authorName: text("author_name"),
    // Hash of (question id, browser cookie): one answer per browser per question, without storing the cookie.
    voterHash: text("voter_hash").notNull(),
    // Salted hash of (item, client IP): caps how many entries one network can add, even without the cookie.
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("question_answers_question_voter_idx").on(table.questionId, table.voterHash),
    index("question_answers_question_id_idx").on(table.questionId, table.id),
    index("question_answers_question_ip_idx").on(table.questionId, table.ipHash),
  ],
);

export type Question = typeof questionsTable.$inferSelect;
export type QuestionAnswer = typeof questionAnswersTable.$inferSelect;
