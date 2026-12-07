// Run Page: the page's pure helpers (src/runs/runFormat.ts), and that the page's "Verify log" computes the same
// hashes as the server. Run from the repo root: node --test "artifacts/html-presentation-studio/tests/runs-format.test.cjs"
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');

// Transpiles a TypeScript source on the fly; packages are resolved from the source file's own folder.
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const packageRequire = createRequire(file);
  new Function('require', 'module', 'exports', compiled)(
    name => (name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : packageRequire(name)),
    module, module.exports,
  );
  return module.exports;
}

const page = load(path.resolve(__dirname, '../src/runs/runFormat.ts'));
const server = load(path.resolve(__dirname, '../../../lib/db/src/schema/runs.ts'));
const { STALE_AFTER_MS, GENESIS_HASH, ageText, agentSilenceMs, isFinalStatus, stepStates, canonicalJson, eventHash, verifyChain } = page;

const entry = (seq, extra = {}) => ({
  runId: 'aB3dE5fG7h', seq, level: 'info', message: `entry ${seq}`, stepIndex: null, progress: null, data: null,
  createdAt: new Date(Date.UTC(2026, 10, 11, 10, 0, seq)).toISOString(), ...extra,
});
function serverChain(entries) {
  let prevHash = server.RUN_GENESIS_HASH;
  return entries.map(item => {
    const chained = { ...item, prevHash, hash: server.runEventHash(prevHash, item) };
    prevHash = chained.hash;
    return chained;
  });
}

test('ages read as seconds, minutes, hours, then days', () => {
  assert.equal(ageText(0), '0 seconds');
  assert.equal(ageText(1000), '1 second');
  assert.equal(ageText(1999), '1 second');
  assert.equal(ageText(89_000), '89 seconds');
  assert.equal(ageText(90_000), '1 minute');
  assert.equal(ageText(5 * 60_000), '5 minutes');
  assert.equal(ageText(89 * 60_000), '89 minutes');
  assert.equal(ageText(90 * 60_000), '1 hour');
  assert.equal(ageText(47 * 3_600_000), '47 hours');
  assert.equal(ageText(48 * 3_600_000), '2 days');
  assert.equal(ageText(-5000), '0 seconds', 'a clock that runs behind never shows a negative age');
});

test('the agent\'s silence is measured on the server\'s clock', () => {
  const last = '2026-11-11T10:00:00.000Z';
  const at = Date.parse(last);
  assert.equal(agentSilenceMs(last, at + 30_000, 0), 30_000);
  // This device is five minutes fast: without the skew the agent would look stale.
  assert.equal(agentSilenceMs(last, at + 5 * 60_000 + 30_000, -5 * 60_000), 30_000);
  assert.ok(agentSilenceMs(last, at + 5 * 60_000 + 30_000, -5 * 60_000) < STALE_AFTER_MS);
  // Five minutes slow: the silence must not hide.
  assert.equal(agentSilenceMs(last, at - 2 * 60_000, 5 * 60_000), 3 * 60_000);
  assert.ok(agentSilenceMs(last, at - 2 * 60_000, 5 * 60_000) >= STALE_AFTER_MS);
  assert.equal(agentSilenceMs(last, at - 10_000, 0), 0);
  assert.equal(agentSilenceMs('not a date', at, 0), 0);
});

test('done, failed and stopped are the final statuses, as on the server', () => {
  for (const status of server.RUN_STATUSES) assert.equal(isFinalStatus(status), server.isFinalRunStatus(status), status);
});

test('the checklist follows currentStep and the run status', () => {
  assert.deepEqual(stepStates(3, null, 'running'), ['todo', 'todo', 'todo']);
  assert.deepEqual(stepStates(3, 0, 'running'), ['current', 'todo', 'todo']);
  assert.deepEqual(stepStates(3, 1, 'running'), ['done', 'current', 'todo']);
  assert.deepEqual(stepStates(3, 1, 'waiting'), ['done', 'current', 'todo']);
  assert.deepEqual(stepStates(3, 1, 'failed'), ['done', 'failed', 'todo']);
  assert.deepEqual(stepStates(3, 2, 'stopped'), ['done', 'done', 'stopped']);
  // A run that ended done finished its plan, wherever currentStep was left.
  assert.deepEqual(stepStates(3, 1, 'done'), ['done', 'done', 'done']);
  assert.deepEqual(stepStates(3, null, 'done'), ['done', 'done', 'done']);
  assert.deepEqual(stepStates(3, null, 'stopped'), ['todo', 'todo', 'todo']);
  assert.deepEqual(stepStates(0, null, 'running'), []);
});

