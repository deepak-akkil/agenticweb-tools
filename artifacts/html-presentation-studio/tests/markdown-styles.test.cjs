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
const { STYLE_IDS, DEFAULT_OPTIONS, normalizeOptions } = load('markdownOptions.ts');
const { STYLES, ELEMENT_STYLES, resolveLook, contrast, readableOnWhite, mix } = load('markdownStyles.ts');
const { buildToc, titleHeadingId, captionedImage, TOC_MINIMUM } = load('markdownOutline.ts');
const { buildHtmlDocument, renderBody, renderToc, documentCss, cssString } = load('markdownHtml.ts');
const { buildDocx, tableStyleXml } = load('markdownDocx.ts');

const lines = (...parts) => parts.join('\n');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const HEX = /^[0-9A-F]{6}$/;

// One of everything a style has to dress.
const EVERYTHING = lines(
  '# Field report', '', 'Intro with `inline code` and a [link](https://example.com).', '',
  '## Findings', '', '> A quoted remark.', '', '### Detail', '', '#### Fine detail', '', '##### Note', '', '###### Aside', '',
  '## Data', '', '| Item | Count |', '|:-----|------:|', '| Apples | 3 |', '| Pears | 5 |', '| Plums | 8 |', '',
  `![A chart of fruit counted by kind](${PNG})`, '',
  '```', 'run --fast', '```', '', '---', '',
  '## Steps', '', '1. First', '2. Second', '', '- [x] Done', '- [ ] To do',
);

async function unzip(markdown, options = {}) {
  const bytes = await buildDocx(parseMarkdown(markdown), options);
  const zip = await JSZip.loadAsync(bytes);
  const read = async name => { const file = zip.file(name); return file ? file.async('string') : null; };
  return {
    names: Object.keys(zip.files), document: await read('word/document.xml'), styles: await read('word/styles.xml'), settings: await read('word/settings.xml'),
    header: await read('word/header1.xml'), footer: await read('word/footer1.xml'), types: await read('[Content_Types].xml'), rels: await read('word/_rels/document.xml.rels'),
  };
}
/** Fails unless every tag in the XML is closed in order: Word refuses a part that isn't well formed. */
function assertWellFormed(xml, name) {
  const open = [];
  for (const [, closing, tag, selfClosing] of xml.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z0-9:_.-]+)(?:\s[^<>]*?)?(\/?)>/g)) {
    if (selfClosing) continue;
    if (!closing) open.push(tag);
    else assert.equal(open.pop(), tag, `${name}: </${tag}> closes the wrong element`);
  }
  assert.deepEqual(open, [], `${name}: unclosed elements`);
}
const styleBlock = (styles, id) => new RegExp(`<w:style [^>]*w:styleId="${id}"[^>]*>.*?</w:style>`).exec(styles)?.[0] ?? null;
const paragraphStyles = document => [...document.matchAll(/<w:pStyle w:val="([^"]+)"\/>/g)].map(match => match[1]);

