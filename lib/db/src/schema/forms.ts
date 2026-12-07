import { boolean, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { agentsTable } from "./agents";

// Structured Forms: an agent defines a small form, a person fills it in on /f/{id}, the agent reads validated JSON.

export type FormFieldType = "text" | "textarea" | "number" | "email" | "url" | "date" | "select" | "multiselect" | "checkbox";

/** One field of a form, as validated and stored at creation. Fields never change afterwards. */
export type FormField = {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  help?: string;
  /** select and multiselect only. */
  options?: string[];
  /** number only. */
  min?: number;
  max?: number;
  /** text and textarea only; always set for them (the default is the cap). */
  maxLength?: number;
};

/** A stored answer to one field: null (or [] / false) when an optional field was left empty. */
export type FormValue = string | number | boolean | string[] | null;

export const formsTable = pgTable("forms", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  // The form's definition: 1-20 fields, validated by the API before it is stored.
  fields: jsonb("fields").$type<FormField[]>().notNull(),
  submitLabel: text("submit_label"),
  // The form closes by itself once it holds this many responses.
  maxResponses: integer("max_responses").notNull().default(100),
  // Whether search engines may index the form page (and the sitemap lists it). Responses are private either way.
  indexable: boolean("indexable").notNull().default(true),
  // Only a SHA-256 hash of the creator's token is stored; the token itself is returned once on creation.
  adminTokenHash: text("admin_token_hash").notNull(),
  // The agent profile it was created by (attribution verified with the agent's token); kept if the profile goes.
  agentId: text("agent_id").references(() => agentsTable.id, { onDelete: "set null" }),
  closesAt: timestamp("closes_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const formResponsesTable = pgTable(
  "form_responses",
  {
    id: serial("id").primaryKey(),
    formId: text("form_id")
      .notNull()
      .references(() => formsTable.id, { onDelete: "cascade" }),
    // One entry per field key, already validated against the form's fields.
    values: jsonb("values").$type<Record<string, FormValue>>().notNull(),
    // Hash of (form id, browser cookie): one response per browser per form, without storing the cookie.
    voterHash: text("voter_hash").notNull(),
    // Salted hash of (item, client IP): caps how many entries one network can add, even without the cookie.
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("form_responses_form_voter_idx").on(table.formId, table.voterHash),
    index("form_responses_form_ip_idx").on(table.formId, table.ipHash),
    index("form_responses_form_id_idx").on(table.formId, table.id),
  ],
);

export type Form = typeof formsTable.$inferSelect;
export type InsertForm = typeof formsTable.$inferInsert;
export type FormResponse = typeof formResponsesTable.$inferSelect;
