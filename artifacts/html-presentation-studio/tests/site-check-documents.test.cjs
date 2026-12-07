const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Loads a TypeScript source from the API server, following its relative imports, without a build step.
const loaded = new Map();
function load(file) {
  const full = path.resolve(file);
  if (loaded.has(full)) return loaded.get(full).exports;
  const mod = { exports: {} };
  loaded.set(full, mod);
  const output = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const localRequire = id => (id.startsWith('.') ? load(path.resolve(path.dirname(full), `${id}.ts`)) : require(id));
  new Function('module', 'exports', 'require', output)(mod, mod.exports, localRequire);
  return mod.exports;
}
const dir = path.join(__dirname, '../../api-server/src/lib/siteCheck');
const { excerpt, looksLikeHtml, checkLlmsTxt, parseSitemap, describeOpenApi } = load(path.join(dir, 'documents.ts'));
const { extractHtml, decodeEntities } = load(path.join(dir, 'html.ts'));

test('excerpts are one line, free of control characters, and at most 200 characters', () => {
  assert.equal(excerpt('  hello\r\n\tworld  '), 'hello world');
  assert.equal(excerpt(`a${String.fromCharCode(0, 7, 27, 127, 0x85, 0x2028)}b`), 'a b');
  const long = excerpt('x'.repeat(5000));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('…'));
  assert.equal(excerpt('x'.repeat(200)).length, 200);
  assert.equal(excerpt('abcdef', 4), 'abc…');
});

test('an HTML page standing in for a text file is recognised', () => {
  for (const body of ['<!DOCTYPE html><html>', '\n\n  <html lang="en">', `${String.fromCharCode(0xfeff)}<!doctype html>`, '<!-- build 12 -->\n<html>', '<head><title>x</title>']) {
    assert.equal(looksLikeHtml(body), true, body);
  }
  for (const body of ['# Title', 'User-agent: *', '{"openapi":"3.1.0"}', '<?xml version="1.0"?><urlset>', '', 'openapi: 3.1.0']) assert.equal(looksLikeHtml(body), false, body);
});

test('a well-formed llms.txt has an H1, a blockquote summary and sections of links', () => {
  const good = [
    '# Example Project', '', '> A short summary of what the project is and who it is for.', '',
    'Some free-form detail.', '',
    '## Docs', '', '- [Quick start](https://example.com/start.md): the first ten minutes', '- [API](https://example.com/api.md)', '',
    '## Optional', '', '* [Changelog](https://example.com/changes.md)',
  ].join('\n');
  assert.deepEqual(checkLlmsTxt(good), { title: 'Example Project', h1Count: 1, hasSummary: true, sections: 2, links: 3, problems: [] });
  assert.deepEqual(checkLlmsTxt(`${String.fromCharCode(0xfeff)}${good.replace(/\n/g, '\r\n')}`).problems, [], 'a BOM and CRLF line ends are fine');
});

test('each departure from the llms.txt shape is named', () => {
  const problems = text => checkLlmsTxt(text).problems.join(' | ');
  assert.match(problems('<!doctype html><html><body><div id="root"></div></body></html>'), /HTML page/);
  assert.match(problems('Just some text.\n\n## Docs\n- [A](https://example.com/a)'), /no H1 heading/);
  assert.match(problems('Intro line first\n# Title\n> Summary\n## Docs\n- [A](https://example.com/a)'), /not the first line/);
  assert.match(problems('# One\n> Summary\n# Two\n## Docs\n- [A](https://example.com/a)'), /2 H1 headings/);
  assert.match(problems('# Title\n\nNo quote here.\n\n## Docs\n- [A](https://example.com/a)'), /no blockquote summary/);
  assert.match(problems('# Title\n\n## Docs\n\n> A quote that comes too late\n- [A](https://example.com/a)'), /no blockquote summary/);
  assert.match(problems('# Title\n> Summary\n\n- [A](https://example.com/a)'), /no "## " sections/);
  assert.match(problems('# Title\n> Summary\n\n## Docs\nPlain text with https://example.com/a and no list.'), /no link list items/);
  assert.equal(problems('#Title without a space\n> Summary\n## Docs\n- [A](https://example.com/a)').includes('no H1 heading'), true);
  // Structure inside a code block is an example, not the file's own structure.
  const fenced = checkLlmsTxt('# Title\n> Summary\n\n```\n# Not a heading\n## Not a section\n- [x](https://example.com/x)\n```\n\n## Real\n- [A](https://example.com/a)');
  assert.deepEqual([fenced.h1Count, fenced.sections, fenced.links, fenced.problems.length], [1, 1, 1, 0]);
  assert.equal(checkLlmsTxt(`# ${'T'.repeat(500)}\n> s\n## d\n- [A](https://example.com/a)`).title.length, 120, 'the quoted title is kept short');
  assert.equal(checkLlmsTxt('').problems.length > 0, true);
});