test('there are four styles, and each resolves to concrete fonts, sizes and colours', () => {
  assert.deepEqual([...STYLE_IDS], ['modern', 'report', 'technical', 'plain']);
  assert.deepEqual(STYLE_IDS.map(id => STYLES[id].label), ['Modern', 'Report', 'Technical', 'Plain']);
  assert.equal(DEFAULT_OPTIONS.style, 'modern');
  for (const id of STYLE_IDS) {
    const look = resolveLook(normalizeOptions({ style: id }));
    assert.equal(look.id, id);
    for (const [name, value] of Object.entries(look.palette)) assert.match(value, HEX, `${id} palette.${name}`);
    assert.equal(look.headings.length, 6);
    for (const heading of [...look.headings, ...(look.title ? [look.title] : [])]) {
      assert.match(heading.color, HEX);
      assert.ok(heading.size >= 0.8 && heading.size <= 2.5);
      assert.ok(contrast(heading.color, 'FFFFFF') >= 4.5, `${id}: heading text is readable`);
    }
    assert.ok(look.headings[0].size > look.headings[1].size && look.headings[1].size > look.headings[2].size, `${id}: headings step down in size`);
    assert.ok(contrast(look.link, 'FFFFFF') >= 4.5, `${id}: links are readable`);
    assert.ok(contrast(look.table.headerText, look.table.headerFill ?? 'FFFFFF') >= 4.5, `${id}: table header text is readable on its fill`);
    assert.ok(look.table.headerFill, `${id}: the table header row is shaded`);
    assert.ok(look.code.fill !== 'FFFFFF' && look.inlineCode.fill !== 'FFFFFF', `${id}: code sits on a tinted panel`);
    // System fonts only.
    assert.match(look.font.word, /^(Arial|Georgia)$/);
    assert.equal(look.mono.word, 'Courier New');
  }
  assert.equal(resolveLook(normalizeOptions({ style: 'report' })).font.word, 'Georgia');
  assert.equal(resolveLook(normalizeOptions({ style: 'report', font: 'sans' })).font.word, 'Arial', 'the font can be overridden');
  assert.equal(resolveLook(normalizeOptions({ style: 'plain' })).title, null, 'the plain style has no title treatment');
  assert.equal(resolveLook(normalizeOptions({ style: 'plain' })).captions, false);
});

test('the accent colour can be chosen, and stays readable whatever is picked', () => {
  const blue = resolveLook(normalizeOptions({ style: 'modern' }));
  assert.equal(blue.palette.accent, STYLES.modern.accent);
  const red = resolveLook(normalizeOptions({ style: 'modern', accent: '#b00020' }));
  assert.equal(red.palette.accent, 'B00020');
  assert.equal(red.table.headerFill, 'B00020');
  assert.equal(red.table.headerText, 'FFFFFF');
  assert.equal(red.quote.bar, 'B00020');
  assert.equal(red.quote.fill, mix('B00020', 'FFFFFF', 0.93), 'tints are worked out from the accent');
  assert.equal(red.headings[0].color, 'B00020', 'a dark accent colours the headings as it is');

  // Yellow can't carry white text and can't be read on white: the header text flips, heading text is darkened.
  const yellow = resolveLook(normalizeOptions({ style: 'modern', accent: 'FFD400' }));
  assert.equal(yellow.table.headerFill, 'FFD400');
  assert.notEqual(yellow.table.headerText, 'FFFFFF');
  assert.ok(contrast(yellow.table.headerText, 'FFD400') >= 4.5);
  assert.notEqual(yellow.headings[0].color, 'FFD400');
  assert.ok(contrast(yellow.headings[0].color, 'FFFFFF') >= 4.5);
  assert.equal(readableOnWhite('000000'), '000000');
  assert.equal(readableOnWhite('FFFFFF') !== 'FFFFFF', true);
  // Not a colour: the style's own accent is used.
  assert.equal(resolveLook(normalizeOptions({ style: 'report', accent: 'javascript:alert(1)' })).palette.accent, STYLES.report.accent);
  assert.equal(resolveLook(normalizeOptions({ style: 'report', accent: 'red;}</style>' })).palette.accent, STYLES.report.accent);
});

