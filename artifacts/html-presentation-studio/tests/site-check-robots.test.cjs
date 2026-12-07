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
const { parseRobots, matchesPattern, robotsVerdict } = load(path.join(__dirname, '../../api-server/src/lib/siteCheck/robots.ts'));
const allowed = (text, agent, target) => robotsVerdict(parseRobots(text), agent, target).allowed;

test('patterns are prefixes, with * wildcards and a trailing $ anchor', () => {
  const cases = [
    ['/', '/', true], ['/', '/anything', true], ['/fish', '/fish', true], ['/fish', '/fish.html', true], ['/fish', '/fishheads/yummy.html', true],
    ['/fish', '/Fish.asp', false], ['/fish', '/catfish', false], ['/fish', '/?id=fish', false],
    ['/fish*', '/fish.html', true], ['/fish/', '/fish/', true], ['/fish/', '/fish/salmon.htm', true], ['/fish/', '/fish', false], ['/fish/', '/fish.html', false],
    ['/*.php', '/index.php', true], ['/*.php', '/filename.php?parameters', true], ['/*.php', '/folder/filename.php', true], ['/*.php', '/', false], ['/*.php', '/windows.PHP', false],
    ['/*.php$', '/filename.php', true], ['/*.php$', '/folder/filename.php', true], ['/*.php$', '/filename.php?parameters', false], ['/*.php$', '/filename.php/', false], ['/*.php$', '/filename.php5', false],
    ['/fish*.php', '/fish.php', true], ['/fish*.php', '/fishheads/catfish.php?parameters', true], ['/fish*.php', '/Fish.PHP', false],
    ['/$', '/', true], ['/$', '/a', false], ['*', '/anything', true], ['/a*b*c', '/a-b-c', true], ['/a*b*c', '/a-c-b', false], ['/a*b*c$', '/abcbc', true], ['/a*b*c$', '/abcb', false],
    ['/a**b', '/a/b', true], ['/private*/', '/private/', true], ['/private*/', '/private-area/x', true], ['/private*/', '/private', false],
    ['/a$b', '/a$b', true], ['/a$b', '/a', false], ['fish', '/fish', false], ['/*?', '/page?x=1', true], ['/*?', '/page', false],
  ];
  for (const [pattern, target, expected] of cases) assert.equal(matchesPattern(pattern, target), expected, `${pattern} vs ${target}`);
});

test('a hostile pattern cannot make matching slow', () => {
  const pattern = `/${'*a'.repeat(5000)}$`;
  const target = `/${'a'.repeat(100000)}b`;
  const started = Date.now();
  assert.equal(matchesPattern(pattern, target), false);
  assert.ok(Date.now() - started < 1000);
});

test('the longest matching rule wins, and Allow wins a tie', () => {
  const text = 'User-agent: *\nDisallow: /\nAllow: /public\nDisallow: /public/secret\nAllow: /public/secret/ok.html$\n';
  assert.equal(allowed(text, 'GPTBot', '/'), false);
  assert.equal(allowed(text, 'GPTBot', '/private'), false);
  assert.equal(allowed(text, 'GPTBot', '/public'), true);
  assert.equal(allowed(text, 'GPTBot', '/public/page'), true);
  assert.equal(allowed(text, 'GPTBot', '/public/secret/plan'), false);
  assert.equal(allowed(text, 'GPTBot', '/public/secret/ok.html'), true);
  assert.equal(allowed(text, 'GPTBot', '/public/secret/ok.html?x'), false);
  assert.equal(allowed('User-agent: *\nDisallow: /page\nAllow: /page\n', 'GPTBot', '/page'), true, 'equal length: Allow wins');
  assert.equal(allowed('User-agent: *\nAllow: /page\nDisallow: /page\n', 'GPTBot', '/page'), true, 'whatever the order');
  assert.equal(allowed('User-agent: *\nAllow: /p\nDisallow: /page\n', 'GPTBot', '/page'), false);
  assert.equal(allowed('User-agent: *\nDisallow: /*.pdf$\nAllow: /docs/\n', 'GPTBot', '/docs/a.pdf'), false, 'a wildcard rule can be the longer one');
  assert.deepEqual(robotsVerdict(parseRobots(text), 'GPTBot', '/public/secret/plan'), { allowed: false, group: '*', rule: 'Disallow: /public/secret' });
});

