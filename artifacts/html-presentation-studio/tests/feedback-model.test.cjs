const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// The feedback modules import each other, so they are transpiled on the fly with a tiny relative-path loader.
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
const { markShapes, badgePath, TYPE_STYLES } = load('feedbackShapes.ts');

const page = { width: 1000, height: 800 };
const mark = (kind, points, extra = {}) => ({ id: extra.id ?? kind, pageId: 'p1', kind, type: 'fix', comment: '', points, ...extra });
const rect = (x, y, w, h, extra) => mark('rect', [{ x, y }, { x: x + w, y: y + h }], extra);

test('a mark box is the smallest box around its points, and normalises to 0-1 fractions of the page', () => {
  assert.deepEqual(model.markBox(rect(120, 64, 220, 56)), { x: 120, y: 64, width: 220, height: 56 });
  assert.deepEqual(model.markBox(mark('pin', [{ x: 10, y: 20 }])), { x: 10, y: 20, width: 0, height: 0 });
  assert.deepEqual(model.markBox(mark('stroke', [{ x: 50, y: 90 }, { x: 10, y: 20 }, { x: 30, y: 100 }])), { x: 10, y: 20, width: 40, height: 80 });
  assert.deepEqual(model.normalizeBox({ x: 120, y: 64, width: 220, height: 56 }, page), { x: 0.12, y: 0.08, width: 0.22, height: 0.07 });
  assert.deepEqual(model.normalizeBox({ x: 0, y: 0, width: 1000, height: 800 }, page), { x: 0, y: 0, width: 1, height: 1 });
  // Never outside 0-1, even for a box that pokes past the page.
  assert.deepEqual(model.normalizeBox({ x: -50, y: 700, width: 100, height: 300 }, page), { x: 0, y: 0.875, width: 0.05, height: 0.125 });
  assert.deepEqual(model.normalizePoint({ x: 333, y: 200 }, page), { x: 0.333, y: 0.25 });
  assert.deepEqual(model.normalizeBox({ x: 1, y: 1, width: 1, height: 1 }, { width: 0, height: 0 }), { x: 0, y: 0, width: 0, height: 0 });
});

test('mark size follows the page so numbers stay legible, with a floor for small images', () => {
  assert.equal(model.unitFor({ width: 900, height: 600 }), 1);
  assert.equal(model.unitFor({ width: 3600, height: 2000 }), 4);
  assert.equal(model.unitFor({ width: 200, height: 100 }), 0.8);
  assert.ok(model.badgeRadius({ width: 200, height: 100 }) >= 10, 'a badge on a tiny image still fits a readable number');
});

test('the badge of a pin stands off from the point and every badge stays inside the page', () => {
  const r = model.badgeRadius(page);
  const middle = model.badgeCenter(mark('pin', [{ x: 500, y: 400 }]), page);
  assert.ok(middle.x > 500 && middle.y < 400, 'up and to the right by default');
  const corner = model.badgeCenter(mark('pin', [{ x: 995, y: 3 }]), page);
  assert.ok(corner.x < 995 && corner.y > 3, 'flipped at the top-right corner');
  for (const m of [mark('pin', [{ x: 0, y: 0 }]), mark('pin', [{ x: 1000, y: 800 }]), rect(0, 0, 50, 50), mark('arrow', [{ x: 1000, y: 800 }, { x: 500, y: 400 }])]) {
    const c = model.badgeCenter(m, page);
    assert.ok(c.x >= r && c.x <= page.width - r && c.y >= r && c.y <= page.height - r, `${m.kind} badge inside the page`);
  }
});

