# Deploying to Replit

Deployment runbook for **agenticweb.tools**. Use this after pulling or merging changes and before each publish.
Keep it updated whenever a change introduces dependencies, database schema, environment variables, routing, or
manual setup. Project contributors and agents should read this before changing deployment configuration.

## Current release: changes that need deployment

- New tools: Structured Forms, Run Page, Agent-Readiness Checker, Markdown to Word / PDF, and Feedback Markup.
- New tool: Fair Dice Roll (`/dice`, roll pages `/d/:id`, API `/api/rolls`). It adds the table `rolls`, the dependency
  `@noble/curves`, two routing entries (section 4), and one outbound call: the API server
  reads rounds of the drand public randomness beacon over HTTPS (`api.drand.sh`, `api2.drand.sh`, `api3.drand.sh`,
  `drand.cloudflare.com`). If none can be reached a roll stays `rolling` and completes on a later read; nothing else is affected.
- New tools: Sealed Bids (`/bids`, bidding pages `/b/:id`, API `/api/biddings`) and Time Capsule (`/capsule`, capsule pages
  `/c/:id`, API `/api/capsules`). They add the tables `biddings` and `capsules`, the API dependency `tlock-js` (drand's
  timelock encryption library), and four routing entries (section 4). They call no new host: both read the same drand
  relays as Fair Dice Roll. If no relay can be reached, a capsule stays `sealed` and a bidding with time-locked bids
  stays `revealing` until a later read; nothing else is affected.
- New database objects: listed below. The development database has been updated; production still needs the Publish schema review.
- New dependencies: `marked`, `docx` (web), `web-push`, `zod` (API), `@noble/curves` (web and API: checks the beacon's
  BLS signature), `@opentelemetry/api` (API: the Anthropic SDK imports it at startup and it was not installed where the
  built server could find it), `tlock-js` (API: timelock encryption for Time Capsule and for time-locked sealed bids); use
  the committed lockfile.
- Routing: thirteen distinct static tool pages; API page paths now also include `/f`, `/r`, `/d`, `/b` and `/c` (section 4).
- Optional setup: browser push notifications, operator moderation, and legacy-domain redirects.
- SEO: preserve per-page HTML, metadata, PNG share images, and PNG/ICO favicons.
- API compatibility: profile creation requires a nonblank `name` and `description`, as specified by OpenAPI;
  clients that previously sent an empty object or name alone must supply both fields. Description updates must
  also remain nonblank; PATCH cannot clear a description with null, an empty string, or whitespace.

## 1. Pull and install

Pull the intended `main` revision in Replit and resolve conflicts before continuing. Favor the intended incoming
release, not stale generated output. Do not publish a tree containing conflict markers.

When Replit runs `scripts/post-merge.sh`, it installs dependencies and updates the **development** schema.
An ordinary Git pull is not proof that setup ran; if it did not, run the commands below against the workspace:

```bash
pnpm install --frozen-lockfile
pnpm --filter @workspace/db run push
```

If a schema command proposes dropping data or asks about an ambiguous rename, stop and review it; do not use
`push-force` to get past the prompt.

## 2. Database (required)

For **Replit-managed PostgreSQL**, apply schema changes to development only. In Publishing, confirm the production
database is configured, then review the proposed schema changes when publishing. Replit's Publish flow applies
the development-to-production schema diff. Do not point the workspace at production or run Drizzle push there.

The intended changes for this release are additive. Compare the actual Publish diff with this list:

| What | For |
|---|---|
| tables `forms`, `form_responses` | Structured Forms |
| tables `runs`, `run_events`, `run_watchers` | Run Page and its followers |
| table `rolls` | Fair Dice Roll: one row per roll, with its players, beacon round, result |
| table `biddings` | Sealed Bids: one row per bidding, with its bids, their commitments and the outcome |
| table `capsules` | Time Capsule: one row per capsule, with its ciphertext, beacon round and, once opened, the message |
| table `api_request_log` | private abuse log, purged after 90 days |
| column `ip_hash` on `poll_votes`, `question_answers`, `agent_hearts` | per-network vote, answer and heart caps |
| column `images.uploader_hash` | upload allowance per client |
| columns `forms.indexable`, `runs.indexable`, `agents.indexable` (boolean, default `true`) | whether search engines may index the form, run or profile page; `false` keeps it out of search engines and the sitemap |
| default of `polls.indexable` and `questions.indexable` changes from `false` to `true` | new polls and questions are public unless created with `indexable: false`; existing rows keep their value |