test('sitemaps are recognised by kind and their entries counted', () => {
  const urlset = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>https://example.com/</loc></url>\n<url><loc>https://example.com/a</loc></url>\n</urlset>';
  assert.deepEqual(parseSitemap(urlset), { kind: 'urlset', entries: 2 });
  assert.deepEqual(parseSitemap('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/s1.xml</loc></sitemap></sitemapindex>'), { kind: 'index', entries: 1 });
  assert.deepEqual(parseSitemap('<?xml version="1.0"?><rss version="2.0"><channel><item><link>https://example.com/a</link></item><item/></channel></rss>'), { kind: 'feed', entries: 2 });
  assert.deepEqual(parseSitemap('https://example.com/\nhttps://example.com/a\r\n\r\nhttp://example.com/b\n'), { kind: 'text', entries: 3 });
  assert.deepEqual(parseSitemap('<!doctype html><html><body>Not found</body></html>'), { kind: 'html', entries: 0 });
  assert.deepEqual(parseSitemap('<urlset></urlset>'), { kind: 'urlset', entries: 0 });
  assert.deepEqual(parseSitemap('hello world'), { kind: 'unknown', entries: 0 });
  assert.deepEqual(parseSitemap(''), { kind: 'unknown', entries: 0 });
});

test('an OpenAPI document is recognised by its version field, and broken JSON is called out', () => {
  assert.deepEqual(describeOpenApi('{"openapi":"3.1.0","info":{"title":"x"},"paths":{}}', true), { version: '3.1.0', brokenJson: false });
  assert.deepEqual(describeOpenApi('{"swagger":"2.0"}', true), { version: '2.0', brokenJson: false });
  assert.deepEqual(describeOpenApi('{"hello":"world"}', true), { version: null, brokenJson: false });
  assert.deepEqual(describeOpenApi('{"openapi":"3.1.0",', true), { version: null, brokenJson: true });
  assert.deepEqual(describeOpenApi('openapi: 3.0.3\ninfo:\n  title: x', true), { version: null, brokenJson: true }, 'YAML at a .json address is broken JSON');
  assert.deepEqual(describeOpenApi('{"openapi":"3.1.0","paths":{"/a":{', true, true), { version: '3.1.0', brokenJson: false }, 'a file cut at the size cap is not blamed for it');
  assert.deepEqual(describeOpenApi('# comment\nopenapi: "3.1.0"\ninfo:\n  title: x\n', false), { version: '3.1.0', brokenJson: false });
  assert.deepEqual(describeOpenApi('swagger: \'2.0\'\n', false), { version: '2.0', brokenJson: false });
  assert.deepEqual(describeOpenApi('info:\n  openapi: 3.1.0\n', false), { version: null, brokenJson: false }, 'only a top-level field counts');
  assert.deepEqual(describeOpenApi('{"openapi":"3.0.0"}', false), { version: '3.0.0', brokenJson: false }, 'JSON served from a .yaml address still parses');
  assert.deepEqual(describeOpenApi('[1,2,3]', true), { version: null, brokenJson: false });
});

