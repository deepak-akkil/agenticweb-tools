const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const JSZip = require('jszip');

// Transpiles src/markdown/*.ts on the fly; relative imports are followed, packages (marked, docx) come from node_modules.
const modules = new Map();
function load(file) {
  file = path.resolve(__dirname, '../src/markdown', file);
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} };
  modules.set(file, module);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(
    name => (name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name)),
    module, module.exports,
  );
  return module.exports;
}

const { parseMarkdown } = load('markdownModel.ts');
const { buildDocx, readImage, readDataImage, imagesToRasterize, decodeBase64 } = load('markdownDocx.ts');
const { SAMPLE_MARKDOWN } = load('sample.ts');

const lines = (...parts) => parts.join('\n');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
/** The first bytes of a PNG that claims the given size: enough for the size reader, and the builder embeds bytes as they are. */
function pngHeader(width, height) {
  const bytes = Buffer.alloc(48);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}
const dataUrl = (type, bytes) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

async function unzip(markdown, options = {}, extra) {
  const bytes = await buildDocx(parseMarkdown(markdown, extra?.parse), options, extra?.rasterized);
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(Buffer.from(bytes.subarray(0, 2)).toString('latin1'), 'PK', 'a .docx is a zip');
  const zip = await JSZip.loadAsync(bytes);
  const read = async name => { const file = zip.file(name); return file ? file.async('string') : null; };
  return { zip, names: Object.keys(zip.files), document: await read('word/document.xml'), rels: await read('word/_rels/document.xml.rels'), numbering: await read('word/numbering.xml'), styles: await read('word/styles.xml'), core: await read('docProps/core.xml'), types: await read('[Content_Types].xml') };
}
/** Paragraphs of document.xml as { xml, text }. */
function paragraphs(document) {
  return [...document.matchAll(/<w:p>(.*?)<\/w:p>|<w:p\/>/g)].map(match => ({
    xml: match[0],
    text: [...match[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>|<w:br\/>|<w:tab\/>/g)].map(part => (part[0] === '<w:br/>' ? '\n' : part[0] === '<w:tab/>' ? '\t' : part[1])).join(''),
  }));
}
const unescapeXml = value => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

test('the .docx is a valid package with the document text, in real heading styles', async () => {
  const { names, document, styles, types, core } = await unzip(lines('# Launch plan', '', 'First **bold** and *italic* and ~~struck~~ and `code()`.', '', '## Details', '', '###### Small print'), { author: 'Ada Lovelace', style: 'plain' });
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml']) assert.ok(names.includes(part), part);
  assert.ok(types.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'));
  assert.ok(document.startsWith('<?xml'));

  const paras = paragraphs(document);
  assert.deepEqual(paras.map(p => p.text), ['Launch plan', 'First bold and italic and struck and code().', 'Details', 'Small print']);
  // Word's navigation pane and table of contents are driven by these style ids.
  assert.ok(paras[0].xml.includes('<w:pStyle w:val="Heading1"/>'));
  assert.ok(paras[2].xml.includes('<w:pStyle w:val="Heading2"/>'));
  assert.ok(paras[3].xml.includes('<w:pStyle w:val="Heading6"/>'));
  assert.ok(!paras[1].xml.includes('w:pStyle'));
  for (const id of ['Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6', 'Hyperlink', 'MdInlineCode']) assert.ok(styles.includes(`w:styleId="${id}"`), id);
  assert.ok(/w:styleId="Heading1">.*?<w:keepNext\/>/.test(styles), 'a heading stays on the page of the paragraph after it');

  assert.ok(/<w:r><w:rPr><w:b\/><w:bCs\/><\/w:rPr><w:t[^>]*>bold<\/w:t>/.test(paras[1].xml));
  assert.ok(/<w:i\/><w:iCs\/><\/w:rPr><w:t[^>]*>italic<\/w:t>/.test(paras[1].xml));
  assert.ok(/<w:strike\/><\/w:rPr><w:t[^>]*>struck<\/w:t>/.test(paras[1].xml));
  assert.ok(/<w:rStyle w:val="MdInlineCode"\/><\/w:rPr><w:t[^>]*>code\(\)<\/w:t>/.test(paras[1].xml), 'inline code uses its character style');
  assert.ok(/w:styleId="MdInlineCode">.*?<w:rFonts w:ascii="Courier New"[^>]*\/>.*?<w:shd /.test(styles), 'which is monospace and shaded');

  assert.ok(core.includes('<dc:title>Launch plan</dc:title>'), 'the title defaults to the first heading');
  assert.ok(core.includes('<dc:creator>Ada Lovelace</dc:creator>'));
});

test('Unicode survives, markup characters are escaped, and forbidden characters never reach the XML', async () => {
  const words = 'Café 日本語 Ελληνικά العربية 😀 naïve — “quoted” <tag> & "amp" \u{1}\u{b}end';
  const { document, core } = await unzip(lines('# ' + words, '', words, '', '<b>raw</b> <script>alert(1)</script>'), { title: 'Tïtle & <more>' });
  const paras = paragraphs(document);
  const expected = 'Café 日本語 Ελληνικά العربية 😀 naïve — “quoted” <tag> & "amp" end';
  assert.equal(unescapeXml(paras[0].text), expected);
  assert.equal(unescapeXml(paras[1].text), expected);
  assert.equal(unescapeXml(paras[2].text), '<b>raw</b> <script>alert(1)</script>', 'raw HTML is text in the Word file too');
  assert.ok(!document.includes('<script') && !document.includes('<b>'));
  assert.ok(!/[\u{0}-\u{8}\u{b}\u{c}\u{e}-\u{1f}]/u.test(document), 'no character that would make Word reject the file');
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|apos;)/.test(document), 'every ampersand is escaped');
  assert.ok(core.includes('<dc:title>Tïtle &amp; &lt;more&gt;</dc:title>'));
  assert.ok(Buffer.from(document, 'utf8').includes(Buffer.from('日本語', 'utf8')), 'stored as UTF-8');
});

