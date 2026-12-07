const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { PDFDocument, StandardFonts, degrees } = require('pdf-lib');
const source = fs.readFileSync(path.join(__dirname, '../src/pdf/pdfExport.ts'), 'utf8');
const moduleOutput = { exports: {} };
new Function('module', 'exports', 'require', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(moduleOutput, moduleOutput.exports, require);
const { buildPdf, readFormFields, toPdfPoint, displaySize, visibleBox, fieldKey, normalizeRotation, PdfToolError } = moduleOutput.exports;

// Pages are identified by their width: doc A pages are 300/301/302pt wide, doc B pages 400/401pt. Each also
// carries a SECRET<n> marker, so tests can tell whether a page's content made it into a saved file.
async function makeDoc(widths, { form = false, rotateFirst = 0 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  widths.forEach((width, i) => {
    const page = doc.addPage([width, 500]);
    page.drawText(`page ${i}`, { x: 20, y: 450, size: 12, font });
    page.drawText(`SECRET${i}`, { x: 20, y: 420, size: 12, font });
    if (i === 0 && rotateFirst) page.setRotation(degrees(rotateFirst));
  });
  if (form) {
    const f = doc.getForm();
    f.createTextField('name').addToPage(doc.getPage(0), { x: 20, y: 300, width: 200, height: 24 });
    f.createCheckBox('agree').addToPage(doc.getPage(0), { x: 20, y: 250, width: 16, height: 16 });
    const choice = f.createDropdown('size');
    choice.addOptions(['S', 'M', 'L']);
    choice.addToPage(doc.getPage(0), { x: 20, y: 200, width: 100, height: 24 });
  }
  return new Uint8Array(await doc.save());
}
const entry = (docId, index, extra = {}) => ({ key: `${docId}:${index}`, docId, index, rotation: 0, notes: [], ...extra });
const widths = async bytes => (await PDFDocument.load(bytes)).getPages().map(p => Math.round(p.getWidth()));

test('display fractions map to PDF user space for every page rotation', () => {
  const box = { x: 10, y: 20, width: 200, height: 100 };
  assert.deepEqual(toPdfPoint(0, 0, box, 0), { x: 10, y: 120 });
  assert.deepEqual(toPdfPoint(1, 1, box, 0), { x: 210, y: 20 });
  assert.deepEqual(toPdfPoint(0, 0, box, 90), { x: 10, y: 20 });
  assert.deepEqual(toPdfPoint(1, 0, box, 90), { x: 10, y: 120 });
  assert.deepEqual(toPdfPoint(0, 0, box, 180), { x: 210, y: 20 });
  assert.deepEqual(toPdfPoint(0, 0, box, 270), { x: 210, y: 120 });
  assert.deepEqual(toPdfPoint(1, 0, box, 270), { x: 210, y: 20 });
  assert.deepEqual(displaySize(box, 90), { width: 100, height: 200 });
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(450), 90);
});

test('pages are reordered, deleted and rotated without touching the source bytes', async () => {
  const a = await makeDoc([300, 301, 302], { rotateFirst: 90 });
  const before = Buffer.from(a).toString('base64');
  const { bytes } = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 2), entry('a', 0, { rotation: 90 })], {});
  assert.deepEqual(await widths(bytes), [302, 300]);
  const out = await PDFDocument.load(bytes);
  assert.equal(out.getPage(0).getRotation().angle, 0);
  assert.equal(out.getPage(1).getRotation().angle, 180, 'user rotation adds to the page’s own /Rotate');
  assert.equal(Buffer.from(a).toString('base64'), before);
});

test('merging interleaves pages from two files', async () => {
  const a = await makeDoc([300, 301]);
  const b = await makeDoc([400, 401]);
  const { bytes } = await buildPdf([{ id: 'a', bytes: a }, { id: 'b', bytes: b }], [entry('b', 1), entry('a', 0), entry('b', 0)], {});
  assert.deepEqual(await widths(bytes), [401, 300, 400]);
});

