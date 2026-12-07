const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const base = path.join(__dirname, '../src/studio');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const module = { exports: {} };
  cache.set(file, module.exports);
  const source = fs.readFileSync(file, 'utf8') + (path.basename(file) === 'preview.ts' ? '\nexport { makeBridge };' : '');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', code)(
    name => name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name),
    module, module.exports,
  );
  return module.exports;
}

const clipboard = load(path.join(base, 'objectClipboard.ts'));
const { makeBridge } = load(path.join(base, 'preview.ts'));
const mediaRepair = load(path.join(base, 'mediaRepair.ts'));

test('object path capture sorts in document order and excludes nested duplicate selections', () => {
  assert.deepEqual(clipboard.normalizeSelectionPaths([[3, 1], [1], [3, 1, 0], [2], [1]]), [[1], [2], [3, 1]]);
  assert.deepEqual(clipboard.normalizeSelectionPaths([[], [-1], [1.5], [0, 2]]), [[0, 2]]);
  assert.equal(clipboard.isCapturePath([]), false);
  assert.equal(clipboard.isCapturePath([0, 2]), true);
});

test('relative object image and CSS references rebase between source and destination files', () => {
  assert.equal(clipboard.rebaseLocalUrl('../assets/photo%20one.jpg?size=2', 'decks/slides/a.html', 'projects/new.html'),
    '../decks/assets/photo%20one.jpg?size=2');
  assert.equal(clipboard.rebaseLocalUrl('https://cdn.test/a.png', 'a.html', 'b.html'), 'https://cdn.test/a.png');
  assert.equal(clipboard.rebaseLocalUrl('#section', 'a.html', 'b.html'), '#section');
  assert.equal(clipboard.rebaseCssUrls('background:url("../img/a.png");', 'decks/a.html', 'project/b.html'),
    'background:url("../img/a.png");');
  assert.equal(clipboard.rebaseSrcset('assets/a.png 1x, data:image/png;base64,AAAA 2x', 'decks/a.html', 'decks/b.html'),
    'assets/a.png 1x, data:image/png;base64,AAAA 2x');
});

test('paste targets honor table/list/SVG and phrasing-content constraints', () => {
  assert.equal(clipboard.canContainObject('table', 'tr'), true);
  assert.equal(clipboard.canContainObject('ul', 'li'), true);
  assert.equal(clipboard.canContainObject('table', 'div'), false);
  assert.equal(clipboard.canContainObject('h1', 'div'), false);
  assert.equal(clipboard.canContainObject('h1', 'span'), true);
  assert.equal(clipboard.canContainObject('svg', 'circle', 'http://www.w3.org/2000/svg', 'http://www.w3.org/2000/svg'), true);
  assert.equal(clipboard.canContainObject('svg', 'div', 'http://www.w3.org/2000/svg'), false);
  assert.equal(clipboard.canContainObject('div', 'td'), false);
  assert.equal(clipboard.canContainObject('div', 'li'), false);
});

test('ID-reference helper remaps internal SVG/link fragments without touching unrelated URLs', () => {
  const ids = new Map([['shape', 'studio-object-1']]);
  assert.equal(clipboard.remapIdReferences('url(#shape) #shape https://example.test/#shape', ids),
    'url(#studio-object-1) #studio-object-1 https://example.test/#shape');
  assert.equal(clipboard.remapIdReferences('#shape:hover { clip-path: url(#shape); }', ids),
    '#studio-object-1:hover { clip-path: url(#studio-object-1); }');
});

test('clipboard resource bindings follow Blob identity across rename, undo, redo, and path collisions', () => {
  const originalBlob = { token: 'original image' };
  const replacementBlob = { token: 'different image at reused path' };
  const binding = clipboard.bindClipboardResources(['assets/logo.png'], {
    'assets/logo.png': { blob: originalBlob },
  })[0];
  assert.deepEqual(clipboard.resolveClipboardResourcePath(binding, {
    'assets/logo.png': { blob: originalBlob },
  }), { path: 'assets/logo.png', blocked: false, missing: false });

  const afterRename = {
    'assets/logo.png': { blob: replacementBlob },
    'media/renamed-logo.png': { blob: originalBlob },
  };
  assert.deepEqual(clipboard.resolveClipboardResourcePath(binding, afterRename), {
    path: 'media/renamed-logo.png', blocked: false, missing: false,
  }, 'renamed asset is found by its original Blob, not by a reused old path');
  assert.equal(clipboard.resolveClipboardResourcePath(binding, {
    'assets/logo.png': { blob: originalBlob },
  }).path, 'assets/logo.png', 'undo restores the original asset location');
  assert.equal(clipboard.resolveClipboardResourcePath(binding, afterRename).path, 'media/renamed-logo.png',
    'redo restores the renamed asset location');
  assert.deepEqual(clipboard.resolveClipboardResourcePath(binding, {
    'assets/logo.png': { blob: replacementBlob },
  }), { path: null, blocked: true, missing: false },
  'a same-path different Blob is unavailable rather than silently substituted');
});

