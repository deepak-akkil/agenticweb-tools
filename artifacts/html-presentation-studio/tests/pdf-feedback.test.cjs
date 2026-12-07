const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { PDFDocument } = require('pdf-lib');

const modules = new Map();
function load(file) {
  file = path.resolve(__dirname, '../src', file);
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

const { pdfFeedbackInput, withNumberBadges, turnPoint, editInstruction } = load('pdf/pdfFeedback.ts');
const { buildFeedbackJson, buildFeedbackMarkdown, FEEDBACK_VERSION } = load('feedback/feedbackExport.ts');
const { buildPdf } = load('pdf/pdfExport.ts');

// Doc "a" has two 200 × 100 pt pages, doc "b" one 300 × 400 pt page.
const docs = {
  a: { name: 'report.pdf', sizes: [{ width: 200, height: 100 }, { width: 200, height: 100 }] },
  b: { name: 'appendix.pdf', sizes: [{ width: 300, height: 400 }] },
};
const entry = (docId, index, notes = [], rotation = 0) => ({ key: `${docId}:${index}`, docId, index, rotation, notes });
const highlight = (id, x, y, w, h, extra = {}) => ({ id, kind: 'highlight', x, y, w, h, color: '#ffd84d', ...extra });
const text = (id, x, y, value, extra = {}) => ({ id, kind: 'text', x, y, text: value, size: 10, color: '#1f2533', ...extra });
const edit = (id, original, value) => ({ id, kind: 'edit', x: 0.4, y: 0.5, w: 0.1, h: 0.08, baseline: 0.8, original, text: value, size: 10, color: '#1f2533', background: '#ffffff' });
const signature = id => ({ id, kind: 'image', x: 0.5, y: 0.5, w: 0.2, h: 0.1, src: 'data:image/png;base64,', aspect: 0.5 });
const only = (notes, rotation = 0) => pdfFeedbackInput([entry('a', 0, notes, rotation)], docs);
const rounded = box => Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value * 1000) / 1000]));

test('a point turns with the page, clockwise, measured from the top-left corner', () => {
  assert.deepEqual(turnPoint(0, 0, 0), { u: 0, v: 0 });
  assert.deepEqual(turnPoint(0, 0, 90), { u: 1, v: 0 }, 'the top-left corner ends up top-right');
  assert.deepEqual(turnPoint(0, 1, 90), { u: 0, v: 0 }, 'the bottom-left corner ends up top-left');
  assert.deepEqual(turnPoint(0, 0, 180), { u: 1, v: 1 });
  assert.deepEqual(turnPoint(0, 0, 270), { u: 0, v: 1 }, 'the top-left corner ends up bottom-left');
  assert.deepEqual(turnPoint(1, 0, 270), { u: 0, v: 0 });
});

test('a highlight’s box is in points of the page as displayed, for every rotation', () => {
  const box = rotation => {
    const { input } = only([highlight('h', 0.1, 0.2, 0.3, 0.4)], rotation);
    const page = input.pages[0], b = input.marks[0].box;
    return [page.width, page.height, ...Object.values(rounded({ x: b.x, y: b.y, width: b.width, height: b.height }))];
  };
  assert.deepEqual(box(0), [200, 100, 20, 20, 60, 40]);
  assert.deepEqual(box(90), [100, 200, 40, 20, 40, 60]);
  assert.deepEqual(box(180), [200, 100, 120, 40, 60, 40]);
  assert.deepEqual(box(270), [100, 200, 20, 120, 40, 60]);
});

test('notes map to marks: text notes by their text, highlights by their comment, with fix as the default type', () => {
  const { input, marks } = only([
    text('t', 0.5, 0.5, 'ab\ncdef', { markType: 'question' }),
    highlight('h', 0.1, 0.1, 0.2, 0.05, { comment: 'Is this number right?' }),
    highlight('plain', 0.1, 0.3, 0.2, 0.05),
  ]);
  assert.deepEqual(marks.map(mark => mark.noteId), ['h', 'plain', 't']);
  assert.deepEqual(input.marks.map(mark => [mark.kind, mark.type, mark.comment]), [
    ['rect', 'fix', 'Is this number right?'],
    ['rect', 'fix', ''],
    ['text', 'question', 'ab\ncdef'],
  ]);
  // Two lines of 10 pt text: the longest line is 4 characters (estimated at half the size each), lines are 12.5 pt apart.
  assert.deepEqual(rounded(input.marks[2].box), { x: 100, y: 50, width: 20, height: 25 });
  assert.deepEqual(only([text('t', 0.5, 0.5, 'wide')], 0).input.marks[0].box.width, 20);
  assert.equal(pdfFeedbackInput([entry('a', 0, [text('t', 0.5, 0.5, 'wide')])], docs, (line, size) => line.length * size).input.marks[0].box.width, 40, 'a real text measure is used when given');
});

