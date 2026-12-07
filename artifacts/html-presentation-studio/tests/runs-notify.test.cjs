// Run Page: what is worth a notification to a run's followers, how often an agent may ask for one, and what the
// push carries (lib/db/src/schema/runs.ts). Run from the repo root:
//   node --test "artifacts/html-presentation-studio/tests/runs-notify.test.cjs"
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

const { RUN_STATUSES, RUN_NOTIFY_GAP_SECONDS, RUN_NOTIFY_TOTAL, statusChangeNotifies, agentNotifyDecision, runNoticeIsUrgent, runPushPayload } =
  load(path.resolve(__dirname, '../../../lib/db/src/schema/runs.ts'));

// ---- What triggers a notification -----------------------------------------------------------------------------

test('a status change notifies when the run starts waiting or ends, and only when it really changes', () => {
  // From a live status into each status: the full table.
  const table = Object.fromEntries(['running', 'waiting'].map(from => [from, RUN_STATUSES.filter(to => statusChangeNotifies(from, to))]));
  assert.deepEqual(table, { running: ['waiting', 'done', 'failed', 'stopped'], waiting: ['done', 'failed', 'stopped'] });
});

test('repeating a status, going back to running, or a PATCH without a status notifies nobody', () => {
  // An agent that waits re-sends "waiting" every few seconds: that is one notification, not one per call.
  assert.equal(statusChangeNotifies('waiting', 'waiting'), false);
  assert.equal(statusChangeNotifies('running', 'running'), false);
  assert.equal(statusChangeNotifies('waiting', 'running'), false, 'resuming work is not something to interrupt people for');
  assert.equal(statusChangeNotifies('running', undefined), false);
  assert.equal(statusChangeNotifies('waiting', undefined), false);
});

// ---- The agent's notify limit ---------------------------------------------------------------------------------

const NOW = new Date('2026-11-11T12:00:00.000Z');
const secondsAgo = seconds => new Date(NOW.getTime() - seconds * 1000);

test('the limits are one flagged notification a minute and thirty per run', () => {
  assert.equal(RUN_NOTIFY_GAP_SECONDS, 60);
  assert.equal(RUN_NOTIFY_TOTAL, 30);
});

test('the first flagged entry notifies; the next one has to wait out the minute', () => {
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 0, agentNotifiedAt: null }, NOW), { allowed: true });
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 1, agentNotifiedAt: secondsAgo(0) }, NOW), { allowed: false, reason: 'too_soon', retryAfterSeconds: 60 });
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 1, agentNotifiedAt: secondsAgo(20) }, NOW), { allowed: false, reason: 'too_soon', retryAfterSeconds: 40 });
  // Rounded up, and never 0 while it is still too soon.
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 1, agentNotifiedAt: secondsAgo(20.4) }, NOW), { allowed: false, reason: 'too_soon', retryAfterSeconds: 40 });
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 1, agentNotifiedAt: secondsAgo(59.999) }, NOW), { allowed: false, reason: 'too_soon', retryAfterSeconds: 1 });
  // Exactly a minute later is allowed.
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 1, agentNotifiedAt: secondsAgo(60) }, NOW), { allowed: true });
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 5, agentNotifiedAt: secondsAgo(3600) }, NOW), { allowed: true });
});

test('a server clock that is behind the one that stamped the last notification still waits a full minute', () => {
  const decision = agentNotifyDecision({ agentNotifyCount: 1, agentNotifiedAt: secondsAgo(-5) }, NOW);
  assert.deepEqual(decision, { allowed: false, reason: 'too_soon', retryAfterSeconds: 65 });
});

test('after thirty the answer is limit_reached, however long the agent waits', () => {
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 29, agentNotifiedAt: secondsAgo(61) }, NOW), { allowed: true });
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 30, agentNotifiedAt: secondsAgo(61) }, NOW), { allowed: false, reason: 'limit_reached' });
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 30, agentNotifiedAt: secondsAgo(86400) }, NOW), { allowed: false, reason: 'limit_reached' });
  // The total is reported even inside the minute: waiting would not help, so no retry time is offered.
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 30, agentNotifiedAt: secondsAgo(1) }, NOW), { allowed: false, reason: 'limit_reached' });
  assert.deepEqual(agentNotifyDecision({ agentNotifyCount: 31, agentNotifiedAt: null }, NOW), { allowed: false, reason: 'limit_reached' });
});

test('a run that uses its whole allowance sends exactly thirty, at least a minute apart', () => {
  // The server's bookkeeping, replayed: one flagged entry every 20 seconds for two hours.
  let run = { agentNotifyCount: 0, agentNotifiedAt: null };
  const sentAt = [];
  for (let second = 0; second < 7200; second += 20) {
    const now = new Date(NOW.getTime() + second * 1000);
    if (agentNotifyDecision(run, now).allowed) {
      sentAt.push(second);
      run = { agentNotifyCount: run.agentNotifyCount + 1, agentNotifiedAt: now };
    }
  }
  assert.equal(sentAt.length, 30);
  assert.ok(sentAt.every((second, index) => index === 0 || second - sentAt[index - 1] >= 60));
  assert.deepEqual(sentAt.slice(0, 3), [0, 60, 120]);
});