test('the title, the contents list and captions are worked out from the headings', () => {
  const doc = parseMarkdown(EVERYTHING);
  assert.equal(titleHeadingId(doc), 'field-report');
  assert.deepEqual(buildToc(doc), [
    { level: 1, heading: 2, id: 'findings', text: 'Findings' },
    { level: 2, heading: 3, id: 'detail', text: 'Detail' },
    { level: 3, heading: 4, id: 'fine-detail', text: 'Fine detail' },
    { level: 1, heading: 2, id: 'data', text: 'Data' },
    { level: 1, heading: 2, id: 'steps', text: 'Steps' },
  ], 'three levels below the title, counted from the highest one used; the title itself is not listed');

  // Several H1s are chapters, not a title, and are listed.
  const chapters = parseMarkdown(lines('# One', '', '## Inside', '', '# Two', '', '# Three'));
  assert.equal(titleHeadingId(chapters), null);
  assert.deepEqual(buildToc(chapters).map(entry => [entry.level, entry.text]), [[1, 'One'], [2, 'Inside'], [1, 'Two'], [1, 'Three']]);
  // Text before the first heading: no title either.
  assert.equal(titleHeadingId(parseMarkdown(lines('Preface', '', '# Late heading'))), null);
  assert.equal(titleHeadingId(parseMarkdown('## Starts at two')), null);
  // Too few headings for a contents list to be worth it.
  assert.equal(TOC_MINIMUM, 3);
  assert.deepEqual(buildToc(parseMarkdown(lines('# Title', '', '## A', '', '## B'))), []);
  assert.equal(buildToc(parseMarkdown(lines('# Title', '', '## A', '', '## B', '', '## C'))).length, 3);
  assert.deepEqual(buildToc(parseMarkdown('no headings at all')), []);
  // Headings inside quotes and lists are not sections; formatting in a heading is flattened to text.
  const nested = parseMarkdown(lines('## A *b* `c`', '', '> ## Quoted', '', '- ## Listed', '', '## D', '', '## E'));
  assert.deepEqual(buildToc(nested).map(entry => entry.text), ['A b c', 'D', 'E']);
  // Levels start at 1 even when the document starts at H3, and nothing deeper than three levels is listed.
  const deep = parseMarkdown(lines('### A', '', '#### B', '', '##### C', '', '###### D'));
  assert.deepEqual(buildToc(deep).map(entry => [entry.level, entry.text]), [[1, 'A'], [2, 'B'], [3, 'C']]);

  const paragraph = markdown => parseMarkdown(markdown).blocks[0];
  assert.equal(captionedImage(paragraph(`![A chart of fruit counted by kind](${PNG})`)).alt, 'A chart of fruit counted by kind');
  assert.equal(captionedImage(paragraph(`![chart](${PNG})`)), null, 'a single word is a label, not a caption');
  assert.equal(captionedImage(paragraph(`![Screenshot 2026 final.png](${PNG})`)), null, 'a file name is not a caption');
  assert.equal(captionedImage(paragraph(`Text and ![A chart of fruit counted by kind](${PNG})`)), null, 'only an image on its own line');
  assert.equal(captionedImage(paragraph('![A picture that is not attached](missing.png)')), null);
});

