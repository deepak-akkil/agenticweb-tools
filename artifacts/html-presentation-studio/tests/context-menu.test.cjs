const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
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
const { makeBridge, slideElements, activatePreviewSlide } = load(path.join(base, 'preview.ts'));
const bridge = makeBridge('edit', null, [0]);
const { contextMenuBridge } = load(path.join(base, 'contextMenuBridge.ts'));
const { hasOriginalSlideOrder } = load(path.join(base, 'standaloneExport.ts'));

test('standalone export preserves the native wrapper only for the complete original slide order', () => {
  const file = 'decks/presentation.html';
  const pages = [`${file}::0`, `${file}::1`, `${file}::2`];
  assert.equal(hasOriginalSlideOrder(pages, file, 3), true);
  assert.equal(hasOriginalSlideOrder([pages[1], pages[0], pages[2]], file, 3), false);
  assert.equal(hasOriginalSlideOrder(pages.slice(0, 2), file, 3), false);
  assert.equal(hasOriginalSlideOrder([pages[0], pages[0], pages[2]], file, 3), false);
  assert.equal(hasOriginalSlideOrder([pages[0], 'other.html::1', pages[2]], file, 3), false);
  assert.equal(hasOriginalSlideOrder([`${file}::0`], file, 1), false);
});

function previewSlide(classes, display = '') {
  const tokens = new Set(classes.split(' ').filter(Boolean));
  const style = {
    display,
    priority: '',
    setProperty(name, value, priority) { this[name] = value; this.priority = priority; },
    removeProperty(name) { this[name] = ''; this.priority = ''; },
  };
  return {
    style,
    classList: {
      contains: name => tokens.has(name),
      toggle(name, enabled) { if (enabled) tokens.add(name); else tokens.delete(name); },
      remove: name => tokens.delete(name),
    },
  };
}

test('preview activates the chosen slide instead of leaving it transparent and exiting', () => {
  const slides = [previewSlide('slide active'), previewSlide('slide exit'), previewSlide('slide')];
  activatePreviewSlide(slides, 1);
  assert.equal(slides[1].classList.contains('active'), true);
  assert.equal(slides[1].classList.contains('exit'), false);
  assert.equal(slides[1].style.display, '');
  for (const index of [0, 2]) {
    assert.equal(slides[index].classList.contains('active'), false);
    assert.equal(slides[index].style.display, 'none');
    assert.equal(slides[index].style.priority, 'important');
  }
});

test('preview preserves flex/grid layouts and removes only the selected inline hiding rule', () => {
  const slides = [previewSlide('slide', 'flex'), previewSlide('slide', 'grid'), previewSlide('slide', 'none')];
  activatePreviewSlide(slides, 0);
  assert.equal(slides[0].style.display, 'flex');
  activatePreviewSlide(slides, 1);
  assert.equal(slides[1].style.display, '', 'previous temporary hiding is removed so the stylesheet controls layout');
  activatePreviewSlide(slides, 2);
  assert.equal(slides[2].style.display, '');
  const grid = previewSlide('slide', 'grid');
  activatePreviewSlide([grid], 0);
  assert.equal(grid.style.display, 'grid', 'an original explicit grid display is not changed to block');
});

test('nested grid sections and content within a single marked slide stay on one page', () => {
  const sections = [{ tagName: 'SECTION' }, { tagName: 'SECTION' }, { tagName: 'SECTION' }];
  const grid = { tagName: 'DIV' };
  const body = { children: [grid], querySelectorAll: selector => selector === 'section' ? sections : [] };
  assert.deepEqual(slideElements({ body }), []);
  const slide = { tagName: 'DIV', contains: element => sections.includes(element) };
  body.children = [slide];
  body.querySelectorAll = selector => selector === '.slide' ? [slide] : selector === 'section' ? sections : [];
  assert.deepEqual(slideElements({ body }), []);
});