test('hit-testing picks the ink of a mark, with tolerance, and the topmost mark first', () => {
  const box = rect(200, 200, 400, 300, { id: 'box' });
  const arrow = mark('arrow', [{ x: 100, y: 700 }, { x: 300, y: 700 }], { id: 'arrow' });
  const stroke = mark('stroke', [{ x: 700, y: 100 }, { x: 800, y: 100 }, { x: 800, y: 200 }], { id: 'stroke' });
  const pin = mark('pin', [{ x: 400, y: 350 }], { id: 'pin' });

  assert.equal(model.hitMark(box, { x: 400, y: 203 }, page, 6), 'exact', 'on the border');
  assert.equal(model.hitMark(box, { x: 400, y: 350 }, page, 6), 'inside');
  assert.equal(model.hitMark(box, { x: 400, y: 190 }, page, 6), null, 'outside the tolerance');
  assert.equal(model.hitMark(box, { x: 400, y: 190 }, page, 14), 'exact', 'a finger gets more slack');
  assert.equal(model.hitMark(arrow, { x: 200, y: 704 }, page, 6), 'exact');
  assert.equal(model.hitMark(arrow, { x: 200, y: 720 }, page, 6), null);
  assert.equal(model.hitMark(arrow, { x: 340, y: 700 }, page, 6), null, 'past the head');
  assert.equal(model.hitMark(stroke, { x: 803, y: 150 }, page, 6), 'exact');
  assert.equal(model.hitMark(stroke, { x: 750, y: 150 }, page, 6), null);
  assert.equal(model.hitMark(pin, model.badgeCenter(pin, page), page, 6), 'exact', 'the badge is part of the mark');
  assert.equal(model.hitMark(pin, { x: 401, y: 351 }, page, 6), 'exact');

  // The pin sits in the middle of the box: it wins over the box's empty interior whatever the drawing order.
  assert.equal(model.hitTest([pin, box], { x: 400, y: 350 }, page, 6).id, 'pin');
  assert.equal(model.hitTest([box, pin], { x: 400, y: 350 }, page, 6).id, 'pin');
  assert.equal(model.hitTest([box, pin], { x: 300, y: 450 }, page, 6).id, 'box', 'empty interior still selects the box');
  assert.equal(model.hitTest([box, pin, arrow, stroke], { x: 50, y: 50 }, page, 6), null);
  // Of two nested boxes the smaller one is picked from inside; overlapping ink goes to the one drawn last.
  const small = rect(300, 300, 100, 60, { id: 'small' });
  assert.equal(model.hitTest([small, box], { x: 350, y: 330 }, page, 6).id, 'small');
  const twin = rect(200, 200, 400, 300, { id: 'twin' });
  assert.equal(model.hitTest([box, twin], { x: 600, y: 300 }, page, 6).id, 'twin');

  assert.equal(model.distanceToSegment({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 5);
  assert.equal(model.distanceToSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 5);
  assert.equal(model.distanceToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 }), 5, 'a zero-length segment is a point');
});

test('moving a mark clamps it to the page and keeps its size', () => {
  const box = rect(100, 100, 200, 100);
  assert.deepEqual(model.moveMark(box, 50, -20, page).points, [{ x: 150, y: 80 }, { x: 350, y: 180 }]);
  assert.deepEqual(model.moveMark(box, 5000, 5000, page).points, [{ x: 800, y: 700 }, { x: 1000, y: 800 }]);
  assert.deepEqual(model.moveMark(box, -5000, -5000, page).points, [{ x: 0, y: 0 }, { x: 200, y: 100 }]);
  assert.equal(model.moveMark(box, 0, 0, page), box, 'no movement returns the same mark');
  const atEdge = rect(800, 700, 200, 100);
  assert.equal(model.moveMark(atEdge, 10, 10, page), atEdge);
  assert.deepEqual(model.moveMark(mark('pin', [{ x: 990, y: 10 }]), 30, -30, page).points, [{ x: 1000, y: 0 }]);
  const stroke = mark('stroke', [{ x: 10, y: 10 }, { x: 60, y: 40 }, { x: 30, y: 90 }]);
  assert.deepEqual(model.moveMark(stroke, -100, 0, page).points, [{ x: 0, y: 10 }, { x: 50, y: 40 }, { x: 20, y: 90 }]);
});

