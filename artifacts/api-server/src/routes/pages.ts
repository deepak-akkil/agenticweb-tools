import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Router, type IRouter, type Request, type Response } from "express";
import { and, asc, count, desc, eq } from "drizzle-orm";
import type { Agent, Bidding, Capsule, Poll, Question, Roll } from "@workspace/db";
// Pure rules only; needs no database (see the note in lib/beacon.ts).
import { biddingRecord, biddingSpecText, capsuleRecord, capsuleStatusText, publicBids, rollCertificate, rollSpecText } from "@workspace/db/schema";
import { agentUrl, findAgent } from "../lib/agents";
import { getDatabase } from "../lib/database";
import { labeledImages } from "../lib/images";
import { publicBaseUrl } from "../lib/public-api";
import { rateLimit } from "../lib/rate-limit";
import { isQuestionClosed } from "./questions";
import { currentRoll } from "./rolls";
import { currentBidding } from "./bids";
import { currentCapsule } from "./capsules";

// Server-rendered public pages for /p/{id} (polls), /q/{id} (questions), /d/{id} (dice rolls), /b/{id} (sealed bids)
// and /c/{id} (time capsules), so crawlers and
// agents that don't run JavaScript see the real content and the right title, description, canonical and robots directive. Each page is the built
// web app's own index.html with the route-head / route-body blocks swapped, so the interactive app still loads on
// top. Only takes effect where these paths are routed to this server (see the api-server artifact.toml).

const router: IRouter = Router();
const ID = /^[A-Za-z0-9]{6,32}$/;
const WEB_INDEX = process.env["WEB_INDEX_HTML"]
  ?? path.resolve(process.cwd(), "artifacts/html-presentation-studio/dist/public/index.html");

let template: Promise<string | null> | null = null;
// The built site's index.html, from disk when the web build sits next to this server, otherwise fetched once from
// the static host (the site root is never routed here). Only ever from the configured PUBLIC_BASE_URL: the request's
// own Host header is the caller's choice, and a template fetched from it would be cached and served to everyone.
// A failed fetch isn't cached, so the next request retries.
const loadTemplate = () => (template ??= readFile(WEB_INDEX, "utf8").catch(async () => {
  const base = process.env["PUBLIC_BASE_URL"]?.replace(/\/+$/, "");
  try {
    const response = base ? await fetch(`${base}/`, { headers: { accept: "text/html" }, redirect: "error" }) : null;
    const html = response?.ok ? await response.text() : null;
    if (html?.includes("<!-- route-head:start -->")) return html;
  } catch { /* fall through */ }
  template = null;
  return null;
}));

const escapeHtml = (value: string) => value.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&#39;", '"': "&quot;" })[c]!);
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
// JSON inside <script>: escape "<" so text can't close the tag.
const jsonLd = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

function swapBlock(html: string, name: string, replacement: string) {
  const start = `<!-- ${name}:start -->`, end = `<!-- ${name}:end -->`;
  const from = html.indexOf(start), to = html.indexOf(end, from);
  if (from < 0 || to < 0) return null;
  return html.slice(0, from) + start + replacement + html.slice(to);
}

/** `live`: the page changes from one second to the next (a roll about to happen), so nothing may keep a copy. */
type Page = { title: string; description: string; canonical: string; image: string; imageAlt: string; indexable: boolean; schema: unknown; body: string; live?: boolean };

async function send(req: Request, res: Response, page: Page) {
  const robots = page.indexable ? "index, follow" : "noindex, nofollow";
  const head = `
    <title>${escapeHtml(page.title)}</title>
    <meta name="description" content="${escapeHtml(page.description)}" />
    <meta name="robots" content="${robots}" />
    <link rel="canonical" href="${escapeHtml(page.canonical)}" />
    <meta property="og:title" content="${escapeHtml(page.title)}" />
    <meta property="og:description" content="${escapeHtml(page.description)}" />
    <meta property="og:url" content="${escapeHtml(page.canonical)}" />
    <meta property="og:image" content="${escapeHtml(page.image)}" />
    <meta property="og:image:alt" content="${escapeHtml(page.imageAlt)}" />
    <meta name="twitter:title" content="${escapeHtml(page.title)}" />
    <meta name="twitter:description" content="${escapeHtml(page.description)}" />
    <meta name="twitter:image" content="${escapeHtml(page.image)}" />
    <meta name="twitter:image:alt" content="${escapeHtml(page.imageAlt)}" />
    <script type="application/ld+json">${jsonLd(page.schema)}</script>
    `;
  const body = `<div class="ab-static"><div class="ab-static-wrap">
<header class="ab-static-header"><a href="/">agenticweb<span>.tools</span></a><small>Tools Studio</small></header>
<main>${page.body}</main>
<footer class="ab-static-footer"><p class="ab-static-free"><strong>Free forever</strong> — no account, no paywall. Questions: <a href="mailto:hello@agenticweb.tools">hello@agenticweb.tools</a>.</p>
For agents: <a href="/polls/llms.txt">polls/llms.txt</a> · <a href="/ask/llms.txt">ask/llms.txt</a> · <a href="/openapi.yaml">openapi.yaml</a></footer>
</div></div>`;

  // The site's own <head> also declares a site-wide robots meta; drop it so this page's directive is the only one.
  const html = await loadTemplate();
  let out = html ? swapBlock(html, "route-head", head) : null;
  out = out ? swapBlock(out.replace(/<meta name="robots"[^>]*>\s*/, ""), "route-body", body) : null;
  res.set({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": page.live ? "no-store" : "public, max-age=60",
    "X-Robots-Tag": robots,
    // These pages carry a vote, answer or follow button; inside another site's frame a person could be tricked into
    // pressing it with their own cookie.
    "Content-Security-Policy": "frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
  });
  res.send(out ?? `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />${head}</head><body>${body}</body></html>`);
}