test('the page hashes an entry exactly as the server does', async () => {
  assert.equal(GENESIS_HASH, server.RUN_GENESIS_HASH);
  const samples = [
    entry(1),
    entry(2, { level: 'action', message: 'Running migration 0042', stepIndex: 1, progress: 40, data: { tables: 3 } }),
    entry(3, { level: 'warn', message: 'Row counts differ by 3: wrong database?', data: { difference: 3 } }),
    entry(4, { message: 'Unicode éè 日本語 \u{1F600} "quotes" \\ back\nslash\ttab', data: { 'kéy': ['\u{1F600}', { z: null, a: [1.5, -2, 1e21, true] }], a: '' } }),
    entry(5, { level: 'error', data: { nested: { deep: { deeper: { b: 2, a: 1 } } }, list: [] } }),
  ];
  for (const sample of samples) {
    assert.equal(canonicalJson(sample), server.canonicalJson(sample));
    assert.equal(await eventHash('c3'.repeat(32), sample), server.runEventHash('c3'.repeat(32), sample), `entry ${sample.seq}`);
  }
});

test('Verify log accepts a log the server chained, after the JSON round trip the API puts it through', async () => {
  const log = serverChain([
    entry(1, { level: 'action', data: { b: 2, a: { d: 4, c: 3 } } }),
    entry(2, { level: 'warn', message: 'Row counts differ by 3. Waiting for a person.', data: { difference: 3 } }),
    entry(3, { progress: 66, stepIndex: 2 }),
  ]);
  assert.deepEqual(await verifyChain(JSON.parse(JSON.stringify(log))), { ok: true, count: 3 });
  assert.deepEqual(await verifyChain([]), { ok: true, count: 0 });
});

test('Verify log names the first entry that does not add up', async () => {
  const log = serverChain([1, 2, 3, 4].map(seq => entry(seq)));
  assert.deepEqual(await verifyChain(log.map(item => (item.seq === 2 ? { ...item, message: 'edited' } : item))), { ok: false, seq: 2 });
  assert.deepEqual(await verifyChain(log.filter(item => item.seq !== 2)), { ok: false, seq: 3 });
  assert.deepEqual(await verifyChain(log.map(item => (item.seq === 4 ? { ...item, hash: '0'.repeat(64) } : item))), { ok: false, seq: 4 });
  // The whole log is expected: one that starts later than entry 1 is not accepted as complete.
  assert.deepEqual(await verifyChain(log.slice(1)), { ok: false, seq: 2 });
});

test('this browser follows a run only while the endpoint it followed with is still its subscription', () => {
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
  assert.equal(page.isFollowing(endpoint, endpoint), true);
  // Remembered, but the browser has since been given another subscription, or has none, or permission was withdrawn.
  assert.equal(page.isFollowing(endpoint, 'https://fcm.googleapis.com/fcm/send/other'), false);
  assert.equal(page.isFollowing(endpoint, null), false);
  // Still being looked up: not following yet.
  assert.equal(page.isFollowing(endpoint, undefined), false);
  // A subscription made for something else is not a follow of this run.
  assert.equal(page.isFollowing(null, endpoint), false);
  assert.equal(page.isFollowing(null, null), false);
  assert.equal(page.isFollowing('', ''), false);
});

test('the follower count reads as people, and says nothing when nobody follows', () => {
  assert.equal(page.followerText(0), '');
  assert.equal(page.followerText(1), '1 person following');
  assert.equal(page.followerText(2), '2 people following');
  assert.equal(page.followerText(200), '200 people following');
});
