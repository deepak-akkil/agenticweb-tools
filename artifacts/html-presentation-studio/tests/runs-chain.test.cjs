// Run Page: the rules that need no database (lib/db/src/schema/runs.ts): the log's hash chain and what an agent's
// PATCH may do to a run. Run from the repo root: node --test "artifacts/html-presentation-studio/tests/runs-chain.test.cjs"
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const ts = require('typescript');

// Transpiles a TypeScript source on the fly. Relative imports are loaded the same way; packages are resolved from
// the source file's own folder, as Node would (drizzle-orm is a dependency of lib/db, not of this package).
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

const rules = load(path.resolve(__dirname, '../../../lib/db/src/schema/runs.ts'));
const { RUN_GENESIS_HASH, RUN_STATUSES, canonicalJson, runEventHash, firstBrokenRunEvent, isFinalRunStatus, planRunUpdate, stepIndexProblem } = rules;

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const entry = (seq, extra = {}) => ({
  runId: 'aB3dE5fG7h', seq, level: 'info', message: `entry ${seq}`, stepIndex: null, progress: null, data: null,
  createdAt: new Date(Date.UTC(2026, 10, 11, 10, 0, seq)).toISOString(), ...extra,
});
/** Builds a log the way the server does: each entry's prevHash is the hash of the one before it. */
function chain(entries, prevHash = RUN_GENESIS_HASH) {
  return entries.map(item => {
    const chained = { ...item, prevHash, hash: runEventHash(prevHash, item) };
    prevHash = chained.hash;
    return chained;
  });
}

// ---- Canonical JSON -----------------------------------------------------------------------------------------------

test('canonical JSON sorts keys at every depth, keeps array order and uses no whitespace', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
});

test('canonical JSON writes values as JSON.stringify does', () => {
  assert.equal(canonicalJson('a "quoted"\nline é \u{1F600}'), JSON.stringify('a "quoted"\nline é \u{1F600}'));
  assert.equal(canonicalJson([1.5, -0, 1e21, true, null]), '[1.5,0,1e+21,true,null]');
  assert.equal(canonicalJson({ kept: 1, dropped: undefined }), '{"kept":1}');
  assert.equal(canonicalJson([undefined]), '[null]');
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson({}), '{}');
});

// ---- Hash chain ---------------------------------------------------------------------------------------------------

test('an entry hash is sha256(prevHash + canonical JSON of the entry), in lowercase hex', () => {
  const first = entry(1, { level: 'action', message: 'Running migration 0042', stepIndex: 1, progress: 40, data: { tables: 3 } });
  // Written out by hand, so a change to the hashed fields or their order shows up here.
  const text = '{"createdAt":"2026-11-11T10:00:01.000Z","data":{"tables":3},"level":"action","message":"Running migration 0042","progress":40,"runId":"aB3dE5fG7h","seq":1,"stepIndex":1}';
  assert.equal(runEventHash(RUN_GENESIS_HASH, first), sha256(RUN_GENESIS_HASH + text));
  assert.match(runEventHash(RUN_GENESIS_HASH, first), /^[0-9a-f]{64}$/);
  assert.equal(RUN_GENESIS_HASH, '0'.repeat(64));
});

test('the hash is pure: same input same hash, whatever the key order or extra properties', () => {
  const event = entry(3, { data: { b: [1, 2], a: 'x' } });
  const hash = runEventHash('ab'.repeat(32), event);
  assert.equal(runEventHash('ab'.repeat(32), event), hash);
  assert.equal(runEventHash('ab'.repeat(32), { ...event, data: { a: 'x', b: [1, 2] } }), hash);
  // A database row has more columns than the hash covers.
  assert.equal(runEventHash('ab'.repeat(32), { id: 99, hash: 'stale', prevHash: 'stale', ...event }), hash);
});

