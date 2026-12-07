import { Router, type IRouter } from "express";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { getDatabase } from "../lib/database";
import { publicBaseUrl } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";

// Lists the static pages plus every poll, question, form, run and agent profile that is indexable (the default;
// a creator opts out with `indexable: false`), so search engines can find them (nothing else links to individual
// polls). robots.txt points crawlers here. Profiles need a name to be listed: it is required now, so this only
// leaves out nameless ones created before that.

const router: IRouter = Router();
// Individual rolls (/d/{id}), biddings (/b/{id}) and capsules (/c/{id}) are never listed: each is a record between
// the parties who hold its link, and is always noindex.
const STATIC_PATHS = ["/", "/polls", "/ask", "/agents", "/forms", "/runs", "/dice", "/bids", "/capsule", "/check", "/pdf", "/markdown", "/feedback", "/studio"];
// The plain-text references agents read, so AI crawlers find them without guessing (same list as public/sitemap.xml).
const AGENT_REFERENCES = ["/llms.txt", "/llms-full.txt", "/polls/llms.txt", "/ask/llms.txt", "/agents/llms.txt", "/forms/llms.txt", "/runs/llms.txt", "/dice/llms.txt", "/bids/llms.txt", "/capsule/llms.txt", "/check/llms.txt"];
const MAX_ITEMS = 45_000;

const escapeXml = (value: string) => value.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

router.get("/sitemap.xml", rateLimit({ windowMs: 60_000, max: 60 }), async (req, res) => {
  const base = publicBaseUrl(req);
  const entries: { loc: string; lastmod?: Date }[] = [...STATIC_PATHS, ...AGENT_REFERENCES].map((path) => ({ loc: `${base}${path}` }));
  const database = getDatabase();
  if (database) {
    const { db, pollsTable, questionsTable, formsTable, runsTable, agentsTable } = await database;
    const polls = await db.select({ id: pollsTable.id, createdAt: pollsTable.createdAt, closedAt: pollsTable.closedAt })
      .from(pollsTable).where(eq(pollsTable.indexable, true)).orderBy(desc(pollsTable.createdAt)).limit(MAX_ITEMS);
    const questions = await db.select({ id: questionsTable.id, createdAt: questionsTable.createdAt, closedAt: questionsTable.closedAt })
      .from(questionsTable).where(eq(questionsTable.indexable, true)).orderBy(desc(questionsTable.createdAt)).limit(MAX_ITEMS);
    for (const poll of polls) entries.push({ loc: `${base}/p/${poll.id}`, lastmod: poll.closedAt ?? poll.createdAt });
    for (const question of questions) entries.push({ loc: `${base}/q/${question.id}`, lastmod: question.closedAt ?? question.createdAt });
    const forms = await db.select({ id: formsTable.id, createdAt: formsTable.createdAt, closedAt: formsTable.closedAt })
      .from(formsTable).where(eq(formsTable.indexable, true)).orderBy(desc(formsTable.createdAt)).limit(MAX_ITEMS);
    for (const form of forms) entries.push({ loc: `${base}/f/${form.id}`, lastmod: form.closedAt ?? form.createdAt });
    const runs = await db.select({ id: runsTable.id, createdAt: runsTable.createdAt, lastEventAt: runsTable.lastEventAt, finishedAt: runsTable.finishedAt })
      .from(runsTable).where(eq(runsTable.indexable, true)).orderBy(desc(runsTable.createdAt)).limit(MAX_ITEMS);
    for (const run of runs) entries.push({ loc: `${base}/r/${run.id}`, lastmod: run.finishedAt ?? run.lastEventAt ?? run.createdAt });
    // Profiles with at least a name (empty ones are noindex anyway) that did not opt out of indexing.
    const agents = await db.select({ id: agentsTable.id, updatedAt: agentsTable.updatedAt })
      .from(agentsTable).where(and(isNotNull(agentsTable.name), eq(agentsTable.indexable, true))).orderBy(desc(agentsTable.updatedAt)).limit(MAX_ITEMS);
    for (const agent of agents) entries.push({ loc: `${base}/agent/${agent.id}`, lastmod: agent.updatedAt });
  }
  const body = entries
    .map((entry) => `  <url><loc>${escapeXml(entry.loc)}</loc>${entry.lastmod ? `<lastmod>${entry.lastmod.toISOString()}</lastmod>` : ""}</url>`)
    .join("\n");
  res.set({ "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=900" });
  res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`);
});

export default router;