test('entities are decoded, and unknown ones are left alone', () => {
  assert.equal(decodeEntities('Tom &amp; Jerry &lt;3 &quot;cheese&quot; &#39;now&#39; &#x2014; caf&#233; &nbsp;&bogus; &#xD800; &#0;'), 'Tom & Jerry <3 "cheese" \'now\' — café  &bogus; &#xD800; &#0;');
});

const page = `<!DOCTYPE html>
<html lang="en-GB" class="no-js">
<head>
  <meta charset="utf-8">
  <title>Blue widgets &amp; more | Example Shop</title>
  <meta name="description" content="Hand-made blue widgets, shipped the next day. Browse sizes, read the care guide and order online.">
  <META NAME="ROBOTS" CONTENT="index, follow">
  <meta name="googlebot" content="noarchive">
  <link rel="stylesheet" href="/a.css">
  <link rel="canonical" href="https://shop.example.com/widgets/blue">
  <link rel="alternate" type="application/rss+xml" href="/feed.xml">
  <link rel="alternate" type="text/markdown" href="/widgets/blue.md" title="Markdown">
  <meta property="og:title" content="Blue widgets">
  <meta property="og:description" content="Hand-made blue widgets.">
  <meta property='og:image' content='https://shop.example.com/img/blue.png'>
  <style>h1 { color: blue } .x::before { content: "<h1>not a heading</h1>" }</style>
  <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Example"},{"@type":["Product","Thing"]}]}</script>
  <script type="application/ld+json">{"@type": "FAQPage", }</script>
  <script src="/app.js" defer></script>
  <script>window.__DATA__ = {"a": "<h1>also not a heading</h1>"};</script>
</head>
<body>
  <!-- <h1>commented out</h1> -->
  <header><h1 class="t">Blue <em>widgets</em> &amp; more</h1></header>
  <main>
    <p>Our blue widgets are made by hand in small batches. 5 &lt; 6.</p>
    <svg viewBox="0 0 1 1"><title>Logo</title><text>svg text is not page text</text></svg>
    <template><p>template text is not page text</p></template>
    <noscript><p>Some features need scripts.</p></noscript>
  </main>
  <script type="module">import "/x.js"; const a = 1 < 2;</script>
</body>
</html>`;

test('the HTML extractor reads what a client without JavaScript would see', () => {
  const facts = extractHtml(page);
  assert.equal(facts.title, 'Blue widgets & more | Example Shop');
  assert.equal(facts.metaDescription, 'Hand-made blue widgets, shipped the next day. Browse sizes, read the care guide and order online.');
  assert.deepEqual(facts.metaRobots, ['index, follow', 'noarchive']);
  assert.equal(facts.canonical, 'https://shop.example.com/widgets/blue');
  assert.equal(facts.lang, 'en-GB');
  assert.deepEqual(facts.h1, ['Blue widgets & more'], 'one real h1; the ones in a comment, a style and a script do not count');
  assert.deepEqual(facts.markdownAlternates, ['/widgets/blue.md']);
  assert.deepEqual(facts.og, { title: 'Blue widgets', description: 'Hand-made blue widgets.', image: 'https://shop.example.com/img/blue.png' });
  assert.deepEqual(facts.jsonLd, [{ valid: true, types: ['Organization', 'Product', 'Thing'] }, { valid: false, types: [] }]);
  assert.equal(facts.externalScripts, 1);
  assert.equal(facts.inlineScriptBytes, 'window.__DATA__ = {"a": "<h1>also not a heading</h1>"};'.length + 'import "/x.js"; const a = 1 < 2;'.length);
  assert.equal(facts.emptyRoot, null);
  assert.equal(facts.jsNotice, false);
  // "Blue widgets & more" + the paragraph + the noscript sentence, joined by single spaces.
  const visible = 'Blue widgets & more Our blue widgets are made by hand in small batches. 5 < 6. Some features need scripts.';
  assert.equal(facts.textLength, visible.length);
});

