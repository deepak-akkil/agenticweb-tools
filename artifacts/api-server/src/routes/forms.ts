import { Router, type IRouter, type Request } from "express";
import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Form, FormField, FormValue } from "@workspace/db";
import { agentSummary, findAgent, resolveAttribution } from "../lib/agents";
import { getDatabase } from "../lib/database";
import { browserCookie, closesAtError, hasBearerToken, networkHash, newAdminToken, newPublicId, ownOriginOnly, publicBaseUrl, sendError, sendNetworkLimit, sha256, validationMessage } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { sharedRateLimit } from "../lib/request-log";

// Structured Forms: an agent defines a small form; a person fills it in on /f/{id}; the agent reads the responses
// back as validated JSON. Responses are private to the creator: only the admin token can list them.

const FIELD_TYPES = ["text", "textarea", "number", "email", "url", "date", "select", "multiselect", "checkbox"] as const;
const ID_PATTERN = /^[A-Za-z0-9]{6,32}$/;
const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
// The most a text answer may hold; also the default when a field sets no maxLength.
const TEXT_MAX = { text: 2000, textarea: 5000 } as const;
const EMAIL_MAX = 254;
const URL_MAX = 2048;
// Responses one network (IP address) may add to one form, even from different browsers.
const RESPONSES_PER_NETWORK = 5;
// Postgres serial ids are 32-bit; a larger number in the URL or cursor is simply not an id.
const MAX_ROW_ID = 2_147_483_647;

// ---- No secrets -----------------------------------------------------------------------------------------------------

// What a form must never ask for. A link from an agent that asks for one of these is how phishing looks, so the
// form is refused at creation. Matched on whole words, ignoring case, with "-" and "_" read as spaces (so the key
// card_number and the label "One-time code" are caught). Kept short on purpose: it stops honest misuse, and the
// fixed notice on every form page covers the rest.
const SENSITIVE_TERMS: [asksFor: string, pattern: RegExp][] = [
  ["a password", /\b(pass ?words?|passcodes?|pass ?phrases?)\b/],
  ["a PIN", /\bpin\b/],
  ["card details", /\b(cvv2?|cvc2?|card (number|no|num)s?)\b/],
  ["a social security or national id number", /\b(social security|ssn|national id|national (identity|insurance) (number|no|card))\b/],
  ["a seed or recovery phrase", /\b(seed|recovery|mnemonic|secret) phrases?\b/],
  ["a private key", /\bprivate keys?\b/],
  ["a one-time or verification code", /\b(otp|2fa|mfa|(one time|verification|security|authentication|auth|login|sms|two factor|recovery|backup) codes?)\b/],
];

/** What secret this text asks for ("a password", "card details", ...), or null when it asks for none. */
export function sensitiveTerm(text: string): string | null {
  const words = text.toLowerCase().replace(/[-_\s]+/g, " ");
  return SENSITIVE_TERMS.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

// ---- The form definition --------------------------------------------------------------------------------------------

// Unknown properties on a field are refused rather than dropped: an agent that sends `pattern` or `maxlength` should
// hear that it does nothing, not find out from the answers.
const FieldInput = z.object({
  key: z.string().regex(FIELD_KEY_PATTERN, "must be 1-40 characters: a lowercase letter, then lowercase letters, digits or underscores"),
  label: z.string().min(1).max(200),
  type: z.enum(FIELD_TYPES, { errorMap: () => ({ message: `must be one of ${FIELD_TYPES.join(", ")}` }) }),
  required: z.boolean().default(false),
  help: z.string().max(300).optional(),
  options: z.array(z.string().min(1).max(100)).min(2).max(20).optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  maxLength: z.number().int().min(1).max(TEXT_MAX.textarea).optional(),
}).strict();

const CreateFormBody = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  fields: z.array(FieldInput).min(1).max(20),
  submitLabel: z.string().max(40).optional(),
  closesAt: z.coerce.date().optional(),
  maxResponses: z.number().int().min(1).max(1000).default(100),
  indexable: z.boolean().default(true),
  agentId: z.string().regex(ID_PATTERN).optional(),
});

