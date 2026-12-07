---
name: File-drop overlay and in-app drags
description: Why the app-wide "Drop files to add to this project" overlay is gated on file drags, and why the root still cancels every dragover.
---

The overlay opens only when a drag carries files from outside the page (`dataTransfer.types` includes `Files`, checked by a small shared helper). Drags that start inside the studio, such as reordering slides in the sidebar or dragging selected text, must never open it.

**Why:** the user reported that dragging a slide thumbnail opened the "Drop files to add to this project" popup. The root `dragover` handler used to show it for every drag, and the slide rows only stop propagation while the pointer is inside the slide list, so moving out of the list (toward the canvas or the panels) showed the overlay.

**How to apply:**
- A new in-app drag source must not put `Files` in its drag data.
- The root handler still calls `preventDefault()` on every drag, as before, so a stray drop of a link or image from another window does not navigate away from unsaved work. Only the overlay is gated.
- Checked in a real browser: media-tab thumbnails drag natively with `text/uri-list` and `text/html` (no `Files`), and images in the editing preview never start a native drag, so no extra drag tracking is needed.
