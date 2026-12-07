const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// src/checker/checkWhy.json explains, per check, why it matters to agents; the /check page shows it under each
// finding. A check added to the API without an entry would show no reason, so the two lists must match.
const why = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/checker/checkWhy.json'), 'utf8'));
const checksSource = fs.readFileSync(path.join(__dirname, '../../api-server/src/lib/siteCheck/checks.ts'), 'utf8');
// The CHECKS table: one line per check, `"page-status": { group: "crawl", label: ..., weight: ... }`.
const checkIds = [...checksSource.matchAll(/^\s+"?([a-z0-9-]+)"?: \{ group: "/gm)].map(match => match[1]);

test('every check the API can return has a reason, and every reason belongs to a check', () => {
  assert.ok(checkIds.length > 30, `found only ${checkIds.length} checks in checks.ts; has its layout changed?`);
  assert.deepEqual(checkIds.filter(id => !(id in why)), [], 'checks with no entry in checkWhy.json');
  assert.deepEqual(Object.keys(why).filter(id => !checkIds.includes(id)), [], 'entries in checkWhy.json for checks that no longer exist');
});

test('each reason is one short plain sentence or two', () => {
  for (const [id, text] of Object.entries(why)) {
    assert.equal(typeof text, 'string', id);
    assert.ok(text.length >= 40 && text.length <= 220, `${id}: ${text.length} characters`);
    assert.doesNotMatch(text, /[<>]{2}|\n/, id);
  }
});