test('HTML: every element is written as the tag and class the style sheet dresses', () => {
  const doc = parseMarkdown(EVERYTHING);
  for (const id of STYLE_IDS) {
    const look = resolveLook(normalizeOptions({ style: id }));
    const page = buildHtmlDocument(doc, { style: id, toc: true }, { mode: 'file', remoteImages: false });
    const body = page.slice(page.indexOf('<body'));
    assert.ok(body.startsWith(`<body class="md-doc style-${id}">`), `${id}: the body carries the style`);
    // The first H1 is the title wherever the style has a title treatment.
    assert.equal(body.includes('<h1 id="field-report" class="doc-title">'), !!look.title, `${id}: title`);
    for (const level of [2, 3, 4, 5, 6]) assert.ok(body.includes(`<h${level} id="`), `${id}: h${level}`);
    assert.ok(body.includes('<blockquote><p>A quoted remark.</p></blockquote>'));
    assert.ok(body.includes('<pre><code>run --fast</code></pre>'));
    assert.ok(body.includes('<code>inline code</code>'));
    assert.ok(body.includes('<a href="https://example.com/" rel="noopener noreferrer">link</a>'));
    assert.ok(body.includes('<div class="table-wrap"><table><thead><tr><th scope="col">Item</th><th class="ar" scope="col">Count</th></tr></thead><tbody>'));
    assert.ok(body.includes('<hr>'));
    assert.ok(body.includes('<li class="task done">') && body.includes('<li class="task">'));
    // Contents: a nav of links, one class per level, right after the title.
    assert.ok(body.includes('<nav class="toc" aria-label="Contents"><p class="toc-title">Contents</p><ul><li class="toc-1"><a href="#findings">Findings</a></li><li class="toc-2"><a href="#detail">Detail</a></li><li class="toc-3"><a href="#fine-detail">Fine detail</a></li>'));
    assert.ok(body.indexOf('<nav class="toc"') > body.indexOf('</h1>') && body.indexOf('<nav class="toc"') < body.indexOf('<p>Intro'), `${id}: contents follow the title`);
    // A picture on its own line with a sentence of alt text gets a caption, where the style has captions.
    assert.equal(body.includes('<figcaption>A chart of fruit counted by kind</figcaption></figure>'), look.captions, `${id}: caption`);
    assert.equal(body.includes('<figure><img '), look.captions);

    // Every HTML element named in the shared map has a rule in the style sheet.
    const css = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
    for (const [element, names] of Object.entries(ELEMENT_STYLES)) {
      if (!names.html || (element === 'title' && !look.title)) continue;
      const selector = names.html.replace(/^(li|p)\./, '.');
      assert.ok(new RegExp(`(^|[},\\n])${selector.replace('.', '\\.')}[{,]`).test(css) || css.includes(`${selector}{`) || css.includes(`${selector},`), `${id}: no CSS rule for ${names.html}`);
    }
    // The look reaches the CSS: heading colours and sizes, the table header, the quote bar, the code panel.
    look.headings.forEach((heading, index) => assert.ok(css.includes(`h${index + 1}{margin:${heading.before}em 0 ${heading.after}em;font-size:${heading.size}em;font-weight:${heading.bold ? 700 : 400};font-style:${heading.italic ? 'italic' : 'normal'};color:#${heading.color};`), `${id}: h${index + 1}`));
    assert.ok(css.includes(`th{background:#${look.table.headerFill};color:#${look.table.headerText};font-weight:700;`), `${id}: table header`);
    assert.equal(css.includes('tbody tr:nth-child(even) td{background:#'), !!look.table.band, `${id}: banding`);
    assert.ok(css.includes(`border-left:${look.quote.barWidth}pt solid #${look.quote.bar};`), `${id}: quote bar`);
    assert.ok(css.includes(`background:#${look.code.fill};font:`), `${id}: code panel`);
    assert.ok(css.includes(`code{padding:.1em .3em;border-radius:3px;background:#${look.inlineCode.fill};`), `${id}: inline code`);
    assert.ok(css.includes('*{-webkit-print-color-adjust:exact;print-color-adjust:exact}'), `${id}: tints survive printing`);
    // Nothing remote: no web font, no imported sheet, no url() of any kind.
    assert.ok(!/@import|@font-face|url\(|https?:/i.test(css), `${id}: the style sheet needs no remote asset`);
  }
  const modern = documentCss({ style: 'modern' });
  assert.ok(modern.includes('h1.doc-title{') && modern.includes('border-bottom:2.25pt solid #00BEFF;'), 'the modern title has an accent rule under it');
  assert.ok(/h2\{[^}]*border-bottom:0\.75pt solid #/.test(modern), 'and its H2 a light rule');
  assert.ok(/h1\.doc-title\{[^}]*text-align:center;/.test(documentCss({ style: 'report' })), 'the report title is centred');
  assert.ok(documentCss({ style: 'technical' }).includes('border-left:3pt solid #0969DA;'), 'technical code blocks are marked with the accent');
  assert.ok(documentCss({ style: 'modern', accent: 'B00020' }).includes('th{background:#B00020;color:#FFFFFF;'), 'a chosen accent reaches the table header');
  // Without the option, or without enough headings, there is no contents list.
  assert.ok(!renderBody(doc, { mode: 'file', remoteImages: false }, { toc: false }).includes('class="toc"'));
  assert.equal(renderToc([], { mode: 'file', remoteImages: false }), '');
  assert.ok(!renderBody(parseMarkdown('# T\n\n## A'), { mode: 'file', remoteImages: false }, { toc: true }).includes('class="toc"'));
  // In the preview the contents list is there but, like every link, it can't navigate the frame.
  const preview = renderBody(doc, { mode: 'preview', remoteImages: false }, { toc: true });
  assert.ok(preview.includes('<li class="toc-1"><a title="#findings">Findings</a></li>') && !preview.includes('href='));
});

test('the preview is a sheet of paper, the file has a dark variant, and print gets page-margin boxes', () => {
  const doc = parseMarkdown(EVERYTHING);
  const preview = buildHtmlDocument(doc, { pageSize: 'a4', margins: 'normal' }, { mode: 'preview', remoteImages: false });
  // A4 is 8.268 in wide (794 px): the sheet appears once the frame is wider than the page plus a margin of desk.
  assert.ok(preview.includes('@media screen and (min-width:834px){'));
  assert.ok(preview.includes('body{width:8.268in;max-width:none;min-height:11.693in;margin:20px auto;padding:1in;box-shadow:'));
  const letter = buildHtmlDocument(doc, { pageSize: 'letter', margins: 'narrow' }, { mode: 'preview', remoteImages: false });
  assert.ok(letter.includes('body{width:8.5in;max-width:none;min-height:11in;margin:20px auto;padding:0.5in;'));
  assert.ok(!preview.includes('prefers-color-scheme'), 'the preview always shows the paper as it prints');

  const file = buildHtmlDocument(doc, {}, { mode: 'file', remoteImages: false });
  assert.ok(file.includes('@media screen and (prefers-color-scheme:dark){'), 'the downloaded file follows a dark screen');
  assert.ok(!file.includes('min-height:11.693in'), 'and is not drawn as a sheet');
  const print = buildHtmlDocument(doc, {}, { mode: 'print', remoteImages: false });
  assert.ok(!print.includes('prefers-color-scheme') && !print.includes('min-height:11.693in'));
  assert.ok(print.includes('@page{size:A4;margin:1in}'), 'no margin boxes unless asked for');

  const numbered = buildHtmlDocument(doc, { pageNumbers: true, headerTitle: true }, { mode: 'print', remoteImages: false });
  assert.ok(/@page\{size:A4;margin:1in;@bottom-center\{content:counter\(page\);font:9pt [^}]+\}@top-right\{content:"Field report";font:9pt [^}]+\}\}/.test(numbered));
  // The title goes into a CSS string inside <style>: it must not be able to close either.
  const hostile = buildHtmlDocument(parseMarkdown('# x'), { headerTitle: true, title: 'A "quoted" </style><script>alert(1)</script> \\ title' }, { mode: 'print', remoteImages: false });
  assert.equal(hostile.split('</style>').length, 2, 'the style element is closed exactly once');
  assert.ok(!hostile.includes('<script'));
  assert.equal(cssString('a"b<c\\d'), '"a\\22 b\\3c c\\5c d"');
});

