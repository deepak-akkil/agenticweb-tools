---
name: Browser E2E for the studio
description: How to drive the real studio UI in headless Chromium, and why the testing subagent could not select elements in the preview.
---

The editing preview is a sandboxed `srcdoc` iframe (no same-origin access), so tools that script the parent page cannot reach inside it. The testing subagent reported "Nothing selected on canvas" after clicking an image there, while a direct DevTools-protocol run selected it fine, so the failure was in how the tester targeted the frame, not in the app.

**Why:** a false "selection is broken" verdict cost a full tester run before a direct harness showed the flow works.

**How to apply:**
- When the tester reports that clicks inside the preview do nothing, reproduce with a small DevTools-protocol script before changing app code.
- Chromium lives at `/repl/tools/bin/chromium`. Node's built-in `WebSocket` is enough to drive it; no browser library is installed.
- Launch with `--disable-site-isolation-trials --disable-features=IsolateOrigins,site-per-process`. Without them the sandboxed frame is out-of-process and `Page.createIsolatedWorld` fails with "No frame for given id found".
- Click inside the preview with real `Input.dispatchMouseEvent` at: iframe rect + element rect scaled by (iframe on-screen width / `offsetWidth`).
- Downloads work with `Browser.setDownloadBehavior` on the browser-level socket; ZIPs can be read with `python3 -m zipfile`.
- Never `pkill -f <pattern>` when the pattern is part of your own shell command line: it kills the shell.
- Undo/redo clears the canvas selection by design, so an empty inspector afterwards is expected.
- Drags need `button:'left'` on every `mouseMoved` event; without it the app sees a hover and a drag "fails" while the app is fine.
- The Delete/Backspace shortcut opens a confirmation (`role="alertdialog"`) instead of deleting, so assert on the dialog, not on the element count.
- Embedded multi-slide decks keep every slide in one document: counts like "heading" or "template item" are per-deck, not per-slide.
- Clicks inside a Radix dialog portal need scoping to the dialog's test id, because the design panel's preview reuses the same item test ids.
- Inspector number fields: focus + `select()` the input, `Input.insertText`, then press Enter (blurs and commits). A `<select>` needs the native `value` setter plus a bubbling `change` event for React to see it.
- To prove an edit was saved and not just shown live, click another slide row (`draggable-slide-N`) and come back: the preview is rebuilt from the saved document.
- Native drag and drop: enable `Input.setInterceptDrags`, press and move with `buttons:1` to get `Input.dragIntercepted`, then replay it with `Input.dispatchDragEvent`. Send `dragEnter` first, and 2-3 updates per position (Chrome fires `dragenter` on the first update at a new target and `dragover` on the next). Files from outside: `data:{items:[],files:[path],dragOperationsMask:1}`. Drags over the sandboxed preview iframe never reach the parent document.
- DevTools keyboard input needs native key codes; for Enter on native buttons also send `text: '\r'` with keyDown. Without that text Chromium can focus a button but not activate it.