test('clipboard Blob bindings build original-to-current maps correctly across chained renames', () => {
  const blobA = { token: 'asset A' };
  const blobB = { token: 'asset B' };
  const bindings = clipboard.bindClipboardResources(['assets/a.png', 'assets/b.png'], {
    'assets/a.png': { blob: blobA },
    'assets/b.png': { blob: blobB },
  });
  const current = {
    'assets/b.png': { blob: blobA },
    'assets/c.png': { blob: blobB },
  };
  const replacements = Object.fromEntries(bindings.map(binding => [
    binding.originalPath,
    clipboard.resolveClipboardResourcePath(binding, current).path,
  ]));
  assert.deepEqual(replacements, {
    'assets/a.png': 'assets/b.png',
    'assets/b.png': 'assets/c.png',
  });
});

test('originally missing clipboard resources follow repair Blob history and retain broken URLs if still missing', () => {
  const repairedBlob = { token: 'repaired image' };
  const binding = clipboard.bindClipboardResources(['assets/missing.png'], {})[0];
  assert.deepEqual(clipboard.resolveClipboardResourcePath(binding, {}), {
    path: null, blocked: false, missing: true,
  });
  const repairedFiles = { 'renamed/final.png': { blob: repairedBlob } };
  const repairHistory = { 'assets/missing.png': repairedBlob };
  assert.deepEqual(clipboard.resolveClipboardResourcePath(binding, repairedFiles, repairHistory), {
    path: 'renamed/final.png', blocked: false, missing: false,
  });
  assert.deepEqual(clipboard.resolveClipboardResourcePath(binding, {}, {}), {
    path: null, blocked: false, missing: true,
  }, 'undo can restore the unresolved clipboard state');
  assert.equal(clipboard.resolveClipboardResourcePath(binding, repairedFiles, repairHistory).path,
    'renamed/final.png', 'redo restores the repair binding by Blob identity');
  assert.equal(clipboard.resolveClipboardResourcePath(binding, {
    'assets/missing.png': { blob: { token: 'new file at missing path' } },
  }).path, 'assets/missing.png', 'a newly restored file at the original path can repair the broken URL');
});

test('native inputs, nested contenteditable targets, and selected text keep browser clipboard behavior', () => {
  const inner = { tagName: 'SPAN', isContentEditable: true };
  const input = { tagName: 'INPUT' };
  const nested = { tagName: 'SPAN', isContentEditable: false, parentElement: { tagName: 'DIV', isContentEditable: true } };
  const textTarget = { tagName: 'DIV', isContentEditable: false };
  assert.equal(clipboard.shouldHandleClipboardShortcut({ key: 'c', ctrlKey: true }, inner), false);
  assert.equal(clipboard.shouldHandleClipboardShortcut({ key: 'x', metaKey: true }, input), false);
  assert.equal(clipboard.shouldHandleClipboardShortcut({ key: 'c', metaKey: true }, nested), false);
  assert.equal(clipboard.shouldHandleClipboardShortcut({ key: 'v', ctrlKey: true }, textTarget, true), false);
  assert.equal(clipboard.shouldHandleClipboardShortcut({ key: 'c', ctrlKey: true }, textTarget), true);
  assert.equal(clipboard.clipboardShortcutAction({ key: 'v', ctrlKey: true }), 'paste');
  assert.equal(clipboard.clipboardShortcutAction({ key: 'x', metaKey: true }), 'cut');
  assert.equal(clipboard.clipboardShortcutAction({ key: 'c', ctrlKey: true, altKey: true }), null);
});

test('iframe bridge routes object shortcuts only when selection and clipboard state allow it', () => {
  const bridge = makeBridge('edit', null, [0]);
  const start = bridge.indexOf("    document.addEventListener('keydown',e=>{");
  const end = bridge.indexOf("    window.addEventListener('scroll'", start);
  assert.notEqual(start, -1);
  let listener;
  const document = { addEventListener(type, callback) { assert.equal(type, 'keydown'); listener = callback; } };
  const sent = [];
  const selected = { isContentEditable: false };
  let selectionCollapsed = true;
  const frameWindow = { getSelection: () => ({ isCollapsed: selectionCollapsed }) };
  new Function('document', 'window', 'clipboardShortcutAction', 'isNativeClipboardTarget', 'isSlide', 'post', 'selected',
    `let target=selected,group=[],clipboardAvailable=true,selectionTool='move';
     ${bridge.slice(start, end)}`)(
    document, frameWindow, clipboard.clipboardShortcutAction, clipboard.isNativeClipboardTarget,
    () => false, (type, payload) => sent.push({ type, ...payload }), selected,
  );
  let prevented = 0;
  listener({ key: 'c', ctrlKey: true, target: selected, preventDefault() { prevented++; }, stopPropagation() {} });
  assert.deepEqual(sent.at(-1), { type: 'clipboard', action: 'copy', path: [] });
  assert.equal(prevented, 1);
  listener({ key: 'v', metaKey: true, target: selected, preventDefault() { prevented++; }, stopPropagation() {} });
  assert.deepEqual(sent.at(-1), { type: 'clipboard', action: 'paste', path: [] });
  const before = sent.length;
  selectionCollapsed = false;
  listener({ key: 'x', ctrlKey: true, target: selected, preventDefault() { prevented++; }, stopPropagation() {} });
  assert.equal(sent.length, before, 'an existing document text selection remains native');
  selectionCollapsed = true;
  listener({ key: 'x', ctrlKey: true, target: { tagName: 'TEXTAREA' }, preventDefault() { prevented++; }, stopPropagation() {} });
  assert.equal(sent.length, before);
  assert.equal(prevented, 2);
});