test('every hashed field, and prevHash, changes the hash', () => {
  const event = entry(2, { stepIndex: 0, progress: 10, data: { n: 1 } });
  const hash = runEventHash(RUN_GENESIS_HASH, event);
  const changes = { runId: 'other', seq: 3, level: 'warn', message: 'entry 2!', stepIndex: 1, progress: 11, data: { n: 2 }, createdAt: '2026-11-11T10:00:02.001Z' };
  for (const [field, value] of Object.entries(changes)) {
    assert.notEqual(runEventHash(RUN_GENESIS_HASH, { ...event, [field]: value }), hash, `${field} is covered by the hash`);
  }
  assert.notEqual(runEventHash('1'.repeat(64), event), hash);
});

test('a log built in order verifies, from the genesis hash and from the middle', () => {
  const log = chain([1, 2, 3, 4, 5].map(seq => entry(seq)));
  assert.equal(log[0].prevHash, RUN_GENESIS_HASH);
  assert.equal(log[3].prevHash, log[2].hash);
  assert.equal(firstBrokenRunEvent(log), null);
  assert.equal(firstBrokenRunEvent([]), null);
  // A later page of the same log: its first entry builds on the last hash of the page before.
  assert.equal(firstBrokenRunEvent(log.slice(2), log[1].hash), null);
  assert.equal(firstBrokenRunEvent(log.slice(2)), 3, 'a page checked against the wrong starting hash does not verify');
});

test('editing, removing, inserting or reordering an entry is evident', () => {
  const log = chain([1, 2, 3, 4, 5].map(seq => entry(seq)));
  const edited = log.map(item => (item.seq === 3 ? { ...item, message: 'something else' } : item));
  assert.equal(firstBrokenRunEvent(edited), 3);
  const editedData = log.map(item => (item.seq === 2 ? { ...item, data: { added: true } } : item));
  assert.equal(firstBrokenRunEvent(editedData), 2);

  // Rewriting one entry's own hash to match its new text breaks the link from the next entry.
  const rehashed = log.map(item => (item.seq === 3 ? { ...item, message: 'something else', hash: runEventHash(item.prevHash, { ...item, message: 'something else' }) } : item));
  assert.equal(firstBrokenRunEvent(rehashed), 4);

  assert.equal(firstBrokenRunEvent(log.filter(item => item.seq !== 3)), 4, 'a removed entry leaves a gap');
  assert.equal(firstBrokenRunEvent([log[0], log[2], log[1]]), 3, 'entries out of order');
  const inserted = [log[0], { ...entry(2, { message: 'slipped in' }), prevHash: log[0].hash, hash: 'f'.repeat(64) }, ...log.slice(1)];
  assert.equal(firstBrokenRunEvent(inserted), 2);
  // Only a renumbered copy of the tail, with every hash after the change recomputed, verifies again.
  const forged = chain([entry(1), entry(2, { message: 'slipped in' }), ...[2, 3].map(seq => entry(seq + 1, { message: `entry ${seq}` }))]);
  assert.equal(firstBrokenRunEvent(forged), null);
  assert.notEqual(forged.at(-1).hash, chain([1, 2, 3].map(seq => entry(seq))).at(-1).hash, 'but its newest hash is no longer the one a watcher kept');
});