test('links are real hyperlinks; unsafe targets never reach the file', async () => {
  const { document, rels } = await unzip(lines('# Top', '', '[site](https://example.com/?a=1&b=2) [mail](mailto:ada@example.com) [bad](javascript:alert(1)) [data](data:text/html,x) [up](#top) [gone](#nowhere)'));
  const targets = [...rels.matchAll(/Type="[^"]*\/hyperlink" Target="([^"]*)" TargetMode="External"/g)].map(match => unescapeXml(match[1]));
  assert.deepEqual(targets.sort(), ['https://example.com/?a=1&b=2', 'mailto:ada@example.com']);
  assert.equal([...document.matchAll(/<w:hyperlink /g)].length, 3, 'two external links and one to the heading');
  assert.ok(/<w:hyperlink [^>]*r:id="[^"]+"><w:r><w:rPr><w:rStyle w:val="Hyperlink"\/><\/w:rPr><w:t[^>]*>site<\/w:t>/.test(document));
  // The #top link points at the bookmark wrapped around the heading.
  const anchor = /<w:hyperlink [^>]*w:anchor="([^"]+)"/.exec(document)[1];
  assert.ok(document.includes(`<w:bookmarkStart w:name="${anchor}"`));
  assert.ok(/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(anchor), 'a name Word accepts');
  assert.equal(paragraphs(document)[1].text, 'site mail bad data up gone', 'dropped links keep their words');
  for (const part of [document, rels]) assert.ok(!/javascript:|data:text/i.test(part));
});

