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
const {
  parseIPv4Literal, parseIPv6, parseIp, classifyIPv4, classifyIPv6, classifyAddress, validateTargetUrl, assessAddresses,
  CHECKER_USER_AGENT, MAX_REQUESTS, MAX_BODY_BYTES, MAX_REDIRECTS, REQUEST_TIMEOUT_MS, TOTAL_BUDGET_MS, createFetchSession, safeFetch,
} = load(path.join(__dirname, '../../api-server/src/lib/siteCheck/safeFetch.ts'));

test('the limits are the ones the tool promises', () => {
  assert.equal(CHECKER_USER_AGENT, 'AgenticWebToolsChecker/1.0 (+https://agenticweb.tools/check)');
  assert.equal(MAX_REQUESTS, 45);
  assert.equal(MAX_REDIRECTS, 4);
  assert.equal(REQUEST_TIMEOUT_MS, 8000);
  assert.equal(TOTAL_BUDGET_MS, 40000);
  assert.equal(MAX_BODY_BYTES, 1500000);
});

test('IPv4 literals are read in every notation a resolver accepts', () => {
  const loopback = [127, 0, 0, 1];
  for (const text of [
    '127.0.0.1', '127.0.0.1.', '127.1', '127.0.1', '2130706433', '0x7f000001', '0X7F000001', '017700000001',
    '0x7f.0.0.1', '0x7f.1', '0177.0.0.1', '0177.0.0.01', '127.0.0x0.1', '0x7f.0x0.0x0.0x1', '127.0.0.0x1', '0177.1',
  ]) assert.deepEqual(parseIPv4Literal(text), loopback, text);
  assert.deepEqual(parseIPv4Literal('10.1.257'), [10, 1, 1, 1], 'the last part fills the remaining bytes');
  assert.deepEqual(parseIPv4Literal('0xa9fea9fe'), [169, 254, 169, 254], 'the metadata address in hex');
  assert.deepEqual(parseIPv4Literal('2852039166'), [169, 254, 169, 254], 'the metadata address as one number');
  assert.deepEqual(parseIPv4Literal('1.2.3.'), [1, 2, 0, 3], 'one trailing dot is allowed, as in a URL');
  assert.deepEqual(parseIPv4Literal('0'), [0, 0, 0, 0]);
  assert.deepEqual(parseIPv4Literal('0x'), [0, 0, 0, 0]);
  assert.deepEqual(parseIPv4Literal('4294967295'), [255, 255, 255, 255]);
  for (const text of ['', 'example.com', '1.2.3.4.5', '256.1.1.1', '1.2.3.256', '4294967296', '08', '1..2', '0x1g', '1.2.3..', '.1', 'a.1', '127.0.0.1a', '１２７.0.0.1']) {
    assert.equal(parseIPv4Literal(text), null, JSON.stringify(text));
  }
});

test('IPv6 text is parsed to sixteen bytes', () => {
  assert.deepEqual(parseIPv6('::1'), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(parseIPv6('[::1]'), parseIPv6('::1'));
  assert.deepEqual(parseIPv6('0:0:0:0:0:0:0:1'), parseIPv6('::1'));
  assert.deepEqual(parseIPv6('::'), new Array(16).fill(0));
  assert.deepEqual(parseIPv6('::ffff:10.0.0.1'), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 10, 0, 0, 1]);
  assert.deepEqual(parseIPv6('::ffff:a00:1'), parseIPv6('::ffff:10.0.0.1'), 'the hex spelling of the same mapped address');
  assert.deepEqual(parseIPv6('fe80::1%eth0').slice(0, 2), [0xfe, 0x80], 'a zone id is dropped');
  assert.deepEqual(parseIPv6('2001:DB8::8:800:200C:417A'), [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0x08, 0x08, 0, 0x20, 0x0c, 0x41, 0x7a]);
  for (const text of ['', ':', ':::', '1::2::3', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '12345::', 'g::1', '::ffff:1.2.3', '::ffff:1.2.3.256', '::ffff:0x7f.0.0.1', '1:2:3:4:5:6:7::8']) {
    assert.equal(parseIPv6(text), null, JSON.stringify(text));
  }
  assert.deepEqual(parseIp('8.8.8.8'), { family: 4, bytes: [8, 8, 8, 8] });
  assert.equal(parseIp('0x7f.1'), null, 'resolver answers are strict dotted decimal');
  assert.equal(parseIp('8.8.8'), null);
  assert.equal(parseIp('example.com'), null);
});

