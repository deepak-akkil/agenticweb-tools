const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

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

const {
  buildFeedbackJson, buildFeedbackMarkdown, docToFeedbackInput, markLine, markLocation, annotatedFileName, uniqueFileNames,
  FEEDBACK_VERSION, MAX_EXPORT_POINTS,
} = load('feedbackExport.ts');
const { moveMarkTo, removePage } = load('feedbackModel.ts');

// The builders take plain data, so the PDF Tool can call them too. This is the shape it would pass.
const input = {
  source: { name: 'homepage.png', kind: 'image' },
  pages: [
    { index: 1, width: 1000, height: 800, name: 'homepage.png', annotated: 'page-1-annotated.png' },
    { index: 2, width: 1224, height: 1584, name: 'pricing.png', annotated: 'page-2-annotated.png' },
  ],
  generalComment: '  Overall the layout works.  ',
  marks: [
    { page: 1, kind: 'rect', type: 'fix', comment: 'The title is misspelled.', points: [{ x: 120, y: 64 }, { x: 340, y: 120 }] },
    { page: 1, kind: 'pin', type: 'question', comment: 'Is this the final logo?', points: [{ x: 500.4, y: 399.6 }] },
    { page: 2, kind: 'arrow', type: 'remove', comment: '', points: [{ x: 122.4, y: 158.4 }, { x: 1101.6, y: 1425.6 }] },
    { page: 2, kind: 'stroke', type: 'keep', comment: 'Keep this chart.\nIt is correct.', points: Array.from({ length: 300 }, (_, i) => ({ x: 200 + i * 2, y: 300 + Math.sin(i / 4) * 60 })) },
    { page: 1, kind: 'text', type: 'fix', comment: 'Use sentence case', box: { x: 600, y: 600, width: 300, height: 60 } },
  ],
};

test('the export module is pure: no React, DOM or canvas, only the geometry module', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/feedback/feedbackExport.ts'), 'utf8');
  const imports = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]);
  assert.deepEqual(imports, ['./feedbackModel']);
  const model = fs.readFileSync(path.join(__dirname, '../src/feedback/feedbackModel.ts'), 'utf8');
  assert.doesNotMatch(model, /^import /m);
  for (const text of [source, model]) assert.doesNotMatch(text, /\b(document|window|navigator|HTMLCanvasElement)\b\./);
});

test('feedback.json has the documented shape, numbered from 1, in pixels and 0-1 fractions', () => {
  const json = buildFeedbackJson(input);
  assert.equal(FEEDBACK_VERSION, 1);
  assert.deepEqual(Object.keys(json), ['version', 'source', 'generalComment', 'marks']);
  assert.equal(json.version, 1);
  assert.equal(json.generalComment, 'Overall the layout works.');
  assert.deepEqual(json.source, {
    name: 'homepage.png',
    kind: 'image',
    pages: [
      { index: 1, width: 1000, height: 800, name: 'homepage.png', annotated: 'page-1-annotated.png' },
      { index: 2, width: 1224, height: 1584, name: 'pricing.png', annotated: 'page-2-annotated.png' },
    ],
  });
  assert.deepEqual(json.marks.map(m => m.n), [1, 2, 3, 4, 5]);
  assert.deepEqual(json.marks.map(m => m.page), [1, 1, 2, 2, 1]);

  assert.deepEqual(json.marks[0], {
    n: 1, page: 1, kind: 'rect', type: 'fix', comment: 'The title is misspelled.', anchor: 'upper left',
    box: { x: 120, y: 64, width: 220, height: 56 },
    boxNormalized: { x: 0.12, y: 0.08, width: 0.22, height: 0.07 },
  });
  // A pin is a zero-size box at its point; only arrows and strokes carry points.
  assert.deepEqual(json.marks[1].box, { x: 500, y: 400, width: 0, height: 0 });
  assert.deepEqual(json.marks[1].boxNormalized, { x: 0.5004, y: 0.4995, width: 0, height: 0 });
  assert.equal(json.marks[1].anchor, 'centre');
  assert.ok(!('points' in json.marks[1]) && !('points' in json.marks[0]) && !('points' in json.marks[4]));

  const arrow = json.marks[2];
  assert.deepEqual(arrow.points, [{ x: 122, y: 158 }, { x: 1102, y: 1426 }]);
  assert.deepEqual(arrow.pointsNormalized, [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }]);
  assert.equal(arrow.anchor, 'lower right', 'described by where it points');
  assert.equal(arrow.comment, '');

  const stroke = json.marks[3];
  assert.ok(stroke.points.length >= 2 && stroke.points.length <= MAX_EXPORT_POINTS, 'a long stroke is simplified');
  assert.equal(stroke.points.length, stroke.pointsNormalized.length);
  assert.deepEqual(stroke.points[0], { x: 200, y: 300 });
  for (const p of stroke.pointsNormalized) assert.ok(p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1);

  // A mark given as a box is the same as one given as its two corners.
  assert.deepEqual(json.marks[4].box, { x: 600, y: 600, width: 300, height: 60 });
  assert.deepEqual(json.marks[4].boxNormalized, { x: 0.6, y: 0.75, width: 0.3, height: 0.075 });
  assert.equal(json.marks[4].anchor, 'lower right');

  for (const m of json.marks) {
    assert.deepEqual(Object.keys(m).slice(0, 8), ['n', 'page', 'kind', 'type', 'comment', 'anchor', 'box', 'boxNormalized']);
    for (const value of Object.values(m.box)) assert.ok(Number.isInteger(value));
  }
  assert.deepEqual(JSON.parse(JSON.stringify(json)), json);
});