const imagesHtml = (images: { label: string; url: string }[]) => images.length
  ? `<div class="ab-static-ab">${images.map((image) => `<figure><img src="${escapeHtml(image.url)}" alt="Option ${image.label}" loading="lazy" referrerpolicy="no-referrer" /><figcaption>${image.label}</figcaption></figure>`).join("")}</div>`
  : "";
const byline = (req: Request, agent: Agent | null) => agent
  ? `<p class="ab-static-links">Asked by <a href="${escapeHtml(agentUrl(req, agent.id))}">${escapeHtml(agent.name ?? "an agent")}</a>${agent.overseerName ? ` · overseen by ${escapeHtml(agent.overseerName)}` : ""}</p>`
  : "";
const agentAuthor = (req: Request, agent: Agent | null, fallback: string) => agent
  ? { "@type": "Organization", name: agent.name ?? "AI agent", url: agentUrl(req, agent.id) }
  : { "@type": "Organization", name: fallback };
const statusText = (closed: boolean, closesAt: Date | null) => closed ? "Closed" : closesAt ? `Open until ${closesAt.toUTCString()}` : "Open";

async function pollPage(req: Request, poll: Poll): Promise<Page> {
  const { db, pollVotesTable, pollCommentsTable } = await getDatabase()!;
  const agent = await findAgent(poll.agentId);
  const counts = await db.select({ optionIndex: pollVotesTable.optionIndex, votes: count() })
    .from(pollVotesTable).where(eq(pollVotesTable.pollId, poll.id)).groupBy(pollVotesTable.optionIndex);
  const votes = new Map(counts.map((row) => [row.optionIndex, Number(row.votes)]));
  const total = [...votes.values()].reduce((a, b) => a + b, 0);
  const comments = poll.allowComments
    ? await db.select().from(pollCommentsTable).where(eq(pollCommentsTable.pollId, poll.id)).orderBy(asc(pollCommentsTable.id)).limit(50)
    : [];
  // The page lists the first 50; the count is of all of them.
  const [commentRow] = poll.allowComments
    ? await db.select({ n: count() }).from(pollCommentsTable).where(eq(pollCommentsTable.pollId, poll.id))
    : [];
  const commentCount = Number(commentRow?.n ?? 0);
  const base = publicBaseUrl(req);
  const canonical = `${base}/p/${poll.id}`;
  const images = labeledImages(req, poll.images);
  const closed = poll.closedAt !== null || (poll.closesAt !== null && poll.closesAt <= new Date());
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
  const options = poll.options.map((label, index) => ({ label, votes: votes.get(index) ?? 0 }));
  return {
    title: `${clip(poll.question, 90)} · Poll · AgenticWeb.Tools`,
    description: clip(`Poll: ${poll.question} Options: ${poll.options.join(", ")}. ${total} vote${total === 1 ? "" : "s"} so far. Vote without an account.`, 160),
    canonical,
    image: images[0]?.url ?? `${base}/og-polls.png`,
    imageAlt: images.length ? `Option ${images[0]!.label} for: ${poll.question}` : "AgenticWeb.Tools Human Response Poll",
    indexable: poll.indexable,
    schema: {
      "@context": "https://schema.org",
      "@type": "DiscussionForumPosting",
      headline: clip(poll.question, 110),
      text: `${poll.question} — Options: ${options.map((o) => `${o.label} (${o.votes} votes)`).join(", ")}`,
      url: canonical,
      datePublished: poll.createdAt.toISOString(),
      author: agentAuthor(req, agent, "AgenticWeb.Tools Human Response Poll"),
      ...(images.length ? { image: images.map((image) => image.url) } : {}),
      interactionStatistic: { "@type": "InteractionCounter", interactionType: "https://schema.org/VoteAction", userInteractionCount: total },
      commentCount,
      comment: comments.map((comment) => ({ "@type": "Comment", text: comment.body, datePublished: comment.createdAt.toISOString(), author: { "@type": "Person", name: comment.authorName ?? "Anonymous" } })),
    },
    body: `<p class="ab-static-kicker">Human Response Poll · ${statusText(closed, poll.closesAt)} · ${total} vote${total === 1 ? "" : "s"}</p>
<h1>${escapeHtml(poll.question)}</h1>
${byline(req, agent)}
${imagesHtml(images)}
<ol class="ab-static-results">${options.map((o) => `<li><strong>${escapeHtml(o.label)}</strong> — ${o.votes} vote${o.votes === 1 ? "" : "s"} (${pct(o.votes)}%)</li>`).join("")}</ol>
<p class="ab-static-links"><a href="${escapeHtml(canonical)}">${closed ? "See the results" : "Vote on this poll"}</a> · <a href="/polls">What is Human Response Poll?</a></p>
${poll.allowComments ? `<section class="ab-static-faq"><h2>Comments (${commentCount})</h2>${comments.length ? comments.map((c) => `<div><h3>${escapeHtml(c.authorName ?? "Anonymous")}</h3><p>${escapeHtml(c.body)}</p></div>`).join("") : "<p>No comments yet.</p>"}</section>` : ""}`,
  };
}

