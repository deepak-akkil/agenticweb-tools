const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const studio = path.resolve(__dirname, '../src/studio');
const exported = { exports: {} };
new Function('exports', ts.transpileModule(fs.readFileSync(path.join(studio, 'fileDrag.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(exported.exports);
const { carriesFiles } = exported.exports;

test('files dragged in from outside the page open the drop overlay', () => {
  assert.equal(carriesFiles({ types: ['Files'] }), true);
  assert.equal(carriesFiles({ types: ['text/uri-list', 'Files'] }), true);
});

test('dragging a slide to reorder it never counts as a file drop', () => {
  assert.equal(carriesFiles({ types: ['application/x-forma-slide'] }), false);
});

test('text, link and image drags from inside the page are not file drops', () => {
  assert.equal(carriesFiles({ types: ['text/plain'] }), false);
  assert.equal(carriesFiles({ types: ['text/uri-list', 'text/html'] }), false);
  assert.equal(carriesFiles({ types: [] }), false);
});

test('a missing data transfer is not a file drop', () => {
  assert.equal(carriesFiles(null), false);
  assert.equal(carriesFiles(undefined), false);
  assert.equal(carriesFiles({}), false);
});

test('array-like type lists from older browsers are understood', () => {
  assert.equal(carriesFiles({ types: { 0: 'Files', length: 1 } }), true);
  assert.equal(carriesFiles({ types: { 0: 'text/plain', length: 1 } }), false);
});