test('lists are numbered lists that restart, nest and honour their first number', async () => {
  const { document, numbering } = await unzip(lines(
    '1. one', '2. two', '   - inner a', '   - inner b', '     1. deep', '3. three', '',
    'between', '',
    '1. again one', '2. again two', '',
    'between', '',
    '7. seven', '8. eight', '',
    '- bullet', '',
    '- [x] done', '- [ ] todo', '',
    '1. [x] numbered task',
  ));
  const paras = paragraphs(document);
  const num = text => {
    const xml = paras.find(p => p.text === text).xml;
    const match = /<w:numPr><w:ilvl w:val="(\d+)"\/><w:numId w:val="(\d+)"\/><\/w:numPr>/.exec(xml);
    return match ? { level: Number(match[1]), id: match[2] } : null;
  };
  // Items of one list share a numbering; a nested list sits one level in.
  assert.equal(num('one').id, num('three').id);
  assert.deepEqual([num('one').level, num('inner a').level, num('deep').level], [0, 1, 2]);
  assert.equal(num('inner a').id, num('inner b').id);
  // A second list has its own numbering, so Word starts it at 1 again instead of carrying on with 4.
  assert.notEqual(num('again one').id, num('one').id);
  assert.notEqual(num('seven').id, num('again one').id);
  assert.notEqual(num('deep').id, num('one').id);

  const abstractOf = id => new RegExp(`<w:num w:numId="${id}"[^>]*><w:abstractNumId w:val="(\\d+)"/>`).exec(numbering)[1];
  const startOf = id => new RegExp(`<w:num w:numId="${id}"[^>]*><w:abstractNumId w:val="\\d+"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="(\\d+)"/>`).exec(numbering)[1];
  const levelFormats = id => [...new RegExp(`<w:abstractNum w:abstractNumId="${abstractOf(id)}".*?</w:abstractNum>`).exec(numbering)[0].matchAll(/<w:numFmt w:val="([^"]+)"\/>/g)].map(match => match[1]);
  assert.equal(startOf(num('one').id), '1');
  assert.equal(startOf(num('again one').id), '1');
  assert.equal(startOf(num('seven').id), '7', 'a list that starts at 7 starts at 7 in Word');
  assert.deepEqual(levelFormats(num('one').id).slice(0, 3), ['decimal', 'lowerLetter', 'lowerRoman']);
  assert.deepEqual([...new Set(levelFormats(num('bullet').id))], ['bullet']);
  assert.equal(levelFormats(num('one').id).length, 9, 'all nine Word list levels are defined');

  // Task items: the checkbox replaces the bullet, or follows the number.
  assert.equal(num('☑\tdone'), null);
  assert.ok(paras.some(p => p.text === '☐\ttodo'));
  assert.ok(num('☑ numbered task'));
  assert.ok(/<w:ind [^>]*w:hanging="\d+"/.test(paras.find(p => p.text === '☑\tdone').xml), 'wrapped lines of a task line up after the box');
});

