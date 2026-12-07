const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { PDFDocument, PDFName, StandardFonts, degrees } = require('pdf-lib');

// A highlight with a comment is saved as real PDF comments: a Highlight annotation carrying the comment, and a
// FreeText box that shows it on the page (Chrome's viewer opens no pop-ups, so the text has to be visible).
const source = fs.readFileSync(path.join(__dirname, '../src/pdf/pdfExport.ts'), 'utf8');
const moduleOutput = { exports: {} };
new Function('module', 'exports', 'require', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(moduleOutput, moduleOutput.exports, require);
const { buildPdf, wrapToWidth } = moduleOutput.exports;

async function onePage({ rotate = 0 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([600, 800]);
  page.drawText('Quarterly revenue grew by 12 percent.', { x: 60, y: 700, size: 14, font });
  if (rotate) page.setRotation(degrees(rotate));
  return { id: 'a', bytes: new Uint8Array(await doc.save()) };
}
const entry = notes => ({ key: 'a:0', docId: 'a', index: 0, rotation: 0, notes });
const highlight = extra => ({ id: 'h', kind: 'highlight', x: 0.1, y: 0.1, w: 0.4, h: 0.03, color: '#ffd84d', ...extra });

async function annotationsOf(bytes) {
  const page = (await PDFDocument.load(bytes)).getPage(0);
  const annots = page.node.Annots();
  if (!annots) return [];
  return annots.asArray().map(ref => {
    const dict = page.doc.context.lookup(ref);
    const text = key => dict.get(PDFName.of(key))?.decodeText?.();
    return { subtype: dict.get(PDFName.of('Subtype')).asString(), contents: text('Contents'), rect: dict.get(PDFName.of('Rect')).asArray().map(n => n.asNumber()), hasLook: !!dict.get(PDFName.of('AP')) };
  });
}

test('a commented highlight becomes a Highlight comment plus a visible comment box beside it', async () => {
  const { bytes } = await buildPdf([await onePage()], [entry([highlight({ comment: 'Check this number against the audited accounts.' })])], {});
  const annots = await annotationsOf(bytes);
  assert.deepEqual(annots.map(a => a.subtype), ['/Highlight', '/FreeText']);
  for (const annot of annots) {
    assert.equal(annot.contents, 'Check this number against the audited accounts.');
    assert.ok(annot.hasLook, `${annot.subtype} carries its own appearance`);
  }
  const [mark, box] = annots;
  // Highlight at x 60..300, y 800-80-24 .. 800-80: the box starts just right of it, at the same height.
  assert.deepEqual(mark.rect.map(Math.round), [60, 696, 300, 720]);
  assert.ok(box.rect[0] >= 300 && box.rect[2] <= 600, `box beside the highlight, on the page: ${box.rect}`);
  assert.ok(Math.abs(box.rect[3] - 720) < 1, 'top aligned with the highlight');
});

test('highlights without a comment stay painted, and nothing else gets an annotation', async () => {
  const { bytes } = await buildPdf([await onePage()], [entry([highlight({ comment: '   ' }), { id: 't', kind: 'text', x: 0.1, y: 0.5, text: 'A note', size: 12, color: '#1d4fd0' }])], {});
  assert.deepEqual(await annotationsOf(bytes), []);
});

test('the comment keeps every character, the box shortens nothing that fits, and a rotated page still works', async () => {
  const comment = 'Überprüfen: 数字 → audited?';
  const { bytes } = await buildPdf([await onePage({ rotate: 90 })], [entry([highlight({ comment })])], {});
  const annots = await annotationsOf(bytes);
  assert.equal(annots.length, 2);
  assert.equal(annots[0].contents, comment, 'the comment itself is stored in full Unicode');
  for (const annot of annots) {
    const [x1, y1, x2, y2] = annot.rect;
    assert.ok(x1 >= 0 && y1 >= 0 && x2 <= 600 && y2 <= 800 && x2 > x1 && y2 > y1, `${annot.subtype} inside the page: ${annot.rect}`);
  }
});

test('comment text wraps by width and splits words that cannot fit', () => {
  const measure = text => text.length * 5;
  assert.deepEqual(wrapToWidth('one two three', 40, measure), ['one two', 'three']);
  assert.deepEqual(wrapToWidth('abcdefghijkl', 20, measure), ['abcd', 'efgh', 'ijkl']);
  assert.deepEqual(wrapToWidth('first\nsecond', 100, measure), ['first', 'second']);
});