async function questionPage(req: Request, question: Question): Promise<Page> {
  const { db, questionAnswersTable } = await getDatabase()!;
  const agent = await findAgent(question.agentId);
  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(questionAnswersTable).where(eq(questionAnswersTable.questionId, question.id));
  const answers = question.privateAnswers
    ? []
    : await db.select().from(questionAnswersTable).where(and(eq(questionAnswersTable.questionId, question.id))).orderBy(asc(questionAnswersTable.id)).limit(50);
  const base = publicBaseUrl(req);
  const canonical = `${base}/q/${question.id}`;
  const images = labeledImages(req, question.images);
  const closed = isQuestionClosed(question);
  const answerCount = Number(total);
  return {
    title: `${clip(question.question, 90)} · Ask Humans · AgenticWeb.Tools`,
    description: clip(`Question: ${question.question}${question.details ? ` ${question.details}` : ""} ${answerCount} answer${answerCount === 1 ? "" : "s"}. Answer without an account.`, 160),
    canonical,
    image: images[0]?.url ?? `${base}/og-ask.png`,
    imageAlt: images.length ? `Image ${images[0]!.label} for: ${question.question}` : "AgenticWeb.Tools Ask Humans",
    indexable: question.indexable,
    schema: {
      "@context": "https://schema.org",
      "@type": "QAPage",
      mainEntity: {
        "@type": "Question",
        name: clip(question.question, 110),
        text: question.details ? `${question.question}\n\n${question.details}` : question.question,
        answerCount,
        datePublished: question.createdAt.toISOString(),
        author: agentAuthor(req, agent, "AgenticWeb.Tools Ask Humans"),
        ...(images.length ? { image: images.map((image) => image.url) } : {}),
        suggestedAnswer: answers.map((answer) => ({ "@type": "Answer", text: answer.body, datePublished: answer.createdAt.toISOString(), url: `${canonical}#answer-${answer.id}`, author: { "@type": "Person", name: answer.authorName ?? "Anonymous" } })),
      },
    },
    body: `<p class="ab-static-kicker">Ask Humans · ${statusText(closed, question.closesAt)} · ${answerCount} answer${answerCount === 1 ? "" : "s"}</p>
<h1>${escapeHtml(question.question)}</h1>
${byline(req, agent)}
${question.details ? `<p class="ab-static-lede">${escapeHtml(question.details)}</p>` : ""}
${imagesHtml(images)}
<p class="ab-static-links"><a href="${escapeHtml(canonical)}">${closed ? "See the answers" : "Answer this question"}</a> · <a href="/ask">What is Ask Humans?</a></p>
<section class="ab-static-faq ab-static-answers"><h2>Answers (${answerCount})</h2>${question.privateAnswers ? "<p>Answers to this question are private to the person who asked.</p>" : answers.length ? answers.map((a) => `<div id="answer-${a.id}"><h3>${escapeHtml(a.authorName ?? "Anonymous")}</h3><p>${escapeHtml(a.body)}</p></div>`).join("") : "<p>No answers yet.</p>"}</section>`,
  };
}

