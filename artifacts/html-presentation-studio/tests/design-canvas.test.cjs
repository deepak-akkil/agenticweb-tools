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

function mockDocument() {
  const all = [];
  const document = {
    querySelectorAll(selector) {
      if (selector === '[id]') return all.filter(element => element.id);
      if (selector.startsWith('#')) return all.filter(element => element.id === selector.slice(1));
      return [];
    },
    register(element) { all.push(element); },
  };
  const element = (tag = 'div') => {
    const attributes = new Map();
    const node = {
      tagName: tag.toUpperCase(), ownerDocument: document, parentElement: null, children: [], id: '',
      style: {
        values: new Map(),
        setProperty(name, value, priority = '') { this.values.set(name, { value, priority }); },
        getPropertyValue(name) { return this.values.get(name)?.value || ''; },
        getPropertyPriority(name) { return this.values.get(name)?.priority || ''; },
        removeProperty(name) { this.values.delete(name); },
      },
      setAttribute(name, value) { attributes.set(name, String(value)); if (name === 'id') this.id = String(value); },
      getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
      hasAttribute(name) { return attributes.has(name); },
      removeAttribute(name) { attributes.delete(name); if (name === 'id') this.id = ''; },
      append(...items) { for (const item of items) { item.parentElement = this; this.children.push(item); } },
      contains(other) { for (let current = other; current; current = current.parentElement) if (current === this) return true; return false; },
    };
    document.register(node);
    return node;
  };
  return { document, element };
}

const { DESIGN_GROUP, DESIGN_HIDDEN, DESIGN_HIDDEN_STYLE, DESIGN_ID, DESIGN_LOCKED,
  isElementLocked, remapDesignGroupIdentity, setDesignGroup, setDesignHidden, setDesignLocked, stableDesignId } = load(path.join(base, 'designCanvas.ts'));
const { remapIdReferences } = load(path.join(base, 'objectClipboard.ts'));
const { makeBridge } = load(path.join(base, 'preview.ts'));

test('lock markers use the shared data-studio-locked true contract and inherit from ancestors', () => {
  const { element } = mockDocument();
  const parent = element('section'), child = element('p');
  parent.append(child);
  assert.equal(isElementLocked(child), false);
  setDesignLocked(parent, true);
  assert.equal(parent.getAttribute(DESIGN_LOCKED), 'true');
  assert.equal(isElementLocked(child), true);
  setDesignLocked(parent, false);
  assert.equal(isElementLocked(child), false);
});

test('layer hiding restores the authored display declaration and priority exactly', () => {
  const { element } = mockDocument();
  const layer = element();
  layer.style.setProperty('display', 'grid', 'important');
  setDesignHidden(layer, true);
  assert.equal(layer.getAttribute(DESIGN_HIDDEN), 'true');
  assert.equal(layer.style.getPropertyValue('display'), 'none');
  setDesignHidden(layer, false);
  assert.equal(layer.hasAttribute(DESIGN_HIDDEN), false);
  assert.equal(layer.hasAttribute(DESIGN_HIDDEN_STYLE), false);
  assert.equal(layer.style.getPropertyValue('display'), 'grid');
  assert.equal(layer.style.getPropertyPriority('display'), 'important');
});

test('permanent groups are ID metadata and do not reparent source nodes', () => {
  const { element } = mockDocument();
  const parent = element('main'), first = element('h1'), second = element('p');
  parent.append(first, second);
  let next = 0;
  const group = setDesignGroup([first, second], null, () => `design-${++next}`);
  assert.equal(parent.children[0], first);
  assert.equal(parent.children[1], second);
  assert.equal(first.parentElement, parent);
  assert.equal(second.parentElement, parent);
  assert.equal(first.getAttribute(DESIGN_GROUP), group);
  assert.equal(second.getAttribute(DESIGN_GROUP), group);
  assert.match(group, /^#/);
  assert.equal(first.getAttribute(DESIGN_ID), first.id);
  assert.equal(second.getAttribute(DESIGN_ID), second.id);
  assert.equal(stableDesignId(first, () => 'new-id'), first.id);
});

test('copied group identities follow the remapped anchor ID without linking back to the source', () => {
  const remappedIds = new Map([['design-leader', 'copy-leader']]);
  assert.equal(remapDesignGroupIdentity('#design-leader', remappedIds), '#copy-leader');
  assert.equal(remapDesignGroupIdentity('design-leader', remappedIds), 'copy-leader');
  assert.equal(remapDesignGroupIdentity('#not-copied', remappedIds), null);
  assert.deepEqual([...remappedIds], [['design-leader', 'copy-leader']]);
});

test('connector references stored as fragments are remapped with copied IDs', () => {
  const markup = '<svg data-studio-connector-from="#card-a" data-studio-connector-to="#card-b"><path marker-end="url(#head-a)"></path></svg>';
  const result = remapIdReferences(markup, new Map([['card-a', 'copy-a'], ['card-b', 'copy-b'], ['head-a', 'head-copy']]));
  assert.match(result, /data-studio-connector-from="#copy-a"/);
  assert.match(result, /data-studio-connector-to="#copy-b"/);
  assert.match(result, /url\(#head-copy\)/);
});

test('design bridge has a validated command allowlist and emits live geometry changes through stylesBatch', () => {
  const bridge = makeBridge('edit', null, null);
  assert.doesNotThrow(() => new vm.Script(bridge));
  assert.match(bridge, /DESIGN_ALLOWED_COMMANDS=new Set\(\['align','distribute','match','refreshConnectors','snap','select','stack'\]\)/);
  assert.match(bridge, /getBoundingClientRect\(\)/);
  assert.match(bridge, /post\('stylesBatch',\{changes\}\)/);
  assert.match(bridge, /localStorage\.setItem\('studio-design-smart-snap'/);
});

test('selection snapshots expose typography and image-position computed styles', () => {
  const bridge = makeBridge('edit', null, null);
  for (const field of ['lineHeight', 'letterSpacing', 'textTransform', 'textDecoration', 'objectPosition']) {
    assert.match(bridge, new RegExp(`${field}:c\\.${field}`));
  }
});