// ---- The payload ----------------------------------------------------------------------------------------------

const run = { id: 'aB3dE5fG7h', title: 'Migrate the billing tables' };

test('the push carries the kind, the run id and two lines of text, and nothing else', () => {
  const payload = runPushPayload({ ...run, runTokenHash: 'secret-hash', agentId: 'Ag3nT7kQ2z' }, { kind: 'status', status: 'done', summary: 'Migrated 3 tables.' });
  assert.deepEqual(payload, { kind: 'run', runId: 'aB3dE5fG7h', title: 'Done: Migrate the billing tables', body: 'Migrated 3 tables.' });
  assert.deepEqual(Object.keys(payload).sort(), ['body', 'kind', 'runId', 'title']);
  assert.ok(!JSON.stringify(payload).includes('secret-hash'));
});

test('a status change is titled with what happened and uses the summary, or says it plainly without one', () => {
  const titled = status => runPushPayload(run, { kind: 'status', status, summary: null });
  assert.deepEqual([titled('waiting').title, titled('done').title, titled('failed').title, titled('stopped').title],
    ['Waiting: Migrate the billing tables', 'Done: Migrate the billing tables', 'Failed: Migrate the billing tables', 'Stopped: Migrate the billing tables']);
  assert.equal(titled('waiting').body, 'The agent is waiting. Open the run to see what it needs.');
  assert.equal(titled('done').body, 'The run finished.');
  assert.equal(titled('failed').body, 'The run failed. Open the run to see what happened.');
  assert.equal(titled('stopped').body, 'The agent stopped the run.');
  assert.equal(runPushPayload(run, { kind: 'status', status: 'waiting', summary: 'Need a decision: drop the old column?' }).body, 'Need a decision: drop the old column?');
  // A summary of nothing but white space is no summary.
  assert.equal(runPushPayload(run, { kind: 'status', status: 'done', summary: '  \n ' }).body, 'The run finished.');
});

test('a flagged log entry is titled by its level and carries its message', () => {
  const entry = level => runPushPayload(run, { kind: 'event', level, message: 'Lock wait took 11 s; retrying.' });
  assert.deepEqual(['info', 'action', 'warn', 'error'].map(level => entry(level).title),
    ['Update: Migrate the billing tables', 'Update: Migrate the billing tables', 'Warning: Migrate the billing tables', 'Error: Migrate the billing tables']);
  assert.equal(entry('warn').body, 'Lock wait took 11 s; retrying.');
});

test('long text is cut by characters, so the payload stays small and no emoji is cut in half', () => {
  const long = runPushPayload({ id: run.id, title: 'T'.repeat(200) }, { kind: 'event', level: 'info', message: 'm'.repeat(1000) });
  assert.equal(Array.from(long.title).length, 130);
  assert.ok(long.title.startsWith('Update: TTT') && long.title.endsWith('…'));
  assert.equal(Array.from(long.body).length, 200);
  assert.ok(long.body.endsWith('…'));
  // The longest inputs the API accepts, in the widest characters: far below the 4 KB every push service takes.
  const wide = runPushPayload({ id: 'a'.repeat(32), title: '😀'.repeat(100) }, { kind: 'status', status: 'done', summary: '😀'.repeat(2000) });
  assert.ok(Buffer.byteLength(JSON.stringify(wide)) < 2000, String(Buffer.byteLength(JSON.stringify(wide))));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(wide.title + wide.body));
  // Text that fits is not touched.
  assert.equal(runPushPayload(run, { kind: 'event', level: 'info', message: 'm'.repeat(200) }).body, 'm'.repeat(200));
});

test('control characters never reach a notification; the body keeps its line breaks', () => {
  const payload = runPushPayload({ id: run.id, title: 'Line one\nline two\u0000\u001b[31m' }, { kind: 'event', level: 'info', message: ' first\r\nsecond\u0007third\tfourth ' });
  assert.equal(payload.title, 'Update: Line one line two [31m');
  assert.equal(payload.body, 'first\nsecond third fourth');
  // Markup is not interpreted or stripped: it is text, and a notification shows it as text.
  assert.equal(runPushPayload(run, { kind: 'event', level: 'info', message: '<img src=x onerror=alert(1)>' }).body, '<img src=x onerror=alert(1)>');
});

test('waiting and failed are urgent; the rest can wait for the device to wake', () => {
  const urgent = [
    { kind: 'status', status: 'waiting', summary: null }, { kind: 'status', status: 'failed', summary: null },
  ];
  const normal = [
    { kind: 'status', status: 'done', summary: null }, { kind: 'status', status: 'stopped', summary: null },
    { kind: 'event', level: 'error', message: 'x' }, { kind: 'event', level: 'info', message: 'x' },
  ];
  for (const notice of urgent) assert.equal(runNoticeIsUrgent(notice), true, JSON.stringify(notice));
  for (const notice of normal) assert.equal(runNoticeIsUrgent(notice), false, JSON.stringify(notice));
});
