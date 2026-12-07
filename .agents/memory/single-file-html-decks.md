---
name: Single-file HTML decks
description: User direction for editing complex HTML presentations without converting their source format.
---

Treat slides embedded inside a single HTML presentation as virtual pages; do not split the source into generated slide files merely to make it editable. Edits should preserve the original wrapper and its built-in playback/navigation on export. Extracted media can be copied into project assets without rewriting untouched source content. Offer both a project ZIP and a standalone HTML export that embeds local asset bytes directly into the HTML.

**Why:** The user explicitly rejected custom conversion of the sample deck and wanted the studio itself to handle complex presentations while still showing their individual slides. They also requested a single-file export with assets embedded, not just a ZIP with separate files. For missing media, they want a warning and an explicit choice to force export with empty media, not an automatic substitution.

**How to apply:** When adding support for another presentation format, prefer source-preserving discovery and edits over format conversion. Keep standalone export self-contained: warn and pause the download for missing media, then substitute empty media only if the user chooses Force export. Non-media dependencies still need to be present. Be clear about the formats the editor can actually inspect; arbitrary JavaScript-generated content may need a different adapter.

Keep embedded-data import and Edit mode free of imported JavaScript execution when expanding format compatibility.

**Why:** Embedded slide strings belong to JavaScript rather than strict JSON; legitimate escapes can cause a JSON error without a corrupt presentation. Supporting those files should not introduce evaluation of the wrapper or its expressions, which can execute untrusted code or change the DOM paths being edited. Original playback code is reserved for the explicit Present mode.

**How to apply:** Decode literal syntax safely and fail explicitly on expressions or unsupported structures. Preserve untouched wrapper text and edit the original literal ranges rather than normalizing or regenerating the full presentation. For decks whose content is hidden by playback-state classes, recreate the selected slide's visible state only in the temporary preview; do not enable imported scripts in Edit or force a flex/grid layout to block.

Treat ordinary nested semantic sections as content, not implicit slide boundaries.

**Why:** The studio also edits grid cards, table layouts, and content sections. Splitting those structures into virtual slides changes the grouping the user expects to reorder and violates source-preserving editing.

**How to apply:** Prefer explicit presentation markers for discovery. Preserve compatibility with legacy body-level section decks, but do not extend that heuristic to arbitrary nested sections.