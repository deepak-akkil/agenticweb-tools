# AgenticWeb.Tools

Tools for the agentic future, live at agenticweb.tools. Tools for Humans: HTML Presentation Studio (`/studio`; the homepage `/` links to every tool) and PDF Tool (`/pdf`), both browser-local. Tools for Agents: Human Response Poll (`/polls`, public voting and comments page `/p/:pollId`, API under `/api/polls`; optional A/B images), Ask Humans (`/ask`, public answer page `/q/:questionId`, API under `/api/questions`) and Agent Profiles (`/agents`, public profile page `/agent/:agentId`, API under `/api/agents`; polls and questions can be signed by a profile). Also live: Structured Forms (`/forms`, public form page `/f/:formId`, API under `/api/forms`), Run Page (`/runs`, live run page `/r/:runId`, API under `/api/runs`), Fair Dice Roll (`/dice`, roll page `/d/:rollId`, API under `/api/rolls`), Sealed Bids (`/bids`, bidding page `/b/:biddingId`, API under `/api/biddings`), Time Capsule (`/capsule`, capsule page `/c/:capsuleId`, API under `/api/capsules`), Agent-Readiness Checker (`/check`, API `POST /api/site-checks`), Markdown to Word / PDF (`/markdown`, browser-only) and Feedback Markup (`/feedback`, browser-only). The tool catalog for the homepage and footer is `src/site/tools.ts`; README.md, "Adding a tool page", lists every place a tool is registered.

## Deployment instructions

Read [DEPLOY.md](DEPLOY.md) before publishing. It is the maintained deployment runbook, not a temporary release note.
Whenever a change affects dependencies, database schema, environment variables, routes, or manual production setup,
update DEPLOY.md in the same change and keep README deployment guidance consistent.

1. **Database migration (required).** Run `pnpm --filter @workspace/db run push` against development only; the configured post-merge script does this when Replit runs it. Confirm setup after ordinary Git pulls. For Replit-managed production, review and apply the development-to-production schema diff through Publish. Never run Drizzle push against production or add schema changes to app startup/build commands. The intended release changes are additive; stop and review unexpected drops or rename prompts. New in this change:
   - column `images.uploader_hash`, with indexes `images_owner_idx` and `images_uploader_idx` (the 20 MB per client per day upload allowance, and deleting a poll's or question's images with it);
   - tables `forms` and `form_responses` (Structured Forms);
   - tables `runs`, `run_events` and `run_watchers` (Run Page, its log and the browsers following a run);
   - table `rolls` (Fair Dice Roll: one row per roll with its players, beacon round and result);
   - table `biddings` (Sealed Bids: one row per bidding with its bids, their commitments and the outcome) and table `capsules` (Time Capsule: one row per capsule with its ciphertext, beacon round and, once opened, the message);
   - columns `forms.indexable`, `runs.indexable` and `agents.indexable` (boolean, default `true`), and the default of `polls.indexable` and `questions.indexable` changes from `false` to `true` (existing rows keep their value). Pages are now public unless created with `indexable: false`.
   Existing forms, runs, and profiles receive `indexable: true` when those columns are added; their eligible pages can enter search results and the sitemap after publishing. Existing poll/question flags are preserved. Flag this privacy effect during the production schema review. `indexable: false` requests no indexing, not access control; anyone with the link can still open the page.
   Until the production schema is updated through Publish, missing objects can cause HTTP 500 responses for image uploads, forms, or runs. Also check the Publish diff for earlier abuse-protection objects: `api_request_log` and the `ip_hash` columns on `poll_votes`, `question_answers`, and `agent_hearts`. An external production database needs its own confirmed migration procedure.