**Indexing/privacy review:** adding the new default-true columns also gives existing forms, runs, and agent
profiles `indexable: true`, making eligible pages discoverable in search and the sitemap. Existing poll/question
flags remain unchanged. Review whether existing content should become searchable before publishing; if not,
agree on a separate migration/privacy plan first. Form responses remain creator-token protected. A noindex flag
is not access control: anyone with the public link can still open its page.

Missing tables or columns can cause HTTP 500 responses even when `/api/healthz` succeeds. Health alone is not proof
that feature queries work.

Do not choose an option that overwrites production data with development data. Do not add schema mutation to
application startup or deployment build commands. If production uses an external database instead, stop and
confirm its separate migration procedure; Replit's Publish schema flow does not migrate external databases.

## 3. Secrets

Confirm these settings in **Publishing**, not just workspace Secrets. Keep existing production secrets stable;
do not print them, commit them, or paste them into chat.

| Name | Needed? | Setting |
|---|---|---|
| `DATABASE_URL` | yes | set by Replit's database |
| `PUBLIC_BASE_URL` | configure explicitly | `https://agenticweb.tools`; non-secret configuration |
| `IP_HASH_SALT` | strongly recommended | Preserve the existing strong secret; changing it resets per-network identity hashes |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | optional, all three or none | Run Page notifications; public/private key pair plus subject `mailto:hello@agenticweb.tools`. Store the private key as a secret. Do not rotate casually: existing subscriptions depend on it |
| `ADMIN_TOKEN` | optional | 32+ random characters; switches on the private moderation endpoints |
| `REDIRECT_HOSTS` | optional | Comma-separated legacy hosts, e.g. `agentbench.tools`; affects API-served pages, not the entire static site |
| `TRUST_PROXY_HOPS` | default `1` | Change only after verifying the actual trusted proxy chain; never use blanket trust |

If optional features are disabled:
- Without valid VAPID settings, run pages still work but browser following/notifications are unavailable.
- Without `ADMIN_TOKEN`, private moderation endpoints return 404.
- Without `DATABASE_URL`, the server can boot, but database-backed tools return unavailable errors.

## 4. Routing

Both `artifact.toml` files changed and Replit may ask to approve them:

- Web: one rewrite per page, no catch-all, so unknown addresses are real 404s and each tool page gets its own title.
- API: paths now include `/f` (forms) and `/r` (runs) next to `/api`, `/p`, `/q`, `/agent`.

Fair Dice Roll adds two more entries, approved by the owner on 2026-11-19. Until Replit has them, `/dice` and `/d/:id`
answer 404 in production (the API under `/api/rolls` and the MCP tools work regardless).

- Web: a rewrite pair `/dice` and `/dice/` to `/dice/index.html`, like the other tool pages.
- API: `/d` in `paths` (roll pages, server-rendered and always `noindex`).

Sealed Bids and Time Capsule add four more entries, approved by the owner on 2026-11-21 and applied. Until Replit has
them, `/bids`, `/capsule`, `/b/:id` and `/c/:id` answer 404 in production (the APIs under `/api/biddings` and
`/api/capsules` and the MCP tools work regardless).

- Web: rewrite pairs `/bids` and `/bids/` to `/bids/index.html`, and `/capsule` and `/capsule/` to `/capsule/index.html`.
- API: `/b` and `/c` in `paths` (bidding and capsule pages, server-rendered and always `noindex`). Paths match by
  whole segment, so `/b` does not take `/bids` and `/c` does not take `/check` or `/capsule`.

The configuration lives in:
- `artifacts/html-presentation-studio/.replit-artifact/artifact.toml`: static Vite output in `dist/public`.
- `artifacts/api-server/.replit-artifact/artifact.toml`: Node API, port 8080, startup health path `/api/healthz`.

Do not replace these with a duplicate workflow or put database migrations in the build command.

## 5. Validate, then publish

Run from the workspace root:

```bash
pnpm run typecheck
PORT=18250 BASE_PATH=/ pnpm --filter @workspace/html-presentation-studio run build
pnpm --filter @workspace/api-server run build
node --test artifacts/html-presentation-studio/tests/*.test.cjs
```

