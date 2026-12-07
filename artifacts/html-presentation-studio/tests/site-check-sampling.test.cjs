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
const { sitemapLocs, pageLinks, pickSamplePages, chooseSample, MAX_SAMPLED_PAGES } = load(path.join(dir, 'sampling.ts'));
const { parseDom } = load(path.join(dir, 'dom.ts'));
const { parseRobots, robotsVerdict } = load(path.join(dir, 'robots.ts'));

const site = 'https://shop.example.com';
const everything = () => true;
const pick = (entered, candidates, allowed = everything, max) => pickSamplePages(new URL(entered), candidates, allowed, max).map(url => url.replace(site, ''));

test('sitemap addresses are read from XML, CDATA, an index, or a plain list', () => {
  const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <url><loc>${site}/</loc><lastmod>2026-01-01</lastmod></url>
    <url><loc> ${site}/a?x=1&amp;y=2 </loc></url>
    <url><LOC><![CDATA[${site}/cdata]]></LOC></url>
    <url><loc></loc></url></urlset>`;
  assert.deepEqual(sitemapLocs(xml), [`${site}/`, `${site}/a?x=1&y=2`, `${site}/cdata`]);
  assert.deepEqual(sitemapLocs(`<sitemapindex><sitemap><loc>${site}/sitemap-pages.xml</loc></sitemap><sitemap><loc>${site}/sitemap-posts.xml</loc></sitemap></sitemapindex>`), [`${site}/sitemap-pages.xml`, `${site}/sitemap-posts.xml`]);
  assert.deepEqual(sitemapLocs(`${site}/one\r\n\r\nnot a url\n${site}/two\n`), [`${site}/one`, `${site}/two`]);
  assert.deepEqual(sitemapLocs(''), []);
  assert.deepEqual(sitemapLocs('<urlset><url><loc>unterminated'), []);
  assert.equal(sitemapLocs(`<urlset>${`<url><loc>${site}/p</loc></url>`.repeat(500)}</urlset>`, 100).length, 100, 'the number read is capped');
});

test('links are taken from the page in document order and resolved', () => {
  const dom = parseDom(`<body><a href="/pricing">Pricing</a> <a href="docs/start">Docs</a> <a href="#top">Top</a> <a href="mailto:a@example.com">Mail</a>
    <a href="javascript:void(0)">Menu</a> <a>No href</a> <a href="https://other.example.org/x">Other</a> <a href="tel:+1">Call</a><script>var a = '<a href="/in-script">';</script></body>`);
  assert.deepEqual(pageLinks(dom, `${site}/blog/`), [`${site}/pricing`, `${site}/blog/docs/start`, 'https://other.example.org/x']);
  assert.equal(pageLinks(parseDom('<a href="/a">a</a>'.repeat(50)), site, 10).length, 10);
});

test('the sample starts with the home page, then spreads across sections, shortest path first', () => {
  const candidates = [
    '/blog/2026/a-long-post-title', '/blog/2025/other', '/blog', '/blog/tags', '/docs/api/reference', '/docs/start', '/docs', '/pricing', '/about', '/contact', '/', '/legal/terms',
  ].map(candidate => site + candidate);
  // Sections by size: blog (4), docs (3), then the single pages alphabetically. One page from each, then round again.
  assert.deepEqual(pick(`${site}/products/widget`, candidates), ['/', '/blog', '/docs', '/about', '/contact']);
  assert.deepEqual(pick(`${site}/products/widget`, candidates, everything, 9), ['/', '/blog', '/docs', '/about', '/contact', '/legal/terms', '/pricing', '/blog/tags', '/docs/start']);
  assert.equal(MAX_SAMPLED_PAGES, 5);
});

test('the choice does not depend on the order the candidates arrive in', () => {
  const candidates = Array.from({ length: 60 }, (_, index) => `${site}/${['blog', 'docs', 'shop', 'help'][index % 4]}/page-${index}`).concat([`${site}/pricing`, `${site}/about`]);
  const expected = pick(`${site}/`, candidates);
  assert.equal(expected.length, 5);
  for (let round = 0; round < 5; round++) {
    const shuffled = candidates.map((value, index) => ({ value, key: (index * 7919 + round * 104729) % 61 })).sort((a, b) => a.key - b.key).map(entry => entry.value);
    assert.deepEqual(pick(`${site}/`, shuffled), expected);
  }
  assert.deepEqual(pick(`${site}/`, candidates), pick(`${site}/`, [...candidates].reverse()));
  // Four sections of fifteen pages (alphabetical on the tie), then the first of the single pages.
  assert.deepEqual(expected, ['/blog/page-0', '/docs/page-1', '/help/page-3', '/shop/page-2', '/about']);
});

test('only pages of the same site are sampled, each once', () => {
  const candidates = [
    'https://other.example.org/page', 'http://shop.example.com/insecure', 'https://shop.example.com:8443/port', 'https://sub.shop.example.com/x', 'https://user:pw@shop.example.com/creds',
    `${site}/a`, `${site}/a/`, `${site}/A`, `${site}/a#section`, `${site}/a?utm_source=x`, `${site}/search?q=1`,
    `${site}/files/report.pdf`, `${site}/img/photo.JPG`, `${site}/feed.xml`, `${site}/app.js`, `${site}/data.json`, `${site}/archive.zip`, `${site}/v1.2/notes`, `${site}/page.html`, `${site}/page.php`,
    'http://[not-a-url', '', `${site}/b/index.html`, `${site}/b/`,
  ];
  assert.deepEqual(pick(`${site}/`, candidates, everything, 20), ['/a', '/b/index.html', '/page.html', '/page.php', '/v1.2/notes']);
  // The entered page itself is never sampled again, whatever its spelling; the home page is added even when nothing lists it.
  assert.deepEqual(pick(`${site}/a/`, [`${site}/a`, `${site}/a/index.html`, `${site}/c`]), ['/', '/c']);
  assert.deepEqual(pick(`${site}/`, [`${site}/`, `${site}/index.html`]), []);
  assert.deepEqual(pick(`${site}/index.html`, [`${site}/`]), []);
  assert.deepEqual(pick(`${site}/x`, []), ['/']);
  assert.deepEqual(pick(`${site}/x`, ['/relative/path', 'relative-too']), ['/', '/relative/path', '/relative-too']);
});

