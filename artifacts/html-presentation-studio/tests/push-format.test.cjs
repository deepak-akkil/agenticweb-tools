const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Web Push, browser side: the pure helpers in src/site/pushFormat.ts and the service worker public/push-sw.js
// (run here against a fake `self`).
const moduleOutput = { exports: {} };
new Function('module', 'exports', 'require', ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/site/pushFormat.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(moduleOutput, moduleOutput.exports, require);
const { sameBytes, systemNotificationHelp, urlBase64ToBytes } = moduleOutput.exports;

test('the VAPID key is decoded from base64url and compared byte for byte', () => {
  const key = Buffer.from(Array.from({ length: 65 }, (_, index) => (index * 37 + 251) % 256));
  const decoded = urlBase64ToBytes(key.toString('base64url'));
  assert.ok(decoded instanceof Uint8Array);
  assert.deepEqual(Array.from(decoded), Array.from(key));
  assert.deepEqual(Array.from(urlBase64ToBytes('-_-_')), [251, 255, 191]);
  assert.equal(sameBytes(decoded.buffer, new Uint8Array(key)), true);
  assert.equal(sameBytes(new Uint8Array(key), decoded), true);
  assert.equal(sameBytes(new Uint8Array(key.subarray(1)), decoded), false);
  assert.equal(sameBytes(new Uint8Array(65), decoded), false);
  assert.equal(sameBytes(null, decoded), false);
});

test('hidden-notification help names the browser and the system setting to change', () => {
  const windowsChrome = systemNotificationHelp('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36');
  assert.equal(windowsChrome.system, 'Windows');
  assert.equal(windowsChrome.browser, 'Google Chrome');
  assert.match(windowsChrome.steps.join(' '), /System, then Notifications/);
  assert.match(windowsChrome.steps.join(' '), /find Google Chrome in the list of apps/);
  // Edge and Opera carry "Chrome" in their user agent too: the more specific name wins.
  assert.equal(systemNotificationHelp('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0').browser, 'Microsoft Edge');
  assert.equal(systemNotificationHelp('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36 OPR/120.0.0.0').browser, 'Opera');
  const macSafari = systemNotificationHelp('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15');
  assert.deepEqual([macSafari.system, macSafari.browser], ['macOS', 'Safari']);
  // An iPad says it is a Mac; touch points tell them apart.
  assert.equal(systemNotificationHelp('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 5).system, 'iOS');
  assert.equal(systemNotificationHelp('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36').system, 'Android');
  const firefoxLinux = systemNotificationHelp('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0');
  assert.deepEqual([firefoxLinux.system, firefoxLinux.browser], ['your system', 'Firefox']);
  assert.ok(systemNotificationHelp('').steps.length >= 2);
});

// --- The service worker -----------------------------------------------------------------------------------------

function loadWorker({ scope = 'https://agenticweb.tools/', openClients = [] } = {}) {
  const handlers = {};
  const shown = [];
  const opened = [];
  const self = {
    location: new URL('push-sw.js', scope),
    registration: { scope, showNotification: async (title, options) => { shown.push({ title, options }); } },
    clients: {
      claim: async () => {},
      matchAll: async () => openClients,
      openWindow: async url => { opened.push(url); },
    },
    skipWaiting: () => {},
    addEventListener: (type, handler) => { handlers[type] = handler; },
  };
  new Function('self', fs.readFileSync(path.join(__dirname, '../public/push-sw.js'), 'utf8'))(self);
  const dispatch = async (type, event) => {
    const pending = [];
    handlers[type]({ ...event, waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
  };
  return { handlers, shown, opened, dispatch };
}
const pushEvent = payload => ({ data: payload === undefined ? null : { json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) } });
const clickEvent = data => ({ notification: { close() {}, data } });
const RUN = 'aB3dE5fG7h';

test('the service worker only handles push and notification clicks: no fetch handler, no caching', () => {
  const { handlers } = loadWorker();
  assert.deepEqual(Object.keys(handlers).sort(), ['activate', 'install', 'notificationclick', 'push']);
  const source = fs.readFileSync(path.join(__dirname, '../public/push-sw.js'), 'utf8');
  assert.ok(!/caches\.|addEventListener\('fetch'|importScripts/.test(source));
});

test('a run push shows its title and body as text, keeps only the run id, and tells open pages', async () => {
  const messages = [];
  const worker = loadWorker({ openClients: [
    { url: `https://agenticweb.tools/r/${RUN}`, postMessage: message => messages.push(['run page', message]) },
    { url: 'https://agenticweb.tools/polls', postMessage: message => messages.push(['other page', message]) },
  ] });
  await worker.dispatch('push', pushEvent({ kind: 'run', runId: RUN, title: 'Waiting: Migrate the billing tables', body: 'Need a decision on step 2.', url: 'https://evil.example/phish' }));
  assert.equal(worker.shown.length, 1);
  assert.equal(worker.shown[0].title, 'Waiting: Migrate the billing tables');
  assert.equal(worker.shown[0].options.body, 'Need a decision on step 2.');
  assert.deepEqual(worker.shown[0].options.data, { kind: 'run', runId: RUN });
  assert.equal(worker.shown[0].options.icon, 'https://agenticweb.tools/icon-192.png');
  // One notification per run: the next one for the same run replaces this one and alerts again.
  assert.equal(worker.shown[0].options.tag, `run-${RUN}`);
  assert.equal(worker.shown[0].options.renotify, true);
  assert.ok(!JSON.stringify(worker.shown[0]).includes('evil.example'));
  // Every open page hears which run it was; each page decides whether that is its own.
  assert.deepEqual(messages, [['run page', { type: 'ab-run', runId: RUN }], ['other page', { type: 'ab-run', runId: RUN }]]);
});

test('a push with a broken or hostile payload still shows a notification, with nothing taken on trust', async () => {
  for (const payload of [
    undefined, 'not json', {}, null,
    123, "a string", [1],
    { kind: 'run', title: 42, body: {}, runId: '../../evil' },
    { kind: 'run', title: '   ', runId: 'https://evil.example' },
    { kind: 'run', runId: 'abc' },
    { kind: 'run', runId: ['aB3dE5fG7h'] },
    // A well-formed id under any other kind is not a run.
    { kind: 'channel', runId: RUN },
    { runId: RUN },
  ]) {
    const worker = loadWorker();
    await worker.dispatch('push', pushEvent(payload));
    assert.equal(worker.shown.length, 1, JSON.stringify(payload));
    assert.equal(worker.shown[0].title, 'An update on a run you follow');
    assert.equal(worker.shown[0].options.body, '');
    assert.deepEqual(worker.shown[0].options.data, { kind: 'run', runId: null });
    // renotify without a tag is an error in browsers.
    assert.equal(worker.shown[0].options.tag, undefined);
    assert.equal(worker.shown[0].options.renotify, false);
  }
  const worker = loadWorker();
  await worker.dispatch('push', pushEvent({ kind: 'run', runId: RUN, title: 't'.repeat(500), body: 'b'.repeat(900) }));
  assert.equal(worker.shown[0].title.length, 160);
  assert.equal(worker.shown[0].options.body.length, 300);
});

test('a notification click opens the run’s own page on this origin and never a URL from the payload', async () => {
  const worker = loadWorker();
  await worker.dispatch('notificationclick', clickEvent({ kind: 'run', runId: RUN }));
  assert.deepEqual(worker.opened, [`https://agenticweb.tools/r/${RUN}`]);

  for (const data of [
    { kind: 'run', runId: 'https://evil.example/x', url: 'https://evil.example/' },
    { kind: 'run', runId: '//evil.example', url: 'https://evil.example/' },
    { kind: 'run', runId: '../../../evil' },
    { kind: 'run', runId: 'aB3dE5/../x' },
    { kind: 'run', runId: 'javascript:alert(1)' },
    { kind: 'other', runId: RUN },
    { url: 'https://evil.example/' },
    null,
    undefined,
  ]) {
    const hostile = loadWorker();
    await hostile.dispatch('notificationclick', clickEvent(data));
    assert.equal(hostile.opened.length, 1, JSON.stringify(data));
    const target = new URL(hostile.opened[0]);
    assert.equal(target.origin, 'https://agenticweb.tools');
    assert.equal(target.pathname, '/runs', JSON.stringify(data));
  }
});

test('a notification click focuses the run page that is already open instead of opening a second one', async () => {
  let focused = 0;
  const worker = loadWorker({ openClients: [
    { url: 'https://agenticweb.tools/runs', focus: async () => { throw new Error('wrong tab'); } },
    { url: 'https://agenticweb.tools/r/zZ9yY8xX7w', focus: async () => { throw new Error('another run'); } },
    // The same path on another origin is not this site's page.
    { url: `https://evil.example/r/${RUN}`, focus: async () => { throw new Error('another site'); } },
    { url: `https://agenticweb.tools/r/${RUN}?from=mail#log`, focus: async () => { focused += 1; } },
  ] });
  await worker.dispatch('notificationclick', clickEvent({ kind: 'run', runId: RUN }));
  assert.equal(focused, 1);
  assert.deepEqual(worker.opened, []);
});

test('paths follow the registration scope when the site is served under a base path', async () => {
  const worker = loadWorker({ scope: 'https://example.test/tools/' });
  await worker.dispatch('push', pushEvent({ kind: 'run', runId: RUN, title: 'Done: x' }));
  assert.equal(worker.shown[0].options.icon, 'https://example.test/tools/icon-192.png');
  await worker.dispatch('notificationclick', clickEvent({ kind: 'run', runId: RUN }));
  assert.deepEqual(worker.opened, [`https://example.test/tools/r/${RUN}`]);
});