test('the same builders serve a PDF: kind "pdf", boxes in points, pages without an annotated picture', () => {
  const pdf = {
    source: { name: 'report.pdf', kind: 'pdf' },
    pages: [{ index: 1, width: 612, height: 792, unit: 'pt' }, { index: 2, width: 612, height: 792, unit: 'pt' }],
    generalComment: '',
    marks: [
      { page: 2, kind: 'rect', type: 'fix', comment: 'Wrong total.', box: { x: 61.2, y: 79.2, width: 122.4, height: 39.6 } },
      { page: 1, kind: 'pin', type: 'keep', comment: 'Good summary.', box: { x: 306, y: 396, width: 0, height: 0 } },
      { page: 7, kind: 'pin', type: 'fix', comment: 'On a page that is not listed.', points: [{ x: 1, y: 1 }] },
    ],
  };
  const json = buildFeedbackJson(pdf);
  assert.equal(json.source.kind, 'pdf');
  assert.deepEqual(json.source.pages, [{ index: 1, width: 612, height: 792, unit: 'pt' }, { index: 2, width: 612, height: 792, unit: 'pt' }]);
  assert.deepEqual(json.marks.map(m => [m.n, m.page]), [[1, 2], [2, 1]], 'a mark on an unlisted page is left out; the others keep their numbers');
  assert.deepEqual(json.marks[0].boxNormalized, { x: 0.1, y: 0.1, width: 0.2, height: 0.05 });
  assert.deepEqual(json.marks[0].box, { x: 61, y: 79, width: 123, height: 40 });
  assert.equal(json.marks[1].anchor, 'centre');

  const md = buildFeedbackMarkdown(json);
  assert.ok(md.startsWith('# Feedback on report.pdf\n'));
  assert.match(md, /drawn on the annotated copy\./);
  assert.match(md, /- Page 1: 612 x 792 pt\n- Page 2: 612 x 792 pt/);
  assert.match(md, /1\. \[fix\] Upper left, box at 10%-30% across, 10%-15% down \(page 2\): Wrong total\./);
  assert.match(md, /2\. \[keep\] Centre, point at 50% across, 50% down \(page 1\): Good summary\./);
  assert.ok(buildFeedbackMarkdown(buildFeedbackJson({ ...pdf, source: { name: '', kind: 'pdf' } })).startsWith('# Feedback on the attached PDF\n'));
});

