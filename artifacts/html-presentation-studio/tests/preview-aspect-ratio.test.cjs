const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/studio/usePreviewAspectRatio.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', compiled)(require, loaded, loaded.exports);
const { previewRatio, presentationViewport, fitPreviewWidth } = loaded.exports;

test('Screen follows landscape, portrait and resized window proportions', () => {
  assert.equal(previewRatio('screen', 1440, 900), 1.6);
  assert.equal(previewRatio('screen', 390, 844), 390 / 844);
  assert.equal(previewRatio('screen', 800, 600), 4 / 3);
});

test('fixed ratios remain unchanged when the window resizes', () => {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    assert.equal(previewRatio('16:9', width, height), 16 / 9);
    assert.equal(previewRatio('4:3', width, height), 4 / 3);
  }
});

test('zero-size viewport does not produce invalid CSS proportions', () => {
  assert.equal(previewRatio('screen', 0, 0), 1);
  assert.ok(Number.isFinite(previewRatio('screen', 100, 0)));
});

test('Screen uses the full window as its rendering viewport', () => {
  assert.deepEqual(presentationViewport('screen', 1440, 900), { width: 1440, height: 900 });
  assert.deepEqual(presentationViewport('screen', 390, 844), { width: 390, height: 844 });
});

test('fixed ratios use the largest presentation viewport that fits the window', () => {
  assert.deepEqual(presentationViewport('16:9', 1440, 900), { width: 1440, height: 810 });
  assert.deepEqual(presentationViewport('4:3', 1440, 900), { width: 1200, height: 900 });
  const portrait = presentationViewport('16:9', 390, 844);
  assert.equal(portrait.width, 390);
  assert.equal(portrait.height, 390 / (16 / 9));
});

test('auto fit respects both editor width and height without changing the rendering viewport', () => {
  const viewport = { width: 1440, height: 900 };
  assert.equal(fitPreviewWidth(viewport, 800, 200), 320);
  assert.equal(fitPreviewWidth(viewport, 500, 700), 500);
  assert.equal(fitPreviewWidth(viewport, 2000, 2000), 980);
  assert.equal(fitPreviewWidth(viewport, 1440, 900, Infinity), 1440);
  assert.deepEqual(viewport, { width: 1440, height: 900 });
});