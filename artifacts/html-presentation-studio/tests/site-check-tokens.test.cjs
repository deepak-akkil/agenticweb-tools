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
const { parseDom, walk, visibleText, visibleTextLength, isHiddenByMarkup, openingTag } = load(path.join(dir, 'dom.ts'));
const { findMainContent, measureTokens, tokenSummary, shareText, TOKEN_APPROXIMATION, TOKEN_WINDOWS, CHARS_PER_TOKEN } = load(path.join(dir, 'tokens.ts'));

const tags = dom => { const seen = []; walk(dom.root, node => { seen.push(node.tag); }); return seen; };
const outline = node => `${node.tag}(${node.children.map(child => (typeof child === 'string' ? (child.trim() ? 't' : '') : outline(child))).filter(Boolean).join(',')})`;
const measure = (html, offered = false) => measureTokens(html, parseDom(html), offered);
const sum = parts => parts.main + parts.boilerplate + parts.markup + parts.scripts + parts.styles;
const sentence = 'Blue widgets are made by hand in small batches, then checked twice before they are packed. ';

test('the tree follows the markup, with the end tags HTML lets authors leave out', () => {
  assert.equal(outline(parseDom('<ul><li>one<li>two<ul><li>inner</ul><li>three</ul>').root), '#root(ul(li(t),li(t,ul(li(t))),li(t)))');
  assert.equal(outline(parseDom('<p>one<p>two<div>three</div>').root), '#root(p(t),p(t),div(t))');
  assert.equal(outline(parseDom('<p><b>bold<div>block</div>').root), '#root(p(b(t)),div(t))', 'a block ends the paragraph even through an inline wrapper');
  assert.equal(outline(parseDom('<table><tr><td>a<td>b<tr><td>c</table>').root), '#root(table(tr(td(t),td(t)),tr(td(t))))');
  assert.equal(outline(parseDom('<select><option>a<option>b</select><dl><dt>t<dd>d<dt>t2</dl>').root), '#root(select(option(t),option(t)),dl(dt(t),dd(t),dt(t)))');
  assert.equal(outline(parseDom('<div><img src=a><br><input><span>x</span></div>').root), '#root(div(img(),br(),input(),span(t)))', 'void elements take no children');
  assert.equal(outline(parseDom('<div>a</span></p>b</div>c').root), '#root(div(t,t),t)', 'a stray end tag is ignored');
  assert.equal(outline(parseDom('<svg><path d="M0 0"/><g><circle r="1"/></g></svg><p>after</p>').root), '#root(svg(path(),g(circle())),p(t))', 'inside SVG a self-closing tag is closed');
  assert.equal(outline(parseDom('<div/><p>still inside the div</p>').root), '#root(div(p(t)))', 'in HTML it is not');
  assert.deepEqual(tags(parseDom('<!doctype html><!-- <b>no</b> --><html><head><title>T <b>x</b></title><script>if (a < b) { "</div>" }</script></head><body>x</body></html>')), ['html', 'head', 'title', 'script', 'body']);
});

test('elements know where they sit in the source, and what their opening tag was', () => {
  const html = '<main id="m" class="a b"><h1 title="x > y">Hi</h1></main>';
  const dom = parseDom(html);
  const main = dom.root.children[0];
  assert.deepEqual([main.start, main.end], [0, html.length]);
  assert.equal(openingTag(html, main), '<main id="m" class="a b">');
  assert.equal(openingTag(html, main.children[0]), '<h1 title="x > y">');
  assert.deepEqual(main.attrs, { id: 'm', class: 'a b' });
  assert.equal(main.children[0].parent, main);
});

test('visible text leaves out scripts, styles, templates, SVG and what the markup itself hides', () => {
  const dom = parseDom(`<body><h1>Title &amp; more</h1><p>One   two\n three</p><script>var hidden = 1;</script><style>p { color: red }</style>
    <template><p>template</p></template><svg><text>drawn</text></svg><p hidden>hidden attr</p><p style="color:red; display: none">inline none</p><p style="visibility:hidden">invisible</p>
    <p aria-hidden="true">still on screen</p><input type="hidden" value="x"><select><option>choice</option></select><noscript>Fallback text</noscript></body>`);
  assert.equal(visibleText(dom.root), 'Title & more One two three still on screen Fallback text');
  assert.equal(visibleTextLength(dom.root), 'Title & more One two three still on screen Fallback text'.length);
  assert.equal(visibleText(dom.root, node => node.tag === 'h1'), 'One two three still on screen Fallback text');
  assert.equal(isHiddenByMarkup(parseDom('<div hidden="until-found">x</div>').root.children[0]), false);
  assert.equal(isHiddenByMarkup(parseDom('<div style="DISPLAY:NONE">x</div>').root.children[0]), true);
  assert.equal(isHiddenByMarkup(parseDom('<div style="max-display:none-ish">x</div>').root.children[0]), false);
});