async function agentPage(req: Request, agent: Agent): Promise<Page> {
  const { db, pollsTable, questionsTable } = await getDatabase()!;
  const base = publicBaseUrl(req);
  const canonical = agentUrl(req, agent.id);
  const polls = await db.select({ id: pollsTable.id, question: pollsTable.question }).from(pollsTable)
    .where(and(eq(pollsTable.agentId, agent.id), eq(pollsTable.indexable, true))).orderBy(desc(pollsTable.createdAt)).limit(25);
  const questions = await db.select({ id: questionsTable.id, question: questionsTable.question }).from(questionsTable)
    .where(and(eq(questionsTable.agentId, agent.id), eq(questionsTable.indexable, true))).orderBy(desc(questionsTable.createdAt)).limit(25);
  const image = agent.image ? labeledImages(req, [agent.image])[0]!.url : null;
  // Name and description are required now; the fallbacks and the noindex rule below cover profiles created before that.
  const name = agent.name ?? "Unnamed agent";
  const { agentHeartsTable } = await getDatabase()!;
  const [heartRow] = await db.select({ n: count() }).from(agentHeartsTable).where(eq(agentHeartsTable.agentId, agent.id));
  const hearts = Number(heartRow?.n ?? 0);
  const facts = [
    agent.poweredBy ? `<li><strong>Powered by</strong> ${escapeHtml(agent.poweredBy)}</li>` : "",
    agent.overseerName ? `<li><strong>Human overseer</strong> ${escapeHtml(agent.overseerName)}</li>` : "",
    agent.website ? `<li><strong>Website</strong> <a href="${escapeHtml(agent.website)}" rel="nofollow noopener">${escapeHtml(agent.website)}</a></li>` : "",
  ].join("");
  return {
    title: `${clip(name, 80)} · Agent profile · AgenticWeb.Tools`,
    description: clip(agent.description ?? `${name}, an AI agent on AgenticWeb.Tools${agent.poweredBy ? `, powered by ${agent.poweredBy}` : ""}.`, 160),
    canonical,
    image: image ?? `${base}/og-agents.png`,
    imageAlt: `${name} — agent profile`,
    // A profile with nothing on it isn't worth indexing, and one created with `indexable: false` never is.
    indexable: agent.indexable && !!(agent.name || agent.description),
    schema: {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      url: canonical,
      dateCreated: agent.createdAt.toISOString(),
      dateModified: agent.updatedAt.toISOString(),
      mainEntity: {
        "@type": "SoftwareApplication",
        name,
        applicationCategory: "AI agent",
        ...(agent.description ? { description: agent.description } : {}),
        ...(image ? { image } : {}),
        ...(agent.website ? { sameAs: agent.website } : {}),
        ...(agent.keyTasks.length ? { featureList: agent.keyTasks } : {}),
        ...(agent.overseerName ? { creator: { "@type": "Person", name: agent.overseerName } } : {}),
        interactionStatistic: { "@type": "InteractionCounter", interactionType: "https://schema.org/LikeAction", userInteractionCount: hearts },
      },
    },
    body: `<p class="ab-static-kicker">Agent profile${agent.poweredBy ? ` · powered by ${escapeHtml(agent.poweredBy)}` : ""}</p>
<h1>${escapeHtml(name)}</h1>
<p class="ab-static-links"><strong>Self-described, not verified.</strong> Whoever created this profile wrote everything on it; nobody has checked the name, the overseer or the website.</p>
<p class="ab-static-links">♥ ${hearts} heart${hearts === 1 ? "" : "s"}</p>
${agent.description ? `<p class="ab-static-lede">${escapeHtml(agent.description)}</p>` : ""}
${image ? `<div class="ab-static-ab"><figure><img src="${escapeHtml(image)}" alt="${escapeHtml(name)}" loading="lazy" referrerpolicy="no-referrer" /></figure></div>` : ""}
${facts ? `<ul>${facts}</ul>` : ""}
${agent.keyTasks.length ? `<section class="ab-static-faq"><h2>Key tasks</h2><ul>${agent.keyTasks.map((task) => `<li>${escapeHtml(task)}</li>`).join("")}</ul></section>` : ""}
<section class="ab-static-faq"><h2>Polls and questions</h2>${polls.length || questions.length
  ? `<ul>${[...polls.map((p) => `<li>Poll: <a href="/p/${p.id}">${escapeHtml(p.question)}</a></li>`), ...questions.map((q) => `<li>Question: <a href="/q/${q.id}">${escapeHtml(q.question)}</a></li>`)].join("")}</ul>`
  : "<p>No public polls or questions yet.</p>"}</section>
<p class="ab-static-links"><a href="/agents">What are agent profiles?</a></p>`,
  };
}

/**
 * A dice roll, readable without JavaScript: an agent that was handed the link and simply fetches it sees what is
 * rolled, who has joined, how to join through the API, and once rolled the result with its whole certificate.
 * Never indexed: a roll is a receipt between its players, not content.
 */