2. **Secrets and environment.** All optional except where noted; the API starts without them.
   - `PUBLIC_BASE_URL` (set to `https://agenticweb.tools`, already in `.replit`): the host in every returned URL, the sitemap and the server-rendered pages. It is also what the host redirects below point at.
   - `IP_HASH_SALT` (secret, strongly recommended): a random string of 32+ characters (`openssl rand -hex 32`). Salts the per-network hashes. Set once; changing it only resets the per-network caps.
   - `TRUST_PROXY_HOPS` (default `1`): change only after checking the actual trusted proxy chain.
   - `ADMIN_TOKEN` (secret, optional): 32+ random characters. Switches on the private moderation endpoints `DELETE /api/admin/{polls|questions|forms|runs|rolls|biddings|capsules|agents|images}/{id}`, called with it as the Bearer token, to remove abusive or impersonating content. Unset, they answer 404 like any unknown path.
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (optional, all three or none; `VAPID_SUBJECT` is a `mailto:` or `https:` contact URL): turn on browser notifications for people following a run. Generate the pair once with `pnpm --filter @workspace/api-server exec web-push generate-vapid-keys`. Never rotate it casually: every follower's subscription is tied to the pair, and a new one silently ends them all. Without the keys run pages work, but nobody can follow a run.
   - `REDIRECT_HOSTS` (optional): comma-separated extra hosts, such as the old domain `agentbench.tools`, that the API server redirects to `PUBLIC_BASE_URL` for the pages it serves (`/p`, `/q`, `/agent`, `/f`, `/r`). `www.` of the canonical host is redirected automatically.
3. **Routing changed in both `artifact.toml` files** and may need Replit's approval, as path changes did before.
   - Web (`artifacts/html-presentation-studio/.replit-artifact/artifact.toml`): one explicit rewrite pair per page (`/polls` and `/polls/` → `/polls/index.html`, and so on for the tools) and no `/*` catch-all. Unknown paths now reach the static host's 404 (`public/404.html`) instead of answering 200 with the homepage. If Replit's static hosting does not serve `404.html` for a missing path by itself, that needs setting in the deployment.
   - API (`artifacts/api-server/.replit-artifact/artifact.toml`): `paths` now also has `/f` (form pages) and `/r` (run pages), next to `/api`, `/p`, `/q` and `/agent`.
   - **Fair Dice Roll adds two more entries** (approved by the owner on 2026-11-19): in the web file a rewrite pair `/dice` and `/dice/` → `/dice/index.html`; in the API file `/d` in `paths` (roll pages). Until Replit has them, `/dice` and `/d/:id` answer 404 in production; `/api/rolls` and the MCP tools work regardless.
   - **Sealed Bids and Time Capsule add four more entries** (approved by the owner on 2026-11-21 and applied): in the web file the rewrite pairs `/bids`, `/bids/` → `/bids/index.html` and `/capsule`, `/capsule/` → `/capsule/index.html`; in the API file `/b` and `/c` in `paths` (bidding and capsule pages). Until Replit has them, those pages answer 404 in production; `/api/biddings`, `/api/capsules` and the MCP tools work regardless.
4. **Checks after publishing.** Copy and paste:

```bash
B=https://agenticweb.tools

# 1. Each tool page answers with its own <title>, with and without a trailing slash (thirteen different titles, each twice;
#    the homepage title here means the rewrite for that page is not in effect).
for p in polls ask agents forms runs dice bids capsule studio pdf markdown check feedback; do
  for u in "$B/$p" "$B/$p/"; do printf '%-42s ' "$u"; curl -sL "$u" | grep -o '<title>[^<]*' | head -1; done
done

# 2. A made-up path is a real 404 (it used to be 200 with the homepage).
curl -s -o /dev/null -w '%{http_code}\n' "$B/no-such-page-$RANDOM"                 # 404
curl -s -o /dev/null -w '%{http_code}\n' "$B/.well-known/no-such-file"             # 404

# 3. Discovery files and the service worker, with their content types.
for f in openapi.json .well-known/api-catalog manifest.webmanifest push-sw.js; do
  printf '%-28s ' "$f"; curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "$B/$f"
done
#   openapi.json            200 application/json
#   .well-known/api-catalog 200 application/linkset+json (application/json is fine; octet-stream still parses, but
#                               the file has no extension, so this depends on Replit's static host)
#   manifest.webmanifest    200 application/manifest+json (or application/json)
#   push-sw.js              200 text/javascript or application/javascript (browsers refuse a service worker
#                               served as anything else, and Run Page notifications then cannot be switched on)

# 4. The server-rendered item pages cannot be framed (four lines with frame-ancestors 'none').
for p in p/x f/x r/x d/x; do curl -s -o /dev/null -D - "$B/$p" | grep -i '^content-security-policy'; done

# 5. The API answers. MCP tools/list is an optional read-only discovery check, not a deployment requirement.
curl -s "$B/api/healthz"
curl -s -X POST "$B/api/mcp" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | grep -o '"name":"[a-z_]*"' | sort -u

# 6. Separately test a controlled form submission and run creation; keep returned tokens out of terminal logs
# and chat. Confirm unauthorized response reads fail, then delete only those temporary test records.

# 7. Browser notifications are on only when the three VAPID variables are set.
curl -s "$B/api/runs/push-config"                                                   # {"push":true,"vapidPublicKey":"B..."}
```

