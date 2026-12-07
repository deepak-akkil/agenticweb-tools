const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const modules = new Map();

// Compile the studio's TypeScript with the compiler already in the project, resolving relative imports.
function load(file) {
  file = path.resolve(__dirname, '../src/studio', file);
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(
    name => name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name),
    module, module.exports,
  );
  return module.exports;
}

const {
  EFFECT_ATTRIBUTE, EFFECT_BACKDROP_ATTRIBUTE, EFFECT_CAPTION_ATTRIBUTE, MAX_EFFECT_CAPTION,
  readEffectSettings, writeEffectSettings, effectTarget, normalizeCaption,
} = load('effects.ts');
const {
  effectsRuntimeScript, effectsRuntimeBlock, EFFECTS_RUNTIME_CSS, injectEffectsRuntime, injectEffectsIntoSource,
} = load('effectsRuntime.ts');
const { readEmbeddedSlides, scriptString } = load('embeddedSlides.ts');

function fakeElement(tagName, attributes = {}, parent = null) {
  const attrs = new Map(Object.entries(attributes));
  return {
    tagName: tagName.toUpperCase(),
    getAttribute: name => attrs.has(name) ? attrs.get(name) : null,
    setAttribute: (name, value) => { attrs.set(name, String(value)); },
    removeAttribute: name => { attrs.delete(name); },
    closest: selector => selector === 'table' ? parent : null,
    attrs,
  };
}

const blockCount = html => (html.match(/<script data-studio-effects>/g) || []).length;
const effectDoc = (extra = '') => `<!doctype html><html><head><title>t</title></head><body><section class="slide"><img data-studio-effect="lightbox" src="a.png"></section>${extra}</body></html>`;

test('an element without attributes has no effect and default options', () => {
  assert.deepEqual(readEffectSettings(fakeElement('img')), { effect: 'none', backdrop: 'dark', caption: '' });
  assert.deepEqual(readEffectSettings(null), { effect: 'none', backdrop: 'dark', caption: '' });
});

test('enabling the lightbox writes only the attributes that differ from the defaults', () => {
  const image = fakeElement('img');
  writeEffectSettings(image, { effect: 'lightbox' });
  assert.deepEqual([...image.attrs.entries()], [[EFFECT_ATTRIBUTE, 'lightbox']]);
  writeEffectSettings(image, { backdrop: 'light', caption: '  Q3   revenue\nby region ' });
  assert.equal(image.getAttribute(EFFECT_BACKDROP_ATTRIBUTE), 'light');
  assert.equal(image.getAttribute(EFFECT_CAPTION_ATTRIBUTE), 'Q3 revenue by region');
  assert.deepEqual(readEffectSettings(image), { effect: 'lightbox', backdrop: 'light', caption: 'Q3 revenue by region' });
  writeEffectSettings(image, { backdrop: 'dark', caption: '' });
  assert.deepEqual([...image.attrs.keys()], [EFFECT_ATTRIBUTE]);
});

test('turning the effect off removes every effect attribute and nothing else', () => {
  const table = fakeElement('table', { class: 'data', [EFFECT_ATTRIBUTE]: 'lightbox', [EFFECT_BACKDROP_ATTRIBUTE]: 'blur', [EFFECT_CAPTION_ATTRIBUTE]: 'Prices' });
  writeEffectSettings(table, { effect: 'none' });
  assert.deepEqual([...table.attrs.entries()], [['class', 'data']]);
});

test('unknown stored values fall back to the defaults instead of breaking the panel', () => {
  const element = fakeElement('img', { [EFFECT_ATTRIBUTE]: 'spin', [EFFECT_BACKDROP_ATTRIBUTE]: 'neon' });
  assert.deepEqual(readEffectSettings(element), { effect: 'none', backdrop: 'dark', caption: '' });
  const lightbox = fakeElement('img', { [EFFECT_ATTRIBUTE]: 'lightbox', [EFFECT_BACKDROP_ATTRIBUTE]: 'neon' });
  assert.equal(readEffectSettings(lightbox).backdrop, 'dark');
});

test('captions are collapsed to one line and capped', () => {
  assert.equal(normalizeCaption(undefined), '');
  assert.equal(normalizeCaption(' a \t b\n\nc '), 'a b c');
  assert.equal(normalizeCaption('x'.repeat(MAX_EFFECT_CAPTION + 50)).length, MAX_EFFECT_CAPTION);
});

test('images and generic blocks take an effect, tables stand in for their cells, interactive elements are refused', () => {
  const image = fakeElement('img');
  const block = fakeElement('div');
  assert.equal(effectTarget(image), image);
  assert.equal(effectTarget(block), block);
  const table = fakeElement('table');
  assert.equal(effectTarget(fakeElement('td', {}, table)), table);
  assert.equal(effectTarget(fakeElement('tr', {}, table)), table);
  assert.equal(effectTarget(fakeElement('td')), null);
  for (const tag of ['video', 'audio', 'iframe', 'button', 'input', 'textarea', 'select', 'script', 'style', 'body', 'html', 'object', 'embed']) {
    assert.equal(effectTarget(fakeElement(tag)), null, tag);
  }
  assert.equal(effectTarget(null), null);
});