test('a hostile document cannot make the tree unbounded', () => {
  const deep = parseDom('<div>'.repeat(5000) + 'x');
  let depth = 0;
  for (let node = deep.root; node; node = node.children.find(child => typeof child !== 'string')) depth += 1;
  assert.ok(depth <= 201, `depth ${depth}`);
  assert.equal(visibleText(deep.root), 'x');
  const wide = parseDom('<i>x</i>'.repeat(100000));
  assert.equal(wide.truncated, true);
  assert.ok(tags(wide).length <= 60000);
  assert.equal(parseDom('<p>fine</p>').truncated, false);
  const started = Date.now();
  parseDom('<'.repeat(200000));
  parseDom('<a '.repeat(100000));
  parseDom(`<p>${'<b>'.repeat(50000)}`);
  assert.ok(Date.now() - started < 3000);
});

const contentPage = `<!doctype html><html lang="en"><head><title>Widgets</title><style>body{margin:0}${'.rule{color:red}'.repeat(40)}</style></head><body>
<header><a href="/">Shop</a><nav><a href="/a">Widgets</a><a href="/b">Gadgets</a><a href="/c">About us</a></nav></header>
<main><h1>Blue widgets</h1><p>${sentence.repeat(12)}</p><nav aria-label="On this page"><a href="#one">One</a><a href="#two">Two</a></nav><p>${sentence.repeat(8)}</p></main>
<aside><h2>Related</h2><p>You may also like red widgets and green widgets.</p></aside>
<footer><p>Copyright Example Shop. All rights reserved.</p></footer>
<script>window.__DATA__ = ${JSON.stringify({ items: Array.from({ length: 30 }, (_, index) => ({ id: index, name: `item ${index}` })) })};</script></body></html>`;

test('a content page: the <main> element is the main content, and the five parts add up to the download', () => {
  const dom = parseDom(contentPage);
  const found = findMainContent(dom.root);
  assert.equal(found.method, 'main');
  assert.equal(found.node.tag, 'main');
  const mainText = `Blue widgets ${sentence.repeat(12).trim()} ${sentence.repeat(8).trim()}`;
  assert.equal(found.chars, mainText.length, 'the in-page navigation inside <main> is not content');

  const tokens = measure(contentPage);
  assert.equal(tokens.mainTokens, Math.round(mainText.length / 4));
  assert.equal(tokens.rawTokens, Math.ceil(contentPage.length / 4));
  assert.equal(sum(tokens.parts), tokens.rawTokens, 'the parts sum to the whole');
  assert.equal(tokens.parts.main, tokens.mainTokens);
  assert.equal(tokens.parts.scripts, Math.round(contentPage.match(/<script>([\s\S]*?)<\/script>/)[1].length / 4));
  assert.equal(tokens.parts.styles, Math.round(contentPage.match(/<style>([\s\S]*?)<\/style>/)[1].length / 4));
  assert.ok(tokens.parts.boilerplate > 20 && tokens.parts.boilerplate < 60, `boilerplate ${tokens.parts.boilerplate}`);
  assert.ok(tokens.visibleTokens >= tokens.mainTokens + tokens.parts.boilerplate - 1);
  assert.equal(tokens.contentSharePercent, Math.round((tokens.mainTokens / tokens.rawTokens) * 1000) / 10);
  assert.equal(tokens.main.startsWithin, 2000);
  assert.equal(tokens.main.startsAtToken, Math.floor(contentPage.indexOf('<h1>') / 4), 'measured to the first element that holds the content’s text');
  assert.ok(tokens.rawTokens < 1000, 'small enough that the sentence gives the exact count');
  assert.equal(tokens.summary, `An agent spends about ${tokens.rawTokens} tokens to read ${tokens.mainTokens} tokens of content: ${Math.round(tokens.contentSharePercent)}%.`);
  assert.deepEqual(tokens.markdown, {
    offered: false, estimatedTokens: Math.round(tokens.mainTokens * 1.1), savingTokens: tokens.rawTokens - Math.round(tokens.mainTokens * 1.1),
    savingPercent: Math.round(((tokens.rawTokens - Math.round(tokens.mainTokens * 1.1)) / tokens.rawTokens) * 1000) / 10,
  });
  assert.equal(measure(contentPage, true).markdown.offered, true);
});