test('resizing drags one handle, clamps to the page, never flips and keeps a minimum size', () => {
  const box = rect(100, 100, 200, 100);
  assert.deepEqual(model.resizeMark(box, 'se', { x: 400, y: 300 }, page, 10).points, [{ x: 100, y: 100 }, { x: 400, y: 300 }]);
  assert.deepEqual(model.resizeMark(box, 'nw', { x: 50, y: 60 }, page, 10).points, [{ x: 50, y: 60 }, { x: 300, y: 200 }]);
  assert.deepEqual(model.resizeMark(box, 'e', { x: 500, y: 999 }, page, 10).points, [{ x: 100, y: 100 }, { x: 500, y: 200 }], 'a side handle moves one edge only');
  assert.deepEqual(model.resizeMark(box, 'n', { x: 0, y: 150 }, page, 10).points, [{ x: 100, y: 150 }, { x: 300, y: 200 }]);
  assert.deepEqual(model.resizeMark(box, 'se', { x: 5000, y: 5000 }, page, 10).points, [{ x: 100, y: 100 }, { x: 1000, y: 800 }], 'stops at the page edge');
  assert.deepEqual(model.resizeMark(box, 'nw', { x: -40, y: -40 }, page, 10).points, [{ x: 0, y: 0 }, { x: 300, y: 200 }]);
  assert.deepEqual(model.resizeMark(box, 'se', { x: 0, y: 0 }, page, 10).points, [{ x: 100, y: 100 }, { x: 110, y: 110 }], 'dragged past the opposite corner: minimum size, no flip');
  assert.deepEqual(model.resizeMark(box, 'w', { x: 900, y: 0 }, page, 10).points, [{ x: 290, y: 100 }, { x: 300, y: 200 }]);

  const arrow = mark('arrow', [{ x: 100, y: 100 }, { x: 300, y: 300 }]);
  assert.deepEqual(model.resizeMark(arrow, 'end', { x: 2000, y: 400 }, page, 10).points, [{ x: 100, y: 100 }, { x: 1000, y: 400 }]);
  assert.deepEqual(model.resizeMark(arrow, 'start', { x: 50, y: 60 }, page, 10).points, [{ x: 50, y: 60 }, { x: 300, y: 300 }]);
  assert.equal(model.resizeMark(arrow, 'se', { x: 1, y: 1 }, page, 10), arrow, 'an arrow has no box handles');

  // A stroke scales with its bounding box; a dead-straight one keeps its flat axis.
  const stroke = mark('stroke', [{ x: 100, y: 100 }, { x: 200, y: 150 }, { x: 150, y: 200 }]);
  assert.deepEqual(model.resizeMark(stroke, 'se', { x: 300, y: 300 }, page, 10).points, [{ x: 100, y: 100 }, { x: 300, y: 200 }, { x: 200, y: 300 }]);
  const flat = mark('stroke', [{ x: 100, y: 100 }, { x: 200, y: 100 }]);
  assert.deepEqual(model.resizeMark(flat, 'se', { x: 300, y: 300 }, page, 10).points, [{ x: 100, y: 100 }, { x: 300, y: 100 }]);

  const pin = mark('pin', [{ x: 5, y: 5 }]);
  assert.equal(model.resizeMark(pin, 'se', { x: 50, y: 50 }, page, 10), pin);
});