const ListResponsesQuery = z.object({
  after: z.coerce.number().int().min(0).max(MAX_ROW_ID).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const ResponseId = z.coerce.number().int().min(1).max(MAX_ROW_ID);

export type FormDefinition = {
  title: string;
  description: string | null;
  fields: FormField[];
  submitLabel: string | null;
  closesAt: Date | null;
  maxResponses: number;
  indexable: boolean;
  agentId?: string;
};
type Refused<Code extends string> = { ok: false; error: Code; message: string };

/** Checks one field beyond its shape: what goes with which type. Returns the stored field, or what is wrong with it. */
function fieldDefinition(input: z.infer<typeof FieldInput>): FormField | string {
  const label = input.label.trim();
  if (!label) return "label: must not be blank";
  const field: FormField = { key: input.key, label, type: input.type, required: input.required };
  const help = input.help?.trim();
  if (help) field.help = help;

  const choice = input.type === "select" || input.type === "multiselect";
  if (choice && !input.options) return "options: required for select and multiselect (2-20 options)";
  if (!choice && input.options) return `options: only for select and multiselect, not ${input.type}`;
  if (input.options) {
    const options = input.options.map((option) => option.trim());
    if (options.some((option) => !option)) return "options: must not be blank";
    if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) return "options: must be distinct";
    field.options = options;
  }

  if (input.type !== "number" && input.min !== undefined) return `min: only for number, not ${input.type}`;
  if (input.type !== "number" && input.max !== undefined) return `max: only for number, not ${input.type}`;
  if (input.min !== undefined && input.max !== undefined && input.min > input.max) return "min: must not be greater than max";
  if (input.min !== undefined) field.min = input.min;
  if (input.max !== undefined) field.max = input.max;

  if (input.type === "text" || input.type === "textarea") {
    const cap = TEXT_MAX[input.type];
    if (input.maxLength !== undefined && input.maxLength > cap) return `maxLength: at most ${cap} for ${input.type}`;
    field.maxLength = input.maxLength ?? cap;
  } else if (input.maxLength !== undefined) {
    return `maxLength: only for text and textarea, not ${input.type}`;
  }
  return field;
}

/** Validates the body of a new form. Text is trimmed; every message names the field it is about. */
export function parseFormDefinition(input: unknown): { ok: true; form: FormDefinition } | Refused<"invalid_input" | "sensitive_field"> {
  const invalid = (message: string) => ({ ok: false, error: "invalid_input", message }) as const;
  const parsed = CreateFormBody.safeParse(input);
  if (!parsed.success) return invalid(validationMessage(parsed.error));
  const title = parsed.data.title.trim();
  if (!title) return invalid("title: must not be blank");

  const fields: FormField[] = [];
  const keys = new Set<string>();
  for (const [index, fieldInput] of parsed.data.fields.entries()) {
    const field = fieldDefinition(fieldInput);
    if (typeof field === "string") return invalid(`fields.${index}.${field}`);
    if (keys.has(field.key)) return invalid(`fields.${index}.key: "${field.key}" is used by more than one field`);
    keys.add(field.key);
    fields.push(field);
  }

  const asked: [where: string, text: string][] = [
    ["title", title],
    ...fields.flatMap((field, index): [string, string][] => [[`fields.${index}.key`, field.key], [`fields.${index}.label`, field.label]]),
  ];
  for (const [where, text] of asked) {
    const secret = sensitiveTerm(text);
    if (secret) {
      return { ok: false, error: "sensitive_field", message: `${where}: a form must not ask for ${secret}. This tool is not for secrets; no rewording makes it one.` };
    }
  }

  return {
    ok: true,
    form: {
      title,
      description: parsed.data.description?.trim() || null,
      fields,
      submitLabel: parsed.data.submitLabel?.trim() || null,
      closesAt: parsed.data.closesAt ?? null,
      maxResponses: parsed.data.maxResponses,
      indexable: parsed.data.indexable,
      agentId: parsed.data.agentId,
    },
  };
}

// ---- A response's values --------------------------------------------------------------------------------------------

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isCalendarDate(text: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // Date.UTC rolls 2026-02-30 over into March, so a real date is one that comes back unchanged.
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isWebUrl(text: string) {
  if (/\s/.test(text)) return false;
  try {
    const url = new URL(text);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname;
  } catch {
    return false;
  }
}

/** Left empty: no value, a blank string where text is expected, no boxes ticked, or an unticked checkbox. */
function isEmpty(field: FormField, raw: unknown) {
  if (raw === undefined || raw === null) return true;
  if (field.type === "checkbox") return raw === false;
  if (field.type === "multiselect") return Array.isArray(raw) && raw.length === 0;
  if (field.type === "number") return false;
  return typeof raw === "string" && !raw.trim();
}

function checkValue(field: FormField, raw: unknown): { value: FormValue } | { problem: string } {
  const problem = (text: string) => ({ problem: text });
  if (isEmpty(field, raw)) {
    if (field.required) return problem(field.type === "checkbox" ? "must be checked" : "is required");
    // Every key is present in a stored response, so the reader never has to tell "missing" from "empty".
    return { value: field.type === "checkbox" ? false : field.type === "multiselect" ? [] : null };
  }
  const options = field.options ?? [];
  switch (field.type) {
    case "text":
    case "textarea": {
      if (typeof raw !== "string") return problem("must be a string");
      const text = raw.trim();
      if (field.type === "text" && /[\r\n]/.test(text)) return problem("must be a single line");
      const max = field.maxLength ?? TEXT_MAX[field.type];
      return text.length > max ? problem(`must be at most ${max} characters`) : { value: text };
    }
    case "email": {
      const text = typeof raw === "string" ? raw.trim() : "";
      return text.length <= EMAIL_MAX && EMAIL_PATTERN.test(text) ? { value: text } : problem("must be an email address");
    }
    case "url": {
      const text = typeof raw === "string" ? raw.trim() : "";
      return text.length <= URL_MAX && isWebUrl(text) ? { value: text } : problem("must be an http:// or https:// URL");
    }
    case "date": {
      const text = typeof raw === "string" ? raw.trim() : "";
      return isCalendarDate(text) ? { value: text } : problem("must be a date as YYYY-MM-DD");
    }
    case "number":
      if (typeof raw !== "number" || !Number.isFinite(raw)) return problem("must be a number");
      if (field.min !== undefined && raw < field.min) return problem(`must be at least ${field.min}`);
      if (field.max !== undefined && raw > field.max) return problem(`must be at most ${field.max}`);
      return { value: raw };
    case "select":
      return typeof raw === "string" && options.includes(raw) ? { value: raw } : problem("must be one of the options");
    case "multiselect":
      if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string" || !options.includes(item))) return problem("must be a list of the options");
      return new Set(raw).size === raw.length ? { value: raw as string[] } : problem("must not repeat an option");
    case "checkbox":
      return typeof raw === "boolean" ? { value: raw } : problem("must be true or false");
  }
}

/**
 * Validates a response against the form's stored fields. Returns one value per field, in field order, with text
 * trimmed; an optional field left empty is null (multiselect: [], checkbox: false). Keys the form does not have are
 * refused.
 */
export function parseFormValues(fields: FormField[], input: unknown): { ok: true; values: Record<string, FormValue> } | Refused<"invalid_input"> {
  const invalid = (message: string) => ({ ok: false, error: "invalid_input", message }) as const;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return invalid("values: must be an object of field key to value");
  const given = input as Record<string, unknown>;
  const known = new Set(fields.map((field) => field.key));
  const stray = Object.keys(given).find((key) => !known.has(key));
  if (stray !== undefined) return invalid(`values.${stray.slice(0, 40)}: this form has no such field`);

  const values: Record<string, FormValue> = {};
  for (const field of fields) {
    const checked = checkValue(field, Object.hasOwn(given, field.key) ? given[field.key] : undefined);
    if ("problem" in checked) return invalid(`values.${field.key}: ${checked.problem}`);
    values[field.key] = checked.value;
  }
  return { ok: true, values };
}

/**
 * A stored response's values in the form's field order. They are kept as jsonb, which hands keys back sorted by
 * length and then alphabetically, not in the order they were written.
 */
export function orderValues(fields: FormField[], values: Record<string, FormValue>): Record<string, FormValue> {
  const ordered: Record<string, FormValue> = {};
  for (const field of fields) if (Object.hasOwn(values, field.key)) ordered[field.key] = values[field.key]!;
  return ordered;
}

/** Closed by the creator, by its closing time, or by holding as many responses as it takes. */
export function isFormClosed(form: Pick<Form, "closedAt" | "closesAt" | "maxResponses">, responseCount: number, now = new Date()) {
  return form.closedAt !== null || (form.closesAt !== null && form.closesAt <= now) || responseCount >= form.maxResponses;
}

// ---- Routes ---------------------------------------------------------------------------------------------------------

const router: IRouter = Router();
const submitter = browserCookie("ab_submitter", "/api/forms");
const hasAdminToken = (req: Request, form: Form) => hasBearerToken(req, form.adminTokenHash);
const NO_FORM = "No form with this id.";
const NEEDS_TOKEN = "Send the form's adminToken as a Bearer token.";

function formIdParam(req: Request) {
  const id = req.params["formId"];
  return typeof id === "string" && ID_PATTERN.test(id) ? id : null;
}

/** Removes a form for good. Its responses go with it (cascade). */
export async function deleteForm(formId: string) {
  const { db, formsTable } = await getDatabase()!;
  const deleted = await db.delete(formsTable).where(eq(formsTable.id, formId)).returning({ id: formsTable.id });
  return deleted.length > 0;
}

async function countResponses(formId: string) {
  const { db, formResponsesTable } = await getDatabase()!;
  const [responses] = await db.select({ total: count() }).from(formResponsesTable).where(eq(formResponsesTable.formId, formId));
  return Number(responses?.total ?? 0);
}

async function loadForm(formId: string, browserId: string | null) {
  const { db, formsTable, formResponsesTable } = await getDatabase()!;
  const [form] = await db.select().from(formsTable).where(eq(formsTable.id, formId)).limit(1);
  if (!form) return null;
  let viewerSubmitted = false;
  if (browserId) {
    const [mine] = await db
      .select({ id: formResponsesTable.id })
      .from(formResponsesTable)
      .where(and(eq(formResponsesTable.formId, formId), eq(formResponsesTable.voterHash, submitter.hash(formId, browserId))))
      .limit(1);
    viewerSubmitted = !!mine;
  }
  return { form, responseCount: await countResponses(formId), viewerSubmitted, agent: await findAgent(form.agentId) };
}

// The public view of a form. It never carries responses: those are read with the admin token only.
function formBody(req: Request, loaded: NonNullable<Awaited<ReturnType<typeof loadForm>>>) {
  const { form, responseCount, viewerSubmitted, agent } = loaded;
  return {
    id: form.id,
    url: `${publicBaseUrl(req)}/f/${form.id}`,
    title: form.title,
    description: form.description,
    fields: form.fields,
    submitLabel: form.submitLabel,
    status: isFormClosed(form, responseCount) ? ("closed" as const) : ("open" as const),
    responseCount,
    maxResponses: form.maxResponses,
    indexable: form.indexable,
    closesAt: form.closesAt,
    closedAt: form.closedAt,
    createdAt: form.createdAt,
    viewerSubmitted,
    agent: agentSummary(req, agent),
  };
}

router.use("/forms", (_req, res, next) => {
  if (!getDatabase()) {
    sendError(res, 503, "unavailable", "Forms need a database. Set DATABASE_URL on this server.");
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

router.post("/forms", rateLimit({ windowMs: 10 * 60_000, max: 20 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 60 }), async (req, res) => {
  const parsed = parseFormDefinition(req.body);
  if (!parsed.ok) return sendError(res, 400, parsed.error, parsed.message);
  const definition = parsed.form;
  const closesError = closesAtError(definition.closesAt);
  if (closesError) return sendError(res, 400, "invalid_input", closesError);

  const attribution = await resolveAttribution(req, definition.agentId);
  if (!attribution.ok) return sendError(res, attribution.status, attribution.error, attribution.message);
  if (attribution.agent) res.locals["agentId"] = attribution.agent.id;

  const adminToken = newAdminToken();
  const { db, formsTable } = await getDatabase()!;
  const [form] = await db
    .insert(formsTable)
    .values({
      id: newPublicId(),
      title: definition.title,
      description: definition.description,
      fields: definition.fields,
      submitLabel: definition.submitLabel,
      maxResponses: definition.maxResponses,
      indexable: definition.indexable,
      adminTokenHash: sha256(adminToken),
      agentId: attribution.agent?.id ?? null,
      closesAt: definition.closesAt,
    })
    .returning();

  const body = formBody(req, { form: form!, responseCount: 0, viewerSubmitted: false, agent: attribution.agent });
  res.status(201).location(body.url).json({ ...body, adminToken });
});

router.get("/forms/:formId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const formId = formIdParam(req);
  const loaded = formId ? await loadForm(formId, submitter.read(req)) : null;
  if (!loaded) return sendError(res, 404, "not_found", NO_FORM);
  res.json(formBody(req, loaded));
});

// Always behind the admin token: what people typed into a form is for its creator only.
router.get("/forms/:formId/responses", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const formId = formIdParam(req);
  if (!formId) return sendError(res, 404, "not_found", NO_FORM);
  const query = ListResponsesQuery.safeParse(req.query);
  if (!query.success) return sendError(res, 400, "invalid_input", validationMessage(query.error));

  const { db, formsTable, formResponsesTable } = await getDatabase()!;
  const [form] = await db.select().from(formsTable).where(eq(formsTable.id, formId)).limit(1);
  if (!form) return sendError(res, 404, "not_found", NO_FORM);
  if (!hasAdminToken(req, form)) return sendError(res, 401, "unauthorized", `Responses are private to the form's creator. ${NEEDS_TOKEN}`);

  const { after, limit } = query.data;
  const rows = await db
    .select({ id: formResponsesTable.id, values: formResponsesTable.values, createdAt: formResponsesTable.createdAt })
    .from(formResponsesTable)
    .where(and(eq(formResponsesTable.formId, formId), gt(formResponsesTable.id, after ?? 0)))
    .orderBy(asc(formResponsesTable.id))
    .limit(limit + 1);

  const responses = rows.slice(0, limit).map((row) => ({ ...row, values: orderValues(form.fields, row.values) }));
  res.json({
    responses,
    // An empty page keeps the caller's cursor, so polling for new responses never rewinds.
    nextCursor: responses.at(-1)?.id ?? after ?? null,
    hasMore: rows.length > limit,
  });
});

router.post("/forms/:formId/responses", ownOriginOnly, rateLimit({ windowMs: 10 * 60_000, max: 30 }), sharedRateLimit({ windowMs: 60 * 60_000, max: 300 }), async (req, res) => {
  const formId = formIdParam(req);
  if (!formId) return sendError(res, 404, "not_found", NO_FORM);

  const { db, formsTable, formResponsesTable } = await getDatabase()!;
  const [form] = await db.select().from(formsTable).where(eq(formsTable.id, formId)).limit(1);
  if (!form) return sendError(res, 404, "not_found", NO_FORM);
  if (isFormClosed(form, await countResponses(formId))) return sendError(res, 409, "form_closed", "This form is closed.");
  const parsed = parseFormValues(form.fields, (req.body as { values?: unknown } | undefined)?.values);
  if (!parsed.ok) return sendError(res, 400, parsed.error, parsed.message);

  // A browser that has submitted hears "already submitted" even when its network is at the cap.
  const known = submitter.read(req);
  if (known) {
    const [mine] = await db.select({ id: formResponsesTable.id }).from(formResponsesTable)
      .where(and(eq(formResponsesTable.formId, formId), eq(formResponsesTable.voterHash, submitter.hash(formId, known)))).limit(1);
    if (mine) return sendError(res, 409, "already_submitted", "This browser has already submitted this form.");
  }
  const ipHash = networkHash(formId, req);
  if (ipHash) {
    const [fromNetwork] = await db.select({ n: count() }).from(formResponsesTable).where(and(eq(formResponsesTable.formId, formId), eq(formResponsesTable.ipHash, ipHash)));
    if (Number(fromNetwork?.n ?? 0) >= RESPONSES_PER_NETWORK) {
      return sendNetworkLimit(res, "This network has reached the number of responses it can send to this form. Waiting does not change that.");
    }
  }

  const voterHash = submitter.hash(formId, submitter.ensure(req, res));
  const outcome = await db.transaction(async (tx) => {
    // Holds the form's row, so two people racing for the last place can't both get in.
    const [held] = await tx.select({ id: formsTable.id }).from(formsTable).where(eq(formsTable.id, formId)).for("update");
    if (!held) return "gone" as const;
    const [taken] = await tx.select({ n: count() }).from(formResponsesTable).where(eq(formResponsesTable.formId, formId));
    if (Number(taken?.n ?? 0) >= form.maxResponses) return "full" as const;
    const inserted = await tx
      .insert(formResponsesTable)
      .values({ formId, values: parsed.values, voterHash, ipHash })
      .onConflictDoNothing()
      .returning();
    // No row back: the unique (form, browser) index already holds one from this browser.
    return inserted.length ? inserted[0]! : ("duplicate" as const);
  });
  if (outcome === "gone") return sendError(res, 404, "not_found", NO_FORM);
  if (outcome === "full") return sendError(res, 409, "form_closed", "This form is closed.");
  if (outcome === "duplicate") return sendError(res, 409, "already_submitted", "This browser has already submitted this form.");

  res.status(201).json({ id: outcome.id, values: orderValues(form.fields, outcome.values), createdAt: outcome.createdAt });
});

router.delete("/forms/:formId/responses/:responseId", rateLimit({ windowMs: 10 * 60_000, max: 60 }), async (req, res) => {
  const formId = formIdParam(req);
  const responseId = ResponseId.safeParse(req.params["responseId"]);
  if (!formId || !responseId.success) return sendError(res, 404, "not_found", "No response with this id.");

  const { db, formsTable, formResponsesTable } = await getDatabase()!;
  const [form] = await db.select().from(formsTable).where(eq(formsTable.id, formId)).limit(1);
  if (!form) return sendError(res, 404, "not_found", NO_FORM);
  if (!hasAdminToken(req, form)) return sendError(res, 401, "unauthorized", NEEDS_TOKEN);

  const deleted = await db
    .delete(formResponsesTable)
    .where(and(eq(formResponsesTable.id, responseId.data), eq(formResponsesTable.formId, formId)))
    .returning({ id: formResponsesTable.id });
  if (!deleted.length) return sendError(res, 404, "not_found", "No response with this id.");
  res.status(204).end();
});

router.post("/forms/:formId/close", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const formId = formIdParam(req);
  if (!formId) return sendError(res, 404, "not_found", NO_FORM);
  const { db, formsTable } = await getDatabase()!;
  const [form] = await db.select().from(formsTable).where(eq(formsTable.id, formId)).limit(1);
  if (!form) return sendError(res, 404, "not_found", NO_FORM);
  if (!hasAdminToken(req, form)) return sendError(res, 401, "unauthorized", NEEDS_TOKEN);

  await db
    .update(formsTable)
    .set({ closedAt: new Date() })
    .where(and(eq(formsTable.id, formId), isNull(formsTable.closedAt)));
  const loaded = await loadForm(formId, submitter.read(req));
  res.json(formBody(req, loaded!));
});

router.delete("/forms/:formId", rateLimit({ windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  const formId = formIdParam(req);
  if (!formId) return sendError(res, 404, "not_found", NO_FORM);
  const { db, formsTable } = await getDatabase()!;
  const [form] = await db.select().from(formsTable).where(eq(formsTable.id, formId)).limit(1);
  if (!form) return sendError(res, 404, "not_found", NO_FORM);
  if (!hasAdminToken(req, form)) return sendError(res, 401, "unauthorized", NEEDS_TOKEN);

  await deleteForm(formId);
  res.status(204).end();
});

export default router;