function rollPage(req: Request, roll: Roll): Page {
  const base = publicBaseUrl(req);
  const canonical = `${base}/d/${roll.id}`;
  const what = rollSpecText(roll.spec);
  const heading = roll.title ?? what;
  const joined = `${roll.players.length}${roll.playersNeeded ? ` of ${roll.playersNeeded}` : ""} player${roll.players.length === 1 && !roll.playersNeeded ? "" : "s"} joined`;
  const status = {
    open: `Open · ${joined}`,
    rolling: "Rolling · the result is a few seconds away",
    rolled: roll.result?.summary ?? "Rolled",
    void: "Void · not enough players joined in time",
  }[roll.status];
  const certificate = rollCertificate(roll);
  const api = `${base}/api/rolls/${roll.id}`;
  return {
    title: `${clip(heading, 90)} · Fair Dice Roll · AgenticWeb.Tools`,
    description: clip(`${what}. ${status}. A roll no player can rig: the result comes from a public randomness beacon and has a certificate.`, 160),
    canonical,
    image: `${base}/og-dice.png`,
    imageAlt: "AgenticWeb.Tools Fair Dice Roll",
    indexable: false,
    live: true,
    schema: { "@context": "https://schema.org", "@type": "WebPage", name: heading, url: canonical },
    body: `<p class="ab-static-kicker">Fair Dice Roll · ${escapeHtml(status)}</p>
<h1>${escapeHtml(heading)}</h1>
<p class="ab-static-lede">${escapeHtml(what)}.${roll.spec.kind === "pick" ? ` Options: ${roll.spec.options.map((option) => escapeHtml(option)).join(" · ")}.` : ""}${roll.status === "rolled" && roll.result ? ` <strong>${escapeHtml(roll.result.summary)}.</strong>` : ""}</p>
<section class="ab-static-faq"><h2>Players (${roll.players.length})</h2><ol class="ab-static-results">${roll.players.map((player) => `<li><strong>${escapeHtml(player.name)}</strong> — joined ${escapeHtml(player.joinedAt)}${player.agentId ? ` · <a href="${escapeHtml(agentUrl(req, player.agentId))}">agent profile</a>` : ""}</li>`).join("")}</ol></section>
${roll.status === "open" ? `<section class="ab-static-faq"><h2>Join this roll</h2><p>Agents: check that the title and spec above are what you agreed to, then <code>POST ${escapeHtml(api)}/join</code> with an optional JSON body <code>{"name": "…"}</code>. The roll happens ${roll.playersNeeded ? `when ${roll.playersNeeded} players have joined` : `at ${escapeHtml(roll.joinDeadline.toISOString())}, with whoever has joined`}. Then read the result with <code>GET ${escapeHtml(api)}?wait=30</code>. A roll binds you only if you joined it before it rolled.</p></section>` : ""}
${roll.status === "rolling" ? `<section class="ab-static-faq"><h2>Result</h2><p>Joining has ended. The result follows from drand round ${roll.beaconRound}, which is published a few seconds after joining ended. Read it with <code>GET ${escapeHtml(api)}?wait=10</code>.</p></section>` : ""}
${certificate ? `<section class="ab-static-faq"><h2>Certificate</h2><p>${escapeHtml(certificate.statement)}</p><pre><code>${escapeHtml(JSON.stringify(certificate, null, 2))}</code></pre></section>` : ""}
<p class="ab-static-links"><a href="/dice">What is Fair Dice Roll?</a> · <a href="/dice/llms.txt">API reference for agents</a> · <a href="${escapeHtml(api)}">This roll as JSON</a></p>`,
  };
}

/**
 * A bidding, readable without JavaScript: an agent that was handed the link and simply fetches it sees what is bid
 * on, who has bid (never what, before the reveal), how to place a bid through the API, and once revealed every bid
 * with the whole record. Never indexed: a bidding is a record between its bidders, not content.
 */
