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
const { AI_CRAWLERS, readRobotsPolicy, parseContentUsageHeader, likelyMisspelledCrawler } = load(path.join(dir, 'robotsPolicy.ts'));

const codes = text => readRobotsPolicy(text).lint.map(item => item.code);
const lintOf = (text, code) => readRobotsPolicy(text).lint.filter(item => item.code === code);

test('the AI crawler list is a full snapshot with unique product tokens and valid purposes', () => {
  assert.ok(AI_CRAWLERS.length >= 150, `only ${AI_CRAWLERS.length} crawlers`);
  const purposes = new Set(['training', 'search', 'assistant', 'archive', 'data', 'other']);
  const tokens = new Set();
  for (const crawler of AI_CRAWLERS) {
    assert.ok(crawler.name && crawler.operator, JSON.stringify(crawler));
    assert.ok(purposes.has(crawler.purpose), crawler.name);
    const token = crawler.name.toLowerCase().match(/^[a-z0-9_-]+/)[0];
    assert.ok(!tokens.has(token), `duplicate token ${token}`);
    tokens.add(token);
  }
  const byName = Object.fromEntries(AI_CRAWLERS.map(crawler => [crawler.name, crawler]));
  assert.deepEqual(byName.GPTBot, { name: 'GPTBot', operator: 'OpenAI', purpose: 'training' });
  assert.equal(byName['OAI-SearchBot'].purpose, 'search');
  assert.equal(byName['ChatGPT-User'].purpose, 'assistant');
  assert.equal(byName.ClaudeBot.operator, 'Anthropic');
  assert.equal(byName.CCBot.operator, 'Common Crawl');
  assert.equal(byName['Google-Extended'].purpose, 'training');
});

const publisher = `# robots.txt for www.bignews.example
# AI training crawlers are not welcome.

User-agent: *
Disallow: /search
Disallow: /account/
Allow: /

User-agent: GPTBot
User-agent: ClaudeBot
User-agent: CCBot
Disallow: /

User-agent: Google-Extended
Disallow: /

User-agent: OAI-SearchBot
User-agent: ChatGPT-User
Allow: /
Disallow: /account/

User-agent: PerplexityBot
Disallow: /
Allow: /news/

User-agent: Googlebot
Allow: /

Sitemap: https://www.bignews.example/sitemap.xml
Sitemap: https://www.bignews.example/news-sitemap.xml
`;

