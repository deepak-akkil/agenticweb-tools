---
name: Clipboard asset identity
description: Why copied and cut objects must follow image identity through renames, repairs, and undo.
---

Keep copied object markup independent of the current source element, and bind its images to asset identity rather than filenames alone. Never discard the object clipboard merely because an image is renamed or repaired.

**Why:** A cut object may exist only in the clipboard. Cached filename references can become invalid after a rename, while a forward-only filename rewrite becomes invalid again on undo. Even collision-free rename chains can reuse another copied image's old filename, so sequential substitutions can silently replace one image with another.

**How to apply:** Resolve known images by retained Blob identity when pasting. Track repairs for initially missing resources in undoable project state. Resolve every binding first, then rewrite resource references once against the original markup using the complete mapping. Preserve URL suffixes and fail explicitly without consuming the clipboard if a previously available asset cannot be resolved.