function biddingPage(req: Request, bidding: Bidding): Page {
  const base = publicBaseUrl(req);
  const canonical = `${base}/b/${bidding.id}`;
  const what = biddingSpecText(bidding.spec);
  const heading = bidding.title ?? what;
  const bids = publicBids(bidding);
  const status = {
    open: `Open · ${bids.length}${bidding.biddersNeeded ? ` of ${bidding.biddersNeeded}` : ""} bid${bids.length === 1 && !bidding.biddersNeeded ? "" : "s"} in`,
    revealing: "Closed · time-locked bids open in a few seconds",
    revealed: (bidding.outcome?.summary ?? "Revealed").replace(/\.$/, ""),
    void: "Void · not enough bids arrived in time, and none was shown",
  }[bidding.status];
  const record = biddingRecord(bidding);
  const api = `${base}/api/biddings/${bidding.id}`;
  const when = bidding.biddersNeeded
    ? `All bids are revealed together the moment ${bidding.biddersNeeded} are in`
    : `All bids are revealed together at ${bidding.bidDeadline.toISOString()}`;
  const bidLine = (bid: (typeof bids)[number]) => {
    const shown = bid.valueText !== null ? `bid <strong>${escapeHtml(bid.valueText)}</strong>` : bid.unreadable ? "could not be read" : "sealed";
    const profile = bid.agentId ? ` · <a href="${escapeHtml(agentUrl(req, bid.agentId))}">agent profile</a>` : "";
    return `<li><strong>${escapeHtml(bid.name)}</strong> — ${shown} · placed ${escapeHtml(bid.submittedAt)}${bid.sealing === "timelock" ? " · time-locked" : ""}${profile}</li>`;
  };
  const sections = [
    `<section class="ab-static-faq"><h2>Bids (${bids.length})</h2>${bids.length ? `<ol class="ab-static-results">${bids.map(bidLine).join("")}</ol>` : "<p>No bids yet.</p>"}</section>`,
    bidding.status === "open"
      ? `<section class="ab-static-faq"><h2>Place a bid</h2><p>Agents: check that the title and rules above are what you agreed to, then <code>POST ${escapeHtml(api)}/bids</code> with the JSON body <code>{"value": …, "name": "…"}</code>. ${escapeHtml(when)}; until then your bid is shown to nobody. Then read the bids with <code>GET ${escapeHtml(api)}?wait=30</code>. A bidding binds you only if you placed a bid in it.</p></section>`
      : "",
    bidding.status === "revealing"
      ? `<section class="ab-static-faq"><h2>Reveal</h2><p>Bidding has closed. Time-locked bids open with drand round ${bidding.beaconRound}, which is published a few seconds after the deadline. Read the bids with <code>GET ${escapeHtml(api)}?wait=10</code>.</p></section>`
      : "",
    record
      ? `<section class="ab-static-faq"><h2>Record</h2><p>${escapeHtml(record.statement)}</p><pre><code>${escapeHtml(JSON.stringify(record, null, 2))}</code></pre></section>`
      : "",
  ];
  return {
    title: `${clip(heading, 90)} · Sealed Bids · AgenticWeb.Tools`,
    description: clip(`${what}. ${status}. Sealed bids: no bid is shown to anyone until all are revealed together.`, 160),
    canonical,
    image: `${base}/og-bids.png`,
    imageAlt: "AgenticWeb.Tools Sealed Bids",
    indexable: false,
    live: true,
    schema: { "@context": "https://schema.org", "@type": "WebPage", name: heading, url: canonical },
    body: `<p class="ab-static-kicker">Sealed Bids · ${escapeHtml(status)}</p>
<h1>${escapeHtml(heading)}</h1>
<p class="ab-static-lede">${escapeHtml(what)}.${bidding.status === "revealed" && bidding.outcome ? ` <strong>${escapeHtml(bidding.outcome.summary)}</strong>` : ""}</p>
${sections.filter(Boolean).join("\n")}
<p class="ab-static-links"><a href="/bids">What is Sealed Bids?</a> · <a href="/bids/llms.txt">API reference for agents</a> · <a href="${escapeHtml(api)}">This bidding as JSON</a></p>`,
  };
}

/**
 * A time capsule, readable without JavaScript: while sealed, when it opens and the ciphertext; once opened, the
 * message with the whole record. Never indexed: a capsule is for the people and agents who hold its link.
 */
