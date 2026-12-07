---
name: Per-element click effects
description: How the lightbox / click-effects feature stores settings and where its runtime is injected; constraints that are easy to break.
---

Per-element effects (first one: click-to-expand lightbox) are stored as `data-studio-effect*` attributes on the element in the saved source. The script that performs them is never saved: it is injected only into the Present preview and into exported files.

**Why:** saved source stays clean, the newest runtime is always used, and Edit mode keeps clicks for selection (the Edit preview already disables imported scripts).

**How to apply:**
- Present preview: `installPresentEffects` disables a runtime saved by an older export *in place* (type swap), never removes it, so element paths stay aligned with the saved source.
- Standalone export installs through the DOM at the end of `inline()`; every slide frame of an embedded deck goes through `inline()` so each frame gets its own copy.
- ZIP export is text-level (`injectEffectsIntoSource`) and keeps the exact source; embedded srcdoc decks need per-slide injection, never wrapper-level (slides live in a JS string, and a literal closing script tag would end the wrapper script).
- The runtime must stay ASCII, ES5-style and free of a literal closing script tag; tests enforce this.
- Lightbox copies of non-image elements are a computed-style snapshot (every property inline, important). Pseudo-elements with plain-string content are rebuilt as spans, and native `::before/::after` are switched off inside the styled copy to avoid duplicates. The wrapper is not clipped, so overhanging badges stay visible.
- Avoid Shadow DOM for the overlay: SVG `<use href="#id">` breaks across shadow roots.
- The old test files use workspace-root relative paths: run `node --test` from the workspace root, not from the artifact directory.
