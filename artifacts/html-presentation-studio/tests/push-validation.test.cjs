const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Web Push, server side (api-server/src/lib/push.ts): the push-endpoint allowlist (the SSRF guard), the subscription
// check, the VAPID config check, and sending to one subscription and to many. web-push is replaced by a stub, so
// nothing here opens a socket.
const apiServer = path.resolve(__dirname, '../../api-server');
const sent = [];
let nextSend = async () => ({ statusCode: 201 });
const stubs = {
  'web-push': { sendNotification: async (...args) => { sent.push(args); return nextSend(...args); } },
  zod: require(require.resolve('zod', { paths: [apiServer] })),
};
const moduleOutput = { exports: {} };
new Function('module', 'exports', 'require', ts.transpileModule(fs.readFileSync(path.join(apiServer, 'src/lib/push.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(moduleOutput, moduleOutput.exports, name => stubs[name] ?? require(name));
const { isAllowedPushEndpoint, parseSubscription, pushServiceName, sendPush, sendPushToAll, vapidConfig, vapidMisconfigured } = moduleOutput.exports;

// A real browser subscription has a P-256 public key (65 bytes) and a 16-byte secret, both base64url without padding.
function browserKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
}
const subscription = (endpoint, keys = browserKeys()) => ({ endpoint, expirationTime: null, keys });
const vapid = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:ops@example.com' };

test('the endpoint allowlist accepts the push services browsers use', () => {
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/dQw4w9:APA91b-abc_DEF',
    'https://fcm.googleapis.com/wp/dQw4w9WgXcQ',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAAB',
    'https://autopush.push.services.mozilla.com/wpush/v1/abc',
    'https://wns2-by3p.notify.windows.com/w/?token=BQYAAAD%2f',
    'https://db5p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/QGuQyavXutnMH',
    'https://api.push.apple.com/3/device/abc',
    'https://FCM.GOOGLEAPIS.COM/fcm/send/abc',
  ]) assert.equal(isAllowedPushEndpoint(endpoint), true, endpoint);
});

test('the endpoint allowlist refuses everything else, including look-alikes and internal addresses', () => {
  for (const endpoint of [
    // Not https, or not a URL at all.
    'http://fcm.googleapis.com/fcm/send/abc',
    'ftp://fcm.googleapis.com/x',
    'fcm.googleapis.com/fcm/send/abc',
    '//fcm.googleapis.com/fcm/send/abc',
    'javascript:alert(1)',
    '',
    // Where an attacker would point a forged subscription.
    'https://127.0.0.1/x',
    'https://localhost/x',
    'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/x',
    'https://10.0.0.5:8443/admin',
    'https://internal.service.local/x',
    'https://example.com/fcm.googleapis.com/fcm/send/abc',
    // Hosts that only look like a push service.
    'https://fcm.googleapis.com.evil.example/fcm/send/abc',
    'https://evilfcm.googleapis.com/fcm/send/abc',
    'https://storage.googleapis.com/bucket/x',
    'https://googleapis.com/x',
    'https://push.services.mozilla.com.evil.example/x',
    'https://evilpush.services.mozilla.com/x',
    'https://notify.windows.com.evil.example/x',
    'https://evilnotify.windows.com/x',
    'https://notify.windows.com/x',
    'https://evilpush.apple.com/x',
    'https://push.apple.com.evil.example/x',
    'https://apple.com/x',
    // Tricks that make one parser see a different host than another.
    'https://fcm.googleapis.com@evil.example/x',
    'https://user:pass@fcm.googleapis.com/x',
    'https://evil.example#@fcm.googleapis.com/x',
    'https://evil.example/?x=https://fcm.googleapis.com/',
    'https://fcm.googleapis.com:8443/x',
    'https://fcm.googleapis.com./x',
    'https://fcm.googleapis.com\\@evil.example/x',
    'https://fcm.googleapis.com /x',
    ' https://fcm.googleapis.com/x',
    'https://fcm.googleapis.com/x\n',
    'https://fcm.googleapis.com/x\u0000',
    'https://fcm.googleapis.com/' + 'a'.repeat(1100),
    'https://fcm。googleapis。com/x',
    // Not strings.
    null, undefined, 42, {}, ['https://fcm.googleapis.com/x'],
  ]) assert.equal(isAllowedPushEndpoint(endpoint), false, String(endpoint));
});

test('the browser family comes from the push host and never shows the endpoint', () => {
  assert.equal(pushServiceName('https://fcm.googleapis.com/fcm/send/secret-token'), 'Chrome or Android');
  assert.equal(pushServiceName('https://updates.push.services.mozilla.com/wpush/v2/secret'), 'Firefox');
  assert.equal(pushServiceName('https://wns2-by3p.notify.windows.com/w/?token=secret'), 'Edge');
  assert.equal(pushServiceName('https://web.push.apple.com/secret'), 'Safari, iPhone or iPad');
  assert.equal(pushServiceName('https://evil.example/secret'), 'Browser');
});

test('a real browser subscription is accepted and reduced to the three stored values', () => {
  const keys = browserKeys();
  const parsed = parseSubscription({ ...subscription('https://fcm.googleapis.com/fcm/send/abc', keys), extra: 'ignored' });
  assert.deepEqual(parsed, { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', ...keys });
  // Padded base64 from a hand-rolled client is accepted and stored without the padding.
  const padded = parseSubscription(subscription('https://web.push.apple.com/abc', { p256dh: `${keys.p256dh}=`, auth: `${keys.auth}==` }));
  assert.deepEqual(padded, { endpoint: 'https://web.push.apple.com/abc', ...keys });
});

test('a subscription with a forged endpoint or malformed keys is refused with a message naming the field', () => {
  const keys = browserKeys();
  const refused = (value, field) => {
    const result = parseSubscription(value);
    assert.equal(typeof result, 'string', JSON.stringify(value));
    assert.match(result, new RegExp(`^${field.replace(/\./g, '\\.')}`), result);
  };
  refused(subscription('https://169.254.169.254/latest/meta-data/', keys), 'subscription.endpoint');
  refused(subscription('http://fcm.googleapis.com/fcm/send/abc', keys), 'subscription.endpoint');
  refused(subscription('https://fcm.googleapis.com.evil.example/x', keys), 'subscription.endpoint');
  refused({ keys }, 'subscription.endpoint');
  refused({ endpoint: 42, keys }, 'subscription.endpoint');
  refused({ endpoint: 'https://fcm.googleapis.com/x' }, 'subscription.keys');
  refused(null, 'subscription');
  refused(undefined, 'subscription');
  refused('https://fcm.googleapis.com/x', 'subscription');

  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
  refused(subscription(endpoint, { ...keys, p256dh: keys.p256dh.slice(0, -1) }), 'subscription.keys.p256dh');
  refused(subscription(endpoint, { ...keys, p256dh: `${keys.p256dh}A` }), 'subscription.keys.p256dh');
  refused(subscription(endpoint, { ...keys, p256dh: keys.p256dh.replace(/.$/, '+') }), 'subscription.keys.p256dh');
  // Right length, but not a point on the curve: 0x04 followed by zeros, and a compressed-style first byte.
  refused(subscription(endpoint, { ...keys, p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url') }), 'subscription.keys.p256dh');
  refused(subscription(endpoint, { ...keys, p256dh: Buffer.concat([Buffer.from([2]), crypto.randomBytes(64)]).toString('base64url') }), 'subscription.keys.p256dh');
  refused(subscription(endpoint, { ...keys, p256dh: 'x'.repeat(500) }), 'subscription.keys.p256dh');
  refused(subscription(endpoint, { ...keys, auth: keys.auth.slice(0, -2) }), 'subscription.keys.auth');
  refused(subscription(endpoint, { ...keys, auth: crypto.randomBytes(32).toString('base64url') }), 'subscription.keys.auth');
  refused(subscription(endpoint, { ...keys, auth: 'not base64url!!!!!!!!!' }), 'subscription.keys.auth');
  refused(subscription(endpoint, { ...keys, auth: 7 }), 'subscription.keys.auth');
});

test('push is on only with all three well-formed VAPID variables', () => {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const env = { VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString('base64url'), VAPID_PRIVATE_KEY: ecdh.getPrivateKey().toString('base64url').padStart(43, 'A'), VAPID_SUBJECT: 'mailto:ops@example.com' };
  assert.deepEqual(vapidConfig(env), { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT });
  assert.equal(vapidConfig({ ...env, VAPID_SUBJECT: 'https://agenticweb.tools/' })?.subject, 'https://agenticweb.tools/');
  assert.equal(vapidMisconfigured(env), false);
  assert.equal(vapidConfig({}), null);
  assert.equal(vapidMisconfigured({}), false, 'nothing set is a choice, not a mistake');
  for (const broken of [
    { ...env, VAPID_PUBLIC_KEY: undefined }, { ...env, VAPID_PRIVATE_KEY: '' }, { ...env, VAPID_SUBJECT: '  ' },
    { ...env, VAPID_SUBJECT: 'ops@example.com' }, { ...env, VAPID_SUBJECT: 'http://example.com' },
    { ...env, VAPID_PUBLIC_KEY: env.VAPID_PRIVATE_KEY }, { ...env, VAPID_PRIVATE_KEY: env.VAPID_PUBLIC_KEY }, { ...env, VAPID_PUBLIC_KEY: 'not-a-key' },
  ]) {
    assert.equal(vapidConfig(broken), null, JSON.stringify(broken));
    assert.equal(vapidMisconfigured(broken), true);
  }
});

test('sendPush reports sent / gone / failed, never calls a host off the list, and never returns the endpoint', async () => {
  const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/secret-endpoint', ...browserKeys() };

  sent.length = 0;
  nextSend = async () => ({ statusCode: 201 });
  assert.deepEqual(await sendPush(vapid, device, '{"title":"hi"}', true), { result: 'sent' });
  assert.equal(sent.length, 1);
  const [subscriptionArg, payloadArg, options] = sent[0];
  assert.deepEqual(subscriptionArg, { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } });
  assert.equal(payloadArg, '{"title":"hi"}');
  assert.deepEqual(options, { vapidDetails: vapid, TTL: 86400, urgency: 'high', timeout: 5000 });
  await sendPush(vapid, device, '{}');
  assert.equal(sent[1][2].urgency, 'normal');

  const failWith = statusCode => async () => { throw Object.assign(new Error('Received unexpected response code'), { statusCode, endpoint: device.endpoint, body: 'x' }); };
  for (const status of [404, 410]) {
    nextSend = failWith(status);
    assert.deepEqual(await sendPush(vapid, device, '{}'), { result: 'gone', status });
  }
  for (const status of [400, 401, 403, 413, 429, 500, 503]) {
    nextSend = failWith(status);
    const outcome = await sendPush(vapid, device, '{}');
    assert.deepEqual(outcome, { result: 'failed', status });
    assert.ok(!JSON.stringify(outcome).includes('secret-endpoint'));
  }
  nextSend = async () => { throw new Error('Socket timeout'); };
  assert.deepEqual(await sendPush(vapid, device, '{}'), { result: 'failed', status: null });

  // A stored row whose endpoint is not on the list (however it got there) is dropped without a request.
  sent.length = 0;
  nextSend = async () => ({ statusCode: 201 });
  for (const endpoint of ['https://127.0.0.1/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.example/x']) {
    assert.deepEqual(await sendPush(vapid, { ...device, endpoint }, '{}'), { result: 'gone', status: null });
  }
  assert.equal(sent.length, 0);
});

// --- Sending to many -------------------------------------------------------------------------------------------

const devices = count => Array.from({ length: count }, (_, index) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${index}`, ...browserKeys() }));
const deviceIndex = args => Number(/device-(\d+)$/.exec(args[0].endpoint)[1]);

test('a fan-out reaches every subscription and answers in the same order, one outcome each', async () => {
  const targets = devices(7);
  sent.length = 0;
  // Devices 2 and 5 are gone, device 3's push service is down, device 4 times out.
  nextSend = async (...args) => {
    const index = deviceIndex(args);
    if (index === 2 || index === 5) throw Object.assign(new Error('gone'), { statusCode: index === 2 ? 410 : 404 });
    if (index === 3) throw Object.assign(new Error('down'), { statusCode: 503 });
    if (index === 4) throw new Error('Socket timeout');
    return { statusCode: 201 };
  };
  const outcomes = await sendPushToAll(vapid, targets, '{"kind":"run"}', { urgent: true });
  assert.deepEqual(outcomes, [
    { result: 'sent' }, { result: 'sent' }, { result: 'gone', status: 410 }, { result: 'failed', status: 503 },
    { result: 'failed', status: null }, { result: 'gone', status: 404 }, { result: 'sent' },
  ]);
  assert.equal(sent.length, 7);
  assert.deepEqual(sent.map(deviceIndex).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6], 'each subscription is sent to exactly once');
  assert.ok(sent.every(args => args[1] === '{"kind":"run"}' && args[2].urgency === 'high'));
  assert.deepEqual(await sendPushToAll(vapid, [], '{}'), []);
});

test('a fan-out never has more sends in flight than its concurrency limit', async () => {
  let inFlight = 0;
  let peak = 0;
  nextSend = async () => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise(resolve => setTimeout(resolve, 2));
    inFlight -= 1;
    return { statusCode: 201 };
  };
  const outcomes = await sendPushToAll(vapid, devices(40), '{}', { concurrency: 4 });
  assert.equal(outcomes.filter(outcome => outcome.result === 'sent').length, 40);
  assert.equal(peak, 4);
  // Fewer subscriptions than the limit: no idle workers, nothing sent twice.
  sent.length = 0;
  peak = 0;
  await sendPushToAll(vapid, devices(3), '{}', { concurrency: 16 });
  assert.equal(sent.length, 3);
  assert.equal(peak, 3);
  // The default is a small number, not "all at once".
  peak = 0;
  await sendPushToAll(vapid, devices(60), '{}');
  assert.ok(peak > 1 && peak <= 16, String(peak));
});

test('a fan-out stops starting sends once its time budget is spent, and says which were skipped', async () => {
  // A clock that jumps 1 s per send: with one worker and a 3 s budget, three sends start and the rest are skipped.
  let clock = 0;
  sent.length = 0;
  nextSend = async () => { clock += 1000; return { statusCode: 201 }; };
  const outcomes = await sendPushToAll(vapid, devices(6), '{}', { concurrency: 1, budgetMs: 3000, now: () => clock });
  assert.deepEqual(outcomes.map(outcome => outcome.result), ['sent', 'sent', 'sent', 'skipped', 'skipped', 'skipped']);
  assert.equal(sent.length, 3);
});
