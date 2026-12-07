---
name: Imported presentation stacking
description: Preserve imported layout when correcting object order across CSS stacking contexts.
---

Resolve layer order in the live preview using computed CSS, including ancestor stacking contexts. Do not reparent imported objects just to raise them.

**Why:** Stylesheets, transforms, and opacity can trap an object beneath another branch even with a high inline z-index. Reparenting can break the imported deck's layout, selectors, and scripts.

**How to apply:** Keep all ordering controls on one shared path, persist necessary ancestor changes and CSS priority together, preserve existing absolute/fixed positioning, and isolate the slide background when using negative back layers.