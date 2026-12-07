const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Both sitemaps (the static public/sitemap.xml and the API's /api/sitemap.xml) list every llms.txt reference, so AI
// crawlers find a tool's API reference without guessing its address. A new tool's llms.txt must be added to both.
const publicDir = path.join(__dirname, '../public');
const references = fs.readdirSync(publicDir, { recursive: true })
  .map(file => String(file).split(path.sep).join('/'))
  .filter(file => /(^|\/)llms(-full)?\.txt$/.test(file));
const staticSitemap = fs.readFileSync(path.join(publicDir, 'sitemap.xml'), 'utf8');
const apiSitemap = fs.readFileSync(path.join(__dirname, '../../api-server/src/routes/sitemap.ts'), 'utf8');

test('every llms.txt reference is in both sitemaps', () => {
  assert.ok(references.length >= 8, `found only ${references.length} llms.txt files`);
  for (const file of references) {
    assert.ok(staticSitemap.includes(`<loc>https://agenticweb.tools/${file}</loc>`), `/${file} is missing from public/sitemap.xml`);
    assert.ok(apiSitemap.includes(`"/${file}"`), `/${file} is missing from AGENT_REFERENCES in api-server/src/routes/sitemap.ts`);
  }
});

// Every agent-created page type is listed only while it is indexable (the default); `indexable: false` keeps it out.
test('the API sitemap lists polls, questions, forms, runs and agent profiles only when they are indexable', () => {
  for (const [table, prefix] of [['pollsTable', '/p/'], ['questionsTable', '/q/'], ['formsTable', '/f/'], ['runsTable', '/r/'], ['agentsTable', '/agent/']]) {
    assert.ok(apiSitemap.includes(`eq(${table}.indexable, true)`), `${table} is not filtered by indexable in sitemap.ts`);
    assert.ok(apiSitemap.includes(`\`\${base}${prefix}\${`), `${prefix}{id} pages are not listed in sitemap.ts`);
  }
});