test('form values are written and the base form stays fillable unless flattened', async () => {
  const a = await makeDoc([300], { form: true });
  const fields = await readFormFields('a', a);
  assert.deepEqual(fields.map(f => [f.name, f.kind]), [['name', 'text'], ['agree', 'checkbox'], ['size', 'dropdown']]);
  assert.deepEqual(fields[2].options, ['S', 'M', 'L']);
  const values = { [fieldKey('a', 'name')]: 'Ada Lovelace', [fieldKey('a', 'agree')]: true, [fieldKey('a', 'size')]: 'M' };

  const kept = await PDFDocument.load((await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0)], values)).bytes);
  assert.equal(kept.getForm().getTextField('name').getText(), 'Ada Lovelace');
  assert.equal(kept.getForm().getCheckBox('agree').isChecked(), true);
  assert.deepEqual(kept.getForm().getDropdown('size').getSelected(), ['M']);

  const flat = await PDFDocument.load((await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0)], values, { flattenForms: true })).bytes);
  assert.equal(flat.getForm().getFields().length, 0);
});

test('a merged file’s form is flattened while the base file keeps its fields', async () => {
  const a = await makeDoc([300]);
  const b = await makeDoc([400], { form: true });
  const { bytes } = await buildPdf([{ id: 'a', bytes: a }, { id: 'b', bytes: b }], [entry('a', 0), entry('b', 0)], { [fieldKey('b', 'name')]: 'Grace' });
  const out = await PDFDocument.load(bytes);
  assert.deepEqual(await widths(bytes), [300, 400]);
  assert.equal(out.getForm().getFields().length, 0);
});

test('notes are drawn into the page and unsupported characters are reported', async () => {
  const a = await makeDoc([300]);
  const plain = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0)], {});
  const notes = [
    { id: 'h', kind: 'highlight', x: 0.1, y: 0.1, w: 0.5, h: 0.05, color: '#ffd84d' },
    { id: 't', kind: 'text', x: 0.1, y: 0.3, text: 'Approved ✓\nsecond line', size: 14, color: '#c0392b' },
  ];
  const noted = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0, { notes })], {});
  assert.equal(noted.replacedCharacters, 1);
  assert.ok(noted.bytes.length > plain.bytes.length + 200, 'notes add page content');
});

test('a signature image is embedded once and drawn on every page it is placed on', async () => {
  const { PDFName, PDFRawStream } = require('pdf-lib');
  // 1×1 transparent PNG
  const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const sig = id => ({ id, kind: 'image', x: 0.6, y: 0.8, w: 0.25, h: 0.08, src, aspect: 0.4 });
  const imageCount = doc => [...doc.context.enumerateIndirectObjects()]
    .filter(([, object]) => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')).length;
  const a = await makeDoc([300, 301], { rotateFirst: 90 });
  const once = await PDFDocument.load((await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0, { notes: [sig('s1')] }), entry('a', 1)], {})).bytes);
  const twice = await PDFDocument.load((await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0, { notes: [sig('s1')] }), entry('a', 1, { notes: [sig('s2')] })], {})).bytes);
  assert.ok(imageCount(once) > 0, 'the PNG is embedded');
  assert.equal(imageCount(twice), imageCount(once), 'placing it on a second page reuses the same image');
  for (const page of twice.getPages()) {
    const xobjects = page.node.Resources().lookup(PDFName.of('XObject'));
    assert.ok(xobjects && xobjects.keys().length >= 1, 'each page references the image');
  }
});

test('a text edit covers the original word and writes the replacement, leaving the rest of the page alone', async () => {
  const a = await makeDoc([300]);
  const edit = { id: 'e', kind: 'edit', x: 0.1, y: 0.2, w: 0.1, h: 0.03, baseline: 0.8, original: 'teh', text: 'the corrected word', size: 12, color: '#1f2533', background: '#ffffff' };
  const plain = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0)], {});
  const edited = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0, { notes: [edit] })], {});
  assert.equal(edited.replacedCharacters, 0);
  assert.ok(edited.bytes.length > plain.bytes.length, 'cover and text are added');
  const blank = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0, { notes: [{ ...edit, text: '' }] })], {});
  assert.ok(blank.bytes.length > plain.bytes.length, 'an emptied word is still covered (deleted)');
});