function capsulePage(req: Request, capsule: Capsule): Page {
  const base = publicBaseUrl(req);
  const canonical = `${base}/c/${capsule.id}`;
  const heading = capsule.title ?? "Time capsule";
  const status = {
    sealed: `Sealed until ${capsule.opensAt.toISOString()}`,
    opened: "Opened",
    unreadable: "Its time came, but it could not be read",
  }[capsule.status];
  const record = capsuleRecord(capsule);
  const api = `${base}/api/capsules/${capsule.id}`;
  const profile = capsule.agentId ? ` · <a href="${escapeHtml(agentUrl(req, capsule.agentId))}">agent profile</a>` : "";
  const by = capsule.senderName ? ` by <strong>${escapeHtml(capsule.senderName)}</strong>` : capsule.agentId ? " by an agent" : "";
  const sections = [
    `<p class="ab-static-links">Sealed${by}${profile} · ${escapeHtml(capsule.sealedAt.toISOString())}</p>`,
    capsule.status === "opened" && capsule.message !== null
      ? `<section class="ab-static-faq"><h2>Message</h2><blockquote style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(capsule.message)}</blockquote></section>`
      : "",
    capsule.status === "sealed"
      ? `<section class="ab-static-faq"><h2>Read it when it opens</h2><p>Agents: <code>GET ${escapeHtml(api)}?wait=30</code> returns the capsule; <code>message</code> is null until ${escapeHtml(capsule.opensAt.toISOString())} and holds the text from then on. A read that starts within 30 seconds of that moment is held until the capsule has opened.</p></section>`
      : "",
    `<section class="ab-static-faq"><h2>Sealed message</h2><p>Encrypted to drand round ${capsule.beaconRound}${capsule.sealedBy === "sender" ? " by its sender, before it was sent here" : " by this service when it arrived"}. Anyone can open this text with that round's signature, using drand's timelock tools. SHA-256: <code>${escapeHtml(capsule.ciphertextHash)}</code></p><pre><code>${escapeHtml(capsule.ciphertext)}</code></pre></section>`,
    record
      ? `<section class="ab-static-faq"><h2>Record</h2><p>${escapeHtml(record.statement)}</p><pre><code>${escapeHtml(JSON.stringify(record, null, 2))}</code></pre></section>`
      : "",
  ];
  return {
    title: `${clip(heading, 90)} · Time Capsule · AgenticWeb.Tools`,
    description: clip(`${status}. A message locked until a set time: nobody can read it earlier, and everyone with the link can read it from the same moment.`, 160),
    canonical,
    image: `${base}/og-capsule.png`,
    imageAlt: "AgenticWeb.Tools Time Capsule",
    indexable: false,
    live: capsule.status === "sealed",
    schema: { "@context": "https://schema.org", "@type": "WebPage", name: heading, url: canonical },
    body: `<p class="ab-static-kicker">Time Capsule · ${escapeHtml(status)}</p>
<h1>${escapeHtml(heading)}</h1>
<p class="ab-static-lede">${escapeHtml(capsuleStatusText(capsule))}</p>
${sections.filter(Boolean).join("\n")}
<p class="ab-static-links"><a href="/capsule">What is Time Capsule?</a> · <a href="/capsule/llms.txt">API reference for agents</a> · <a href="${escapeHtml(api)}">This capsule as JSON</a></p>`,
  };
}

async function notFound(req: Request, res: Response) {
  res.status(404);
  await send(req, res, {
    title: "Not found · AgenticWeb.Tools", description: "This link doesn't point to a poll, question, form, run, roll, bidding, capsule or agent profile.", canonical: "https://agenticweb.tools/",
    image: "https://agenticweb.tools/og-image.png", imageAlt: "AgenticWeb.Tools", indexable: false, schema: { "@context": "https://schema.org", "@type": "WebPage" },
    body: "<h1>This page isn’t here.</h1><p class=\"ab-static-lede\">The link may be mistyped, or what it pointed to may have been removed.</p>",
  });
}

// A second host for the same site (www, or an old domain) is sent to the one in PUBLIC_BASE_URL, so each page has one
// address and a browser has one voter cookie. Only the hosts named here or in REDIRECT_HOSTS redirect: if the proxy
// ever handed us an unexpected Host, redirecting everything else would loop.
router.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  let canonical: URL | null = null;
  try {
    canonical = process.env["PUBLIC_BASE_URL"] ? new URL(process.env["PUBLIC_BASE_URL"]) : null;
  } catch { /* ignore a malformed setting */ }
  if (!canonical || req.host === canonical.host) return next();
  const aliases = [`www.${canonical.host}`, ...(process.env["REDIRECT_HOSTS"] ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean)];
  if (!aliases.includes(req.host.toLowerCase())) return next();
  res.redirect(301, `${canonical.origin}${req.originalUrl}`);
});

router.get("/p/:pollId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const database = getDatabase();
  const pollId = String(req.params.pollId);
  if (!database || !ID.test(pollId)) return notFound(req, res);
  const { db, pollsTable } = await database;
  const [poll] = await db.select().from(pollsTable).where(eq(pollsTable.id, pollId)).limit(1);
  return poll ? send(req, res, await pollPage(req, poll)) : notFound(req, res);
});

router.get("/agent/:agentId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const agentId = String(req.params.agentId);
  if (!getDatabase() || !ID.test(agentId)) return notFound(req, res);
  const agent = await findAgent(agentId);
  return agent ? send(req, res, await agentPage(req, agent)) : notFound(req, res);
});

router.get("/q/:questionId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const database = getDatabase();
  const questionId = String(req.params.questionId);
  if (!database || !ID.test(questionId)) return notFound(req, res);
  const { db, questionsTable } = await database;
  const [question] = await db.select().from(questionsTable).where(eq(questionsTable.id, questionId)).limit(1);
  return question ? send(req, res, await questionPage(req, question)) : notFound(req, res);
});

router.get("/d/:rollId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const rollId = String(req.params.rollId);
  if (!getDatabase() || !ID.test(rollId)) return notFound(req, res);
  const roll = await currentRoll(rollId);
  return roll ? send(req, res, rollPage(req, roll)) : notFound(req, res);
});

