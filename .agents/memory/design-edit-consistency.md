---
name: Design edit consistency
description: Why opaque-frame edits need synchronous authoritative history and explicit flush acknowledgements.
---

Advance the authoritative project synchronously when processing edits; do not wait for React to render before another operation can read it. Export and slide navigation must await a preview acknowledgement sent after its pending text commits.

**Why:** A single user interaction can generate several queued changes: rich text, template application, and saved template metadata. Render-captured snapshots can overwrite earlier changes even when each operation works in isolation. Parent clicks can also run before an iframe's final text message arrives.

**How to apply:** Extend the existing edit/flush protocol when adding new editor modes or the animation engine. Commit before acknowledging, validate the source window and request identity, and fail explicitly on timeouts instead of exporting a stale deck.

Rich-text guards must accept text-only multiline blocks and nested lists while excluding layout roots and media. Root replacements must reconcile the editor's live target, source tag, and selection together.

**Why:** Browser-generated Enter markup and list conversions can change a text container's structure. Rejecting it after the first operation leaves subsequent changes visible but unsaved; retaining a disconnected editing target has the same failure.

**How to apply:** Verify formatting transitions through continued typing and export, not only the initial visual change. Keep regressions that execute the bridge commands rather than checking their source strings.

Keep paragraph editing markup valid in both the live DOM and saved HTML; use BR line breaks rather than DIV/P block children inside a P.

**Why:** Re-parsing invalid P/block nesting moves blocks out of the paragraph. Replacing that paragraph on every keystroke can leave progressively truncated sibling copies behind, even while the live editor initially looks correct.

**How to apply:** Normalize paragraph commits, retain the caret, and inspect exported text after real Enter and continued typing. Source-only normalization is insufficient if it leaves the live selection paths different from saved paths.

Capture the actual native selection before normalizing an input commit, not afterward. Use source-first transformations for block/list root changes, after flushing pending word edits.

**Why:** Restoring the previous saved range after each native input can insert every new character before the last, reversing typed text. Browser Range behavior during root reparenting also differs from simple VM mocks.

**How to apply:** Keep word-level formatting in the preview where its range exists, but make structural toolbar operations atomic source edits with explicit replacement-selection reconciliation. Validate captions against accepted source, not only preview selection messages.

For text beside icons or media, change only its direct text node. Temporary editing wrappers must remain preview-only and be removed before clipboard snapshots, navigation, export, or resolving other element paths.

**Why:** Replacing the whole container can remove neighbouring assets. A temporary element also changes child-element indices even when it looks identical, so persisting it or using those indices against the source can edit the wrong object.

**How to apply:** Extend the existing flush acknowledgement for temporary editor modes and verify exported media and sibling identity after editing, not just the visible text.

Resolve double-click editing to the closest eligible clicked text run rather than automatically promoting it to a paragraph.

**Why:** Selecting all text in a larger paragraph can remove neighbouring formatted runs when the user intended to replace only the clicked label. The previously selected layout container is not a reliable editing target.

**How to apply:** Preserve the clicked run's root attributes and surrounding siblings; use direct-node editing for text sharing a container with media.