test('saving with no pages is refused with a readable error', async () => {
  const a = await makeDoc([300]);
  await assert.rejects(buildPdf([{ id: 'a', bytes: a }], [], {}), error => error instanceof PdfToolError);
  await assert.rejects(readFormFields('x', new Uint8Array([1, 2, 3])), error => error instanceof PdfToolError && /couldn’t be read/.test(error.message));
});

// Everything a saved file contains, with streams decoded: page content is compressed, so the raw bytes prove nothing.
async function dump(bytes) {
  const { PDFRawStream, decodePDFRawStream } = require('pdf-lib');
  const doc = await PDFDocument.load(bytes);
  return [...doc.context.enumerateIndirectObjects()].map(([, object]) => (object instanceof PDFRawStream
    ? `${object.dict.toString()}\n${Buffer.from(decodePDFRawStream(object).decode()).toString('latin1')}`
    : object.toString())).join('\n').toUpperCase();
}
const hex = text => Buffer.from(text, 'latin1').toString('hex').toUpperCase();
const utf16 = text => Buffer.from(text, 'utf16le').swap16().toString('hex').toUpperCase();

test('a deleted page’s content is not in the saved file, even when a kept page links to it', async () => {
  const doc = await PDFDocument.load(await makeDoc([300, 301, 302]));
  const link = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], Dest: [doc.getPage(1).ref, 'Fit'] }));
  doc.getPage(2).node.addAnnot(link);
  const a = new Uint8Array(await doc.save());
  assert.ok((await dump(a)).includes(hex('SECRET1')), 'the marker is findable in the source');

  const { bytes } = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0), entry('a', 2)], {});
  assert.deepEqual(await widths(bytes), [300, 302]);
  const out = await dump(bytes);
  assert.ok(out.includes(hex('SECRET0')) && out.includes(hex('SECRET2')), 'kept pages keep their content');
  assert.ok(!out.includes(hex('SECRET1')), 'the deleted page’s text is gone');

  // A page left out of a merged-in file must not ride along either.
  const b = await makeDoc([400]);
  const merged = await dump((await buildPdf([{ id: 'b', bytes: b }, { id: 'a', bytes: a }], [entry('b', 0), entry('a', 2)], {})).bytes);
  assert.ok(merged.includes(hex('SECRET2')) && !merged.includes(hex('SECRET1')));
});

test('deleting pages of a fillable form removes their content and their fields, and keeps the rest fillable', async () => {
  const doc = await PDFDocument.load(await makeDoc([300, 301, 302], { form: true }));
  const hidden = doc.getForm().createTextField('salary');
  hidden.setText('TOPSECRET');
  hidden.addToPage(doc.getPage(1), { x: 20, y: 300, width: 200, height: 24 });
  const a = new Uint8Array(await doc.save());
  assert.ok((await dump(a)).includes(utf16('TOPSECRET')), 'the field value is findable in the source');

  const { bytes } = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 2), entry('a', 0)], { [fieldKey('a', 'name')]: 'Ada' });
  assert.deepEqual(await widths(bytes), [302, 300]);
  const saved = await PDFDocument.load(bytes);
  assert.deepEqual(saved.getForm().getFields().map(field => field.getName()).sort(), ['agree', 'name', 'size']);
  assert.equal(saved.getForm().getTextField('name').getText(), 'Ada');
  const out = await dump(bytes);
  assert.ok(out.includes(hex('SECRET0')) && out.includes(hex('SECRET2')));
  for (const gone of [hex('SECRET1'), 'TOPSECRET', hex('TOPSECRET'), utf16('TOPSECRET')]) assert.ok(!out.includes(gone), `${gone} is gone`);
});