test('a big publisher robots.txt: training crawlers blocked, search crawlers allowed', () => {
  const policy = readRobotsPolicy(publisher);
  assert.deepEqual(policy.aiCrawlersNamed, ['GPTBot', 'ClaudeBot', 'CCBot', 'Google-Extended', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot']);
  assert.deepEqual(policy.aiCrawlersBlocked, ['GPTBot', 'ClaudeBot', 'CCBot', 'Google-Extended', 'PerplexityBot'], 'an Allow for /news/ does not re-open /');
  assert.deepEqual(policy.aiCrawlersAllowed, ['OAI-SearchBot', 'ChatGPT-User']);
  assert.equal(policy.anyCrawlerNamed, true);
  assert.equal(policy.wildcardBlocksAll, false);
  assert.deepEqual(policy.lint, []);
  assert.deepEqual([policy.contentSignals, policy.contentUsage, policy.licenses], [[], [], []]);
});

test('a site closed to everyone, and a site naming no crawlers', () => {
  const closed = readRobotsPolicy('User-agent: *\nDisallow: /\n');
  assert.equal(closed.wildcardBlocksAll, true);
  assert.equal(closed.anyCrawlerNamed, false);
  assert.deepEqual(closed.aiCrawlersNamed, []);
  assert.equal(readRobotsPolicy('User-agent: *\nDisallow: /\nAllow: /$\n').wildcardBlocksAll, false, 'Allow: /$ re-opens the home page');
  const open = readRobotsPolicy('User-agent: *\nDisallow:\n');
  assert.equal(open.wildcardBlocksAll, false);
  assert.equal(readRobotsPolicy('').wildcardBlocksAll, false);
  assert.deepEqual(readRobotsPolicy('').lint, []);
});

test('a non-AI crawler counts as named, and an empty own group leaves an AI crawler allowed', () => {
  const policy = readRobotsPolicy('User-agent: Googlebot\nDisallow: /private\n\nUser-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /tmp\n');
  assert.equal(policy.anyCrawlerNamed, true);
  assert.deepEqual(policy.aiCrawlersNamed, ['GPTBot']);
  assert.deepEqual(policy.aiCrawlersAllowed, ['GPTBot'], 'its own group replaces the closed * group');
  assert.equal(policy.wildcardBlocksAll, true);
});

test('crawler names match case-insensitively, with versions and comments after the product token', () => {
  const policy = readRobotsPolicy('user-agent: gptbot/1.1 (+https://openai.com/gptbot)\nUSER-AGENT: CLAUDEBOT # Anthropic\nuser-agent: Meta-ExternalAgent\ndisallow: /\n');
  assert.deepEqual(policy.aiCrawlersNamed, ['GPTBot', 'ClaudeBot', 'meta-externalagent']);
  assert.deepEqual(policy.aiCrawlersBlocked, ['GPTBot', 'ClaudeBot', 'meta-externalagent']);
  assert.deepEqual(readRobotsPolicy('User-agent: MistralAI-User/1.0\nUser-agent: iaskspider/2.0\nDisallow: /').aiCrawlersBlocked, ['MistralAI-User', 'iaskspider']);
  assert.deepEqual(readRobotsPolicy('User-agent: ChatGPT Agent\nDisallow: /').aiCrawlersNamed, ['ChatGPT Agent'], 'multi-word names from the list match');
  assert.deepEqual(codes('User-agent: Claudebot \nDisallow: /'), [], 'a difference of case or spacing is not a typo');
});

const cloudflare = `# As a condition of accessing this website, you agree to abide by the following content signals:
# (a)  If a content-signal = yes, you may collect content for the corresponding use.
# (b)  If a content-signal = no, you may not collect content for the corresponding use.
# ...

# BEGIN Cloudflare Managed content

User-Agent: *
Content-signal: search=yes, ai-train=no
Allow: /

User-agent: Amazonbot
Disallow: /

User-agent: Applebot-Extended
Disallow: /

User-agent: Bytespider
Disallow: /

User-agent: CCBot
Disallow: /

User-agent: ClaudeBot
Disallow: /

User-agent: Google-Extended
Disallow: /

User-agent: GPTBot
Disallow: /

User-agent: meta-externalagent
Disallow: /

# END Cloudflare Managed Content
`;

test('the Cloudflare managed robots.txt: Content-Signal in the * group, eight training crawlers blocked', () => {
  const policy = readRobotsPolicy(cloudflare);
  assert.deepEqual(policy.contentSignals, [{ line: 9, text: 'Content-signal: search=yes, ai-train=no', scope: '*', values: { search: 'yes', 'ai-train': 'no' }, problems: [] }]);
  assert.deepEqual(policy.aiCrawlersBlocked, ['Amazonbot', 'Applebot-Extended', 'Bytespider', 'CCBot', 'ClaudeBot', 'Google-Extended', 'GPTBot', 'meta-externalagent']);
  assert.deepEqual(policy.aiCrawlersAllowed, []);
  assert.deepEqual(policy.lint, []);
});

test('Content-Signal problems: unknown keys, values other than yes/no, global placement, case', () => {
  const policy = readRobotsPolicy('Content-Signal: Search=YES, ai-input=maybe, ai-training=no, use=reference\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nContent-Signal: ai-train=no\nDisallow: /x');
  const [global, grouped] = policy.contentSignals;
  assert.equal(global.scope, 'global');
  assert.deepEqual(global.values, { search: 'yes', 'ai-input': 'maybe', 'ai-training': 'no', use: 'reference' });
  assert.equal(global.problems.length, 4);
  assert.match(global.problems.join(' | '), /"maybe"; only yes or no/);
  assert.match(global.problems.join(' | '), /"ai-training" is not one of the three signals/);
  assert.match(global.problems.join(' | '), /"use" is not one of the three signals/);
  assert.match(global.problems.join(' | '), /"reference"; only yes or no/);
  assert.equal(grouped.scope, 'GPTBot, ClaudeBot');
  assert.deepEqual(grouped.problems, []);
  assert.match(readRobotsPolicy('User-agent: *\nContent-Signal:\n').contentSignals[0].problems[0], /no signals/);
  assert.match(readRobotsPolicy('User-agent: *\nContent-Signal: ai-train\n').contentSignals[0].problems[0], /no value/);
});

test('an AIPREF Content-Usage line in robots.txt, with and without a path', () => {
  const policy = readRobotsPolicy('User-Agent: *\nAllow: /\nDisallow: /never/\nContent-Usage: train-ai=n\nContent-Usage: /ai-ok/ train-ai=y\n\nUser-Agent: ExampleBot\nAllow: /\nContent-Usage: train-ai=y, search=y, ai-use=n\n');
  assert.deepEqual(policy.contentUsage.map(entry => [entry.line, entry.scope, entry.values, entry.problems]), [
    [4, '*', { 'train-ai': 'n' }, []],
    [5, '*', { 'train-ai': 'y' }, []],
    [9, 'ExampleBot', { 'train-ai': 'y', search: 'y', 'ai-use': 'n' }, []],
  ]);
  assert.deepEqual(policy.lint, []);
  const outside = readRobotsPolicy('Content-Usage: train-ai=n\nUser-agent: *\nDisallow:').contentUsage[0];
  assert.equal(outside.scope, 'global');
  assert.match(outside.problems[0], /outside any User-agent group/);
});

test('the Content-Usage header is read as a structured dictionary and checked against the current vocabulary', () => {
  assert.deepEqual(parseContentUsageHeader('train-ai=n'), { values: { 'train-ai': 'n' }, problems: [] });
  assert.deepEqual(parseContentUsageHeader('train-ai=y, search=n;reason="x, y"'), { values: { 'train-ai': 'y', search: 'n' }, problems: [] }, 'parameters, even quoted ones with commas, are ignored');
  const legacy = parseContentUsageHeader('bots=n, train-genai=n');
  assert.equal(legacy.problems.length, 2);
  assert.match(legacy.problems[0], /earlier AIPREF draft/);
  assert.match(parseContentUsageHeader('train-ai=no').problems[0], /only y or n/);
  assert.match(parseContentUsageHeader('Train-AI=n').problems[0], /capital letters/);
  assert.match(parseContentUsageHeader('foo=y').problems[0], /not in the AIPREF vocabulary/);
  assert.match(parseContentUsageHeader('train-ai').problems.join(' '), /no value/);
  assert.match(parseContentUsageHeader('train-ai=n, train-ai=y').problems[0], /more than once/);
  assert.equal(parseContentUsageHeader('train-ai=n, train-ai=y').values['train-ai'], 'y', 'the last value counts');
  assert.match(parseContentUsageHeader('train-ai=n,,search=y').problems[0], /empty entry/);
  assert.match(parseContentUsageHeader('').problems[0], /no preferences/);
  assert.match(parseContentUsageHeader('train-ai = n').problems[0], /spaces around/);
  assert.deepEqual(parseContentUsageHeader('__proto__=y').values, {}, 'an invalid key is not stored');
});

test('RSL License lines are collected, global or in a group, and cut to 300 characters', () => {
  const policy = readRobotsPolicy(`License: https://example.com/license.xml\nUser-agent: *\nDisallow: /private/\nLicense: https://example.com/ai-license.xml # for AI\nLicense: https://example.com/${'x'.repeat(400)}\nLicense:\n`);
  assert.deepEqual(policy.licenses.slice(0, 2), ['https://example.com/license.xml', 'https://example.com/ai-license.xml']);
  assert.equal(policy.licenses.length, 3);
  assert.equal(policy.licenses[2].length, 300);
  assert.deepEqual(policy.lint, [], 'License is a known directive');
});

test('lint: a line missing its colon', () => {
  const found = lintOf('User-agent: *\nDisallow /admin\nDisallow /a:b\njust words\n', 'missing-colon');
  assert.deepEqual(found.map(item => [item.line, item.severity, item.text]), [[2, 'error', 'Disallow /admin'], [3, 'error', 'Disallow /a:b'], [4, 'error', 'just words']]);
  assert.match(found[0].message, /no colon after "Disallow"/);
});

test('lint: a rule before any User-agent line', () => {
  const found = lintOf('Disallow: /admin\nAllow: /\nUser-agent: *\nDisallow: /x\n', 'rule-before-agent');
  assert.deepEqual(found.map(item => [item.line, item.severity]), [[1, 'error'], [2, 'error']]);
  assert.deepEqual(codes('Sitemap: https://a.example/s.xml\nContent-Signal: search=yes\nLicense: https://a.example/l.xml\nUser-agent: *\nDisallow:'), [], 'non-group lines before the first group are fine');
});

test('lint: a group that allows and disallows the same path', () => {
  const found = lintOf('User-agent: *\nDisallow: /a\nAllow: /a\nAllow: /b\nDisallow: /c\n\nUser-agent: GPTBot\nAllow: /c\n', 'allow-disallow-same-path');
  assert.deepEqual(found.map(item => [item.line, item.severity]), [[3, 'warning']], 'only within one group');
});

test('lint: a misspelled crawler name', () => {
  const found = lintOf('User-agent: GTPBot\nUser-agent: Claud-Bot\nUser-agent: Google-Extnded\nUser-agent: SomeRandomBot\nDisallow: /\n', 'misspelled-agent');
  assert.deepEqual(found.map(item => item.line), [1, 2, 3]);
  assert.match(found[0].message, /misspelling of "GPTBot"/);
  assert.match(found[1].message, /"ClaudeBot"/);
  assert.match(found[2].message, /"Google-Extended"/);
  assert.deepEqual(readRobotsPolicy('User-agent: GTPBot\nDisallow: /').aiCrawlersNamed, [], 'a misspelled name blocks no one');
});

test('the misspelling detector: positives, negatives and known crawlers', () => {
  assert.equal(likelyMisspelledCrawler('GTPBot'), 'GPTBot');
  assert.equal(likelyMisspelledCrawler('ClaudeBto'), 'ClaudeBot');
  assert.equal(likelyMisspelledCrawler('ChatGPT-Usr'), 'ChatGPT-User');
  assert.equal(likelyMisspelledCrawler('PerplexityBt/1.0'), 'PerplexityBot');
  assert.equal(likelyMisspelledCrawler('Applebot-Extnded'), 'Applebot-Extended');
  assert.equal(likelyMisspelledCrawler('Bytespidr'), 'Bytespider');
  for (const token of ['GPTBot', 'gptbot', 'Claudebot ', 'GPTBot/1.1', 'CCBot', 'Googlebot', 'bingbot', 'Applebot', 'Yandex', 'Baiduspider', 'DuckDuckBot',
    'Slurp', 'facebookexternalhit', 'Twitterbot', 'AmazonAdBot', 'AhrefsBot', 'SemrushBot', 'MJ12bot', 'Mediapartners-Google', 'AdsBot-Google',
    'Googlebot-Image', 'Mozilla', '*', 'GPT', 'SomeRandomBot', 'anthropic', 'Perplexity', '']) {
    assert.equal(likelyMisspelledCrawler(token), null, token);
  }
  assert.equal(likelyMisspelledCrawler('GPTBott'), 'GPTBot');
  assert.equal(likelyMisspelledCrawler('GPTBottt'), null, 'a short token two edits away is not a match');
  assert.equal(likelyMisspelledCrawler('Google-Extnded'), 'Google-Extended', 'longer tokens allow two edits');
});

test('lint: relative or empty Sitemap values', () => {
  const found = lintOf('Sitemap: /sitemap.xml\nSitemap: sitemap.xml\nSitemap: https://a.example/s.xml\nSitemap: HTTP://A.EXAMPLE/s.xml\nSitemap:\n', 'relative-sitemap');
  assert.deepEqual(found.map(item => item.line), [1, 2, 5]);
  assert.match(found[2].message, /empty/);
});

test('lint: an empty User-agent line', () => {
  const found = lintOf('User-agent:\nDisallow: /\n', 'empty-agent');
  assert.deepEqual(found.map(item => [item.line, item.severity]), [[1, 'warning']]);
});

test('lint: unknown directives are reported, but only the first five; non-standard spellings are noted', () => {
  const text = ['User-agent: *', 'Crawl-delay: 10', 'Host: example.com', 'Clean-param: ref /', 'Noindex: /x',
    ...Array.from({ length: 8 }, (_, i) => `X-Thing-${i}: 1`), 'Disallow: /'].join('\n');
  const found = lintOf(text, 'unknown-directive');
  assert.equal(found.length, 5);
  assert.deepEqual([found[0].line, found[0].severity], [6, 'info']);
  const alias = lintOf('Useragent: *\nDissallow: /x\n', 'unknown-directive');
  assert.equal(alias.length, 2);
  assert.match(alias[1].message, /standard spelling of Disallow/);
  assert.match(lintOf('User-agent: *\n: oops\n', 'unknown-directive')[0].message, /nothing before its colon/);
});

test('lint: an HTML page served as robots.txt', () => {
  const policy = readRobotsPolicy('<!DOCTYPE html><html><head><title>Not found</title></head><body>User-agent: *</body></html>');
  assert.deepEqual(policy.lint.map(item => [item.code, item.severity, item.line]), [['html-body', 'error', null]]);
  assert.deepEqual(policy.aiCrawlersNamed, []);
});

test('lint: a byte-order mark and undecodable characters', () => {
  const bom = readRobotsPolicy(`${String.fromCharCode(0xfeff)}User-agent: GPTBot\nDisallow: /\n`);
  assert.deepEqual(bom.lint.map(item => [item.code, item.severity, item.line]), [['bom-or-encoding', 'info', 1]]);
  assert.deepEqual(bom.aiCrawlersBlocked, ['GPTBot'], 'the BOM does not hide the first line');
  const broken = lintOf('User-agent: *\nDisallow: /caf�\nDisallow: /�\n', 'bom-or-encoding');
  assert.deepEqual(broken.map(item => [item.line, item.severity]), [[2, 'warning']], 'reported once');
});

test('lint: a file over 500 KiB, ordered most severe first, capped at 50', () => {
  const big = `User-agent: *\n${'Disallow: /some/long/path/segment/that/repeats\n'.repeat(12000)}`;
  assert.deepEqual(codes(big), ['too-large']);
  const messy = ['Disallow: /early', ...Array.from({ length: 80 }, (_, i) => `Bad line ${i}`), 'User-agent: GTPBot', 'Sitemap: /s.xml', 'Foo: bar'].join('\n');
  const lint = readRobotsPolicy(messy).lint;
  assert.equal(lint.length, 50);
  assert.deepEqual([lint[0].code, lint[0].line], ['rule-before-agent', 1]);
  assert.ok(lint.every(item => item.severity === 'error'));
  const ordered = readRobotsPolicy('Foo: bar\nSitemap: /s.xml\nDisallow /x\n').lint.map(item => item.code);
  assert.deepEqual(ordered, ['missing-colon', 'relative-sitemap', 'unknown-directive']);
});

test('quoted text is a short single-line excerpt', () => {
  const [item] = lintOf(`Sitemap: /${'x'.repeat(500)}`, 'relative-sitemap');
  assert.ok(item.text.length <= 160);
  assert.ok(!/[\r\n]/.test(item.text));
});

test('large and hostile files stay fast', () => {
  const started = Date.now();
  readRobotsPolicy(Array.from({ length: 20000 }, (_, i) => `User-agent: Bot${i}xyzzyabc\nDisallow: /${i}`).join('\n'));
  readRobotsPolicy(`User-agent: ${'a'.repeat(1_500_000)}`);
  readRobotsPolicy(`Content-Usage: ${'train-ai=n, '.repeat(100000)}`);
  readRobotsPolicy(`User-agent: *\n${'Disallow: /*a*a*a*a\nAllow: /*a*a*a*a\n'.repeat(10000)}`);
  readRobotsPolicy('\n'.repeat(1_500_000));
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});