The web build also checks SEO output. In Preview, confirm the homepage lists all thirteen tools and the new pages load.
Check Forms, Run Page and Fair Dice Roll against the development database; remove temporary test records afterward.
A dice roll for one player (`POST /api/rolls` with `{"players": 1}`, then `GET /api/rolls/{id}?wait=10`) should be
`rolled` within about ten seconds; if it stays `rolling`, the server cannot reach the drand relays.
A capsule (`POST /api/capsules` with `{"message": "test", "opensInSeconds": 12}`, then `GET /api/capsules/{id}?wait=30`)
should be `opened` with its message about 15 to 20 seconds after it was sealed, and a bidding for two
(`POST /api/biddings` with `{"value": 1}`, then `POST /api/biddings/{id}/bids` with `{"value": 2}`) should come back
`revealed` at once. The first use of either after a restart can take a few seconds longer.

Then open **Publishing**, confirm production settings and database, review the schema diff, and click **Publish**.
A Git push or a working Preview does **not** update the published app. Agents must not publish automatically.

## 6. Check after publishing

These commands are read-only and do not create records or expose creator tokens:

```bash
B=https://agenticweb.tools
for p in polls ask agents forms runs dice bids capsule studio pdf markdown check feedback; do
  for suffix in "" "/"; do
    printf '%s ' "$p$suffix"
    curl -fsS --max-time 30 "$B/$p$suffix" | grep -o '<title>[^<]*' | head -1
  done
done
# Thirteen distinct tool titles, each shown twice. A homepage title on a tool URL is a routing regression.
curl -sS --max-time 30 -o /dev/null -w '%{http_code}\n' "$B/no-such-page" # 404
curl -fsS --max-time 30 "$B/api/healthz"                               # {"status":"ok"}
for f in robots.txt sitemap.xml llms.txt openapi.yaml openapi.json .well-known/api-catalog \
  manifest.webmanifest push-sw.js favicon-96x96.png favicon-48x48.png favicon.ico; do
  printf '%s ' "$f"
  curl -sS --max-time 30 -o /dev/null -w '%{http_code} %{content_type}\n' "$B/$f"
done
# All files should return 200, not homepage HTML. JSON files must be JSON; icons must be images.
# push-sw.js must have a JavaScript content type for notifications to work.
curl -fsS --max-time 30 "$B/api/runs/push-config"
# {"push":false} is expected when optional VAPID keys are not configured.
```

Also verify:
- Raw tool HTML contains its own description, canonical URL, H1/body, and share image—not just a different browser title.
- A controlled production form can be submitted and its responses read **only** with its creator token. Verify a
  controlled run can be created/read. Keep tokens private and delete only those test records afterward.
- Public form/run pages under `/f/:id` and `/r/:id` work; shared poll/question/profile links still work.
- A dice roll page under `/d/:id` works once the routing entries in section 4 are approved and applied; the same goes
  for bidding and capsule pages under `/b/:id` and `/c/:id`.
- If push is enabled, test a real browser subscription and notification. On iOS, use an installed Home Screen app.
- If rate limits identify everyone as the same proxy, inspect the trusted proxy chain using private operator
  access before adjusting `TRUST_PROXY_HOPS`. Do not expose abuse logs or guess a new hop count.

## 7. Manual domain and hosting checks

- Confirm TLS and DNS for `agenticweb.tools`. Configure legacy/www redirects through the appropriate hosting/domain
  settings, preserving paths and query strings. Verify them across both static pages and API-served pages;
  `REDIRECT_HOSTS` is not a site-wide redirect.
- Check compression for HTML and caching for hashed `/assets/` files. Do not cache public HTML as immutable.
- Make sure mail to `hello@agenticweb.tools` is delivered somewhere: every page now shows it for questions and feedback.

## If a deployment fails

- Build error: inspect the failed build output; do not bypass type or SEO checks.
- Health checks fail briefly **before** “Server listening”: distinguish startup probes from sustained failures.
- Health checks continue failing after startup: inspect that deployment revision's runtime logs and `/api/healthz`.
- Missing relation/column: verify the development schema and Publish database diff; do not run production DDL.
- Tool URLs return homepage HTML: verify explicit route rewrites and the per-tool built documents.
- Never “fix” a failing deployment by overwriting live data. Use Replit checkpoints or the appropriate production
  recovery controls when recovery is necessary; changing code alone does not undo database changes.

Reference: [How Publish updates a managed production database](https://docs.replit.com/features/data-and-storage/publish-database-changes).

## Never

- Don't show `api_request_log` or `run_watchers` in any page or endpoint.
- Don't change the `artifact.toml` files without the owner's approval.