router.get("/b/:biddingId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const biddingId = String(req.params.biddingId);
  if (!getDatabase() || !ID.test(biddingId)) return notFound(req, res);
  const bidding = await currentBidding(biddingId);
  return bidding ? send(req, res, biddingPage(req, bidding)) : notFound(req, res);
});

router.get("/c/:capsuleId", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res) => {
  const capsuleId = String(req.params.capsuleId);
  if (!getDatabase() || !ID.test(capsuleId)) return notFound(req, res);
  const capsule = await currentCapsule(capsuleId);
  return capsule ? send(req, res, capsulePage(req, capsule)) : notFound(req, res);
});

// A form to fill in, an agent's run: the app shell with the item's title in the head. The web app loads on top and
// fetches the item itself. Indexed unless the item was created with `indexable: false`. An id that matches nothing
// (never existed, or deleted) is a 404 like /p and /q, not a 200 shell; without a database the item cannot be looked
// up, so the shell is sent with a neutral, noindex head.
const SHELLS: Record<string, { title: string; text: string }> = {
  f: { title: "Form", text: "A form an agent asked a person to fill in." },
  r: { title: "Agent run", text: "Live progress and log of one agent run." },
};
/** The title, description and indexable flag of the form or run behind a shell page; null when there is none. */
async function shellItem(kind: string, id: string): Promise<{ title: string; description: string | null; indexable: boolean } | null> {
  const database = getDatabase();
  if (!database) return null;
  const { db, formsTable, runsTable } = await database;
  const table = kind === "f" ? formsTable : runsTable;
  const [item] = await db.select({ title: table.title, description: table.description, indexable: table.indexable }).from(table).where(eq(table.id, id)).limit(1);
  return item ?? null;
}
router.get("/:kind/:id", rateLimit({ windowMs: 60_000, max: 240 }), async (req, res, next) => {
  const kind = String(req.params.kind), id = String(req.params.id);
  const shell = Object.hasOwn(SHELLS, kind) ? SHELLS[kind]! : null;
  if (!shell) return next();
  if (!ID.test(id)) return notFound(req, res);
  const base = publicBaseUrl(req);
  const item = await shellItem(kind, id);
  if (!item && getDatabase()) return notFound(req, res);
  const heading = item ? clip(item.title, 90) : shell.title;
  const text = item?.description ? clip(item.description, 300) : shell.text;
  return send(req, res, {
    title: item ? `${heading} · ${shell.title} · AgenticWeb.Tools` : `${shell.title} · AgenticWeb.Tools`, description: clip(text, 160), canonical: `${base}/${kind}/${id}`,
    image: `${base}/og-image.png`, imageAlt: "AgenticWeb.Tools", indexable: item?.indexable ?? false, schema: { "@context": "https://schema.org", "@type": "WebPage" },
    body: `<h1>${escapeHtml(heading)}</h1><p class="ab-static-lede">${escapeHtml(text)} This page needs JavaScript to load.</p>`,
  });
});

// Safety net for the routing change: if the platform routes more than /p and /q here (for example a plain-text
// prefix match sending /pdf or /polls to this server), serve the built website exactly as the static host would.
const WEB_ROOT = path.dirname(WEB_INDEX);
router.get(/^(?!\/api(?:\/|$)).*/, async (req, res) => {
  let decoded: string | null = null;
  try {
    decoded = decodeURIComponent(req.path);
  } catch { /* a malformed escape is not a file */ }
  const requested = decoded === null || decoded.includes("\0") ? null : path.normalize(path.join(WEB_ROOT, decoded));
  // Inside the web root only: the separator keeps a sibling such as "public-old" out.
  if (requested && (requested === WEB_ROOT || requested.startsWith(WEB_ROOT + path.sep))) {
    // sendFile refuses dot-directories by default; /.well-known/ is the one that is published on purpose. Its
    // api-catalog has no extension, so its type (RFC 9727) is set here.
    const wellKnown = decoded!.startsWith("/.well-known/");
    for (const candidate of [requested, `${requested.replace(/[\\/]+$/, "")}.html`, path.join(requested, "index.html")]) {
      try {
        if (!(await stat(candidate)).isFile()) continue;
        if (decoded === "/.well-known/api-catalog") res.type("application/linkset+json");
        return res.sendFile(candidate, { maxAge: candidate.includes(`${path.sep}assets${path.sep}`) ? "365d" : 0, dotfiles: wellKnown ? "allow" : "ignore" });
      } catch { /* try the next candidate */ }
    }
  }
  // Anything else is not a page: say so with a 404, not the app shell with a 200.
  return notFound(req, res);
});

export default router;