test('IPv4 ranges that are not the public internet are named, everything else is public', () => {
  const cases = {
    '0.0.0.0': 'unspecified', '0.1.2.3': 'unspecified',
    '10.0.0.1': 'private', '10.255.255.255': 'private',
    '100.64.0.1': 'cgnat', '100.127.255.255': 'cgnat', '100.63.255.255': 'public', '100.128.0.0': 'public',
    '127.0.0.1': 'loopback', '127.255.255.254': 'loopback',
    '169.254.169.254': 'link_local', '169.254.0.1': 'link_local', '169.253.0.1': 'public',
    '172.16.0.1': 'private', '172.31.255.255': 'private', '172.15.255.255': 'public', '172.32.0.0': 'public',
    '192.0.0.1': 'reserved', '192.0.2.1': 'documentation', '192.88.99.1': 'reserved',
    '192.168.0.1': 'private', '192.168.255.255': 'private', '192.167.0.1': 'public',
    '198.18.0.1': 'reserved', '198.19.255.255': 'reserved', '198.20.0.0': 'public',
    '198.51.100.7': 'documentation', '203.0.113.7': 'documentation',
    '224.0.0.1': 'multicast', '239.255.255.255': 'multicast',
    '240.0.0.1': 'reserved', '255.255.255.254': 'reserved', '255.255.255.255': 'broadcast',
    '1.1.1.1': 'public', '8.8.8.8': 'public', '93.184.216.34': 'public', '223.255.255.255': 'public',
  };
  for (const [address, expected] of Object.entries(cases)) assert.equal(classifyAddress(address), expected, address);
  assert.equal(classifyIPv4([127, 0, 0]), 'invalid');
  assert.equal(classifyIPv4([127, 0, 0, 256]), 'invalid');
  // Each notation of a loopback or metadata literal lands in the same class once parsed.
  for (const text of ['2130706433', '0x7f000001', '017700000001', '127.1', '0x7f.1']) assert.equal(classifyIPv4(parseIPv4Literal(text)), 'loopback', text);
  for (const text of ['0xa9fea9fe', '2852039166', '169.254.43518', '0251.0376.0251.0376']) assert.equal(classifyIPv4(parseIPv4Literal(text)), 'link_local', text);
});

test('IPv6 special ranges, and IPv4 addresses carried inside IPv6, are classified by where the packets go', () => {
  const cases = {
    '::': 'unspecified', '::1': 'loopback',
    'fc00::1': 'unique_local', 'fd12:3456:789a::1': 'unique_local', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff': 'unique_local',
    'fe80::1': 'link_local', 'febf::1': 'link_local', 'fe80::1%eth0': 'link_local',
    'fec0::1': 'reserved', 'ff02::1': 'multicast', 'ff0e::1': 'multicast',
    '100::1': 'reserved', '::2': 'reserved', '::7f00:1': 'reserved', '1::1': 'reserved', '4000::1': 'reserved', 'e000::1': 'reserved',
    '2001:db8::1': 'documentation', '3fff:0abc::1': 'documentation', '2001:2::1': 'reserved', '2001:10::1': 'reserved', '2001:1ff::1': 'reserved',
    // IPv4-mapped
    '::ffff:127.0.0.1': 'loopback', '::ffff:7f00:1': 'loopback', '::ffff:10.0.0.1': 'private', '::ffff:169.254.169.254': 'link_local',
    '::ffff:a9fe:a9fe': 'link_local', '::ffff:192.168.1.1': 'private', '::ffff:100.64.0.1': 'cgnat', '::ffff:0.0.0.0': 'unspecified',
    '0:0:0:0:0:ffff:c0a8:0101': 'private', '::ffff:8.8.8.8': 'public',
    // IPv4-compatible (deprecated): refused whatever it carries
    '::127.0.0.1': 'reserved', '::8.8.8.8': 'reserved',
    // NAT64
    '64:ff9b::127.0.0.1': 'loopback', '64:ff9b::a00:1': 'private', '64:ff9b::a9fe:a9fe': 'link_local', '64:ff9b::808:808': 'public',
    '64:ff9b:1::a00:1': 'reserved', '64:ff9b:1::808:808': 'reserved',
    // 6to4
    '2002:7f00:1::1': 'loopback', '2002:a00:1::': 'private', '2002:c0a8:101::1': 'private', '2002:a9fe:a9fe::1': 'link_local', '2002:808:808::1': 'public',
    // Teredo: server address in bytes 4-7, client address bit-flipped in the last four
    '2001:0:7f00:1::1': 'loopback', '2001:0:a00:1::f7f7:f7f7': 'private',
    '2001:0:808:808::f5ff:fffe': 'private', '2001:0:808:808::80ff:fffe': 'loopback', '2001:0:808:808::5601:5601': 'link_local',
    '2001:0:808:808::f7f7:f7f7': 'public',
    // Ordinary global unicast
    '2606:4700:4700::1111': 'public', '2a00:1450:4001:81b::200e': 'public', '2001:4860:4860::8888': 'public', '2400:cb00:2048:1::c629:d7a2': 'public',
  };
  for (const [address, expected] of Object.entries(cases)) assert.equal(classifyAddress(address), expected, address);
  assert.equal(classifyIPv6(new Array(15).fill(0)), 'invalid');
  for (const text of ['', 'localhost', '1.2.3', '::g', '127.0.0.1:80', '0x7f000001']) assert.equal(classifyAddress(text), 'invalid', JSON.stringify(text));
});

