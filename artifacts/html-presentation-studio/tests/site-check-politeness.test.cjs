const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// The study-mode helpers: which legal pages to read, how their evidence merges, and how a refusal is attributed to a
// bot-protection vendor. No network.
const apiServer = path.join(__dirname, '../../api-server');
const loaded = new Map();
function load(file) {
  const full = path.resolve(file);
  if (loaded.has(full)) return loaded.get(full).exports;
  const mod = { exports: {} };
  loaded.set(full, mod);
  const output = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const localRequire = id => (id.startsWith('.') ? load(path.resolve(path.dirname(full), `${id}.ts`)) : require(require.resolve(id, { paths: [apiServer] })));
  new Function('module', 'exports', 'require', output)(mod, mod.exports, localRequire);
  return mod.exports;
}
const dir = path.join(apiServer, 'src/lib/siteCheck');
const { pickLegalPages, mergeOrgEvidence } = load(path.join(dir, 'legalPages.ts'));
const { describePageResponse } = load(path.join(dir, 'signals.ts'));
const { parseDistinguishedName } = load(path.join(dir, 'safeFetch.ts'));

test('the legal notice comes first, then contact or about, then terms and privacy; other sites never', () => {
  const html = `<a href="/datenschutz">Datenschutz</a><a href="/kontakt/">Kontakt</a><a href="https://other.example/impressum">Impressum</a>
    <a href="/impressum.html">Impressum</a><a href="/blog">Blog</a><a href="mailto:x@y.z">Mail</a>`;
  assert.deepEqual(pickLegalPages(html, 'https://www.shop.example/'), ['https://www.shop.example/impressum.html', 'https://www.shop.example/kontakt/']);
  assert.deepEqual(pickLegalPages(html, 'https://www.shop.example/', 1), ['https://www.shop.example/impressum.html']);
  // The link text counts as much as the path, and www. and the bare host are one site.
  assert.deepEqual(pickLegalPages('<a href="https://shop.example/p/7">Mentions légales</a>', 'https://www.shop.example/'), ['https://shop.example/p/7']);
});

test('links quoted inside scripts, fragments and the page itself are skipped', () => {
  const html = '<script>x="<a href=\\"https://ads.example/impressum\\">Impressum</a>"</script><a href="#impressum">Impressum</a><a href="/">About us</a>';
  assert.deepEqual(pickLegalPages(html, 'https://shop.example/'), []);
});

test('evidence from several pages merges: first value wins, lists are joined without repeats', () => {
  const blank = { jsonLdTypes: [], name: null, legalName: null, country: null, region: null, locality: null, vatId: null, taxId: null, lei: null, duns: null, sameAs: [], foundingDate: null, nonprofitStatus: null, isic: null, naics: null, htmlLang: null, hreflang: [], ogLocale: null, geoRegion: null, currencies: [], phoneCountryCodes: [], registrationIds: [], legalForms: [], copyrightLine: null, legalLinks: [] };
  const merged = mergeOrgEvidence([
    { ...blank, name: 'Example GmbH', legalForms: ['GmbH'], registrationIds: [{ scheme: 'de-handelsregister', value: 'HRB 1' }] },
    { ...blank, name: 'Other', country: 'DE', legalForms: ['GmbH', 'AG'], registrationIds: [{ scheme: 'de-handelsregister', value: 'HRB 1' }] },
  ]);
  assert.equal(merged.name, 'Example GmbH');
  assert.equal(merged.country, 'DE');
  assert.deepEqual(merged.legalForms, ['GmbH', 'AG']);
  assert.equal(merged.registrationIds.length, 1);
  assert.equal(mergeOrgEvidence([]), null);
});

const answer = (status, headers, body = '') => ({ ok: true, hops: [], response: { url: 'https://x.example/', status, headers, body, bytes: body.length, wireBytes: body.length, truncated: false, encoding: null, decodeFailed: false, ttfbMs: 1, totalMs: 1 } });

test('refusals are attributed to the bot-protection service that sent them', () => {
  assert.deepEqual(describePageResponse(answer(403, { 'cf-mitigated': 'challenge', server: 'cloudflare' }, '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js">')),
    { status: 403, server: 'cloudflare', blockVendor: 'cloudflare', challenge: true, retryAfter: null });
  assert.equal(describePageResponse(answer(403, { server: 'AkamaiGHost' }, 'Access Denied. Reference #18.abc123')).blockVendor, 'akamai');
  assert.equal(describePageResponse(answer(403, { 'x-datadome': 'protected' }, '<script src="https://geo.captcha-delivery.com/c.js">')).blockVendor, 'datadome');
  assert.equal(describePageResponse(answer(429, { 'retry-after': '120' })).retryAfter, 120);
  assert.equal(describePageResponse(answer(403, {}, 'Forbidden')).blockVendor, null, 'a bare 403 names nobody');
});

test('a normal page served through a CDN is not a block', () => {
  const ok = describePageResponse(answer(200, { 'cf-ray': '1-AMS', server: 'cloudflare' }, '<html><body>Hello</body></html>'));
  assert.equal(ok.blockVendor, null);
  assert.equal(ok.challenge, false);
  assert.deepEqual(describePageResponse({ ok: false, reason: 'timeout', hops: [] }), { status: null, server: null, blockVendor: null, challenge: false, retryAfter: null });
});

test('a certificate subject line from curl is read into fields, commas inside values included', () => {
  const line = '1.3.6.1.4.1.311.60.2.1.3=US, 2.5.4.15=Private Organization, serialNumber=3014267, C=US, ST=California, L=San Jose, O=PayPal, Inc., CN=www.paypal.com';
  const fields = parseDistinguishedName(line);
  assert.equal(fields.O, 'PayPal, Inc.');
  assert.equal(fields.C, 'US');
  assert.equal(fields.L, 'San Jose');
  assert.equal(fields['1.3.6.1.4.1.311.60.2.1.3'], 'US');
  assert.equal(fields['2.5.4.15'], 'Private Organization');
  assert.deepEqual(parseDistinguishedName('CN=example.com'), { CN: 'example.com' });
});
