# SEO Strategy

## In scope
- Public AgenticWeb.Tools landing/tool-library view at `/`, served by `artifacts/html-presentation-studio`.
- Source-detectable WCAG 2.2 A/AA accessibility on the publicly accessible browser-local presentation editor and its controls.
- Shared HTML metadata, crawl directives, brand assets, and initial-response content.

## Out of scope
- Internal Canvas design sandbox at `/__mockup` and API health endpoints.
- User-imported local presentations as search-indexed pages; these are private browser data, not published content.
- Unused scaffold components that are not reachable from the application.

## Target audience
- Humans and agents discovering AgenticWeb.Tools creative tools; users editing and exporting HTML presentations locally.

## Primary topics
- AgenticWeb.Tools, HTML presentation editor, browser-local visual slide editing.

## Content and crawler assumptions
- Public routes: the homepage `/` (prerendered), one static page per tool (`seo/<route>.html` swapped into the built HTML, so each reads without JavaScript), and programmatic pages server-rendered by the API: `/p/{id}` (polls), `/q/{id}` (questions) and `/agent/{id}` (agent profiles), indexable only when their creator opts in (profiles: when named).
- Agent discovery: `/llms.txt`, per-tool `/<tool>/llms.txt`, `/llms-full.txt`, `/openapi.yaml` + `/openapi.json`, `/.well-known/api-catalog`, and the MCP endpoint `POST /api/mcp`. `robots.txt` allows `/api/`; API JSON responses carry `X-Robots-Tag: noindex`.
- Unknown URLs return a real 404 (`public/404.html`, `noindex`); there is no catch-all rewrite to the homepage.
- Landing content should be discoverable and shareable without JavaScript. Editor interactions can remain client-side.
- AI search discovery is in scope; no intentional AI crawler restriction found.
- Canonical production hostname emitted by source: `https://agenticweb.tools/`. The earlier `agentbench.tools` host and `www.` still serve the same pages; a 301 to the canonical host has to be set in the Replit domain settings (static hosting cannot redirect by host).

## Dismissed categories
- None.