test('explicit decks and legacy direct body sections still expose separate slides', () => {
  const sections = [{ tagName: 'SECTION', contains: () => false }, { tagName: 'SECTION', contains: () => false }];
  const body = { children: sections, querySelectorAll: () => [] };
  assert.deepEqual(slideElements({ body }), sections);
  body.children = [{ tagName: 'DIV' }];
  body.querySelectorAll = selector => selector === '.slide' ? sections : [];
  assert.deepEqual(slideElements({ body }), sections);
});

test('the full selection/context bridge remains valid JavaScript', () => {
  assert.doesNotThrow(() => new vm.Script(bridge));
});

test('a left click on blank slide space clears rather than selecting the slide', () => {
  const start = bridge.indexOf("    document.addEventListener('pointerdown',e=>{");
  const end = bridge.indexOf("    document.addEventListener('pointermove'", start);
  let listener, clears = 0;
  const document = { addEventListener(type, callback) { assert.equal(type, 'pointerdown'); listener = callback; } };
  new Function('document', 'post', 'isSlide', 'contentElement', 'clearCanvasSelection',
    `let selectionTool='move',handle={};${bridge.slice(start, end)}`)(
    document, () => {}, () => true, () => false, () => clears++,
  );
  listener({ button: 0, target: { isContentEditable: false }, preventDefault() {}, stopPropagation() {} });
  assert.equal(clears, 1);
  listener({ button: 2, target: {} });
  assert.equal(clears, 1);
});

test('slide root selection requires explicit permission and includes spacing metadata', () => {
  const start = bridge.indexOf('    function select(');
  const end = bridge.indexOf("    document.addEventListener('pointerdown'", start);
  const root = { tagName: 'SECTION', style: {}, hasAttribute: () => false };
  const body = {};
  let payload;
  const select = new Function('isSlide', 'document', 'clearGroup', 'paint', 'getPath',
    'getComputedStyle', 'baseSize', 'canEditText', 'columnInfo', 'post', 'directTextSegments',
    `let target=null,path=null;${bridge.slice(start, end)};return select;`)(
    el => el === root, { body, documentElement: {} }, () => {}, () => {},
    () => [0], () => ({ paddingTop: '80px', marginLeft: '12px' }), () => ({ w: 1440, h: 900 }),
    () => true, () => null, (type, value) => { payload = value; }, () => [],
  );
  select(root);
  assert.equal(payload, undefined);
  select(root, true);
  assert.equal(payload.isSlide, true);
  assert.equal(payload.textEditable, false);
  assert.equal(payload.styles.paddingTop, '80px');
  assert.equal(payload.styles.marginLeft, '12px');
  payload = undefined;
  select(body, true);
  assert.equal(payload, undefined, 'body outside the actual slide must never become an element selection');
});

test('right-click blank space opens the custom menu; only its select-slide action selects the root', () => {
  const root = { parentElement: {}, contains: () => false };
  let listener, clears = 0, picked, message;
  const document = { body: root, documentElement: {}, addEventListener(type, callback) { assert.equal(type, 'contextmenu'); listener = callback; } };
  const action = new Function('document', 'byPath', 'contentElement', 'clearCanvasSelection', 'select', 'post',
    `const ROOT=[0];let target=null,group=[];const innerWidth=1440,innerHeight=900;
     ${contextMenuBridge().replace(/    function clearCanvasSelection\(\)\{[\s\S]*?\n    \}/, '')}
     return contextAction;`)(
    document, () => root, () => false, () => clears++,
    (element, allowSlide) => { picked = { element, allowSlide }; },
    (type, payload) => { message = { type, ...payload }; },
  );
  listener({ target: root, clientX: 100, clientY: 50, preventDefault() {}, stopPropagation() {} });
  assert.equal(clears, 1);
  assert.equal(picked, undefined);
  assert.equal(message.type, 'context');
  assert.equal(message.hasSelection, false);
  assert.equal(message.canParent, false);
  action('selectSlide');
  assert.deepEqual(picked, { element: root, allowSlide: true });
});