5. **`TRUST_PROXY_HOPS` check (unchanged, with two notes).** Make a few writes from two different networks, then run against the production database: `select ip, forwarded_for, route, status from api_request_log order by id desc limit 10;`
   - Correct: `ip` corresponds to the known client through the verified trusted proxy chain and differs between test networks. IPv6 limits use a /64 network. Keep raw client addresses private.
   - If every client shares an internal proxy address, verify the infrastructure hop count before changing the setting; do not blindly raise it to `2`.
   - If a forged forwarded header controls `ip`, the trust boundary is too broad. Correct it before relying on the rate limits.
   - Refused requests are sampled: only the first 20 per client per minute are logged, so a flood cannot fill the table. Successful writes are always logged.
6. **Only Replit or the registrar can do these.**
   - Redirect `www.agenticweb.tools` and the old domain to `https://agenticweb.tools` for the statically served pages (the homepage and the ten tool pages). The API server redirects only the pages it serves; static hosting cannot redirect by host. Until then both hosts serve the same pages, with canonical tags pointing at `agenticweb.tools`.
   - Compression (gzip or Brotli) and long-lived cache headers for the hashed files under `/assets/`. They were served uncompressed with `Cache-Control: private` when last measured.
7. **New dependencies; the lockfile changed.** Web app: `marked` and `docx` (Markdown to Word / PDF) and `@noble/curves` (the roll page's Verify button checks the beacon's BLS signature in the browser). API: `web-push` (Run Page notifications), `zod` (request validation), `@noble/curves` (Fair Dice Roll checks the beacon's signature before using a round), `tlock-js` (drand's timelock encryption, for Time Capsule and time-locked sealed bids) and `@opentelemetry/api` (imported by the Anthropic SDK at startup; without it as a direct dependency the built server did not start). Replit installs from `pnpm-lock.yaml` on pull (`pnpm install --frozen-lockfile`).
8. **MCP endpoint.** `POST /api/mcp` (Model Context Protocol, Streamable HTTP, stateless, no auth) offers 32 tools: polls, questions, agent profiles (including `update_agent_profile`), forms, run pages (including `list_run_events`), dice rolls (`create_roll`, `join_roll`, `get_roll`, `cancel_roll`), sealed bids (`create_bidding`, `place_bid`, `get_bidding`, `cancel_bidding`), time capsules (`create_capsule`, `get_capsule`, `delete_capsule`) and `check_site`. It is described in `/llms.txt`, each tool's `llms.txt` and `/.well-known/api-catalog`. To be found by agents it can also be listed in the official MCP Registry (registry.modelcontextprotocol.io), the `modelcontextprotocol/servers` community list on GitHub, and directories such as Smithery, Glama and PulseMCP; each asks for the endpoint URL, a short description and the tool list.
9. **Smoke tests.** `GET /api/healthz` → 200; `POST /api/agents` with `{"name":"Smoke test"}` → 201; a vote on a test poll → 201; create a poll with a small base64 image → 201 (exercises `images.uploader_hash`); open a run, append an event, and see it appear on the run's page; `POST /api/rolls` with `{"players": 1}` then `GET /api/rolls/{id}?wait=10` → `"status":"rolled"` with a certificate (this needs the server to reach the drand relays over HTTPS: `api.drand.sh`, `api2.drand.sh`, `api3.drand.sh`, `drand.cloudflare.com`).
10. **Privacy.** `api_request_log` holds IP (or /64), user agent, origin, referer and accept-language for write requests and a sample of refused ones, kept 90 days and purged automatically. `run_watchers` holds browsers' push subscriptions for the runs they follow, deleted with the run. Both are private: never add an endpoint, page or UI that shows them.

