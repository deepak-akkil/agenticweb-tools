const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/studio/mediaTableDesign.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', compiled)(require, loaded, loaded.exports);
const {
  assertDesignElementUnlocked, assertSafeTableGrid, assertTableCanChange, closestTableForSelection, cropAspectRatio,
  cropClipPath, cropInsets, inspectTableGrid, resolveImageReference, validateTableDimensions,
} = loaded.exports;

test('crop aspect presets clip within existing geometry without changing frame size', () => {
  assert.deepEqual(cropInsets(160, 90, 'original'), { top: 0, right: 0, bottom: 0, left: 0 });
  const square = cropInsets(160, 90, 'square');
  assert.equal(square.top, 0);
  assert.equal(square.bottom, 0);
  assert.equal(square.left, 21.875);
  assert.equal(square.right, 21.875);
  const portrait = cropInsets(160, 90, 'portrait');
  assert.ok(portrait.left > square.left);
  assert.equal(cropAspectRatio('landscape', 100, 100), 16 / 9);
});

test('crop masks are combined with the crop area', () => {
  assert.match(cropClipPath(160, 90, 'square', 'none'), /^inset\(/);
  assert.equal(cropClipPath(160, 90, 'original', 'circle'), 'circle(45px at 50% 50%)');
  assert.equal(cropClipPath(160, 90, 'square', 'circle'), 'circle(45px at 50% 50%)');
  assert.doesNotMatch(cropClipPath(160, 90, 'original', 'circle'), /round 50%/);
  assert.match(cropClipPath(160, 90, 'portrait', 'rounded'), /round 14px\)$/);
  assert.match(cropClipPath(160, 90, 'square', 'diamond'), /^polygon\(/);
});

test('image preview resolves project-relative assets without rewriting their source URLs', () => {
  const asset = { blob: new Blob(['image'], { type: 'image/png' }) };
  const files = { 'decks/assets/photo one.png': asset };
  const resolved = resolveImageReference('./assets/photo%20one.png?size=2#cover', 'decks/slide.html::2', files);
  assert.equal(resolved.blob, asset.blob);
  assert.equal(resolved.path, 'decks/assets/photo one.png');
  assert.deepEqual(resolveImageReference('https://images.example/photo.jpg', 'slide.html', files),
    { source: 'https://images.example/photo.jpg' });
  assert.deepEqual(resolveImageReference('data:image/png;base64,AA==', 'slide.html', files),
    { source: 'data:image/png;base64,AA==' });
  assert.match(resolveImageReference('missing.png', 'slide.html', files).error, /Project image not found/);
});

test('table creation dimensions are bounded to a practical editable grid', () => {
  assert.deepEqual(validateTableDimensions(3, 4), { rows: 3, columns: 4 });
  for (const values of [[0, 1], [1.5, 2], [31, 1], [1, 31]]) {
    assert.throws(() => validateTableDimensions(...values), /whole number|between 1 and 30/);
  }
});

test('merged and uneven imported tables are explicitly rejected for structural edits', () => {
  const safe = inspectTableGrid([
    { cells: [{}, {}] },
    { cells: [{}, {}] },
  ]);
  assert.deepEqual(safe, { rows: 2, columns: 2, rectangular: true, merged: false });
  assert.doesNotThrow(() => assertTableCanChange(safe, 'add column'));
  assert.doesNotThrow(() => assertTableCanChange(safe, 'delete row'));
  const single = inspectTableGrid([{ cells: [{}] }]);
  assert.throws(() => assertTableCanChange(single, 'delete row'), /at least one row/);
  assert.throws(() => assertTableCanChange(single, 'delete column'), /at least one column/);

  const merged = inspectTableGrid([{ cells: [{ colSpan: 2 }, {}] }]);
  assert.equal(merged.merged, true);
  assert.throws(() => assertSafeTableGrid(merged, 'add row'), /merged cells/);
  const uneven = inspectTableGrid([{ cells: [{}, {}] }, { cells: [{}] }]);
  assert.equal(uneven.rectangular, false);
  assert.throws(() => assertSafeTableGrid(uneven, 'delete column'), /uneven row or column/);
});

test('locked source elements and their selected cells are refused with an actionable error', () => {
  const lockedRow = { closest: selector => {
    assert.equal(selector, '[data-studio-locked="true"]');
    return { tagName: 'TR' };
  } };
  const unlockedCell = { closest: () => null };
  assert.throws(() => assertDesignElementUnlocked(lockedRow, 'table'), /locked table.*Unlock it/);
  assert.doesNotThrow(() => assertDesignElementUnlocked(unlockedCell, 'table'));
  assert.doesNotThrow(() => assertDesignElementUnlocked(null, 'image'));
});

test('table selection resolves a selected cell to its closest table and accepts a directly selected table', () => {
  const table = {
    matches: selector => selector === 'table',
    closest: () => null,
  };
  const cell = {
    matches: selector => selector === 'td',
    closest: selector => selector === 'table' ? table : null,
  };
  assert.equal(closestTableForSelection(cell), table);
  assert.equal(closestTableForSelection(table), table);
  assert.equal(closestTableForSelection(null), null);
});