test('a host is refused when any one of its addresses is not public', () => {
  assert.deepEqual(assessAddresses(['93.184.216.34']), { ok: true, addresses: [{ address: '93.184.216.34', family: 4 }] });
  assert.deepEqual(assessAddresses(['2606:4700::1111', '1.1.1.1']), {
    ok: true,
    addresses: [{ address: '1.1.1.1', family: 4 }, { address: '2606:4700::1111', family: 6 }],
  }, 'IPv4 is tried first');
  for (const addresses of [
    ['93.184.216.34', '127.0.0.1'], ['127.0.0.1', '93.184.216.34'], ['93.184.216.34', '::1'], ['93.184.216.34', '10.0.0.5'],
    ['1.1.1.1', '::ffff:192.168.0.1'], ['1.1.1.1', 'fd00::1'], ['169.254.169.254'], ['1.1.1.1', 'fe80::1%eth0'],
    ['1.1.1.1', 'not-an-address'], ['1.1.1.1', '64:ff9b::a00:1'], ['0.0.0.0'], ['100.64.1.1'],
  ]) assert.deepEqual(assessAddresses(addresses), { ok: false, reason: 'blocked_address' }, addresses.join(' + '));
  assert.deepEqual(assessAddresses([]), { ok: false, reason: 'dns_failed' });
});

