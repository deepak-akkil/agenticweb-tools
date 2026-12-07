const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const moduleResult = { exports: {} };
const compiled = ts.transpileModule(fs.readFileSync('artifacts/html-presentation-studio/src/studio/stackingOrder.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
new Function('exports', compiled)(moduleResult.exports);
const { applyStackOrder } = moduleResult.exports;

function fixture() {
  const defaults = { position: 'static', zIndex: 'auto', opacity: '1', isolation: 'auto', display: 'block',
    transform: 'none', filter: 'none', translate: 'none', rotate: 'none', scale: 'none', clipPath: 'none' };
  const doc = { defaultView: { getComputedStyle: el => ({ ...defaults, ...el.computed, ...el.inline }) } };
  let index = 0;
  function node(computed = {}, parent = null) {
    const el = { ownerDocument: doc, parentElement: parent, children: [], tagName: 'DIV', computed, inline: {},
      order: index++, locked: false, priorities: {},
      matches: () => false,
      contains(other) { for (let n = other; n; n = n.parentElement) if (n === this) return true; return false; },
      closest() { for (let n = this; n; n = n.parentElement) if (n.locked) return n; return null; },
      compareDocumentPosition(other) { return this.order < other.order ? 4 : 2; },
    };
    el.style = { setProperty(key, value, priority) {
      el.inline[key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
      el.priorities[key] = priority;
    } };
    if (parent) parent.children.push(el);
    return el;
  }
  return { node, root: node() };
}

test('front uses stylesheet z-index and retains stylesheet absolute positioning', () => {
  const { node, root } = fixture();
  const selected = node({ position: 'absolute' }, root);
  node({ position: 'absolute', zIndex: '800' }, root);
  const changes = applyStackOrder([selected], root, 'front');
  assert.equal(selected.inline.zIndex, '801');
  assert.equal(selected.inline.position, undefined);
  assert.equal(selected.priorities['z-index'], 'important');
  assert.ok(changes.some(change => change.element === selected && change.styles['z-index'] === '801 !important'));
});
test('front elevates the enclosing transformed stacking context without moving the object', () => {
  const { node, root } = fixture();
  const wrapper = node({ transform: 'translateX(0px)', zIndex: '1', position: 'relative' }, root);
  const selected = node({ position: 'absolute', zIndex: '2000' }, wrapper);
  node({ position: 'absolute', zIndex: '50' }, root);
  applyStackOrder([selected], root, 'front');
  assert.equal(wrapper.inline.zIndex, '51');
  assert.equal(selected.parentElement, wrapper);
  assert.equal(selected.inline.position, undefined);
});
test('front compares descendants of non-stacking layout wrappers', () => {
  const { node, root } = fixture();
  const wrapper = node({}, root);
  const selected = node({}, root);
  node({ position: 'absolute', zIndex: '900' }, wrapper);
  applyStackOrder([selected], root, 'front');
  assert.equal(selected.inline.zIndex, '901');
});
test('forward and backward cross the next layer, not an arbitrary plus or minus one', () => {
  const { node, root } = fixture();
  const selected = node({ position: 'absolute', zIndex: '5' }, root);
  node({ position: 'absolute', zIndex: '100' }, root);
  node({ position: 'absolute', zIndex: '500' }, root);
  applyStackOrder([selected], root, 'forward');
  assert.equal(selected.inline.zIndex, '101');
  applyStackOrder([selected], root, 'backward');
  assert.equal(selected.inline.zIndex, '99');
});
test('back preserves selection relative order and isolates the slide background', () => {
  const { node, root } = fixture();
  const first = node({ position: 'absolute', zIndex: '20' }, root);
  const second = node({ position: 'absolute', zIndex: '30' }, root);
  node({ position: 'absolute', zIndex: '-5' }, root);
  applyStackOrder([second, first], root, 'back');
  assert.equal(first.inline.zIndex, '-7');
  assert.equal(second.inline.zIndex, '-6');
  assert.equal(root.inline.isolation, 'isolate');
});
test('locked ancestry rejects the entire operation', () => {
  const { node, root } = fixture();
  const wrapper = node({}, root); wrapper.locked = true;
  const selected = node({}, wrapper);
  assert.deepEqual(applyStackOrder([selected], root, 'front'), []);
  assert.deepEqual(root.inline, {});
});
test('all four menu actions and old controls use the same preview stack command', () => {
  const menu = fs.readFileSync('artifacts/html-presentation-studio/src/studio/CanvasContextMenu.tsx', 'utf8');
  for (const label of ['Bring to front', 'Bring forward', 'Send backward', 'Send to back']) assert.ok(menu.includes(label));
  assert.match(menu, /studio\.arrangeSelection\(order\)/);
  const panel = fs.readFileSync('artifacts/html-presentation-studio/src/studio/ObjectDesignControls.tsx', 'utf8');
  assert.match(panel, /command: 'stack'/);
  const hook = fs.readFileSync('artifacts/html-presentation-studio/src/studio/usePresentationStudio.ts', 'utf8');
  assert.match(hook, /const bringForward = \(\) => arrangeSelection\('forward'\)/);
  assert.match(hook, /const sendBackward = \(\) => arrangeSelection\('backward'\)/);
  assert.match(hook, /change\.path\.length===0&&Object\.keys\(change\.styles\)\.every\(key=>key==='isolation'\)/);
});