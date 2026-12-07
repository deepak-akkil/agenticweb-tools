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
const { detectPlatforms, detectAgeGate, detectWebMcp, schemaActions, extractOrgEvidence, pageSummaryText } = load(path.join(dir, 'siteFacts.ts'));

const page = (head, body = '') => `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;
const ld = value => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

// ---- Platforms ----

test('Shopify is recognised from its own response headers', () => {
  assert.deepEqual(detectPlatforms({ 'X-ShopId': '123456', 'CF-RAY': '8a1b-LHR' }, page('<title>Shop</title>')), ['cloudflare', 'shopify']);
  assert.deepEqual(detectPlatforms({ 'set-cookie': '_shopify_y=abc; path=/' }, page('')), ['shopify']);
  assert.deepEqual(detectPlatforms({ 'server-timing': 'processing;dur=12, shopify;desc="x"' }, page('')), ['shopify']);
});

test('Shopify is recognised from storefront code', () => {
  assert.deepEqual(detectPlatforms({}, page('<script src="//cdn.shopify.com/s/files/1/0/t/1/assets/theme.js"></script>')), ['shopify']);
  assert.deepEqual(detectPlatforms({}, page('<script>Shopify.theme = {"name":"Dawn","id":1};</script>')), ['shopify']);
  assert.deepEqual(detectPlatforms({}, page('<link rel="stylesheet" href="//shop.example/cdn/shop/t/12/assets/base.css">')), ['shopify']);
});

test('a WordPress page that only talks about or links to Shopify is not a Shopify site', () => {
  const html = page('<link rel="https://api.w.org/" href="https://blog.example/wp-json/"><meta name="generator" content="WordPress 6.6">',
    '<p>We moved our store to Shopify. Visit <a href="https://store.example/products/mug">our Shopify store</a>. Shopify.com is great.</p>');
  assert.deepEqual(detectPlatforms({}, html), ['wordpress']);
});

test('WordPress, WooCommerce and Next.js markers', () => {
  assert.deepEqual(detectPlatforms({ 'x-pingback': 'https://example.com/xmlrpc.php' }, page('')), ['wordpress']);
  assert.deepEqual(detectPlatforms({}, page('<link rel="stylesheet" href="/wp-content/themes/x/style.css">')), ['wordpress']);
  assert.deepEqual(detectPlatforms({}, page('<link rel="stylesheet" href="/wp-content/plugins/woocommerce/assets/css/woocommerce.css">')), ['woocommerce', 'wordpress']);
  assert.deepEqual(detectPlatforms({ 'x-powered-by': 'Next.js', 'x-vercel-id': 'iad1::abc' }, page('')), ['nextjs', 'vercel']);
  assert.deepEqual(detectPlatforms({}, page('', '<div id="__next"></div><script id="__NEXT_DATA__" type="application/json">{}</script>')), ['nextjs']);
});

test('builders and CDNs from headers and assets', () => {
  assert.deepEqual(detectPlatforms({ 'x-wix-request-id': '1' }, page('')), ['wix']);
  assert.deepEqual(detectPlatforms({}, page('', '<html data-wf-site="abc"></html>')), ['webflow']);
  assert.deepEqual(detectPlatforms({ 'x-amz-cf-id': 'x', 'x-nf-request-id': 'y' }, page('')), ['aws-cloudfront', 'netlify']);
  assert.deepEqual(detectPlatforms({ 'x-drupal-cache': 'HIT' }, page('')), ['drupal']);
  assert.deepEqual(detectPlatforms({}, page('<meta name="generator" content="Astro v4.0.0">')), ['astro']);
  assert.deepEqual(detectPlatforms({}, page('<title>Plain</title>', '<p>Hello</p>')), []);
});

// ---- Age gates ----

test('an RTA label marks an adult site', () => {
  const gate = detectAgeGate(page('<meta name="RATING" content="RTA-5042-1996-1400-1577-RTA">'), {});
  assert.equal(gate.rtaLabel, true);
  assert.deepEqual(gate.restrictedThemes, ['adult']);
  assert.equal(detectAgeGate(page(''), { Rating: 'RTA-5042-1996-1400-1577-RTA' }).rtaLabel, true);
  assert.equal(detectAgeGate(page('<meta name="rating" content="adult">'), {}).adultRating, true);
  assert.equal(detectAgeGate(page('<meta name="rating" content="general">'), {}).adultRating, false);
});

test('an alcohol brand age gate', () => {
  const html = page('<title>Highland Distillery</title>',
    '<div class="modal"><h2>Are you of legal drinking age?</h2><button>Yes</button><button>No</button></div><p>Single malt whisky since 1890.</p>');
  const gate = detectAgeGate(html, {});
  assert.equal(gate.ageGateText, true);
  assert.deepEqual(gate.restrictedThemes, ['alcohol']);
});

test('a gambling page with a BeGambleAware notice', () => {
  const html = page('<title>Lucky Casino</title>', '<h1>Casino and sports betting</h1><footer>18+ | Gamble responsibly | BeGambleAware.org</footer>');
  const gate = detectAgeGate(html, {});
  assert.ok(gate.restrictedThemes.includes('gambling'));
});

test('a German age gate', () => {
  const html = page('', '<div id="altersabfrage"><p>Bist du 18?</p><a>Ja</a><a>Nein</a></div><p>Unsere Weine und Biere.</p>');
  const gate = detectAgeGate(html, {});
  assert.equal(gate.ageGateText, true);
  assert.deepEqual(gate.restrictedThemes, ['alcohol']);
});

test('gate wording in an inline script still counts, as do French and Japanese gates', () => {
  assert.equal(detectAgeGate(page('<script>var tpl = "<p>You must be 21 or older to enter this site</p>";</script>'), {}).ageGateText, true);
  assert.equal(detectAgeGate(page('', '<p>Êtes-vous majeur ?</p>'), {}).ageGateText, true);
  assert.equal(detectAgeGate(page('', '<p>あなたは20歳以上ですか？</p>'), {}).ageGateText, true);
});

test('a news article mentioning an 18-year-old is not an age gate', () => {
  const html = page('<title>Local news</title>',
    '<article><h1>Teen wins chess title</h1><p>The winner, 18 years old, said the casino-themed trophy was a surprise. Voters must register by Friday. Age verification laws were debated in parliament yesterday.</p></article>');
  const gate = detectAgeGate(html, {});
  assert.deepEqual(gate, { rtaLabel: false, adultRating: false, ageGateText: false, ageVerificationVendor: null, restrictedThemes: [] });
});

test('age-verification vendors are named from their scripts', () => {
  assert.equal(detectAgeGate(page('<script src="https://cdn.agechecker.net/static/popup/v1/popup.js"></script>'), {}).ageVerificationVendor, 'agechecker.net');
  assert.equal(detectAgeGate(page('<link rel="stylesheet" href="/wp-content/plugins/age-gate/dist/main.css">'), {}).ageVerificationVendor, 'age-gate (wordpress)');
  assert.equal(detectAgeGate(page('<script src="https://www.go.cam/sdk.js"></script>'), {}).ageVerificationVendor, 'go.cam');
});

// ---- WebMCP ----

test('WebMCP imperative registration is found in inline scripts with its tool names', () => {
  const html = page(`<script>
    document.modelContext.registerTool({ name: 'addTodo', description: 'Add an item', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, execute: async () => 'ok' });
    navigator.modelContext.provideContext({ tools: [{ name: "searchFlights", description: "x" }, { name: "bookFlight", description: "y" }] });
  </script>`);
  assert.deepEqual(detectWebMcp(html), { imperative: true, declarativeForms: 0, toolNames: ['addTodo', 'bookFlight', 'searchFlights'] });
});

test('WebMCP declarative forms are counted', () => {
  const html = page('', `<form toolname="supportRequest" tooldescription="Submit a request for support."><select name="topic" toolparamdescription="Topic"></select></form>
    <form action="/search" toolname="siteSearch" tooldescription="Search the site" toolautosubmit><input name="q"></form><form action="/login"></form>`);
  assert.deepEqual(detectWebMcp(html), { imperative: false, declarativeForms: 2, toolNames: ['siteSearch', 'supportRequest'] });
  assert.deepEqual(detectWebMcp(page('', '<p>We wrote about navigator.modelContext in our blog.</p>')), { imperative: false, declarativeForms: 0, toolNames: [] });
});

// ---- schema.org actions ----

test('a SearchAction with a URL template is found', () => {
  const html = page(ld({ '@context': 'https://schema.org', '@type': 'WebSite', url: 'https://example.com/',
    potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: 'https://example.com/search?q={search_term_string}' }, 'query-input': 'required name=search_term_string' } })
    + ld({ '@graph': [{ '@type': 'Product', potentialAction: [{ '@type': 'BuyAction' }, { '@type': 'schema:OrderAction' }] }] }));
  assert.deepEqual(schemaActions(html), { actions: ['BuyAction', 'OrderAction', 'SearchAction'], searchTemplate: true });
});

test('a SearchAction without a placeholder and broken JSON-LD', () => {
  const html = page(ld({ '@type': 'WebSite', potentialAction: { '@type': 'SearchAction', target: 'https://example.com/search' } }) + '<script type="application/ld+json">{ broken </script>');
  assert.deepEqual(schemaActions(html), { actions: ['SearchAction'], searchTemplate: false });
  assert.deepEqual(schemaActions(page('')), { actions: [], searchTemplate: false });
});

// ---- Organisation evidence ----

test('organisation evidence from JSON-LD', () => {
  const html = page(ld({
    '@context': 'https://schema.org', '@type': ['Organization', 'Corporation'], name: 'Acme Widgets', legalName: 'Acme Widgets Ltd',
    address: { '@type': 'PostalAddress', addressCountry: { '@type': 'Country', name: 'GB' }, addressRegion: 'Greater London', addressLocality: 'London' },
    telephone: '+44 20 7946 0000', vatID: 'GB123456789', leiCode: '5493001KJTIIGC8Y1R12', foundingDate: '1999-04-01',
    nonprofitStatus: 'https://schema.org/Nonprofit501c3', naics: '332999',
    sameAs: ['https://www.linkedin.com/company/acme', 'https://twitter.com/acme', 'not a url'],
    makesOffer: { '@type': 'Offer', priceCurrency: 'gbp' },
  }) + '<meta property="og:locale" content="en_GB"><meta name="geo.region" content="GB-LND">',
  '<a href="tel:+1 (415) 555-0100">US office</a><a href="tel:020 7946 0000">local</a>');
  const org = extractOrgEvidence(html);
  assert.deepEqual(org.jsonLdTypes, ['Corporation', 'Organization']);
  assert.equal(org.name, 'Acme Widgets');
  assert.equal(org.legalName, 'Acme Widgets Ltd');
  assert.deepEqual([org.country, org.region, org.locality], ['GB', 'Greater London', 'London']);
  assert.deepEqual([org.vatId, org.lei, org.foundingDate, org.nonprofitStatus, org.naics], ['GB123456789', '5493001KJTIIGC8Y1R12', '1999-04-01', 'Nonprofit501c3', '332999']);
  assert.deepEqual(org.sameAs, ['https://www.linkedin.com/company/acme', 'https://twitter.com/acme']);
  assert.deepEqual(org.currencies, ['GBP']);
  assert.deepEqual(org.phoneCountryCodes, ['+1', '+44']);
  assert.deepEqual([org.htmlLang, org.ogLocale, org.geoRegion], ['en', 'en_GB', 'GB-LND']);
});

test('organisation evidence from a German Impressum footer', () => {
  const html = page('', `<main><p>Willkommen</p></main><footer>
    <p>© 2024 Musterfirma GmbH · Alle Rechte vorbehalten</p>
    <p>Sitz der Gesellschaft: München. Registergericht: Amtsgericht München, HRB 123456. USt-IdNr.: DE123456789</p>
    <a href="/impressum">Impressum</a> <a href="https://www.example.de/datenschutz?x=1">Datenschutz</a> <a href="/kontakt">Kontakt</a></footer>`);
  const org = extractOrgEvidence(html);
  assert.deepEqual(org.registrationIds, [
    { scheme: 'de-handelsregister', value: 'HRB 123456' },
    { scheme: 'de-registergericht', value: 'München' },
    { scheme: 'vat', value: 'DE123456789' },
  ]);
  assert.deepEqual(org.legalForms, ['GmbH']);
  assert.equal(org.copyrightLine, '© 2024 Musterfirma GmbH · Alle Rechte vorbehalten');
  assert.deepEqual(org.legalLinks, ['/datenschutz', '/impressum']);
});

test('organisation evidence from a UK footer', () => {
  const html = page('', `<footer><p>Copyright &copy; 2025 Example Trading Limited. Registered in England and Wales. Company No. 01234567. Registered office: 1 High Street, London.</p>
    <a href="/legal/privacy-policy">Privacy</a></footer>`);
  const org = extractOrgEvidence(html);
  assert.deepEqual(org.registrationIds, [{ scheme: 'uk-company-number', value: '01234567' }]);
  assert.deepEqual(org.legalForms, ['Ltd']);
  assert.match(org.copyrightLine, /^Copyright © 2025 Example Trading Limited/);
  assert.deepEqual(org.legalLinks, ['/legal/privacy-policy']);
});

test('hreflang alternates are listed once each, and French and Indian registrations are read', () => {
  const links = ['en', 'en-GB', 'de-DE', 'fr', 'x-default', 'en'].map(lang => `<link rel="alternate" hreflang="${lang}" href="https://example.com/${lang}/">`).join('');
  assert.deepEqual(extractOrgEvidence(page(links)).hreflang, ['de-DE', 'en', 'en-GB', 'fr', 'x-default']);
  const fr = extractOrgEvidence(page('', '<footer>Exemple SAS – RCS Paris 123 456 789 – SIRET 123 456 789 00012 <a href="/mentions-legales">Mentions légales</a></footer>'));
  assert.deepEqual(fr.registrationIds.map(r => r.scheme), ['fr-siret', 'fr-rcs']);
  assert.deepEqual(fr.legalForms, ['SAS']);
  assert.deepEqual(fr.legalLinks, ['/mentions-legales']);
  const india = extractOrgEvidence(page('', '<footer>© 2024 Example Pvt. Ltd. CIN: U72900KA2015PTC123456</footer>'));
  assert.deepEqual(india.registrationIds, [{ scheme: 'in-cin', value: 'U72900KA2015PTC123456' }]);
  assert.deepEqual(india.legalForms, ['Pvt. Ltd']);
});

test('an empty page gives empty evidence', () => {
  const org = extractOrgEvidence('');
  assert.equal(org.name, null);
  assert.deepEqual([org.jsonLdTypes, org.registrationIds, org.legalForms, org.legalLinks, org.hreflang], [[], [], [], [], []]);
  assert.equal(org.copyrightLine, null);
});

// ---- Summary text ----

test('page summary text joins title, description, site name and headings', () => {
  const html = page('<title>Acme | Industrial widgets</title><meta name="description" content="We make   widgets.\n Fast."><meta property="og:site_name" content="Acme">',
    '<h1>Widgets for <em>everyone</em></h1><h1>Acme</h1>');
  assert.equal(pageSummaryText(html), 'Acme | Industrial widgets | We make widgets. Fast. | Acme | Widgets for everyone');
  assert.ok(pageSummaryText(page(`<title>${'x'.repeat(5000)}</title>`)).length <= 600);
});

test('large pages are handled in bounded time', () => {
  const big = page('<title>Big</title>', '<div><p>Lorem ipsum dolor sit amet, <a href="/a">link</a> &amp; more.</p></div>'.repeat(18000));
  assert.ok(big.length > 1_400_000);
  const started = Date.now();
  detectPlatforms({}, big);
  detectAgeGate(big, {});
  detectWebMcp(big);
  schemaActions(big);
  extractOrgEvidence(big);
  pageSummaryText(big);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});
