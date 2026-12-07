---
name: Artifact manifest merge validation
description: Why a conflicted artifact manifest needs a valid base before validated replacement
---

Artifact manifest replacement validates the existing document as well as the proposed replacement. A current manifest containing Git conflict markers cannot be repaired merely by passing a valid temporary document.

**Why:** During a Git merge, conflict markers made the web artifact disappear from registration, and the replacement callback rejected the existing TOML before processing the clean proposal.

**How to apply:** When resolving manifest conflicts, first select a known-valid merge-side manifest as the base, preserving its immutable identity. Then apply the intended merged configuration through the validated temporary-file workflow. Do not recreate the artifact or change its identity.