test('nothing robots.txt disallows for * is sampled', () => {
  const robots = parseRobots('User-agent: *\nDisallow: /private\nDisallow: /blog/drafts/\nAllow: /private/press\n\nUser-agent: GPTBot\nDisallow: /\n');
  const allowed = target => robotsVerdict(robots, '*', target).allowed;
  const candidates = ['/private', '/private/accounts', '/private/press', '/blog/drafts/one', '/blog/published', '/pricing'].map(candidate => site + candidate);
  assert.deepEqual(pick(`${site}/`, candidates, allowed), ['/blog/published', '/pricing', '/private/press']);
  assert.deepEqual(pick(`${site}/`, candidates, () => false), [], 'a site that disallows everything is not sampled at all');
  const closed = parseRobots('User-agent: *\nDisallow: /\n');
  assert.deepEqual(pick(`${site}/pricing`, candidates, target => robotsVerdict(closed, '*', target).allowed), []);
});

test('the sample is capped, and a huge candidate list stays quick', () => {
  const many = Array.from({ length: 30000 }, (_, index) => `${site}/section-${index % 300}/item-${index}`);
  const started = Date.now();
  const sample = pick(`${site}/`, many);
  assert.equal(sample.length, 5);
  assert.ok(Date.now() - started < 2000);
  assert.equal(pick(`${site}/`, many, everything, 3).length, 3);
  assert.equal(new Set(sample.map(entry => entry.split('/')[1])).size, 5, 'five different sections');
});

test('a thin sitemap is topped up from the links on the entered page, and with no sitemap the links are the sample', () => {
  const entered = new URL(`${site}/`);
  const linked = ['/pricing', '/docs', '/blog/one', '/about', '/contact', '/shop/widgets', '/docs/api'].map(candidate => site + candidate);
  const short = value => ({ ...value, url: value.url.replace(site, '') });
  assert.deepEqual(chooseSample(entered, [`${site}/agents.md`, `${site}/news`, `${site}/docs`], linked, everything).map(short), [
    { url: '/docs', source: 'sitemap' }, { url: '/news', source: 'sitemap' }, { url: '/about', source: 'link' }, { url: '/blog/one', source: 'link' }, { url: '/contact', source: 'link' },
  ], 'the sitemap comes first; links fill the rest, and a page in both is taken once');
  assert.deepEqual(chooseSample(entered, [], linked, everything).map(short).map(choice => choice.source), ['link', 'link', 'link', 'link', 'link']);
  const full = Array.from({ length: 9 }, (_, index) => `${site}/section-${index}`);
  assert.deepEqual(chooseSample(entered, full, linked, everything).map(choice => choice.source), ['sitemap', 'sitemap', 'sitemap', 'sitemap', 'sitemap'], 'a full sitemap sample needs no links');
  assert.deepEqual(chooseSample(entered, full, linked, () => false), [], 'robots.txt applies to both');
  assert.deepEqual(chooseSample(entered, [], [], everything), []);
  assert.equal(chooseSample(entered, full.slice(0, 2), linked, everything, 3).length, 3);
});
