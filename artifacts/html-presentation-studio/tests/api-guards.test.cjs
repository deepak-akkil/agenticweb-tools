const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// The API server has no test runner of its own; its pure request guards are covered here, transpiled on the fly
// like the studio sources.
const file = path.resolve(__dirname, '../../api-server/src/lib/public-api.ts');
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const api = { exports: {} };
new Function('require', 'module', 'exports', compiled)(require, api, api.exports);
const { clientKey, ownOriginOnly, networkHash } = api.exports;

const request = (headers = {}, extra = {}) => ({
  host: 'agenticweb.tools',
  get: name => headers[name.toLowerCase()],
  ...extra,
});
function run(req) {
  const outcome = { passed: false, status: null, body: null };
  const res = { status(code) { outcome.status = code; return this; }, json(body) { outcome.body = body; return this; } };
  ownOriginOnly(req, res, () => { outcome.passed = true; });
  return outcome;
}

test('client key: IPv4 stays whole, IPv6 collapses to its /64', () => {
  assert.equal(clientKey({ ip: '203.0.113.7' }), '203.0.113.7');
  assert.equal(clientKey({ ip: '::ffff:203.0.113.7' }), '203.0.113.7');
  assert.equal(clientKey({ ip: '2001:db8:aa:bb:1:2:3:4' }), '2001:db8:aa:bb::/64');
  // Two addresses from the same /64 are one client; a different /64 is another.
  assert.equal(clientKey({ ip: '2001:0db8:00aa:00bb:ffff:ffff:ffff:ffff' }), '2001:db8:aa:bb::/64');
  assert.notEqual(clientKey({ ip: '2001:db8:aa:bc::1' }), '2001:db8:aa:bb::/64');
  assert.equal(clientKey({ ip: '2001:db8::1' }), '2001:db8:0:0::/64');
  assert.equal(clientKey({ ip: '::1' }), '0:0:0:0::/64');
  assert.equal(clientKey({ ip: 'fe80::1%eth0' }), 'fe80:0:0:0::/64');
  assert.equal(clientKey({ ip: undefined }), null);
});

test('per-network hash is the same across one IPv6 /64 and differs per item', () => {
  const a = networkHash('poll1', { ip: '2001:db8:aa:bb::1' });
  assert.equal(a, networkHash('poll1', { ip: '2001:db8:aa:bb:9:9:9:9' }));
  assert.notEqual(a, networkHash('poll2', { ip: '2001:db8:aa:bb::1' }));
  assert.equal(networkHash('poll1', { ip: undefined }), null);
});

test('own-origin guard lets non-browser clients and our own pages through', () => {
  assert.equal(run(request()).passed, true, 'no Origin header (curl, server-side agent)');
  assert.equal(run(request({ origin: 'https://agenticweb.tools' })).passed, true, 'same host');
  assert.equal(run(request({ origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' })).passed, true, 'browser says same-origin (dev proxy)');
  assert.equal(run(request({ origin: 'http://localhost:5173' }, { host: 'localhost:5173' })).passed, true, 'local dev with a port');
});

test('own-origin guard refuses pages on other sites', () => {
  for (const origin of ['https://evil.example', 'https://agenticweb.tools.evil.example', 'https://sub.agenticweb.tools', 'null', 'not a url']) {
    const outcome = run(request({ origin, 'sec-fetch-site': 'cross-site' }));
    assert.equal(outcome.passed, false, origin);
    assert.equal(outcome.status, 403);
    assert.equal(outcome.body.error, 'cross_site');
  }
});

test('own-origin guard accepts the configured public host when the request host differs', () => {
  process.env.PUBLIC_BASE_URL = 'https://agenticweb.tools';
  try {
    assert.equal(run(request({ origin: 'https://agenticweb.tools' }, { host: 'internal-proxy:8080' })).passed, true);
    assert.equal(run(request({ origin: 'https://evil.example' }, { host: 'internal-proxy:8080' })).passed, false);
  } finally {
    delete process.env.PUBLIC_BASE_URL;
  }
});
