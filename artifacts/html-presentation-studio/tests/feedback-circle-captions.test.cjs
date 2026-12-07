const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Circle marks and the comment written beside each number (on screen and in the exported image).
const modules = new Map();
function load(file) {
  file = path.resolve(__dirname, '../src/feedback', file);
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

const model = load('feedbackModel.ts');
const { markShapes, fitLine, CAPTION_MAX_CHARS } = load('feedbackShapes.ts');
const { markLocation } = load('feedbackExport.ts');

const page = { width: 1000, height: 800 };
const mark = (kind, points, extra = {}) => ({ id: kind, pageId: 'p1', kind, type: 'fix', comment: '', points, ...extra });
const circle = mark('ellipse', [{ x: 300, y: 200 }, { x: 500, y: 400 }]);
const texts = shapes => shapes.filter(shape => shape.kind === 'text').map(shape => shape.text);

test('a circle is hit on its outline, inside counts as around it, and outside misses', () => {
  assert.equal(model.hitMark(circle, { x: 500, y: 300 }, page, 4), 'exact', 'right edge');
  assert.equal(model.hitMark(circle, { x: 400, y: 300 }, page, 4), 'inside', 'centre');
  // The corner of its square is outside the circle itself.
  assert.equal(model.hitMark(circle, { x: 495, y: 205 }, page, 4), null, 'corner of the bounding box');
  assert.equal(model.hitMark(circle, { x: 700, y: 300 }, page, 4), null);
});

test('a circle is drawn as an ellipse, starts round, and carries its number on its outline', () => {
  const outline = markShapes(circle, 1, page, { labels: false }).filter(shape => shape.kind === 'path' && shape.stroke && shape.stroke !== '#ffffff');
  assert.ok(outline.some(shape => /a100 100 0 1 0 200 0/.test(shape.d)), 'two arcs of radius 100');
  const [a, b] = model.defaultPoints('ellipse', { x: 500, y: 400 }, page);
  assert.ok(Math.abs((b.x - a.x) - (b.y - a.y)) < 1e-9, 'a clicked circle is round');
  const badge = model.badgeCenter(circle, page);
  const off = Math.hypot((badge.x - 400) / 100, (badge.y - 300) / 100);
  assert.ok(Math.abs(off - 1) < 1e-9, 'the badge sits on the outline');
  assert.ok(badge.x < 400 && badge.y < 300, 'at the upper left');
  assert.match(markLocation({ kind: 'ellipse', boxNormalized: { x: 0.3, y: 0.25, width: 0.2, height: 0.25 } }), /^circle around 30%-50% across/);
  assert.ok(model.MARK_KINDS.includes('ellipse'));
});

test('comments are written beside the number only when asked, shortened to fit', () => {
  const box = mark('rect', [{ x: 100, y: 100 }, { x: 300, y: 200 }], { comment: 'The heading   should\nbe larger' });
  assert.deepEqual(texts(markShapes(box, 1, page, { labels: false })), ['1']);
  assert.deepEqual(texts(markShapes(box, 1, page, { labels: false, comments: true })), ['The heading should be larger', '1']);
  assert.deepEqual(texts(markShapes(box, 1, page, { labels: true, comments: true })), ['FIX', 'The heading should be larger', '1']);
  // No comment, no caption; a text note already shows its text.
  assert.deepEqual(texts(markShapes({ ...box, comment: '  ' }, 1, page, { labels: false, comments: true })), ['1']);
  const note = mark('text', [{ x: 100, y: 100 }, { x: 300, y: 100 }], { comment: 'Hello' });
  assert.equal(texts(markShapes(note, 1, page, { labels: false, comments: true })).filter(text => text === 'Hello').length, 1);

  const long = { ...box, comment: 'word '.repeat(60) };
  const caption = texts(markShapes(long, 1, page, { labels: false, comments: true }))[0];
  assert.ok(caption.endsWith('…') && caption.length <= CAPTION_MAX_CHARS, caption);
});

test('a caption near the right edge goes to the left, and is cut to the room there is', () => {
  const nearRight = mark('rect', [{ x: 960, y: 100 }, { x: 990, y: 150 }], { comment: 'Move this logo a little further from the edge of the page' });
  const caption = markShapes(nearRight, 1, page, { labels: false, comments: true }).find(shape => shape.kind === 'text' && shape.align === 'start');
  assert.ok(caption.x < 960, 'drawn to the left of the badge');
  const measure = (text, size) => text.length * size * 0.56;
  assert.equal(fitLine('abcdef', Infinity, 10, measure), 'abcdef');
  assert.equal(fitLine('abcdefghij', 5 * 5.6 + 0.01, 10, measure), 'abcd…');
  assert.equal(fitLine('abcdefghij', 1, 10, measure), '');
});