test('Word: every element gets the style id the look is defined on, and styles.xml defines them all', async () => {
  for (const id of STYLE_IDS) {
    const look = resolveLook(normalizeOptions({ style: id }));
    const { names, document, styles, types } = await unzip(EVERYTHING, { style: id, toc: true, pageNumbers: true, headerTitle: true });
    // Still a valid package.
    for (const part of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/settings.xml', 'word/header1.xml', 'word/footer1.xml']) assert.ok(names.includes(part), `${id}: ${part}`);
    assert.ok(types.includes('wordprocessingml.styles+xml'));
    for (const [name, xml] of [['document.xml', document], ['styles.xml', styles]]) assertWellFormed(xml, `${id} ${name}`);

    const used = paragraphStyles(document);
    const expected = [
      look.title ? 'MdTitle' : 'Heading1', 'TOCHeading', 'TOC1', 'TOC2', 'TOC3', 'TOC1', 'TOC1',
      'Heading2', 'Quote', 'Heading3', 'Heading4', 'Heading5', 'Heading6', 'Heading2',
      ...(look.captions ? ['Caption'] : []), 'MdCode', 'MdRule', 'Heading2', 'ListParagraph', 'ListParagraph', 'ListParagraph', 'ListParagraph',
    ];
    assert.deepEqual(used, expected, `${id}: paragraph styles in document order`);
    assert.ok(document.includes('<w:rStyle w:val="MdInlineCode"/>') && document.includes('<w:rStyle w:val="Hyperlink"/>'));
    assert.ok(document.includes('<w:tblStyle w:val="MdTable"/>'));

    // styles.xml carries every style named in the shared map (the title only where the style has one).
    for (const [element, names] of Object.entries(ELEMENT_STYLES)) {
      if (element === 'title' && !look.title) { assert.equal(styleBlock(styles, names.word), null); continue; }
      assert.ok(styleBlock(styles, names.word), `${id}: styles.xml has no ${names.word} (${element})`);
    }
    assert.equal([...styles.matchAll(/w:styleId="([^"]+)"/g)].length, new Set([...styles.matchAll(/w:styleId="([^"]+)"/g)].map(match => match[1])).size, `${id}: no style id is defined twice`);

    // The look is in the styles, not on the paragraphs: colours, sizes and rules match the definition.
    look.headings.forEach((heading, index) => {
      const block = styleBlock(styles, `Heading${index + 1}`);
      assert.ok(block.includes(`<w:color w:val="${heading.color}"/>`), `${id}: Heading${index + 1} colour`);
      assert.ok(block.includes(`<w:sz w:val="${Math.round(look.size * heading.size * 2)}"/>`), `${id}: Heading${index + 1} size`);
      assert.equal(block.includes('<w:pBdr><w:bottom '), !!heading.rule, `${id}: Heading${index + 1} rule`);
      assert.ok(block.includes('<w:keepNext/>'));
    });
    if (look.title) {
      const title = styleBlock(styles, 'MdTitle');
      assert.ok(title.includes('<w:outlineLvl w:val="0"/>'), `${id}: the title keeps outline level 1 for the navigation pane`);
      assert.equal(title.includes('<w:jc w:val="center"/>'), look.title.align === 'center');
      assert.ok(title.includes(`<w:sz w:val="${Math.round(look.size * look.title.size * 2)}"/>`));
    }
    assert.equal(styleBlock(styles, 'Quote').includes('<w:shd '), !!look.quote.fill, `${id}: quote tint`);
    assert.ok(styleBlock(styles, 'Quote').includes(`w:color="${look.quote.bar}"`));
    assert.ok(styleBlock(styles, 'MdCode').includes(`w:fill="${look.code.fill}"`));
    assert.ok(styleBlock(styles, 'MdInlineCode').includes(`w:fill="${look.inlineCode.fill}"`));
    assert.ok(styleBlock(styles, 'Hyperlink').includes(`<w:color w:val="${look.link}"/>`));
    assert.ok(new RegExp(`<w:rPrDefault><w:rPr><w:rFonts w:ascii="${look.font.word}"`).test(styles));

    // The table style: a real table style with a header row and, where the look has it, banding.
    const table = styleBlock(styles, 'MdTable');
    assert.ok(table.startsWith('<w:style w:type="table"'));
    assert.equal(table, tableStyleXml(look), `${id}: the table style is written as generated`);
    assert.ok(table.includes(`<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:bCs/><w:color w:val="${look.table.headerText}"/>`));
    assert.ok(table.includes(`w:fill="${look.table.headerFill}"`));
    assert.equal(table.includes('<w:tblStylePr w:type="band2Horz">'), !!look.table.band);
    assert.equal(table.includes('<w:insideV '), look.table.lines === 'grid');
    assert.ok(table.includes('<w:tblCellMar>'));
    assertWellFormed(table, `${id} table style`);
  }
});