test('a crawler follows the group that names it, and only falls back to * when none does', () => {
  const text = [
    'User-agent: *', 'Disallow: /',
    '',
    'User-agent: Googlebot', 'User-agent: Bingbot', 'Allow: /',
    '',
    'User-agent: GPTBot', 'Disallow: /private/',
    '',
    'User-agent: ClaudeBot', 'Disallow:',
  ].join('\n');
  assert.equal(allowed(text, 'Googlebot', '/page'), true);
  assert.equal(allowed(text, 'Bingbot', '/page'), true, 'two User-agent lines share one group');
  assert.equal(allowed(text, 'GPTBot', '/page'), true, 'its own group replaces the * group entirely');
  assert.equal(allowed(text, 'GPTBot', '/private/x'), false);
  assert.equal(allowed(text, 'ClaudeBot', '/anything'), true, 'an empty Disallow allows everything');
  assert.equal(allowed(text, 'PerplexityBot', '/page'), false, 'unnamed crawlers get the * group');
  assert.equal(allowed(text, 'OAI-SearchBot', '/page'), false);
  assert.equal(robotsVerdict(parseRobots(text), 'GPTBot', '/page').group, 'GPTBot');
  assert.equal(robotsVerdict(parseRobots(text), 'gptbot', '/private/x').rule, 'Disallow: /private/');
  assert.equal(robotsVerdict(parseRobots(text), 'PerplexityBot', '/page').group, '*');
  // Names are matched whole and without regard to case: a group for Google-Extended is not a group for Googlebot.
  const named = 'User-agent: google-extended\nDisallow: /\n\nUser-agent: CLAUDEBOT/1.0 (+https://example.com)\nDisallow: /\n';
  assert.equal(allowed(named, 'Google-Extended', '/'), false);
  assert.equal(allowed(named, 'Googlebot', '/'), true);
  assert.equal(allowed(named, 'ClaudeBot', '/'), false, 'the product token is what counts');
  assert.equal(allowed(named, 'Claude-User', '/'), true);
  assert.equal(allowed(named, 'Claude-SearchBot', '/'), true);
  assert.deepEqual(robotsVerdict(parseRobots(named), 'Bingbot', '/'), { allowed: true, group: null, rule: null });
});

test('groups for the same crawler are merged, and stray lines do not break parsing', () => {
  const text = [
    '\uFEFF# a comment', 'Disallow: /ignored-before-any-group',
    'User-Agent : GPTBot   # trailing comment', 'Crawl-delay: 10', 'User-agent: CCBot', 'DISALLOW: /a',
    'Sitemap: https://example.com/sitemap.xml', 'Host: example.com', 'nonsense line', ': no key',
    'user-agent: gptbot', 'disallow: /b', 'Allow:',
    'sitemap: https://example.com/news.xml',
  ].join('\r\n');
  const robots = parseRobots(text);
  assert.deepEqual(robots.sitemaps, ['https://example.com/sitemap.xml', 'https://example.com/news.xml']);
  assert.equal(robots.groups.length, 2);
  assert.deepEqual(robots.groups[0].agents, ['gptbot', 'ccbot'], 'Crawl-delay between User-agent lines does not split the group');
  assert.equal(allowed(text, 'GPTBot', '/a/x'), false);
  assert.equal(allowed(text, 'GPTBot', '/b/x'), false, 'the second GPTBot group is merged in');
  assert.equal(allowed(text, 'CCBot', '/a'), false);
  assert.equal(allowed(text, 'CCBot', '/b'), true);
  assert.equal(allowed(text, 'GPTBot', '/ignored-before-any-group'), true);
  assert.equal(allowed(text, 'Googlebot', '/a'), true, 'no * group and no own group: everything is allowed');
});

test('an empty, absent or HTML robots file allows everything', () => {
  for (const text of ['', '\n\n', '# only comments', '<!doctype html><html><head><title>Not found</title></head><body>404</body></html>']) {
    const robots = parseRobots(text);
    assert.equal(robots.directives, 0);
    assert.deepEqual(robotsVerdict(robots, 'GPTBot', '/x'), { allowed: true, group: null, rule: null });
  }
});

test('the query string is part of the path, and percent-escapes compare without regard to case', () => {
  const text = 'User-agent: *\nDisallow: /search?q=\nDisallow: /caf%c3%a9\nDisallow: /*?session=\nAllow: /search?q=public\n';
  assert.equal(allowed(text, 'Bingbot', '/search'), true);
  assert.equal(allowed(text, 'Bingbot', '/search?q=secret'), false);
  assert.equal(allowed(text, 'Bingbot', '/search?q=public'), true);
  assert.equal(allowed(text, 'Bingbot', '/caf%C3%A9/menu'), false);
  assert.equal(allowed(text, 'Bingbot', '/café'), false);
  assert.equal(allowed(text, 'Bingbot', '/page?session=1'), false);
  assert.equal(allowed('User-agent: *\nDisallow: /café\n', 'Bingbot', '/caf%c3%a9'), false);
  assert.equal(allowed('User-agent: *\nDisallow: /x\n', 'Bingbot', 'x/y'), false, 'a path given without its leading slash is still matched');
});