test('handles: none for a pin, two ends for an arrow, eight for a box, width only for a note', () => {
  assert.deepEqual(model.handlesOf(mark('pin', [{ x: 5, y: 5 }])), []);
  assert.deepEqual(model.handlesOf(mark('arrow', [{ x: 1, y: 2 }, { x: 3, y: 4 }])), [{ handle: 'start', x: 1, y: 2 }, { handle: 'end', x: 3, y: 4 }]);
  const box = rect(100, 100, 200, 100);
  assert.deepEqual(model.handlesOf(box).map(h => h.handle).sort(), ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
  assert.deepEqual(model.handlesOf(mark('text', box.points)).map(h => h.handle), ['w', 'e']);
  assert.deepEqual(model.handlesOf(mark('stroke', box.points)).map(h => h.handle), ['nw', 'ne', 'se', 'sw']);
  assert.equal(model.hitHandle(box, { x: 302, y: 203 }, 8), 'se');
  assert.equal(model.hitHandle(box, { x: 203, y: 98 }, 8), 'n');
  assert.equal(model.hitHandle(box, { x: 200, y: 150 }, 8), null);
});

test('a dragged rectangle is normalised to top-left and bottom-right inside the page', () => {
  assert.deepEqual(model.rectFromDrag({ x: 300, y: 400 }, { x: 100, y: 50 }, page), [{ x: 100, y: 50 }, { x: 300, y: 400 }]);
  assert.deepEqual(model.rectFromDrag({ x: 900, y: 700 }, { x: 1500, y: -20 }, page), [{ x: 900, y: 0 }, { x: 1000, y: 700 }]);
});

test('a click makes a default mark that fits the page', () => {
  assert.deepEqual(model.defaultPoints('pin', { x: -5, y: 900 }, page), [{ x: 0, y: 800 }]);
  assert.equal(model.defaultPoints('stroke', { x: 5, y: 5 }, page), null);
  const inPage = points => points.every(p => p.x >= 0 && p.x <= page.width && p.y >= 0 && p.y <= page.height);
  for (const at of [{ x: 0, y: 0 }, { x: 1000, y: 800 }, { x: 500, y: 400 }, { x: 1000, y: 0 }]) {
    for (const kind of ['rect', 'arrow', 'text']) assert.ok(inPage(model.defaultPoints(kind, at, page)), `${kind} at ${at.x},${at.y}`);
    assert.deepEqual(model.defaultPoints('arrow', at, page)[1], at, 'the arrow points at the click');
  }
  const [a, b] = model.defaultPoints('rect', { x: 500, y: 400 }, page);
  assert.ok(Math.abs((a.x + b.x) / 2 - 500) < 1e-6 && Math.abs((a.y + b.y) / 2 - 400) < 1e-6, 'a default box is centred on the click');
});

test('the anchor names a cell of a 3 x 3 grid, a band or side for large marks, and the head of an arrow', () => {
  const at = (x, y) => model.anchorDescription(mark('pin', [{ x, y }]), page);
  assert.equal(at(100, 100), 'upper left');
  assert.equal(at(500, 100), 'upper centre');
  assert.equal(at(900, 100), 'upper right');
  assert.equal(at(100, 400), 'middle left');
  assert.equal(at(500, 400), 'centre');
  assert.equal(at(900, 400), 'middle right');
  assert.equal(at(100, 700), 'lower left');
  assert.equal(at(500, 700), 'lower centre');
  assert.equal(at(900, 700), 'lower right');
  assert.equal(model.anchorDescription(rect(120, 64, 220, 56), page), 'upper left');
  assert.equal(model.anchorDescription(rect(0, 0, 1000, 80), page), 'upper band, full width');
  assert.equal(model.anchorDescription(rect(50, 650, 900, 100), page), 'lower band, full width');
  assert.equal(model.anchorDescription(rect(0, 40, 150, 700), page), 'left side, full height');
  assert.equal(model.anchorDescription(rect(450, 40, 100, 700), page), 'centre column, full height');
  assert.equal(model.anchorDescription(rect(20, 20, 950, 760), page), 'most of the page');
  // An arrow drawn from the upper left to the lower right is about the lower right.
  assert.equal(model.anchorDescription(mark('arrow', [{ x: 50, y: 50 }, { x: 950, y: 750 }]), page), 'lower right');
  assert.equal(model.anchorDescription(mark('stroke', [{ x: 800, y: 50 }, { x: 900, y: 150 }]), page), 'upper right');
});

test('numbers are positions in the list: reordering, deleting and removing a page renumber', () => {
  const doc = { pages: ['p1', 'p2'], generalComment: '', marks: ['a', 'b', 'c', 'd'].map((id, i) => mark('pin', [{ x: i, y: i }], { id, pageId: i === 2 ? 'p2' : 'p1' })) };
  const order = d => d.marks.map(m => m.id).join('');
  assert.equal(model.markNumber(doc.marks, 'c'), 3);
  assert.equal(model.markNumber(doc.marks, 'zz'), 0);

  const moved = model.moveMarkTo(doc, 3, 0);
  assert.equal(order(moved), 'dabc');
  assert.equal(model.markNumber(moved.marks, 'd'), 1);
  assert.equal(model.markNumber(moved.marks, 'a'), 2);
  assert.equal(order(doc), 'abcd', 'the original document is untouched');
  assert.equal(order(model.moveMarkTo(doc, 0, 1)), 'bacd');
  assert.equal(model.moveMarkTo(doc, 0, -1), doc, 'already first');
  assert.equal(model.moveMarkTo(doc, 3, 9), doc, 'already last');
  assert.equal(model.moveMarkTo(doc, 7, 0), doc);

  assert.equal(order(model.reorderMark(doc, 'a', 'c', 'after')), 'bcad');
  assert.equal(order(model.reorderMark(doc, 'd', 'b', 'before')), 'adbc');
  assert.equal(model.reorderMark(doc, 'a', 'b', 'before'), doc, 'dropping a mark where it already is changes nothing');
  assert.equal(model.reorderMark(doc, 'a', 'a', 'after'), doc);
  assert.equal(model.reorderMark(doc, 'a', 'zz', 'after'), doc);

  const removed = model.removeMark(doc, 'b');
  assert.equal(order(removed), 'acd');
  assert.equal(model.markNumber(removed.marks, 'c'), 2);
  assert.equal(model.removeMark(doc, 'zz'), doc);

  const onePage = model.removePage(doc, 'p2');
  assert.deepEqual(onePage.pages, ['p1']);
  assert.equal(order(onePage), 'abd');
  assert.equal(model.markNumber(onePage.marks, 'd'), 3);
  assert.equal(model.removePage(doc, 'nope'), doc);

  const added = model.addMark(doc, mark('rect', [{ x: 0, y: 0 }, { x: 5, y: 5 }], { id: 'e' }));
  assert.equal(model.markNumber(added.marks, 'e'), 5, 'a new mark gets the next number');
  const updated = model.updateMark(doc, 'b', m => ({ ...m, comment: 'hi', type: 'keep' }));
  assert.equal(updated.marks[1].comment, 'hi');
  assert.equal(updated.marks[0], doc.marks[0]);
  assert.equal(model.updateMark(doc, 'b', m => m), doc);
  assert.deepEqual(model.addPages(doc, ['p3']).pages, ['p1', 'p2', 'p3']);
});

test('undo and redo: discrete edits, live edits that become one step, and a bounded history', () => {
  let h = model.createHistory('a');
  assert.deepEqual(h, { past: [], present: 'a', future: [] });
  assert.equal(model.undoHistory(h), h);
  assert.equal(model.redoHistory(h), h);
  assert.equal(model.commitHistory(h, 'a'), h, 'an edit that changes nothing is not a step');

  h = model.commitHistory(h, 'b');
  h = model.commitHistory(h, 'c');
  assert.deepEqual(h, { past: ['a', 'b'], present: 'c', future: [] });
  h = model.undoHistory(h);
  assert.deepEqual(h, { past: ['a'], present: 'b', future: ['c'] });
  h = model.undoHistory(h);
  assert.deepEqual(h, { past: [], present: 'a', future: ['b', 'c'] });
  h = model.redoHistory(h);
  assert.deepEqual(h, { past: ['a'], present: 'b', future: ['c'] });
  h = model.commitHistory(h, 'x');
  assert.deepEqual(h, { past: ['a', 'b'], present: 'x', future: [] }, 'a new edit drops the redo branch');

  // A drag: many replaces, then one undo step back to where it started.
  const before = h.present;
  h = model.replacePresent(h, 'x1');
  h = model.replacePresent(h, 'x2');
  assert.deepEqual(h.past, ['a', 'b']);
  h = model.pushHistory(h, before);
  assert.deepEqual(h, { past: ['a', 'b', 'x'], present: 'x2', future: [] });
  assert.equal(model.undoHistory(h).present, 'x');
  assert.equal(model.pushHistory(h, h.present), h, 'a drag that ended where it began records nothing');
  assert.equal(model.replacePresent(h, h.present), h);

  let long = model.createHistory(0);
  for (let i = 1; i <= model.HISTORY_LIMIT + 50; i++) long = model.commitHistory(long, i);
  assert.equal(long.past.length, model.HISTORY_LIMIT);
  assert.equal(long.past[0], 50);
  assert.equal(long.present, model.HISTORY_LIMIT + 50);
});

test('strokes are simplified without losing their corners, down to a point budget', () => {
  const line = Array.from({ length: 50 }, (_, i) => ({ x: i * 2, y: i % 2 ? 0.2 : 0 }));
  assert.deepEqual(model.simplifyPoints(line, 1), [line[0], line[49]]);
  const corner = [{ x: 0, y: 0 }, { x: 50, y: 0.3 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 100, y: 100 }];
  assert.deepEqual(model.simplifyPoints(corner, 1), [corner[0], corner[2], corner[4]]);
  assert.deepEqual(model.simplifyPoints([{ x: 1, y: 1 }], 1), [{ x: 1, y: 1 }]);
  const wave = Array.from({ length: 400 }, (_, i) => ({ x: i, y: Math.sin(i / 3) * 40 }));
  const few = model.simplifyTo(wave, 0.5, 48);
  assert.ok(few.length <= 48 && few.length >= 2);
  assert.deepEqual(few[0], wave[0]);
  assert.deepEqual(few[few.length - 1], wave[399]);
});

test('a text note wraps its comment, grows to fit and stays on the page', () => {
  // A fixed-width measure: every character is 10px wide.
  const measure = text => text.length * 10;
  assert.deepEqual(model.wrapText('one two three four', 90, 16, measure), ['one two', 'three', 'four']);
  assert.deepEqual(model.wrapText('a\n\nb', 90, 16, measure), ['a', '', 'b']);
  assert.deepEqual(model.wrapText('abcdefghijklmnopqrstuvwxyz', 100, 16, measure), ['abcdefghij', 'klmnopqrst', 'uvwxyz'], 'a long word is split, not left hanging off the note');

  const style = model.textStyle(page);
  const note = mark('text', model.defaultPoints('text', { x: 100, y: 100 }, page), { comment: 'Short' });
  const fitted = model.fitTextMark(note, page, measure);
  assert.equal(model.markBox(fitted).height, style.lineHeight + 2 * style.padTop);
  assert.equal(model.fitTextMark(fitted, page, measure), fitted, 'fitting twice changes nothing');
  const longer = model.fitTextMark({ ...fitted, comment: 'word '.repeat(40) }, page, measure);
  assert.ok(model.markBox(longer).height > model.markBox(fitted).height);
  assert.equal(model.markBox(longer).width, model.markBox(fitted).width);

  // Placed at the bottom-right corner: pushed back inside. Far too long: capped at the page with an ellipsis.
  const cornered = model.fitTextMark(mark('text', [{ x: 990, y: 795 }, { x: 1300, y: 795 }], { comment: 'word '.repeat(40) }), page, measure);
  const box = model.markBox(cornered);
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= page.width + 1e-6 && box.y + box.height <= page.height + 1e-6);
  const huge = model.fitTextMark({ ...note, comment: 'word '.repeat(2000) }, page, measure);
  assert.ok(model.markBox(huge).height <= page.height);
  assert.match(model.textLines(huge, page, measure).at(-1), /…$/);
  assert.deepEqual(model.textLines({ ...note, comment: '  ' }, page, measure), [model.TEXT_PLACEHOLDER]);
  assert.equal(model.fitTextMark(rect(0, 0, 5, 5), page, measure).kind, 'rect');
});

