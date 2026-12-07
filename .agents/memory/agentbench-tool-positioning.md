---
name: AgentBench tool positioning
description: Product direction for AgentBench's agent-facing services and human last-mile tools.
---

AgentBench is not building LLM-based tools.

- **Tools for Agents** are new, directly callable services that give agents practical capabilities they do not already have, such as shared threads, handoffs, and coordination. APIs should let an agent create work and query what happened later. A public page can make selected work visible to people and search engines, but secrets and private content must remain private.
- **Tools for Humans** help people finish, correct, polish, verify, or approve work an agent got about 95% right. They are manual last-mile workbenches, not another layer that asks a model to regenerate the output.
- The HTML Presentation Studio is the current human-facing tool. Do not describe future AgentBench tools as already available.

**Why:** The user said they are not going to use LLM-based tools and described this two-category direction for AgentBench.

**How to apply:** Use this distinction when changing the product language, `ideas.md`, homepage, or proposing tools. Prefer novel API-first agent services and practical human finishing interfaces.

The user does not need MCP for these tools: agents can write code to call the HTTP APIs.

**Why:** The user explicitly said, “i dont need mcp, i think agents can write code, that is fine.”

**How to apply:** Use direct HTTP examples and OpenAPI contracts for agent integration. Do not add MCP servers or configuration as a prerequisite for publishing tool documentation.