test('tables have a repeating header row, unsplittable rows and aligned columns', async () => {
  const { document, styles } = await unzip(lines('| Name | Qty | Price |', '|:-----|:---:|------:|', '| Tea | 2 | 3.50 |', '| Milk | 1 | 0.99 |', '', 'after'));
  assert.equal([...document.matchAll(/<w:tbl>/g)].length, 1);
  const rows = [...document.matchAll(/<w:tr>.*?<\/w:tr>/g)].map(match => match[0]);
  assert.equal(rows.length, 3);
  assert.ok(/<w:trPr>(?=.*?<w:cantSplit\/>)(?=.*?<w:tblHeader\/>).*?<\/w:trPr>/.test(rows[0]), 'the header row repeats on each page');
  assert.ok(rows.slice(1).every(row => row.includes('<w:cantSplit/>') && !row.includes('<w:tblHeader/>')));
  const cellAlign = row => [...row.matchAll(/<w:tc>.*?<\/w:tc>/g)].map(cell => /<w:jc w:val="([a-z]+)"\/>/.exec(cell[0])[1]);
  assert.deepEqual(cellAlign(rows[0]), ['left', 'center', 'right']);
  assert.deepEqual(cellAlign(rows[2]), ['left', 'center', 'right']);
  // Header shading, bold and banding come from the table style, switched on by the table's look flags.
  assert.ok(document.includes('<w:tblStyle w:val="MdTable"/>'));
  assert.ok(/<w:tblLook [^>]*w:firstRow="true"[^>]*w:noHBand="false"/.test(document));
  assert.ok(!rows.some(row => row.includes('<w:b/>') || row.includes('<w:shd ')), 'no formatting is applied cell by cell');
  assert.ok(/w:styleId="MdTable">.*?<w:tblStylePr w:type="firstRow"><w:rPr><w:b\/>/.test(styles), 'the header row is bold in the style');
  // Explicit widths that add up to the printable width (A4 with 1 inch margins: 11906 - 2880 twips).
  const grid = [...document.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map(match => Number(match[1]));
  assert.equal(grid.length, 3);
  const total = grid.reduce((sum, width) => sum + width, 0);
  assert.ok(total <= 9026 && total > 9000, `columns fill the page width (${total})`);
  assert.equal(paragraphs(document).at(-1).text, 'after');
});

test('code blocks are one shaded monospace paragraph with every line break kept', async () => {
  const code = lines('function a() {', '\treturn 1 < 2 && "x";', '', '}');
  const { document, styles } = await unzip(lines('before', '', '```js', code, '```', '', '> quoted', '', '---'));
  const paras = paragraphs(document);
  const block = paras[1];
  assert.equal(unescapeXml(block.text), 'function a() {\n    return 1 < 2 && "x";\n\n}', 'tabs become four spaces, blank lines stay');
  assert.equal([...block.xml.matchAll(/<w:br\/>/g)].length, 3);
  // The panel, its border and the monospace font belong to the Code Block style, not to each run.
  assert.ok(block.xml.includes('<w:pStyle w:val="MdCode"/>'));
  assert.ok(!block.xml.includes('<w:rFonts') && !block.xml.includes('<w:shd '));
  const codeStyle = /w:styleId="MdCode">.*?<\/w:style>/.exec(styles)[0];
  assert.ok(codeStyle.includes('<w:rFonts w:ascii="Courier New"') && codeStyle.includes('<w:shd ') && codeStyle.includes('<w:pBdr>'));
  assert.ok(block.xml.includes('xml:space="preserve"'), 'leading spaces are kept');
  // The quote is indented with a bar on its left; the rule is a bottom border.
  assert.ok(paras[2].xml.includes('<w:pStyle w:val="Quote"/>') && /<w:ind [^>]*w:left="\d+"/.test(paras[2].xml));
  assert.ok(/w:styleId="Quote">.*?<w:pBdr><w:left /.test(styles), 'the quote bar is in the Quote style');
  assert.ok(paras[3].xml.includes('<w:pStyle w:val="MdRule"/>'));
  assert.ok(/w:styleId="MdRule">.*?<w:pBdr><w:bottom /.test(styles));
});

test('line breaks inside a paragraph are Word line breaks', async () => {
  const { document } = await unzip(lines('first  ', 'second<br>third'));
  assert.equal(paragraphs(document)[0].text, 'first\nsecond\nthird');
});

test('page size, margins, font and size follow the options', async () => {
  const a4 = await unzip('# T\n\ntext');
  assert.ok(a4.document.includes('<w:pgSz w:w="11906" w:h="16838"'));
  assert.ok(/<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/.test(a4.document));
  assert.ok(/<w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"[^>]*\/>.*?<w:sz w:val="22"\/>/.test(a4.styles), '11 pt Arial by default');

  const letter = await unzip('# T\n\ntext', { style: 'plain', pageSize: 'letter', margins: 'narrow', font: 'serif', fontSize: 12 });
  assert.ok(letter.document.includes('<w:pgSz w:w="12240" w:h="15840"'));
  assert.ok(/<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/.test(letter.document));
  assert.ok(/<w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia"[^>]*\/>.*?<w:sz w:val="24"\/>/.test(letter.styles));
  assert.ok(/w:styleId="Heading1">.*?<w:sz w:val="48"\/>/.test(letter.styles), 'headings scale with the body size');

  // Nonsense options fall back to the defaults instead of producing a broken file.
  const odd = await unzip('text', { pageSize: 'a0', margins: 'huge', font: 'wingdings', fontSize: 400 });
  assert.ok(odd.document.includes('<w:pgSz w:w="11906" w:h="16838"'));
  const empty = await unzip('');
  assert.ok(empty.document.includes('<w:p'), 'an empty document still has a paragraph');
});

test('image headers are read from the bytes, whatever the data URL claims', () => {
  assert.deepEqual((({ type, width, height }) => ({ type, width, height }))(readImage(pngHeader(640, 480))), { type: 'png', width: 640, height: 480 });
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x2c, 0x01, 0xc8, 0x00, 0, 0, 0]);
  assert.deepEqual((({ type, width, height }) => ({ type, width, height }))(readImage(gif)), { type: 'gif', width: 300, height: 200 });
  const bmp = Buffer.alloc(30);
  bmp.write('BM');
  bmp.writeInt32LE(120, 18);
  bmp.writeInt32LE(-90, 22);
  assert.deepEqual((({ type, width, height }) => ({ type, width, height }))(readImage(bmp)), { type: 'bmp', width: 120, height: 90 });
  // JPEG: SOI, an APP0 segment to skip, then the frame header holding height and width.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x02, 0x00, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  assert.deepEqual((({ type, width, height }) => ({ type, width, height }))(readImage(jpeg)), { type: 'jpg', width: 512, height: 256 });
  assert.equal(readImage(Buffer.from('RIFF....WEBPVP8 ', 'latin1')), null, 'WebP is not something Word can hold');
  assert.equal(readImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(readImage(new Uint8Array(0)), null);
  assert.equal(readImage(pngHeader(0, 10)), null);
  // A PNG labelled as JPEG is still read as the PNG it is.
  assert.equal(readDataImage(dataUrl('image/jpeg', pngHeader(10, 10))).type, 'png');
  assert.deepEqual([...decodeBase64('AAEC/w==')], [0, 1, 2, 255]);
});

test('images are embedded and scaled to the page; remote ones become links', async () => {
  const wide = dataUrl('image/png', pngHeader(2000, 1000));
  const webp = dataUrl('image/webp', Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1'), Buffer.alloc(24)]));
  const markdown = lines(`![small dot](${PNG})`, '', `![wide chart](${wide})`, '', '![remote logo](https://example.com/logo.png)', '', '![local](photo.png)', '', `![modern](${webp})`, '', '![](https://example.com/untitled.png)');
  const doc = parseMarkdown(markdown);
  assert.deepEqual(imagesToRasterize(doc), [webp], 'only the format Word cannot hold needs redrawing');

  const plain = await unzip(markdown);
  const media = plain.names.filter(name => name.startsWith('word/media/'));
  assert.equal(media.length, 2, 'the two PNGs are embedded; nothing remote is');
  assert.ok(media.every(name => name.endsWith('.png')));
  const extents = [...plain.document.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map(match => [Number(match[1]), Number(match[2])]);
  assert.deepEqual(extents[0], [9525, 9525], 'a small image keeps its size (1 px = 9525 EMU)');
  // 9026 twips of printable width = 5,731,510 EMU; the 2000 px image is scaled down to it, keeping its shape.
  assert.ok(extents[1][0] <= 5740000 && extents[1][0] > 5700000, `scaled to the page width (${extents[1][0]})`);
  assert.ok(Math.abs(extents[1][0] / extents[1][1] - 2) < 0.01);
  assert.ok(plain.document.includes('descr="wide chart"'), 'alt text is kept for screen readers');

  const targets = [...plain.rels.matchAll(/Target="(https:[^"]*)" TargetMode="External"/g)].map(match => match[1]);
  assert.deepEqual(targets.sort(), ['https://example.com/logo.png', 'https://example.com/untitled.png']);
  const texts = paragraphs(plain.document).map(p => p.text);
  assert.ok(texts.includes('remote logo'), 'the link is labelled with the alt text');
  assert.ok(texts.includes('https://example.com/untitled.png'), 'or with the address when there is none');
  assert.ok(texts.includes('[image: local]') && texts.includes('[image: modern]'), 'what cannot be embedded leaves its alt text');

  // With the browser's redrawn PNG supplied, the WebP is embedded too; so is a local file once attached.
  const rasterized = new Map([[webp, { type: 'png', data: new Uint8Array(pngHeader(300, 150)), width: 300, height: 150 }]]);
  const full = await unzip(markdown, {}, { rasterized, parse: { images: new Map([['photo.png', PNG]]) } });
  assert.equal([...full.document.matchAll(/<wp:extent /g)].length, 4);
  assert.ok(!paragraphs(full.document).some(p => p.text.startsWith('[image:')));
});

test('the sample document converts, with its chart embedded', async () => {
  const { document, names, numbering } = await unzip(SAMPLE_MARKDOWN);
  assert.ok(document.includes('Launch readiness report'));
  assert.ok(document.includes('日本語'));
  assert.equal(names.filter(name => name.startsWith('word/media/')).length, 1);
  assert.ok(document.includes('<wp:extent cx="3429000" cy="1333500"/>'), 'the 360 × 140 chart at its own size');
  assert.equal([...document.matchAll(/<w:tbl>/g)].length, 1);
  assert.ok([...numbering.matchAll(/<w:num w:numId=/g)].length >= 3);
});