test('each type has its own badge shape, line pattern and written label, not just a colour', () => {
  const types = Object.keys(TYPE_STYLES);
  assert.deepEqual(types, model.MARK_TYPES);
  for (const key of ['badge', 'label', 'color', 'pattern']) assert.equal(new Set(types.map(t => TYPE_STYLES[t][key])).size, 4, `${key} differs per type`);
  assert.equal(new Set(types.map(t => JSON.stringify(TYPE_STYLES[t].dash))).size, 4);
  assert.equal(new Set(types.map(t => badgePath(t, { x: 50, y: 50 }, 10))).size, 4);

  const box = rect(100, 100, 200, 100, { type: 'question' });
  const labelled = markShapes(box, 12, page, { labels: true });
  const texts = labelled.filter(s => s.kind === 'text').map(s => s.text);
  assert.deepEqual(texts, ['QUESTION', '12']);
  assert.ok(labelled.some(s => s.kind === 'path' && s.dash?.length), 'the question type is dashed');
  assert.ok(!markShapes({ ...box, type: 'fix' }, 1, page, { labels: false }).some(s => s.kind === 'path' && s.dash), 'fix is solid');
  assert.deepEqual(markShapes(box, 3, page, { labels: false }).filter(s => s.kind === 'text').map(s => s.text), ['3']);

  // The badge number is drawn larger on a larger page, so it reads the same once the image is scaled to fit.
  const numberSize = p => markShapes(rect(10, 10, 50, 50), 7, p, { labels: false }).find(s => s.kind === 'text').size;
  assert.ok(numberSize({ width: 3600, height: 2400 }) > 3.9 * numberSize({ width: 900, height: 600 }));
  assert.ok(numberSize({ width: 120, height: 90 }) >= 11);

  // Every kind produces paintable shapes with finite numbers.
  const all = [mark('pin', [{ x: 5, y: 5 }]), box, mark('arrow', [{ x: 10, y: 10 }, { x: 10, y: 10 }]), mark('stroke', [{ x: 1, y: 1 }]),
    mark('stroke', [{ x: 1, y: 1 }, { x: 9, y: 9 }]), mark('text', [{ x: 10, y: 10 }, { x: 300, y: 60 }], { comment: 'Hello there' })];
  for (const m of all) {
    const shapes = markShapes(m, 1, page, { labels: true });
    assert.ok(shapes.length >= 3, m.kind);
    for (const shape of shapes) {
      if (shape.kind === 'path') assert.doesNotMatch(shape.d, /NaN|Infinity|undefined/, m.kind);
      else assert.ok(Number.isFinite(shape.x) && Number.isFinite(shape.y) && shape.size > 0, m.kind);
    }
  }
  assert.ok(markShapes(all[5], 1, page, { labels: false }).some(s => s.kind === 'text' && s.text === 'Hello there'));
});
