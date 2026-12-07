const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/studio/styling.ts'), 'utf8');
const moduleOutput = { exports: {} };
new Function('module', 'exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(moduleOutput, moduleOutput.exports);
const { cssPropertyName, applyStylePatch, STYLE_PATCH_RUNTIME, splitCssDeclarations, parseCssDeclarations, sizeCapReleases } = moduleOutput.exports;

test('canonical CSS names preserve custom property spelling', () => {
  assert.equal(cssPropertyName('boxShadow'), 'box-shadow');
  assert.equal(cssPropertyName('borderLeftColor'), 'border-left-color');
  assert.equal(cssPropertyName('--quoteAccent2'), '--quoteAccent2');
});
test('declarations split safely around functions, strings, comments and data URLs', () => {
  const text = 'color: red; /* comment ; */ --label: "a;b"; background-image: url("data:image/svg+xml;a;b"); box-shadow: 0 4px 8px rgba(0,0,0,.2)';
  const result = splitCssDeclarations(text);
  assert.equal(result.error, null);
  assert.equal(result.declarations.length, 4);
  assert.equal(result.declarations[1], '--label: "a;b"');
});
test('incomplete and selector-based CSS fails explicitly', () => {
  for (const input of ['p {color:red}', 'box-shadow: rgba(', 'color: "red', '/* unfinished', 'color: red)']) {
    assert.ok(splitCssDeclarations(input).error, input);
  }
});
test('CSS validation is atomic and preserves important priority', () => {
  const previous = global.CSS;
  const previousDocument = global.document;
  global.CSS = { supports: (name, value) => name.startsWith('--') || (['color', 'box-shadow'].includes(name) && value !== 'invalid') };
  // Small CSSOM stub for pure validation; real cascade semantics are browser-tested.
  global.document = {createElement: () => ({style: {
    entries: [],
    set cssText(text) {
      this.entries=[];
      for(const item of text.split(';').filter(item=>item.trim())){
        const colon=item.indexOf(':'),name=item.slice(0,colon).trim(),raw=item.slice(colon+1).trim();
        const priority=/!important$/.test(raw)?'important':'',value=raw.replace(/\s*!important$/,'');
        const old=this.entries.find(entry=>entry.name===name);
        if(old?.priority&&!priority)continue;
        this.entries=this.entries.filter(entry=>entry.name!==name);
        this.entries.push({name,value,priority});
      }
    },
    get length(){return this.entries.length},
    item(i){return this.entries[i].name},
    getPropertyValue(name){return this.entries.find(entry=>entry.name===name)?.value||''},
    getPropertyPriority(name){return this.entries.find(entry=>entry.name===name)?.priority||''},
  }})};
  try {
    const parsed = parseCssDeclarations('color: red ! important; color: blue; --quoteAccent2: #abc;');
    assert.equal(parsed.error, null);
    assert.deepEqual(parsed.styles, { color: 'red !important', '--quoteAccent2': '#abc' });
    for (const input of ['color: red; fake-property: nope;', 'color: invalid;', 'color:;', '@import: url(x);']) {
      const bad = parseCssDeclarations(input);
      assert.ok(bad.error);
      assert.deepEqual(bad.styles, {});
    }
    assert.deepEqual(parseCssDeclarations(''), { styles: {}, error: null });
  } finally { global.CSS = previous; global.document = previousDocument; }
});
function fakeElement() {
  const values = new Map(), priorities = new Map();
  return { values, priorities, style: {
    borderStyle: '',
    setProperty(key, value, priority) { values.set(key, value); priorities.set(key, priority); },
    removeProperty(key) { values.delete(key); priorities.delete(key); },
  }};
}
test('preview and saved-source style patches agree on priority, variables, removals and borders', () => {
  const live = vm.runInNewContext(`${STYLE_PATCH_RUNTIME};applyStylePatch`);
  for (const apply of [applyStylePatch, live]) {
    const element = fakeElement();
    apply(element, {boxShadow: '0 4px 10px #0003 !important', '--quoteAccent2': '#abcdef', borderWidth: '2px', 'bad:name': 'x'});
    assert.equal(element.values.get('box-shadow'), '0 4px 10px #0003');
    assert.equal(element.priorities.get('box-shadow'), 'important');
    assert.equal(element.values.get('--quoteAccent2'), '#abcdef');
    assert.equal(element.style.borderStyle, '', 'arbitrary CSS must not introduce implicit styles');
    assert.equal(element.values.has('bad:name'), false);
    apply(element, {'box-shadow': ''});
    assert.equal(element.values.has('box-shadow'), false);
  }
});

test('setting a size switches off the max cap on that axis, like the 70% height inserted media starts with', () => {
  const caps = { maxWidth: 'none', maxHeight: '70%' };
  assert.deepEqual(sizeCapReleases({ height: '100%' }, caps), { 'max-height': 'none' });
  assert.deepEqual(sizeCapReleases({ height: '900px', width: '100%' }, caps), { 'max-height': 'none' });
  assert.deepEqual(sizeCapReleases({ width: '900px', height: '600px' }, { maxWidth: '740px', maxHeight: '70%' }), { 'max-width': 'none', 'max-height': 'none' });
});

test('a size alone never touches caps on the other axis or caps that are not in force', () => {
  assert.deepEqual(sizeCapReleases({ width: '100%' }, { maxWidth: 'none', maxHeight: '70%' }), {});
  assert.deepEqual(sizeCapReleases({ height: '100%' }, { maxWidth: '740px', maxHeight: 'none' }), {});
  assert.deepEqual(sizeCapReleases({ height: '100%' }, {}), {});
  assert.deepEqual(sizeCapReleases({ height: '100%' }, undefined), {});
});

test('clearing a size, using auto, or setting the cap in the same edit keeps the cap as written', () => {
  const caps = { maxWidth: '740px', maxHeight: '70%' };
  assert.deepEqual(sizeCapReleases({ height: '' }, caps), {});
  assert.deepEqual(sizeCapReleases({ width: 'auto', height: ' AUTO ' }, caps), {});
  assert.deepEqual(sizeCapReleases({ height: '100%', maxHeight: '80%' }, caps), { });
  assert.deepEqual(sizeCapReleases({ width: '90%', 'max-width': '95%' }, caps), {});
});

test('edits that are not sizes add nothing', () => {
  assert.deepEqual(sizeCapReleases({ color: 'red', opacity: '0.5', minHeight: '40px' }, { maxWidth: '740px', maxHeight: '70%' }), {});
});
