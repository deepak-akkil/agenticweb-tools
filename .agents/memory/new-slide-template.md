---
name: New slides inherit the deck template
description: Why a newly added slide copies the template from existing slides' markup (not a stored record), and what must stay in step with that.
---

When a deck already uses a template, "New slide" gives the blank slide that same template and refreshes the "03 / 05" number on every other templated slide, all inside the same undo step as the slide creation. The template is read back from the nearest templated slide (slides before the new one first, nearest first, then later slides): the config stored on its template `<style>`, plus its logo and the shared background-image rule. It is then applied with the normal template applier.

**Why:** there is no deck-level "current template" record, and a draft template is never saved to the library, so the slides themselves are the only source that survives export/import, undo and "Remove applied template".

**How to apply:**
- Every path that creates a slide should go through the add-slide path, or styling and numbers drift. Duplicate keeps the clone's template but does not renumber; Delete and Reorder do not renumber either (only applying a template does). The user has not asked for those.
- If the data the applier writes onto a slide changes (config attribute, image rules, owned items), change the reader in the same commit. The reader re-validates everything through the template normalizer, so imported files cannot inject unsafe values.
- The unit tests run the plumbing on fake JSON-serialized documents because there is no HTML parser in the test environment. Real parsing was only proven in the browser (section deck, single-file embedded deck, separate files): re-run an e2e after touching it.
