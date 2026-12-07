---
name: Live slide drafts
description: Why live inspector edits must be saved beyond normal blur events.
---

Live inspector drafts must be committed when canvas selection changes or export begins, not only on field blur. Use live iframe patches while typing and avoid rebuilding the whole presentation for each draft change.

**Why:** The sandboxed canvas bridge prevents default pointer-down behavior. Clicking a different slide element can therefore change selection without reliably blurring the parent inspector field, which otherwise loses the displayed draft before export.

**How to apply:** Preserve the draft's original slide and element path. Save that draft before changing selection, navigating, or taking an export snapshot. Structural edits and undo/redo should rebuild from saved source rather than replaying stale live drafts.

Undo must force a source-driven iframe rebuild even if the resulting HTML matches its original `srcdoc`.

**Why:** Live patches mutate the frame DOM without changing the parent `srcdoc` value. Undoing the first edit can therefore produce an identical `srcdoc` string, which React leaves untouched, displaying the edited DOM despite the restored source. Flushing a pending draft and undoing it in one batch can also leave the source reference unchanged.

**How to apply:** Explicitly invalidate preview building on history actions and remount the frame for completed source-driven rebuilds. Continue skipping rebuilds only for saves already applied to the live DOM. Selection clicks must not add undo entries.

Whole-element text replacement should save plain text and remain restricted to leaf elements. Mixed-content headings and paragraphs may expose their existing plain-text segments separately.

**Why:** Replacing an entire mixed-content heading would destroy colored or emphasized child spans. The user still expects all its words to be editable, not just the words already wrapped in a span. Pasting rich HTML into ordinary contenteditable regions can also introduce unintended markup.

**How to apply:** Keep inline whole-element editing plaintext-only and leaf-only. For mixed content, edit individual existing text nodes through the inspector, preserving child elements, boundary spacing, and stable sibling paths. Do not enable whole-container replacement merely to make its unwrapped words editable.

Treat arbitrary CSS drafts as literal declarations, not as structured-control commands. Canceling a preview must preserve redo and must not introduce implicit styles.

**Why:** Compatibility adjustments such as adding relative positioning for a position control can survive rollback if applied to arbitrary CSS. Likewise, recording a reverted draft as an edit discards redo even though the user canceled their change.

**How to apply:** Keep compatibility adjustments confined to structured controls. Resolve declaration order and priorities with native CSS parsing; commit only effective changes. Read original inline overrides from saved source, not the preview, whose local asset URLs and visibility states are temporary.

For rebuild transitions, retain the actual old iframe rather than recreating it from its previous HTML string. Make retained and loading frames inert, and accept readiness and edit messages only from the current frame.

**Why:** The displayed canvas can contain live changes that are absent from its original srcdoc. Recreating the old view would briefly revert those changes. An inactive frame that still accepts keyboard input can show edits that are discarded when the replacement becomes ready.

**How to apply:** Crossfade only after the replacement has loaded and painted. Keep one last-ready frame during rapid updates, discard obsolete readiness events, and preserve source-driven rebuilds for structural edits and Undo/Redo.