test('Word: the contents list is one clean TOC field of links to the heading bookmarks', async () => {
  const { document, settings } = await unzip(EVERYTHING, { toc: true });
  // One field: begin, instruction, separate ... end. Nothing marked dirty, so Word doesn't ask to update on opening.
  assert.equal([...document.matchAll(/w:fldCharType="begin"/g)].length, 1);
  assert.equal([...document.matchAll(/w:fldCharType="separate"/g)].length, 1);
  assert.equal([...document.matchAll(/w:fldCharType="end"/g)].length, 1);
  // The sections here are H2 to H4 under the title, and the field says so: updating it in Word rebuilds the same list.
  assert.ok(document.includes('<w:instrText> TOC \\o &quot;2-4&quot; \\h \\z </w:instrText>'));
  assert.ok((await unzip('# One\n\n## Inside\n\n# Two\n\n# Three', { toc: true })).document.includes(' TOC \\o &quot;1-3&quot; '), 'chapters at H1 are listed from level 1');
  assert.ok(!document.includes('w:dirty="true"') && !/updateFields/.test(settings));
  const field = document.slice(document.indexOf('w:fldCharType="begin"'), document.indexOf('w:fldCharType="end"'));
  const entries = [...field.matchAll(/<w:hyperlink [^>]*w:anchor="([^"]+)"[^>]*><w:r><w:t[^>]*>([^<]*)<\/w:t>/g)].map(match => [match[1], match[2]]);
  assert.deepEqual(entries.map(entry => entry[1]), ['Findings', 'Detail', 'Fine detail', 'Data', 'Steps']);
  // Each entry points at the bookmark wrapped around its heading.
  for (const [anchor, text] of entries) {
    assert.ok(new RegExp(`<w:bookmarkStart w:name="${anchor}" w:id="\\d+"/><w:r><w:t[^>]*>${text}</w:t>`).test(document), `${text} has its bookmark`);
  }
  assert.ok(document.indexOf('>Contents<') > document.indexOf('>Field report<') && document.indexOf('>Contents<') < document.indexOf('>Intro with '));
  // No contents list without the option, or with too few headings.
  assert.ok(!(await unzip(EVERYTHING)).document.includes('fldChar'));
  assert.ok(!(await unzip('# T\n\n## A\n\ntext', { toc: true })).document.includes('fldChar'));
});