test('entries appended one after another never share a seq or fork the chain', () => {
  // What the server does under the row lock: read the head, append, move the head.
  let head = { eventCount: 0, headHash: null };
  const log = [];
  for (let i = 0; i < 50; i++) {
    const seq = head.eventCount + 1;
    const prevHash = head.headHash ?? RUN_GENESIS_HASH;
    const item = entry(seq, { level: i % 7 === 0 ? 'action' : 'info' });
    const hash = runEventHash(prevHash, item);
    log.push({ ...item, prevHash, hash });
    head = { eventCount: seq, headHash: hash };
  }
  assert.deepEqual(log.map(item => item.seq), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(new Set(log.map(item => item.hash)).size, 50);
  assert.equal(firstBrokenRunEvent(log), null);
  assert.equal(head.headHash, log.at(-1).hash);
});

// ---- Status rules -------------------------------------------------------------------------------------------------

const NOW = new Date('2026-11-11T12:00:00.000Z');
const liveRun = (status = 'running', steps = ['Fetch', 'Transform', 'Load']) => ({ status, steps });

test('done, failed and stopped are final; running and waiting are not', () => {
  assert.deepEqual(RUN_STATUSES.filter(isFinalRunStatus), ['done', 'failed', 'stopped']);
  assert.deepEqual(RUN_STATUSES.filter(status => !isFinalRunStatus(status)), ['running', 'waiting']);
});

test('a live run may move to any status, including the one it has', () => {
  for (const from of ['running', 'waiting']) {
    for (const to of RUN_STATUSES) {
      const plan = planRunUpdate(liveRun(from), { status: to }, NOW);
      assert.equal(plan.ok, true, `${from} -> ${to}`);
      assert.equal(plan.set.status, to);
    }
  }
});

test('entering a final status stamps finishedAt; staying live does not', () => {
  for (const to of ['done', 'failed', 'stopped']) assert.equal(planRunUpdate(liveRun(), { status: to }, NOW).set.finishedAt, NOW);
  for (const to of ['running', 'waiting']) assert.equal('finishedAt' in planRunUpdate(liveRun(), { status: to }, NOW).set, false);
  assert.equal('finishedAt' in planRunUpdate(liveRun(), { progress: 100 }, NOW).set, false, 'progress 100 alone does not finish a run');
});

test('a finished run refuses every change, even an empty one or its own status', () => {
  for (const from of ['done', 'failed', 'stopped']) {
    for (const patch of [{}, { status: from }, { status: 'running' }, { progress: 50 }, { currentStep: 0 }, { summary: 'late' }]) {
      const plan = planRunUpdate(liveRun(from), patch, NOW);
      assert.equal(plan.ok, false, `${from} + ${JSON.stringify(patch)}`);
      assert.equal(plan.error, 'run_finished');
      assert.match(plan.message, new RegExp(from));
    }
  }
});

test('a PATCH sets only the fields it names, and always counts as a sign of life', () => {
  assert.deepEqual(planRunUpdate(liveRun(), {}, NOW), { ok: true, set: { lastAgentAt: NOW } });
  assert.deepEqual(planRunUpdate(liveRun(), { progress: 0 }, NOW).set, { lastAgentAt: NOW, progress: 0 });
  assert.deepEqual(planRunUpdate(liveRun(), { status: 'waiting', progress: 40, currentStep: 1, summary: 'Halfway' }, NOW).set,
    { lastAgentAt: NOW, status: 'waiting', progress: 40, currentStep: 1, summary: 'Halfway' });
  // A blank summary arrives as null and clears it.
  assert.deepEqual(planRunUpdate(liveRun(), { summary: null }, NOW).set, { lastAgentAt: NOW, summary: null });
});

test('currentStep must point at a planned step', () => {
  assert.equal(planRunUpdate(liveRun(), { currentStep: 0 }, NOW).ok, true);
  assert.equal(planRunUpdate(liveRun(), { currentStep: 2 }, NOW).ok, true);
  assert.deepEqual(planRunUpdate(liveRun(), { currentStep: 3 }, NOW), { ok: false, error: 'invalid_input', message: 'currentStep: must be between 0 and 2' });
  assert.deepEqual(planRunUpdate(liveRun('running', []), { currentStep: 0 }, NOW), { ok: false, error: 'invalid_input', message: 'currentStep: this run has no planned steps' });
  // A bad step refuses the whole PATCH: the status in the same request is not applied.
  assert.equal(planRunUpdate(liveRun(), { status: 'done', currentStep: 9 }, NOW).ok, false);
});

test('a step index is checked against the planned steps', () => {
  assert.equal(stepIndexProblem('stepIndex', 0, ['a']), null);
  assert.equal(stepIndexProblem('stepIndex', 1, ['a']), 'stepIndex: must be between 0 and 0');
  assert.equal(stepIndexProblem('stepIndex', -1, ['a', 'b']), 'stepIndex: must be between 0 and 1');
  assert.equal(stepIndexProblem('stepIndex', 0.5, ['a', 'b']), 'stepIndex: must be between 0 and 1');
  assert.equal(stepIndexProblem('stepIndex', 0, []), 'stepIndex: this run has no planned steps');
});
