---
name: AgentBench managed database provisioning
description: Replit-managed PostgreSQL setup for development and production.
---

AgentBench uses Replit-managed PostgreSQL. Development schema can be applied through the configured post-merge setup. If the development database contains only schema and no rows, Replit Helium does not automatically create a production database on publish; initialize production through the Database tool or Publishing settings. Production schema changes are applied through Publish, not by running Drizzle push against production.

**Why:** The published app existed while the production database was absent, and Replit documentation confirmed that an empty, schema-only development database does not trigger automatic production database creation.

**How to apply:** Check development and production database availability separately. If production is missing, initialize it in Replit’s UI, then let Publish apply the schema diff. Do not manually set a database connection string for Replit-managed PostgreSQL.