test('Word: page numbers and the title in the header are real header and footer parts, only when asked for', async () => {
  const plain = await unzip(EVERYTHING);
  assert.equal(plain.header, null);
  assert.equal(plain.footer, null);
  const both = await unzip(EVERYTHING, { pageNumbers: true, headerTitle: true, title: 'Fruit & <veg>' });
  assert.ok(both.header.includes('<w:pStyle w:val="Header"/>') && both.header.includes('Fruit &amp; &lt;veg&gt;'));
  assert.ok(both.footer.includes('<w:pStyle w:val="Footer"/>') && /<w:instrText[^>]*>\s*PAGE\s*<\/w:instrText>/.test(both.footer));
  assert.ok(/<w:headerReference [^>]*w:type="default"/.test(both.document) && /<w:footerReference [^>]*w:type="default"/.test(both.document));
  assertWellFormed(both.header, 'header');
  assertWellFormed(both.footer, 'footer');
  const numbersOnly = await unzip(EVERYTHING, { pageNumbers: true });
  assert.equal(numbersOnly.header, null);
  assert.ok(numbersOnly.footer);
  // With narrow margins the header and footer still sit inside the margin.
  const narrow = await unzip(EVERYTHING, { pageNumbers: true, headerTitle: true, margins: 'narrow' });
  assert.ok(/<w:pgMar w:top="720" [^>]*w:header="360" w:footer="360"/.test(narrow.document));
});

test('Word: captions and quotes inside lists keep the look', async () => {
  const { document } = await unzip(lines(`![A chart of fruit counted by kind](${PNG})`, '', '> quote', '>', '> - item in a quote', '', `![chart](${PNG})`), { style: 'modern' });
  const paras = [...document.matchAll(/<w:p>(.*?)<\/w:p>/g)].map(match => match[1]);
  // Picture, centred and kept with its caption; then the caption in Word's Caption style.
  assert.ok(paras[0].includes('<w:keepNext/>') && paras[0].includes('<w:jc w:val="center"/>') && paras[0].includes('<w:drawing>'));
  assert.ok(paras[1].includes('<w:pStyle w:val="Caption"/>') && paras[1].includes('>A chart of fruit counted by kind<'));
  assert.ok(paras[2].includes('<w:pStyle w:val="Quote"/>'));
  // A list item inside the quote keeps being a list item and carries the quote's bar and tint itself.
  assert.ok(paras[3].includes('<w:numPr>') && paras[3].includes('<w:pBdr><w:left ') && paras[3].includes('<w:shd '));
  // A one-word alt text is no caption.
  assert.ok(paras[4].includes('<w:drawing>') && !document.includes('>chart<'));
});