test('only plain public web addresses pass URL validation', () => {
  const ok = input => {
    const checked = validateTargetUrl(input);
    assert.equal(checked.ok, true, `${input} should be accepted: ${checked.message}`);
    return checked.url;
  };
  assert.equal(ok('https://example.com/some/page?x=1#top').href, 'https://example.com/some/page?x=1', 'the fragment is dropped');
  assert.equal(ok('http://example.com').href, 'http://example.com/');
  assert.equal(ok('HTTPS://EXAMPLE.COM:443/').href, 'https://example.com/', 'an explicit default port is fine');
  assert.equal(ok('http://example.com:80/a').href, 'http://example.com/a');
  assert.equal(ok('https://sub.domain.example.co.uk/').hostname, 'sub.domain.example.co.uk');
  assert.equal(ok('https://bücher.de/').hostname, 'xn--bcher-kva.de', 'international names arrive as punycode');
  assert.equal(ok('https://пример.рф/').hostname, 'xn--e1afmkfd.xn--p1ai');
  assert.equal(ok('https://127.0.0.1.nip.io/').hostname, '127.0.0.1.nip.io', 'a name that resolves to loopback is caught at the address check, not here');

  const refused = {
    scheme: ['ftp://example.com/', 'file:///etc/passwd', 'gopher://example.com/', 'javascript:alert(1)', 'data:text/html,hi', 'ws://example.com/', 'about:blank'],
    credentials: ['https://user:pass@example.com/', 'https://user@example.com/', 'https://example.com@evil.example.org/', 'https://:pw@example.com/'],
    port: ['https://example.com:8443/', 'http://example.com:8080/', 'http://example.com:443/', 'https://example.com:80/', 'http://example.com:22/', 'https://example.com:6379/'],
    ip_literal: [
      'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://017700000001/', 'http://0x7f.1/', 'http://127.1/', 'http://0177.0.0.1/',
      'http://0/', 'http://169.254.169.254/latest/meta-data/', 'http://0xa9fea9fe/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[fd00::1]/',
      'http://[::ffff:7f00:1]/', 'http://[2001:db8::1]/', 'https://8.8.8.8/', 'https://[2606:4700:4700::1111]/', 'http://1.1.1.1./', 'http://①②⑦.0.0.1/', 'http://127。0。0。1/',
    ],
    single_label: ['http://intranet/', 'http://router/', 'https://metadata/', 'http://kubernetes/', 'http:///path'],
    private_name: [
      'http://localhost/', 'http://LOCALHOST/', 'http://foo.localhost/', 'http://printer.local/', 'http://db.internal/', 'http://metadata.google.internal/',
      'http://abcdefghijklmnop.onion/', 'http://nas.lan/', 'http://server.corp/', 'http://router.home/', 'http://gateway.home.arpa/', 'http://1.0.0.127.in-addr.arpa/',
      'http://app.test/', 'http://host.localdomain/', 'http://thing.invalid/', 'http://site.i2p/', 'http://wiki.intranet/',
    ],
    hostname: ['http://example.com./', 'http://exa_mple.com/', 'http://-example.com/', 'http://example-.com/', 'http://example.c/', `http://${'a'.repeat(64)}.com/`, `http://${'a.'.repeat(127)}com/`],
    unparseable: ['not a url', 'http://', 'https://exa mple.com/', 'http://example.com:99999/', 'http://1.2.3.4.5/', 'http://256.256.256.256/', 'http://[::1/', '//example.com/'],
    too_long: ['', `https://example.com/${'a'.repeat(2048)}`],
  };
  for (const [problem, inputs] of Object.entries(refused)) {
    for (const input of inputs) {
      const checked = validateTargetUrl(input);
      assert.equal(checked.ok, false, `${input} must be refused`);
      // 'localhost' is both single-label and a private name; either refusal is right.
      if (!(problem === 'private_name' && checked.problem === 'single_label')) assert.equal(checked.problem, problem, `${input}: ${checked.message}`);
      assert.match(checked.message, /^url: /);
    }
  }
});

test('nothing is requested for a refused address, a spent allowance, or an address that fails the DNS check', async () => {
  const session = createFetchSession();
  for (const target of ['http://127.0.0.1/', 'http://localhost/', 'https://example.com:8443/', 'file:///etc/passwd', 'http://[::1]/']) {
    assert.deepEqual(await safeFetch(session, target), { ok: false, reason: 'invalid_target', hops: [] }, target);
  }
  assert.equal(session.requestsLeft, MAX_REQUESTS, 'a refused address does not use up a request');

  // The host's addresses come from the session, so these never touch DNS or the network.
  session.hosts.set('rebind.example.com', Promise.resolve(assessAddresses(['93.184.216.34', '10.0.0.1'])));
  assert.deepEqual(await safeFetch(session, 'https://rebind.example.com/'), { ok: false, reason: 'blocked_address', hops: [] });
  session.hosts.set('gone.example.com', Promise.resolve(assessAddresses([])));
  assert.deepEqual(await safeFetch(session, 'https://gone.example.com/'), { ok: false, reason: 'dns_failed', hops: [] });

  session.requestsLeft = 0;
  assert.deepEqual(await safeFetch(session, 'https://example.com/'), { ok: false, reason: 'budget_requests', hops: [] });
  const late = createFetchSession(Date.now() - TOTAL_BUDGET_MS);
  assert.deepEqual(await safeFetch(late, 'https://example.com/'), { ok: false, reason: 'budget_time', hops: [] });
});