test('the landmark rules: role=main, one article, a listing of articles', () => {
  const roleMain = parseDom(`<body><div role="main"><p>${sentence.repeat(3)}</p></div><div><p>${sentence.repeat(9)}</p></div></body>`);
  assert.equal(findMainContent(roleMain.root).method, 'role-main', 'a declared main wins over a bigger undeclared block');
  const both = parseDom(`<body><main><p>${sentence}</p></main><div role="main"><p>${sentence.repeat(5)}</p></div></body>`);
  assert.equal(findMainContent(both.root).method, 'main');
  const emptyMain = parseDom(`<body><main></main><article><p>${sentence.repeat(4)}</p></article></body>`);
  assert.equal(findMainContent(emptyMain.root).method, 'article', 'an empty <main> is passed over');
  const oneBig = parseDom(`<body><article id="big"><p>${sentence.repeat(10)}</p></article><article><p>${sentence}</p></article></body>`);
  assert.equal(findMainContent(oneBig.root).node.attrs.id, 'big');
  const listing = parseDom(`<body><nav><a href="/">Home</a></nav><section id="list">${`<article><h2>Post</h2><p>${sentence}</p></article>`.repeat(6)}</section><footer>Foot</footer></body>`);
  const found = findMainContent(listing.root);
  assert.deepEqual([found.method, found.node.attrs.id], ['article', 'list'], 'several similar articles: the element that holds them all');
  const hidden = parseDom(`<body><main hidden><p>${sentence.repeat(9)}</p></main><div><p>${sentence.repeat(3)}</p></div></body>`);
  assert.equal(findMainContent(hidden.root).method, 'density', 'a hidden <main> is not the content');
});

const navHeavy = `<!doctype html><html><head><title>Portal</title></head><body><div id="page">
<div id="top">${Array.from({ length: 60 }, (_, index) => `<a href="/section/${index}">Section number ${index}</a>`).join(' ')}</div>
<div id="wrap"><div id="sidebar"><ul>${Array.from({ length: 40 }, (_, index) => `<li><a href="/topic/${index}">Topic ${index} overview</a></li>`).join('')}</ul></div>
<div id="story"><h1>Widget prices fall</h1><p>${sentence.repeat(6)}</p><p>${sentence.repeat(6)} <a href="/more">Read the full report</a></p></div></div>
<div id="bottom"><form><input name="q" placeholder="Search"><button>Go</button></form><p>${Array.from({ length: 30 }, (_, index) => `<a href="/legal/${index}">Legal notice ${index}</a>`).join(' ')}</p></div>
</div></body></html>`;

test('a nav-heavy page with no landmarks: the densest block is the content, link lists are not', () => {
  const found = findMainContent(parseDom(navHeavy).root);
  assert.equal(found.method, 'density');
  assert.equal(found.node.attrs.id, 'story');
  const tokens = measure(navHeavy);
  const story = `Widget prices fall ${sentence.repeat(6).trim()} ${sentence.repeat(6).trim()} Read the full report`;
  assert.equal(tokens.mainTokens, Math.round(story.length / 4));
  assert.ok(tokens.parts.boilerplate > tokens.parts.main, 'most of the visible text is navigation');
  assert.ok(tokens.contentSharePercent > 5 && tokens.contentSharePercent < 25, `share ${tokens.contentSharePercent}`);
  assert.equal(sum(tokens.parts), tokens.rawTokens);
  assert.equal(tokens.main.startsAtToken, Math.floor(navHeavy.indexOf('<h1>') / 4), 'the content starts after all that navigation');
  assert.equal(tokens.main.startsWithin, 2000);
});

const shell = `<!doctype html><html><head><title>App</title><style>${'.x{display:flex}'.repeat(100)}</style></head><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div><script>${'window.boot=1;'.repeat(300)}</script><script src="/main.js"></script></body></html>`;