test('feedback.md gives one followable line per mark under a header that explains the conventions', () => {
  const json = buildFeedbackJson(input);
  assert.equal(markLine(json.marks[0]), '1. [fix] Upper left, box at 12%-34% across, 8%-15% down (page 1): The title is misspelled.');
  assert.equal(markLine(json.marks[1]), '2. [question] Centre, point at 50% across, 50% down (page 1): Is this the final logo?');
  assert.equal(markLine(json.marks[2]), '3. [remove] Lower right, arrow pointing at 90% across, 90% down (drawn from 10% across, 10% down) (page 2): (no comment)');
  assert.match(markLine(json.marks[3]), /^4\. \[keep\] .+, freehand line within \d+%-\d+% across, \d+%-\d+% down \(page 2\): Keep this chart\.\n   It is correct\.$/);
  assert.equal(markLocation(json.marks[4]), 'note at 60%-90% across, 75%-83% down');

  const md = buildFeedbackMarkdown(json);
  assert.ok(md.startsWith('# Feedback on homepage.png\n'));
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
  assert.match(md, /5 numbered marks on 2 pages\./);
  assert.match(md, /the annotated images \(page-1-annotated\.png to page-2-annotated\.png\)/);
  assert.match(md, /measured from its top-left corner/);
  assert.match(md, /"across" runs left to right, "down" runs top to bottom/);
  assert.match(md, /Types: \[fix\] change this as described; \[question\] answer this before changing anything; \[remove\] delete this; \[keep\] leave this exactly as it is\./);
  assert.match(md, /- Page 1: homepage\.png, 1000 x 800 px\n- Page 2: pricing\.png, 1224 x 1584 px/);
  assert.match(md, /## General comment\nOverall the layout works\.\n/);
  const marks = md.slice(md.indexOf('## Marks'));
  assert.deepEqual(marks.split('\n').filter(line => /^\d+\. /.test(line)).map(line => line.slice(0, 2)), ['1.', '2.', '3.', '4.', '5.']);

  const bare = buildFeedbackMarkdown(buildFeedbackJson({ ...input, pages: [input.pages[0]], marks: [], generalComment: '' }));
  assert.match(bare, /0 numbered marks on 1 page\./);
  assert.match(bare, /the annotated image \(page-1-annotated\.png\)/);
  assert.ok(!bare.includes('## General comment'));
  assert.match(bare, /## Marks\n\(none\)\n$/);
  assert.ok(buildFeedbackMarkdown(buildFeedbackJson({ source: { name: '', kind: 'image' }, pages: [], marks: [], generalComment: '' })).startsWith('# Feedback on the attached image\n'));
});

test('the tool\'s own document becomes builder input: pages and marks in order, and it follows reordering', () => {
  const pageInfo = {
    shot: { id: 'shot', name: 'homepage.png', width: 1000, height: 800 },
    other: { id: 'other', name: 'pricing.png', width: 1224, height: 1584 },
  };
  const mark = (id, pageId, kind, comment, points) => ({ id, pageId, kind, type: 'fix', comment, points });
  const doc = {
    pages: ['shot', 'other'],
    generalComment: 'Overall fine.',
    marks: [
      mark('a', 'shot', 'rect', 'The title is misspelled.', [{ x: 120, y: 64 }, { x: 340, y: 120 }]),
      mark('b', 'other', 'pin', 'Second page.', [{ x: 612, y: 792 }]),
      mark('c', 'shot', 'text', 'Use sentence case', [{ x: 600, y: 600 }, { x: 900, y: 660 }]),
    ],
  };
  const built = docToFeedbackInput(doc, pageInfo);
  assert.deepEqual(built.source, { name: 'homepage.png and 1 more file', kind: 'image' });
  assert.deepEqual(built.pages, [
    { index: 1, width: 1000, height: 800, name: 'homepage.png', annotated: 'page-1-annotated.png' },
    { index: 2, width: 1224, height: 1584, name: 'pricing.png', annotated: 'page-2-annotated.png' },
  ]);
  assert.deepEqual(built.marks.map(m => m.page), [1, 2, 1]);
  assert.deepEqual(buildFeedbackJson(built).marks.map(m => [m.n, m.page, m.anchor]), [[1, 1, 'upper left'], [2, 2, 'centre'], [3, 1, 'lower right']]);

  const single = buildFeedbackJson(docToFeedbackInput(removePage(doc, 'other'), pageInfo));
  assert.equal(single.source.name, 'homepage.png');
  assert.deepEqual(single.marks.map(m => [m.n, m.comment]), [[1, 'The title is misspelled.'], [2, 'Use sentence case']]);

  const reordered = buildFeedbackJson(docToFeedbackInput(moveMarkTo(doc, 2, 0), pageInfo));
  assert.deepEqual(reordered.marks.map(m => [m.n, m.kind]), [[1, 'text'], [2, 'rect'], [3, 'pin']]);

  const empty = buildFeedbackJson(docToFeedbackInput({ pages: [], marks: [], generalComment: '' }, {}));
  assert.deepEqual(empty, { version: 1, source: { name: '', kind: 'image', pages: [] }, generalComment: '', marks: [] });
  const three = { a: { name: 'a.png', width: 1, height: 1 }, b: { name: 'b.png', width: 1, height: 1 }, c: { name: 'c.png', width: 1, height: 1 } };
  assert.equal(docToFeedbackInput({ pages: ['a', 'b', 'c'], marks: [], generalComment: '' }, three).source.name, 'a.png and 2 more files');
});

test('file names for the ZIP are safe and unique', () => {
  assert.equal(annotatedFileName(3), 'page-3-annotated.png');
  assert.deepEqual(uniqueFileNames(['a.png', 'a.png', 'A.PNG', 'b.png']), ['a.png', 'a-2.png', 'A-3.PNG', 'b.png']);
  assert.deepEqual(uniqueFileNames(['../../etc/passwd', 'dir\\shot.png', '', '..hidden']), ['_.._etc_passwd', 'dir_shot.png', 'file', 'hidden']);
});