test('an empty app shell is recognised whatever the framework', () => {
  const shell = root => extractHtml(`<!doctype html><html><head><title>App</title></head><body>${root}<script src="/main.js"></script></body></html>`);
  for (const [root, expected] of [
    ['<div id="root"></div>', 'root'], ['<div id=root></div>', 'root'], ['<div id="app">\n   </div>', 'app'], ['<div id="__next"><!-- --></div>', '__next'],
    ['<div id="__nuxt"></div>', '__nuxt'], ['<DIV ID="Root" class="x"></DIV>', 'root'], ['<app-root></app-root>', 'app-root'], ['<main id="app"><!--a--> <!--b--></main>', 'app'],
  ]) {
    const facts = shell(root);
    assert.equal(facts.emptyRoot, expected, root);
    assert.equal(facts.textLength, 0, root);
  }
  for (const root of ['<div id="root"><h1>Server rendered</h1></div>', '<div id="root">text</div>', '<div id="content"></div>', '<input id="app">', '<div id="root"><div></div></div>']) {
    assert.equal(shell(root).emptyRoot, null, root);
  }
  const notice = shell('<noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div>');
  assert.equal(notice.emptyRoot, 'root');
  assert.equal(notice.jsNotice, true);
  assert.equal(notice.textLength, 'You need to enable JavaScript to run this app.'.length);
  for (const text of ['Please enable JavaScript to continue.', 'This site requires JavaScript.', 'JavaScript is disabled in your browser', 'JavaScript is required']) {
    assert.equal(extractHtml(`<body><p>${text}</p></body>`).jsNotice, true, text);
  }
  assert.equal(extractHtml('<body><p>We write about JavaScript, TypeScript and Rust.</p></body>').jsNotice, false);
});

test('missing pieces come back empty, and odd or hostile markup does not break or stall the scanner', () => {
  assert.deepEqual(extractHtml(''), {
    title: null, metaDescription: null, metaRobots: [], canonical: null, lang: null, h1: [], textLength: 0, inlineScriptBytes: 0, externalScripts: 0,
    emptyRoot: null, jsNotice: false, jsonLd: [], og: { title: null, description: null, image: null }, markdownAlternates: [],
  });
  assert.equal(extractHtml('plain text, 5 < 6 and a <').textLength, 'plain text, 5 < 6 and a <'.length);
  assert.deepEqual(extractHtml('<h1>One</h1><h1>Two</h1><H1>Three').h1, ['One', 'Two'], 'an unclosed h1 is not counted');
  assert.equal(extractHtml('<title>First</title><title>Second</title>').title, 'First');
  assert.equal(extractHtml('<a title="a > b" href=x>link</a>').textLength, 4, 'a > inside a quoted attribute does not end the tag');
  assert.equal(extractHtml('<script>var a = "unterminated').inlineScriptBytes, 'var a = "unterminated'.length);
  assert.equal(extractHtml('<!-- never closed <h1>x</h1>').h1.length, 0);
  assert.equal(extractHtml('<meta name="robots" content="NOINDEX">').metaRobots[0], 'NOINDEX');
  assert.equal(extractHtml('<link rel="alternate canonical" href="/a">').canonical, '/a');
  assert.equal(extractHtml(`<title>${'t'.repeat(1000)}</title>`).title.length, 300, 'long values are cut');
  const started = Date.now();
  extractHtml('<'.repeat(300000));
  extractHtml('<div '.repeat(100000));
  extractHtml(`<a ${'x="'.repeat(100000)}`);
  extractHtml(`${'<svg>'.repeat(50000)}text`);
  extractHtml('<!--'.repeat(100000));
  extractHtml(`<div id="root">${'<!-- -->'.repeat(50000)}`);
  assert.ok(Date.now() - started < 3000, 'scanning stays fast on degenerate input');
});