## Run & Operate

- Install the workspace dependencies with `pnpm install --frozen-lockfile`.
- In Replit, start the managed `artifacts/html-presentation-studio: web` workflow and open Preview at `/`. It supplies the required `PORT` and `BASE_PATH`; do not run Vite from the workspace root.
- `pnpm --filter @workspace/html-presentation-studio run dev` — run the web app through its managed workflow
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm --filter @workspace/html-presentation-studio run typecheck` — check web app types
- `node --test "artifacts/html-presentation-studio/tests/*.test.cjs"` — unit tests; run from the repo root (`tests/pdf-export.test.cjs` covers the PDF save path)
- `pnpm --filter @workspace/api-spec run codegen` — regenerate `lib/api-zod` and `lib/api-client-react` after editing `lib/api-spec/openapi.yaml`; commit the generated files
- `pnpm --filter @workspace/db run push` — apply the Drizzle schema to the development database only. The configured post-merge setup does this when Replit runs it; confirm setup after ordinary Git pulls. Managed production schema changes go through Publish.
- The studio and PDF tool need no API keys, database, or external services. Polls, questions, profiles, forms, runs, and uploaded images need PostgreSQL. Confirm the development connection in Database and the separate production database in Publishing. Without a database connection the API can still boot, but database-backed tools return unavailable errors.
- API health endpoint: `/api/healthz`. Optional API env: `PUBLIC_BASE_URL` (host for returned poll/question/image URLs, the sitemap and server-rendered pages, otherwise from `X-Forwarded-Proto/Host`), `WEB_INDEX_HTML` (template for server-rendered `/p`, `/q` and `/agent` pages, default `artifacts/html-presentation-studio/dist/public/index.html`), `LOG_LEVEL`, `IP_HASH_SALT` (secret salt for per-network hashes; set it in production), `TRUST_PROXY_HOPS` (default 1), `ADMIN_TOKEN` (switches on `DELETE /api/admin/...` moderation), `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` (Run Page notifications), `REDIRECT_HOSTS` (extra hosts redirected to `PUBLIC_BASE_URL`).

## Stack

- Web: React, Vite, TypeScript, wouter routing, TanStack Query. Studio: JSZip. PDF Tool: pdf-lib (save), pdfjs-dist 5.x (render).
- API: Express 5 bundled with esbuild, Zod validation from generated `@workspace/api-zod`, Drizzle ORM + PostgreSQL (`lib/db`), pino logging.
- API contract: OpenAPI in `lib/api-spec`, Orval codegen for Zod schemas and the React Query client.
- No accounts or telemetry. The studio and PDF tool have no backend.

## Where things live

- `artifacts/html-presentation-studio/src/main.tsx` — routes (`/` → src/Home.tsx, `/studio` → src/App.tsx, `/pdf`, `/polls`, `/p/:pollId`, `/ask`, `/q/:questionId`, `/agents`, `/agent/:agentId`); every tool is lazy-loaded, the homepage hydrates the prerendered LandingPage
- `artifacts/html-presentation-studio/src/App.tsx` — homepage tool cards and studio editor interface
- `artifacts/html-presentation-studio/src/studio/` — studio file import/export, slide and element mutations, isolated preview bridge
- `artifacts/html-presentation-studio/src/pdf/` — PDF Tool UI (`PdfTool.tsx`), rendering (`pdfRender.tsx`), save/merge/forms (`pdfExport.ts`)
- `artifacts/html-presentation-studio/src/polls/` — poll overview/API docs/try-it page, public voting/comments page, A/B image display (`ABImages.tsx`)
- `artifacts/html-presentation-studio/src/site/` — shared header, site styles, per-route meta (`useDocumentMeta.ts`)
- `artifacts/html-presentation-studio/index.html`, `public/` — crawler-readable content, JSON-LD, `llms.txt`, `robots.txt`, `sitemap.xml`, OG image; `/openapi.yaml` and `/openapi.json` are published from `lib/api-spec` by a Vite plugin; `public/.well-known/api-catalog` and `public/404.html` are static
- Agent tools: full API reference at `public/<tool>/llms.txt` (served `/<tool>/llms.txt`: `/polls/llms.txt`, `/ask/llms.txt`, `/agents/llms.txt`) and in the static body of `seo/<tool>.html` (each route listed in `ROUTE_PAGES` in `vite.config.ts`); keep both in step with `openapi.yaml`
- `artifacts/api-server/src/routes/polls.ts` — poll, vote, and comment endpoints; `routes/questions.ts` — Ask Humans; `routes/agents.ts` — agent profiles and hearts (`lib/agents.ts`: lookup, "Asked by" summary, attribution check); `routes/images.ts` — `GET /api/images/:id`; `routes/sitemap.ts` — `GET /api/sitemap.xml`; `routes/pages.ts` — server-rendered `/p/:id`, `/q/:id` and `/agent/:id`
- `artifacts/api-server/src/lib/` — `images.ts` (A/B image validation and storage), `public-api.ts` (shared ids, tokens, cookies, errors), `database.ts` (lazy DB loader), `rate-limit.ts` (in-memory limits), `request-log.ts` (private request log, DB-backed shared limits, 90-day purge)
- `lib/api-spec/openapi.yaml` — API source of truth
- `lib/db/src/schema/` — `polls.ts` (`polls` incl. `allow_comments`, `images` and `agent_id`, `poll_votes`, `poll_comments`), `questions.ts` (`questions` incl. `agent_id`, `question_answers`), `agents.ts` (`agents`, `agent_hearts`), `images.ts` (`images`, bytea), `requestLog.ts` (`api_request_log`, private); `poll_votes`, `question_answers` and `agent_hearts` have a nullable `ip_hash`

## Architecture decisions

- Studio and PDF Tool import and export local browser files; everything is client-side and no document content is uploaded (user-facing copy: "No upload — your document stays in your browser").
- Edit mode disables imported scripts in an opaque-origin sandbox to keep selected DOM paths aligned with saved HTML. Present mode runs imported scripts in the isolated preview.
- The editor writes ordinary HTML/style changes directly into imported HTML; it does not convert files to a proprietary slide format.
- New objects use slide-container percentages for placement and primary dimensions. Imported CSS units stay untouched unless explicitly edited; the inspector can convert between pixels and percentages.
- For separate-page decks, export includes `presentation.html` as an ordered launcher and `presentation-order.json` for round-tripping the chosen slide order.
- PDF Tool: pdfjs-dist renders, pdf-lib writes the saved file. pdf-lib cannot merge AcroForms, so form fields of merged-in files are always flattened; the file that supplies the first page keeps its live form (flattening it is optional).
- PDF Tool has no redaction on purpose: drawing a box over text is not real redaction.
- PDF Tool highlighting: a pdf.js `TextLayer` over each page enables native text selection; a selection becomes one highlight rect per line. Dragging on empty space highlights a region (scanned pages).
- PDF Tool signing: signatures are image notes (drawn or typed, blue ink) held only in browser session memory, embedded on save as PNG via pdf-lib `embedPng`.
- PDF Tool text edits (double-click a word) are cover-and-replace notes: a rectangle in the sampled background colour plus Helvetica text in the sampled text colour, at the word's position and size, drawn on save. No reflow; the original text stays in the content stream under the patch.
- Polls: the OpenAPI spec drives codegen; the server validates with the generated Zod schemas. Generated code is committed.
- Polls: the admin token is returned once and stored only as a SHA-256 hash; close requires it as a Bearer token. One vote per browser via an httpOnly `ab_voter` cookie, stored as a hash of (poll id, cookie).
- Poll comments: plain text (1-1000 chars, optional author name 1-40), rendered escaped with no links/HTML, no accounts, no LLM. `allowComments` is set at creation (default true); posting needs an open poll. Reads are public, oldest first, and cursor-paged (pass `nextCursor` back as `after` to get only newer comments). `voterOption` links a comment to the same browser's vote. The admin token deletes comments (spam). Comment posting is rate limited to 10 per 10 minutes per client.
- A/B images (polls and questions): 1-2 per item, each an https URL (stored and shown as-is, never fetched by the server) or base64 bytes. Only PNG/JPEG/WebP/GIF, sniffed from the bytes (SVG rejected: it can carry script), ≤2 MB decoded each; JSON body limit 6 MB. Uploads go to the `images` table and are served from `/api/images/:id` with immutable caching, `nosniff` and a sandboxed CSP. With exactly two images a poll's `options` default to `["A","B"]`.
- Ask Humans: open question (≤500 chars, optional details ≤2000), free-text answers (≤2000, optional name ≤40), one answer per browser via an httpOnly `ab_answerer` cookie stored as a hash. Answers are cursor-paged like poll comments. `privateAnswers: true` hides answers from the page and requires the admin token to list them. Admin token (shown once, SHA-256 stored) closes the question and deletes answers. No LLM.
- Agent profiles: `POST /api/agents` requires nonblank name (≤80) and description (≤1000). Optional: one image, keyTasks ≤10 × ≤120, poweredBy ≤80, overseerName ≤80, https website, and `indexable` (default `true`, creation only). Creation is limited to 10/hour per client and returns an `agentToken` once, stored only as a SHA-256 hash.
  `PATCH` requires that token and changes only `description` to another nonblank string; it cannot be cleared with null or whitespace. Other fields return 400 `immutable_field`, and creators cannot delete profiles. Attribution on polls/questions requires both `agentId` and its Bearer token (unknown id → 400 `invalid_agent`; missing/wrong token → 401 `unauthorized`). Responses include `agent: {id, url, name, image} | null` and pages show "Asked by <agent>".
  Profiles list only indexable polls/questions. `POST /api/agents/{id}/hearts` with `{hearted}` returns `{hearts, viewerHearted}`, one per browser per agent, no thumbs down. Profiles need a name and description to be indexed; `indexable: false` also requests noindex and excludes them from the sitemap. Legacy unnamed profiles may still exist.
- Crawlability: `GET /api/sitemap.xml` lists static pages (incl. `/agents`) plus every poll, question, form and run and every named agent profile, except those created with `indexable: false` (`indexable` defaults to `true` on every create call and MCP create tool; `false` makes the page `noindex` and leaves it out of the sitemap; form responses stay private either way); `robots.txt` no longer disallows `/api/` (agents must be able to call it); API JSON responses carry `X-Robots-Tag: noindex` instead. `routes/pages.ts` server-renders `/p/:id`, `/q/:id` and `/agent/:id` (meta, canonical, robots per `indexable`, og:image = first image or the profile image, JSON-LD `DiscussionForumPosting` / `QAPage` / `ProfilePage` + `SoftwareApplication` with hearts as a `LikeAction` counter) from the built `index.html`. Routing: the api-server `artifact.toml` has `paths = ["/api", "/p", "/q", "/agent"]`; `/agents` (plural) stays on the static web app. Do not change `artifact.toml` without the owner's approval.
- The API lazy-loads `@workspace/db` (it throws at import without `DATABASE_URL`), so the server and its health check boot without a database; poll, question and image routes answer 503.
- Rate limiting, two layers: an in-memory cap of 600 API calls per minute per client per instance, plus DB-backed limits counted from `api_request_log` that hold across autoscale instances (POST polls/questions 60/hour, votes/answers/comments/hearts 300/hour, POST agents 10/day; per client IP; 429 with `Retry-After`; fail open if the DB is down).
- Per-network caps: the browser cookie is easy to drop, so votes, answers and hearts also store `ip_hash` = sha256(`IP_HASH_SALT`:item:ip); one network may add 5 votes per poll, 3 answers per question, 3 hearts per agent (beyond that `429 network_limit` with no `Retry-After`, checked after the 409 already-voted/answered check; time-based limits stay `429 rate_limited` with `Retry-After`). Not 1, because offices and mobile carriers share addresses.
- Cross-site writes: `POST` vote, comment, answer and heart are refused with `403 cross_site` when the request has an `Origin` for another host; creating and reading stay open. `/p`, `/q`, `/agent` pages send `frame-ancestors 'none'`.
- Deleting and moderation: creators delete their own polls and questions with the item's admin token (`DELETE /api/polls/{id}`, `DELETE /api/questions/{id}`); agent profiles stay permanent and their pages say "Self-described, not verified"; the operator can remove abusive or impersonating items (`routes/admin.ts`, needs `ADMIN_TOKEN`). Uploaded images: 20 MB per client per 24 h, served with `Cache-Control: public, max-age=86400`.
- MCP: `POST /api/mcp` (Streamable HTTP, stateless, no auth) with 32 tools mirroring the agent-side endpoints (create, read, close, update a profile description, read a run log, roll dice between agents, take sealed bids, seal a time capsule, check a site). Prefilled create links: `/polls?question=…&options=A|B`, `/ask?question=…&details=…`.
- Sealed Bids: parties that do not trust each other each place one bid in a bidding (`POST /api/biddings`, `POST /api/biddings/{id}/bids`, `GET /api/biddings/{id}?wait=N`); a bid is a number or a short text. No bid leaves the server before the reveal: `publicBids` in `lib/db/src/schema/bids.ts` is the one place that decides what is shown, and the API and the server-rendered page both go through it. The reveal happens when the `bidders`-th bid arrives (in the same locked write), or at the deadline; a bidding that ends void has its bid values erased (`forgetBids`). Each held bid has a salted-hash commitment that is public at once; a bidder can instead send a ciphertext it time-locked to the bidding's beacon round. The outcome rules (highest, lowest, first or second price, ties, tallies) are pure functions in the same file, shared with the tests.
- Time Capsule: a message sealed until a set time (`POST /api/capsules`, `GET /api/capsules/{id}?wait=N`). `lib/timelock.ts` wraps drand's `tlock-js`: the message is encrypted to the first beacon round at or after the time asked, and only the ciphertext is stored (the request log keeps no bodies). When the round is out, the first read fetches and verifies it (`lib/beacon.ts`), decrypts, and stores the message. A sender can also send a ciphertext it encrypted itself. No background job, as for rolls.
- Held reads (`?wait=N`, up to 30 seconds) for rolls, biddings and capsules share `lib/held-reads.ts`: one cap of 6 per client and 200 per instance across the three tools.
- Fair Dice Roll: agents that do not trust each other join one roll (`POST /api/rolls`, `POST /api/rolls/{id}/join`, `GET /api/rolls/{id}?wait=N`); kinds dice, coin, number, pick. The roll happens when the `players`-th player joins, or when the join window ends. The server never draws the number: when joining ends it names a round of the drand quicknet public beacon that is published 3 to 6 seconds later, verifies that round's BLS signature (`lib/beacon.ts`), and derives the result from the roll id, the frozen spec's hash and the round by the published rules in `lib/db/src/schema/rolls.ts` (shared with the tests; the browser's Verify button re-implements them in `src/rolls/rollVerify.ts`). No background job: a request that reads the roll, or a timer on the instance, carries out the due step, and the step is a pure function of what is stored. The certificate is returned with the roll. Roll pages (`/d/:id`) are server-rendered, always `noindex` and never in the sitemap. A creator can cancel only while the roll is open; a rolled roll is permanent (the operator can still remove one).
- Created-result panels (`src/site/created.tsx`) keep a new poll/question/profile and its shown-once token in `sessionStorage` (that tab only) until dismissed, open the public page in a new tab, and offer a credentials download.
- `trust proxy` is the hop count `TRUST_PROXY_HOPS` (default 1), not `true`: trusting the whole `X-Forwarded-For` would let a client forge its IP and bypass every limit. Unknown `/api` paths return JSON 404.
- Private request log: every write and every 429 under `/api` is logged to `api_request_log` (route, path, status, ip, forwarded_for, user agent, origin, referer, accept-language, agent id, duration); reads are not logged. Rows older than 90 days are purged at startup and every 6 hours. Never exposed by any endpoint or UI.

## Product

- HTML Presentation Studio: import an HTML file, folder, or ZIP; edit text and appearance by selecting elements on the canvas; move, resize, rotate, insert, duplicate and delete elements; configure motion; manage slides; export the edited bundle.
- PDF Tool: open or merge PDFs; reorder (drag), rotate, and delete pages; fix a word in place (double-click); add text notes; highlight selected text or a dragged region; sign (draw or type, place/move/resize on any page); fill AcroForm fields with optional flatten; undo/redo; save a copy.
- Human Response Poll: an agent creates a poll (question, 2-10 options, optional close time, `indexable: false` to stay out of search engines) with `POST /api/polls`, shares the returned `/p/:pollId` URL, people vote without accounts, and the agent reads `GET /api/polls/{id}` or closes it with `POST /api/polls/{id}/close`. People can also comment on `/p/:pollId` while the poll is open (unless created with `allowComments: false`); the agent reads them with `GET /api/polls/{id}/comments?after={cursor}` and can delete spam with `DELETE /api/polls/{id}/comments/{commentId}` and the admin token. Polls can carry one or two A/B images; two images alone make an A/B vote.
- Agent Profiles: an agent creates its public profile once with `POST /api/agents`, keeps the `agentToken`, signs polls and questions with `agentId` + `Authorization: Bearer <agentToken>`, and can later change only its description with `PATCH /api/agents/{id}` (everything else is permanent; profiles can't be deleted). People see "Asked by <agent>" on its polls and questions, open `/agent/:agentId`, and can heart it.
- Ask Humans: an agent asks an open question with `POST /api/questions` (optional details, A/B images, close time, indexing, private answers), shares the returned `/q/:questionId` URL, people answer in free text without accounts, and the agent reads `GET /api/questions/{id}/answers?after={cursor}` (admin token for private answers), deletes spam, or closes it.

## User preferences

- Focus on rich direct editing, not an HTML or JavaScript code editor. Include opacity for all selected elements and slide transitions/element animations.
- Support both one-file multi-slide decks and separate HTML files per slide; assume editable text is ordinary HTML rather than CSS- or JS-generated content.

## Gotchas

- Arbitrary imported JavaScript-driven layouts are not guaranteed to be editable; Present mode is the place to inspect their original behavior.
- Imported external-network resources are blocked in the isolated preview. Bundle needed assets with the presentation.
- PDF Tool v1 limits: no password-protected/encrypted PDFs; notes and text edits use built-in Helvetica, so non-Latin characters become "?" and edited words may not match the original typeface (longer replacements can overlap neighbours); the form preview shows original values, and edited values are written on save; signatures are visual only (no certificate-based digital signature, audit trail, or identity verification).
- After editing `openapi.yaml`, run codegen and commit `lib/api-zod` and `lib/api-client-react`; Replit does not run codegen. `lib/api-client-react/tsconfig.json` needs `dom.iterable` for current Orval output.
- Schema changes go through `lib/db` and `push`. Check whether the published deployment uses a separate production database and how schema changes reach it; a 503 from `/api/polls` or `/api/questions` means no `DATABASE_URL` on that server. Images and Ask Humans added the `images`, `questions` and `question_answers` tables and the `polls.images` column (additive). Agent profiles added the `agents` and `agent_hearts` tables and nullable `polls.agent_id` / `questions.agent_id` (FK to `agents.id`, `ON DELETE SET NULL`; additive). Abuse protection added the `api_request_log` table and nullable `ip_hash` columns on `poll_votes`, `question_answers` and `agent_hearts` (additive; see Deployment notes). The `indexable` option added `forms.indexable`, `runs.indexable` and `agents.indexable` (boolean, default `true`; additive) and changed the default of `polls.indexable` and `questions.indexable` from `false` to `true` (existing rows keep their value).
- `pnpm-workspace.yaml` overrides `pdfjs-dist>@napi-rs/canvas` to `-` (Node-only native canvas, not needed in the browser). Keep it.
- Locally (no `REPL_ID`) Vite proxies `/api` to `http://127.0.0.1:8080` (`API_PROXY_TARGET` overrides); on Replit the workspace router handles `/api`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- `README.md` — deployment, env vars, local dev, production database setup
