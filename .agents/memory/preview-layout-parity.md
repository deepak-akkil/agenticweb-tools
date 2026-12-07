---
name: Preview layout parity
description: Why the editor must scale a presentation-sized rendering instead of rendering in a smaller viewport.
---

The editor preview must use the same logical rendering viewport as Present mode in the current app window. Fit that rendering into the editor using visual scaling, not a smaller document viewport or edited font sizes.

**Why:** The user needs the editor to diagnose actual presentation layout. Matching only aspect ratio produced misleading overflow: fixed-pixel fonts stayed large while available layout width shrank. Responsive CSS and viewport-relative units can also differ when the preview uses the editor panel's dimensions.

**How to apply:** Keep aspect-ratio selection and editor zoom as display preferences. Compare logical element geometry and line wrapping between Edit and Present, and preserve scaling-aware pointer interaction. Do not change the original deck merely to make it fit the editor.