---
name: Size caps vs explicit resizing
description: Why images/items could not be enlarged past ~70% of the slide height, and the rule that now lets any explicit size win over max-width/max-height.
---

Inserted images, video and audio start with an inline `max-height:70%` so tall pictures fit the slide at insert time. That cap silently clamped every later resize (handle drag and inspector Height), so nothing media-like could reach the full slide. Imported decks have the same trap through stylesheet rules such as `p{max-width:760px}`.

Rule now in place: setting a width or height switches off the max cap on that same axis only (`max-width` for width, `max-height` for height), whether the cap is inline or from a stylesheet. The insert-time cap stays as the initial fit.

**Why:** the user could not make an image fill the slide ("stuck at about 70% of the height"). Removing the cap at insert would let a tall portrait image overflow the slide at 40% width, so the cap is kept and released only when the user sizes the element.

**How to apply:**
- Any new code path that writes an explicit `width`/`height` must release the cap too, or the clamp comes back. Inspector edits do it in the host (`previewStyles` adds `max-*: none` from the computed caps in the selection snapshot, so live preview and saved slide agree). The resize handle and "Match width/height" do it inside the preview bridge and post the `none` values with the size.
- Known separate gap: "Match width/height" does not apply its styles to the live preview, and the host treats the committed batch as already displayed, so the canvas looks unchanged until the slide is rebuilt (switch slides and back). The saved document is correct.
- A width-only edit must leave `max-height` alone, otherwise a tall image jumps taller than the slide.
- Clearing a size (empty or `auto`) never releases a cap, and a patch that sets the cap itself keeps it.
- Preview-bridge style keys are posted in kebab-case (`max-height`); the host applies them with `setProperty`, which ignores camel-case names.
