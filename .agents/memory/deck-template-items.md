---
name: Deck template items and footer regions
description: How deck templates place logo/footer/number and the background image, and why new content must never be inserted inside a footer.
---

Template logo, footer text and slide number are three separate direct children of the slide root, each with its own position and size, laid out once in the template-slide designer dialog and applied through the scope selector. The background image is part of the template; it is stored once per document as a content-hashed shared style that slides reference by attribute, not repeated in each slide's CSS. Applying a template removes the older single combined footer container.

**Why:** the user said the icon and footer must not be combined, that the template should be a designed slide applied to every slide, and that a table inserted while the footer was selected could not grow wider than the footer. The cause was that the table was inserted after the selected footer child, so it became a child of the width-limited footer.

**How to apply:**
- Any new "insert after the selection" or paste path must go through the shared insertion-point helper, which puts content beside a footer region (template-owned item, `<footer>`, `role="contentinfo"`) instead of inside it.
- Keep template items as slide-root children; do not group them into a container again.
- "Side" in the original request was read as "slide" and the background image as a template property; the user had not confirmed either reading when the work was finished. If they say otherwise, a per-slide background control would be a separate addition.
