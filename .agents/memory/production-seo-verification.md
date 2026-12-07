---
name: Production SEO verification
description: Verify raw HTML at clean production URLs rather than relying on rendered fetches or generated files.
---

Check raw production HTML at the exact public clean URL when auditing SEO. Compare its title, canonical, primary content, and structured data with the intended route.

**Why:** Rendered fetches can run JavaScript and show correct tool content even when the initial production response is the homepage fallback. Correct generated HTML files do not prove the host serves them at clean URLs.

**How to apply:** Fetch without JavaScript and compare clean URLs with their explicit `.html` and `/index.html` variants. Treat deployed route responses as the evidence, not build output alone.