test('a changed word is an instruction; an unchanged one, a signature and an empty note are not', () => {
  assert.deepEqual(editInstruction(edit('e', 'teh', 'the')), { type: 'fix', comment: 'Replace “teh” with “the”' });
  assert.deepEqual(editInstruction(edit('e', 'teh', '  ')), { type: 'remove', comment: 'Delete “teh”' });
  assert.equal(editInstruction(edit('e', 'teh', 'teh')), null);
  const { input, marks } = only([edit('same', 'word', 'word'), signature('s'), text('blank', 0.1, 0.1, '  '), edit('e', 'teh', 'the'), edit('gone', 'very', '')]);
  assert.deepEqual(marks.map(mark => mark.noteId), ['e', 'gone']);
  assert.deepEqual(input.marks.map(mark => [mark.kind, mark.type, mark.comment]), [['rect', 'fix', 'Replace “teh” with “the”'], ['rect', 'remove', 'Delete “very”']]);
  assert.deepEqual(rounded(input.marks[0].box), { x: 80, y: 50, width: 20, height: 8 }, 'the box is where the original word is');
});

test('marks are numbered by page as arranged now, then top to bottom, then left to right as displayed', () => {
  // bottomLeft is below topRight until the page is turned a quarter clockwise, which puts it top-left.
  const bottomLeft = highlight('bottom-left', 0.1, 0.8, 0.1, 0.1), topRight = highlight('top-right', 0.8, 0.1, 0.1, 0.1);
  const sameLine = [highlight('right', 0.6, 0.502, 0.1, 0.05), highlight('left', 0.2, 0.5, 0.1, 0.05)];
  const pages = [
    entry('b', 0, [bottomLeft, topRight], 90),
    entry('a', 1, sameLine),
    entry('a', 0, [bottomLeft, topRight].map(note => ({ ...note, id: `${note.id}-upright` }))),
  ];
  const { input, marks } = pdfFeedbackInput(pages, docs);
  assert.deepEqual(marks, [
    { noteId: 'bottom-left', pageKey: 'b:0' }, { noteId: 'top-right', pageKey: 'b:0' },
    { noteId: 'left', pageKey: 'a:1' }, { noteId: 'right', pageKey: 'a:1' },
    { noteId: 'top-right-upright', pageKey: 'a:0' }, { noteId: 'bottom-left-upright', pageKey: 'a:0' },
  ]);
  assert.deepEqual(input.marks.map(mark => mark.page), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual(input.pages, [
    { index: 1, width: 400, height: 300, unit: 'pt', name: 'appendix.pdf' },
    { index: 2, width: 200, height: 100, unit: 'pt', name: 'report.pdf' },
    { index: 3, width: 200, height: 100, unit: 'pt', name: 'report.pdf' },
  ]);
  assert.deepEqual(input.source, { name: 'appendix.pdf and 1 more file', kind: 'pdf' });
});

test('pages without marks are still listed, and one file needs no page names', () => {
  const { input, marks } = pdfFeedbackInput([entry('a', 1), entry('a', 0, [highlight('h', 0.1, 0.1, 0.2, 0.1)])], docs);
  assert.deepEqual(input.pages, [{ index: 1, width: 200, height: 100, unit: 'pt' }, { index: 2, width: 200, height: 100, unit: 'pt' }]);
  assert.deepEqual(input.source, { name: 'report.pdf', kind: 'pdf' });
  assert.deepEqual(input.marks.map(mark => mark.page), [2]);
  assert.equal(marks.length, 1);
  const none = pdfFeedbackInput([entry('a', 0, [signature('s')])], docs);
  assert.deepEqual([none.input.marks.length, none.input.pages.length], [0, 1]);
});

test('the mapping is what the bundle builders expect: numbered marks with boxes inside their page', () => {
  const pages = [
    entry('a', 0, [highlight('h', 0.1, 0.2, 0.3, 0.4, { markType: 'keep', comment: 'Keep this table.' }), text('edge', 0.97, 0.95, 'runs off the page')], 270),
    entry('b', 0, [edit('e', 'teh', 'the'), text('t', 0.2, 0.1, 'Add a date here', { markType: 'question' })], 180),
    entry('a', 1),
  ];
  const feedback = pdfFeedbackInput(pages, docs);
  const json = buildFeedbackJson(feedback.input);
  assert.equal(json.version, FEEDBACK_VERSION);
  assert.equal(json.source.kind, 'pdf');
  assert.deepEqual(json.source.pages.map(page => [page.index, page.width, page.height, page.unit]), [[1, 100, 200, 'pt'], [2, 300, 400, 'pt'], [3, 200, 100, 'pt']]);
  assert.equal(json.marks.length, feedback.marks.length, 'no mark is dropped by the builder');
  assert.deepEqual(json.marks.map(mark => mark.n), [1, 2, 3, 4]);
  for (const mark of json.marks) {
    const { x, y, width, height } = mark.boxNormalized;
    for (const value of [x, y, width, height, x + width, y + height]) assert.ok(value >= 0 && value <= 1.0001, `mark ${mark.n} is inside its page (${value})`);
    const page = json.source.pages[mark.page - 1];
    assert.ok(mark.box.x + mark.box.width <= page.width && mark.box.y + mark.box.height <= page.height);
    assert.ok(mark.anchor.length > 0);
  }
  // The note that runs off the page comes first: turned three quarters, it is at the top of the page.
  assert.deepEqual(json.marks.map(mark => mark.comment), ['runs off the page', 'Keep this table.', 'Replace “teh” with “the”', 'Add a date here']);
  assert.deepEqual(json.marks[1].box, { x: 20, y: 120, width: 40, height: 60 });
  assert.deepEqual(json.marks[1].boxNormalized, { x: 0.2, y: 0.6, width: 0.4, height: 0.3 });

  const markdown = buildFeedbackMarkdown(json);
  assert.match(markdown, /^# Feedback on report\.pdf and 1 more file\n/);
  assert.match(markdown, /4 numbered marks on 3 pages\./);
  assert.match(markdown, /- Page 2: appendix\.pdf, 300 x 400 pt/);
  assert.match(markdown, /\n2\. \[keep\] .*\(page 1\): Keep this table\.\n/);
  assert.match(markdown, /\[fix\] .*\(page 2\): Replace “teh” with “the”\n/);
  assert.match(markdown, /\[question\] .*\(page 2\): Add a date here\n/);
});

test('the annotated copy gets one number badge per mark and the pages given are left alone', async () => {
  const pages = [entry('a', 0, [highlight('h', 0.1, 0.2, 0.3, 0.4, { markType: 'question' }), signature('s'), highlight('corner', 0, 0, 0.2, 0.1)]), entry('a', 1)];
  const feedback = pdfFeedbackInput(pages, docs);
  const badged = withNumberBadges(pages, feedback, docs);
  assert.equal(pages[0].notes.length, 3);
  assert.equal(badged[1], pages[1], 'a page without marks is passed through');
  const badges = badged[0].notes.slice(3);
  assert.deepEqual(badges.map(badge => [badge.kind, badge.text]), [['edit', '2'], ['edit', '1']]);
  assert.notEqual(badges[0].background, badges[1].background, 'the badge is in its type’s colour');
  for (const badge of badges) assert.ok(badge.x > 0 && badge.y > 0 && badge.x + badge.w < 1 && badge.y + badge.h < 1, 'badges stay on the page');
  assert.ok(badges[0].x + badges[0].w < 0.1 && badges[0].y + badges[0].h < 0.2, 'a badge sits above and left of its mark');

  // The save path draws them like any other note.
  const doc = await PDFDocument.create();
  doc.addPage([200, 100]);
  doc.addPage([200, 100]);
  const source = [{ id: 'a', bytes: new Uint8Array(await doc.save()) }];
  const plain = await buildPdf(source, pages.map(page => ({ ...page, notes: page.notes.filter(note => note.kind !== 'image') })), {});
  const numbered = await buildPdf(source, badged.map(page => ({ ...page, notes: page.notes.filter(note => note.kind !== 'image') })), {});
  assert.equal(numbered.replacedCharacters, 0);
  assert.ok(numbered.bytes.length > plain.bytes.length);
  assert.equal((await PDFDocument.load(numbered.bytes)).getPageCount(), 2);
});
