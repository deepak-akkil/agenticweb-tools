---
name: Decks whose script scales a fixed canvas
description: How Edit, thumbnails and Present handle decks that centre and scale a 1920x1080 stage with their own JavaScript.
---

Edit mode and thumbnails never run imported scripts, so a deck whose script does `translate(-50%,-50%) scale(fit)` on a fixed-size stage showed only its top-left quarter. A studio-authored shim (`stageFit`) now applies the centring in the preview copy only, and only for decks that contain scripts.

- Edit: the stage stays at scale 1. The shim reports the window size the stage needs (stage size plus any deck chrome, such as a 44px bar), and the editor uses that as the preview viewport instead of the screen's shape. The parent's iframe scaling does the fitting.
- Thumbnails: not interactive, so the shim scales the stage inside the frame. Their sandbox gets `allow-scripts` only when the shim is present, and inline `on*` handlers are stripped.
- Present: the deck's own script runs and always shows its first slide, so the chosen slide is moved to the front in the preview copy. Hiding the other slides alone does not work, because the deck's `render()` re-activates slide 0.
- Detection is the CSS signature "positioned, no transform, corner on the container centre". Other fit strategies are not handled.

**Why:** an inner scale in Edit would break drag/resize/align, whose bridge math assumes scale 1; running the deck script in Edit breaks the rule that imported JS never runs while editing.

**How to apply:** if a scripted deck still looks cut off in Edit, check whether its stage matches the signature before adding more detection. Do not add an inner scale to the interactive canvas. This narrows `preview-layout-parity.md`: for such decks the Edit viewport is the stage size, not the screen size.