test('a form value the built-in font can’t write is kept when the form stays fillable and named when it can’t be', async () => {
  const a = await makeDoc([300], { form: true });
  const values = { [fieldKey('a', 'name')]: 'Zoë Łukasz' };
  const live = await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0)], values);
  assert.deepEqual(live.unrenderedFields, ['name']);
  assert.equal((await PDFDocument.load(live.bytes)).getForm().getTextField('name').getText(), 'Zoë Łukasz');
  await assert.rejects(buildPdf([{ id: 'a', bytes: a }], [entry('a', 0)], values, { flattenForms: true }),
    error => error instanceof PdfToolError && /“name”/.test(error.message) && /flatten/i.test(error.message));
});

test('a field with nothing to draw is left out instead of failing the merge', async () => {
  const { PDFString } = require('pdf-lib');
  const doc = await PDFDocument.load(await makeDoc([400], { form: true }));
  const page = doc.getPage(0);
  const signature = doc.context.register(doc.context.obj({ FT: 'Sig', T: PDFString.of('sign here'), Type: 'Annot', Subtype: 'Widget', Rect: [20, 100, 220, 140], P: page.ref }));
  doc.getForm().acroForm.addField(signature);
  page.node.addAnnot(signature);
  const b = new Uint8Array(await doc.save());
  const a = await makeDoc([300]);
  const result = await buildPdf([{ id: 'a', bytes: a }, { id: 'b', bytes: b }], [entry('a', 0), entry('b', 0)], { [fieldKey('b', 'name')]: 'Grace' });
  assert.deepEqual(result.skippedFields, ['sign here']);
  assert.deepEqual(await widths(result.bytes), [300, 400]);
  assert.equal((await PDFDocument.load(result.bytes)).getForm().getFields().length, 0);
});

test('page boxes are read the way the preview shows them', () => {
  assert.deepEqual(visibleBox({ x: 0, y: 792, width: 612, height: -792 }, { x: 0, y: 792, width: 612, height: -792 }), { x: 0, y: 0, width: 612, height: 792 });
  assert.deepEqual(visibleBox({ x: 0, y: 0, width: 612, height: 792 }, { x: -50, y: 100, width: 800, height: 500 }), { x: 0, y: 100, width: 612, height: 500 });
  assert.deepEqual(visibleBox({ x: 0, y: 0, width: 612, height: 792 }, { x: 700, y: 0, width: 10, height: 10 }), { x: 0, y: 0, width: 612, height: 792 });
});

test('a page keeps the size it inherits from a nested page tree', async () => {
  const { PDFName, PDFPageTree } = require('pdf-lib');
  const doc = await PDFDocument.load(await makeDoc([300, 301]));
  const { context } = doc;
  const rootRef = doc.catalog.get(PDFName.of('Pages'));
  const [first, second] = doc.getPages();
  const branch = PDFPageTree.withContext(context, rootRef);
  const branchRef = context.register(branch);
  branch.set(PDFName.of('Kids'), context.obj([first.ref]));
  branch.set(PDFName.of('Count'), context.obj(1));
  branch.set(PDFName.of('MediaBox'), first.node.get(PDFName.of('MediaBox')));
  first.node.delete(PDFName.of('MediaBox'));
  first.node.setParent(branchRef);
  doc.catalog.Pages().set(PDFName.of('Kids'), context.obj([branchRef, second.ref]));
  const a = new Uint8Array(await doc.save());
  assert.deepEqual(await widths(a), [300, 301]);

  assert.deepEqual(await widths((await buildPdf([{ id: 'a', bytes: a }], [entry('a', 1), entry('a', 0)], {})).bytes), [301, 300]);
  assert.deepEqual(await widths((await buildPdf([{ id: 'a', bytes: a }], [entry('a', 0)], {})).bytes), [300]);
});

test('a field that can’t be read is skipped instead of rejecting the file', async () => {
  const doc = await PDFDocument.load(await makeDoc([300], { form: true }));
  const rich = doc.getForm().createTextField('rich');
  rich.addToPage(doc.getPage(0), { x: 20, y: 100, width: 200, height: 24 });
  rich.enableRichFormatting();
  const fields = await readFormFields('a', new Uint8Array(await doc.save()));
  assert.deepEqual(fields.map(field => field.name), ['name', 'agree', 'size']);
});