test('the runtime is plain script text that can sit inside an HTML script element', () => {
  const script = effectsRuntimeScript();
  assert.doesNotMatch(script, /<\/script/i);
  assert.doesNotMatch(script, /<!--/);
  assert.doesNotMatch(EFFECTS_RUNTIME_CSS, /<\/style/i);
  assert.doesNotThrow(() => new Function(script));
  // It must stay ASCII so a file without a charset declaration cannot garble it.
  assert.match(script, /^[\x00-\x7f]*$/);
});

test('files that use no effect are returned untouched', () => {
  const html = '<!doctype html><html><body><img src="a.png"></body></html>';
  assert.equal(injectEffectsRuntime(html), html);
});

test('the runtime is added once, just before the closing body tag', () => {
  const html = effectDoc();
  const result = injectEffectsRuntime(html);
  assert.equal(blockCount(result), 1);
  assert.equal(result.indexOf('<style data-studio-effects>') > result.indexOf('data-studio-effect="lightbox"'), true);
  assert.ok(result.endsWith(`${effectsRuntimeBlock()}</body></html>`));
  assert.equal(injectEffectsRuntime(result), result, 'running it again changes nothing');
});

test('an older copy of the runtime is replaced, including the serialized empty-attribute form', () => {
  for (const stale of [
    '<style data-studio-effects>.old{}</style><script data-studio-effects>oldRuntime()</script>',
    '<style data-studio-effects="">.old{}</style>\n<script data-studio-effects="">oldRuntime()</script>',
  ]) {
    const result = injectEffectsRuntime(effectDoc(stale));
    assert.equal(blockCount(result), 1);
    assert.doesNotMatch(result, /oldRuntime/);
    assert.match(result, /window\.__studioEffects/);
  }
});

test('a saved runtime is dropped once no element uses an effect any more', () => {
  const stale = '<style data-studio-effects>.old{}</style><script data-studio-effects>oldRuntime()</script>';
  const html = `<!doctype html><html><body><img src="a.png">${stale}</body></html>`;
  const result = injectEffectsRuntime(html);
  assert.doesNotMatch(result, /data-studio-effects/);
  assert.equal(result, '<!doctype html><html><body><img src="a.png"></body></html>');
});

test('the runtime is still added to files with an upper-case or missing body end tag', () => {
  const upper = injectEffectsRuntime('<HTML><BODY><IMG data-studio-effect="lightbox" SRC="a.png"></BODY></HTML>');
  assert.ok(upper.endsWith(`${effectsRuntimeBlock()}</BODY></HTML>`));
  const open = injectEffectsRuntime('<img data-studio-effect="lightbox" src="a.png">');
  assert.ok(open.endsWith(effectsRuntimeBlock()));
});

const deck = slides => `<!doctype html><html><body><iframe id="frame"></iframe><script>
const slides = [
${slides.map((html, index) => `  { title: ${JSON.stringify(`Slide ${index + 1}`)}, html: ${scriptString(html)} }`).join(',\n')}
];
document.getElementById('frame').srcdoc = slides[0].html;
</script></body></html>`;

test('an embedded deck gets the runtime inside each slide that needs it, not in the wrapper', () => {
  const plain = '<!doctype html><html><body><p>Plain</p></body></html>';
  const source = deck([plain, effectDoc(), plain]);
  const result = injectEffectsIntoSource(source);
  assert.notEqual(result, source);
  const slides = readEmbeddedSlides(result).slides;
  assert.equal(slides.length, 3);
  assert.equal(slides[0].html, plain);
  assert.equal(slides[2].html, plain);
  assert.equal(blockCount(slides[1].html), 1);
  assert.ok(slides[1].html.endsWith(`${effectsRuntimeBlock()}</body></html>`));
  // The wrapper itself must not carry the runtime: only the slide data (a JS string) holds it.
  const { arrayStart, arrayEnd } = readEmbeddedSlides(result);
  assert.equal(blockCount(result.slice(0, arrayStart) + result.slice(arrayEnd)), 0);
  // A literal closing script tag inside slide data would end the wrapper's own script early.
  assert.equal((result.match(/<\/script>/gi) || []).length, 1);
  assert.equal(injectEffectsIntoSource(result), result, 'exporting an already prepared deck is stable');
});

test('decks with no effect, and wrappers that cannot be read, are never rewritten', () => {
  const plain = '<!doctype html><html><body><p>Plain</p></body></html>';
  const noEffects = deck([plain, plain]);
  assert.equal(injectEffectsIntoSource(noEffects), noEffects);
  const mentioned = deck(['<!doctype html><html><body><!-- data-studio-effect="lightbox" in a comment only --></body></html>']);
  // A mention is not an element, but text-level detection is deliberately generous; the result stays a readable deck.
  assert.equal(readEmbeddedSlides(injectEffectsIntoSource(mentioned)).slides.length, 1);
  const unreadable = `<!doctype html><script>const slides = [ { title: 'single', html: '<img data-studio-effect="lightbox">' } ]; frame.srcdoc = 'srcdoc';</script>`;
  assert.equal(injectEffectsIntoSource(unreadable), unreadable);
});

test('a plain single-page file is handled like any other document', () => {
  const html = effectDoc();
  assert.equal(injectEffectsIntoSource(html), injectEffectsRuntime(html));
  const clean = '<!doctype html><html><body><p>none</p></body></html>';
  assert.equal(injectEffectsIntoSource(clean), clean);
});
