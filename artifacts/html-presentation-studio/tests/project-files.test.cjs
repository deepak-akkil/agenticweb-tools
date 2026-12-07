const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file) {
  const module = { exports: {} };
  const compiled = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/studio', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(require, module, module.exports);
  return module.exports;
}
const {
  caseCollisions, createImportBudget, decodeText, decodeUrlPath, encodeUrlPath, isCompressedMedia, isStudioLauncher,
  isUnsafeEntryPath, launcherPath, mimeForPath, orderManifestPath, urlPathCandidates,
} = load('projectFiles.ts');

const LAUNCHER = '<!DOCTYPE html><html data-studio-launcher lang="en"><head></head><body></body></html>';

test('the export launcher never takes the name of a slide the user owns', () => {
  assert.equal(launcherPath({}), 'presentation.html');
  assert.equal(launcherPath({ 'presentation.html': { text: '<!doctype html><html><body><h1>My deck</h1></body></html>' } }), 'presentation-2.html');
  assert.equal(launcherPath({
    'presentation.html': { text: '<h1>mine</h1>' }, 'presentation-2.html': { text: '<h1>also mine</h1>' },
  }), 'presentation-3.html');
});

test('a launcher or manifest written by an earlier export is replaced, not duplicated', () => {
  assert.equal(isStudioLauncher(LAUNCHER), true);
  assert.equal(isStudioLauncher('<!doctype html><html><body></body></html>'), false);
  assert.equal(launcherPath({ 'presentation.html': { text: LAUNCHER } }), 'presentation.html');
  assert.equal(orderManifestPath({ 'presentation-order.json': { text: '{"slides":["a.html"]}' } }), 'presentation-order.json');
  assert.equal(orderManifestPath({ 'presentation-order.json': { text: '{"pages":3}' } }), 'presentation-order-2.json');
  assert.equal(orderManifestPath({ 'presentation-order.json': { text: 'not json' } }), 'presentation-order-2.json');
});

test('names inherited from Object are ordinary file names', () => {
  assert.equal(launcherPath({ constructor: { text: 'x' } }), 'presentation.html');
  assert.equal(orderManifestPath({ toString: { text: 'x' } }), 'presentation-order.json');
});

test('rooted, drive-letter and parent-directory entry paths are refused', () => {
  for (const unsafe of ['../evil.html', 'deck/../../evil.html', '/etc/passwd', '\\\\server\\share\\x.html', 'C:\\Users\\x.html', 'c:/x.html', 'a\\..\\..\\b.html'])
    assert.equal(isUnsafeEntryPath(unsafe), true, unsafe);
  for (const safe of ['index.html', 'deck/assets/photo..final.png', 'a/b/c.css', '.hidden/file.txt', 'slides/..hidden.html'])
    assert.equal(isUnsafeEntryPath(safe), false, safe);
});

test('an import stops as soon as it passes the size or file-count limit', () => {
  const budget = createImportBudget(1000, 3);
  budget.add(400);
  budget.add(500);
  assert.equal(budget.bytes, 900);
  assert.throws(() => budget.add(200), /import limit/);
  const many = createImportBudget(1000, 3);
  many.add(1); many.add(1); many.add(1);
  assert.throws(() => many.add(1), /more than 3 files/);
  assert.throws(() => createImportBudget().add(-1), /invalid file size/);
  assert.throws(() => createImportBudget().add(Number.NaN), /invalid file size/);
  // A zip bomb: few bytes on disk, a declared size far past the limit.
  assert.throws(() => createImportBudget().add(8 * 1024 * 1024 * 1024), /250 MB/);
});

test('file types come from the name when the container gives none', () => {
  assert.equal(mimeForPath('assets/Logo.SVG'), 'image/svg+xml');
  assert.equal(mimeForPath('a/b/photo.jpeg'), 'image/jpeg');
  assert.equal(mimeForPath('clip.webm'), 'video/webm');
  assert.equal(mimeForPath('font.woff2'), 'font/woff2');
  assert.equal(mimeForPath('README'), '');
  assert.equal(mimeForPath('archive.xyz'), '');
  assert.equal(isCompressedMedia('movie.MP4'), true);
  assert.equal(isCompressedMedia('index.html'), false);
  assert.equal(isCompressedMedia('drawing.svg'), false);
});

test('text that is not UTF-8 is decoded with its own charset instead of being corrupted', () => {
  const latin = Uint8Array.from([...Buffer.from('<meta charset="windows-1252"><p>caf', 'latin1'), 0xe9, ...Buffer.from(' na', 'latin1'), 0xef, ...Buffer.from('ve</p>', 'latin1')]);
  assert.equal(decodeText(latin, 'deck.html'), '<meta charset="windows-1252"><p>café naïve</p>');
  // No declaration at all: still legible, never U+FFFD.
  assert.equal(decodeText(Uint8Array.from([0x63, 0x61, 0x66, 0xe9]), 'notes.txt'), 'café');
  assert.equal(decodeText(new TextEncoder().encode('Україна ✓'), 'deck.html'), 'Україна ✓');
  // A wrong declaration does not break real UTF-8.
  assert.equal(decodeText(new TextEncoder().encode('<meta charset="iso-8859-1"><p>日本語</p>'), 'deck.html'), '<meta charset="iso-8859-1"><p>日本語</p>');
  const utf16 = Uint8Array.from([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]);
  assert.equal(decodeText(utf16, 'a.txt'), 'hi');
  const sjis = Uint8Array.from([...Buffer.from('<meta charset="shift_jis">', 'latin1'), 0x93, 0xfa, 0x96, 0x7b]);
  assert.equal(decodeText(sjis, 'jp.html'), '<meta charset="shift_jis">日本');
  const css = Uint8Array.from([...Buffer.from('@charset "windows-1252"; a::after{content:"', 'latin1'), 0xa9, ...Buffer.from('"}', 'latin1')]);
  assert.equal(decodeText(css, 'style.css'), '@charset "windows-1252"; a::after{content:"©"}');
});

test('URL paths decode leniently and encode so every character stays part of the name', () => {
  assert.equal(decodeUrlPath('my%20photo.png'), 'my photo.png');
  assert.equal(decodeUrlPath('50%.png'), '50%.png');
  assert.equal(encodeUrlPath('assets/chart #2.png'), 'assets/chart%20%232.png');
  assert.equal(encodeUrlPath('../shared/what?.png'), '../shared/what%3F.png');
  assert.equal(decodeUrlPath(encodeUrlPath('assets/chart #2 (final)?.png')), 'assets/chart #2 (final)?.png');
  assert.deepEqual(urlPathCandidates('img/my%20photo.png?v=2#x'), ['img/my photo.png', 'img/my%20photo.png', 'img/my photo.png?v=2#x', 'img/my%20photo.png?v=2#x']);
  assert.deepEqual(urlPathCandidates('assets/chart #2.png'), ['assets/chart ', 'assets/chart #2.png']);
  assert.deepEqual(urlPathCandidates('50%.png'), ['50%.png']);
});

test('names that differ only by case are reported', () => {
  assert.deepEqual(caseCollisions(['a/Logo.png', 'a/logo.png', 'b/logo.png', 'A/LOGO.PNG']), ['a/logo.png', 'A/LOGO.PNG']);
  assert.deepEqual(caseCollisions(['index.html', 'style.css']), []);
});