test('an empty app shell has no main content, and says so', () => {
  assert.deepEqual(findMainContent(parseDom(shell).root), { node: null, method: 'none', chars: 0 });
  const tokens = measure(shell);
  assert.equal(tokens.mainTokens, 0);
  assert.equal(tokens.contentSharePercent, 0);
  assert.deepEqual(tokens.main, { method: 'none', startsAtToken: null, startsWithin: null });
  assert.equal(tokens.parts.main, 0);
  assert.equal(tokens.parts.boilerplate, Math.round('You need to enable JavaScript to run this app.'.length / 4));
  assert.equal(sum(tokens.parts), tokens.rawTokens);
  assert.ok(tokens.parts.scripts > tokens.parts.markup, 'scripts are the bulk of it');
  assert.deepEqual(tokens.markdown, { offered: false, estimatedTokens: 0, savingTokens: 0, savingPercent: 0 });
  assert.equal(tokens.summary, `An agent spends about ${(Math.round(tokens.rawTokens / 10) * 10).toLocaleString('en-US')} tokens and finds no main content in the served HTML.`);
  assert.equal(measure('').rawTokens, 0);
  assert.equal(measure('').summary, 'An agent spends about 0 tokens and finds no main content in the served HTML.');
});

test('a page with a huge inline JSON blob: the content is there, but far into the download', () => {
  const blob = JSON.stringify({ props: Array.from({ length: 4000 }, (_, index) => ({ id: index, title: `Product number ${index}`, price: index * 3 })) });
  const page = position => `<!doctype html><html><head><title>Shop</title>${position === 'before' ? `<script id="__DATA__" type="application/json">${blob}</script>` : ''}</head><body>
    <main><h1>Blue widgets</h1><p>${sentence.repeat(10)}</p></main>${position === 'after' ? `<script id="__DATA__" type="application/json">${blob}</script>` : ''}</body></html>`;
  const early = measure(page('after'));
  const late = measure(page('before'));
  assert.equal(early.mainTokens, late.mainTokens, 'the same content either way');
  assert.equal(early.rawTokens, late.rawTokens);
  assert.ok(late.parts.scripts > late.rawTokens * 0.95, 'the blob is nearly the whole download');
  assert.equal(late.parts.scripts, Math.round(blob.length / 4));
  assert.ok(late.contentSharePercent < 1, `share ${late.contentSharePercent}`);
  assert.match(late.summary, /tokens of content: under 1%\.$/);
  assert.equal(early.main.startsWithin, 2000);
  assert.ok(late.main.startsAtToken > 32000, `starts at ${late.main.startsAtToken}`);
  assert.equal(late.main.startsWithin, null, 'beyond every read-ahead window');
  assert.equal(sum(late.parts), late.rawTokens);
  assert.ok(late.markdown.savingPercent > 99);
  // The windows themselves: 2k, 8k, 32k tokens.
  const padded = tokensBefore => measure(`<body><!--${'x'.repeat(tokensBefore * 4)}--><main><p>${sentence.repeat(5)}</p></main></body>`).main.startsWithin;
  assert.deepEqual([100, 1990, 2100, 7900, 8100, 31900, 32100].map(padded), [2000, 2000, 8000, 8000, 32000, 32000, null]);
  assert.deepEqual([...TOKEN_WINDOWS], [2000, 8000, 32000]);
});

test('inline SVG and inline styles are their own part, and never counted as text', () => {
  const sprite = `<svg xmlns="http://www.w3.org/2000/svg" style="display:none">${'<symbol id="i"><title>Icon</title><path d="M0 0h24v24H0z"/><text>label</text></symbol>'.repeat(50)}</svg>`;
  const html = `<body>${sprite}<main><p>${sentence.repeat(4)}</p></main><style>${'a{b:c}'.repeat(50)}</style></body>`;
  const tokens = measure(html);
  assert.equal(tokens.parts.styles, Math.round((sprite.length + 300) / 4));
  assert.equal(tokens.parts.boilerplate, 0);
  assert.equal(tokens.mainTokens, Math.round(sentence.repeat(4).trim().length / 4));
  assert.equal(sum(tokens.parts), tokens.rawTokens);
});

test('the wording of the numbers', () => {
  assert.equal(CHARS_PER_TOKEN, 4);
  assert.match(TOKEN_APPROXIMATION, /characters ÷ 4/);
  assert.equal(tokenSummary(38012, 1204, 3.2), 'An agent spends about 38,000 tokens to read 1,200 tokens of content: 3%.');
  assert.equal(tokenSummary(1234, 987, 80), 'An agent spends about 1,230 tokens to read 987 tokens of content: 80%.');
  assert.equal(tokenSummary(250000, 40, 0.02), 'An agent spends about 250,000 tokens to read 40 tokens of content: under 1%.');
  assert.equal(tokenSummary(900, 0, 0), 'An agent spends about 900 tokens and finds no main content in the served HTML.');
  assert.deepEqual([0, 0.4, 0.96, 1, 2.5, 99.6].map(shareText), ['0%', 'under 1%', 'under 1%', '1%', '3%', '100%']);
});
