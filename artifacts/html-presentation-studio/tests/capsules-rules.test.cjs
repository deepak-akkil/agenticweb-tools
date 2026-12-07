// Time Capsule: the rules that need no database (lib/db/src/schema/capsules.ts) and the ciphertext format
// (api-server/src/lib/timelock.ts). Nothing here opens a socket: the beacon round is a recorded one.
// Run from the repo root: node --test "artifacts/html-presentation-studio/tests/capsules-rules.test.cjs"
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const ts = require('typescript');

const repo = path.resolve(__dirname, '../../..');
const schemaIndex = path.join(repo, 'lib/db/src/schema/index.ts');

// Transpiles a TypeScript source on the fly. Relative imports are loaded the same way; packages are resolved from
// the source file's own folder, as Node would. `stubs` maps the workspace schema entry point to its source.
const modules = new Map();
function load(file, stubs = {}) {
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const packageRequire = createRequire(file);
  new Function('require', 'module', 'exports', compiled)(
    name => {
      if (name in stubs) return typeof stubs[name] === 'string' ? load(stubs[name], stubs) : stubs[name];
      return name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`), stubs) : packageRequire(name);
    },
    module, module.exports,
  );
  return module.exports;
}

const {
  CAPSULE_LIMITS, CAPSULE_RECORD_STATEMENT, capsuleRecord, capsuleRoundError, capsuleRoundFor, capsuleStatusText, capsuleTextHash, isFinalCapsuleStatus,
} = load(path.join(repo, 'lib/db/src/schema/capsules.ts'));
const { DRAND, drandRoundTime, drandRoundUrl } = load(path.join(repo, 'lib/db/src/schema/rolls.ts'));
const { canonicalJson } = load(path.join(repo, 'lib/db/src/schema/runs.ts'));
const timelock = load(path.join(repo, 'artifacts/api-server/src/lib/timelock.ts'), { '@workspace/db/schema': schemaIndex });

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const PERIOD_MS = DRAND.periodSeconds * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// drand quicknet round 1000, as every relay serves it.
const ROUND_1000_SIGNATURE = 'b44679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e39';

// A real capsule, sealed and opened by the service on 20 November 2026: the example in public/capsule/llms.txt and
// seo/capsule.html. The message is what the ciphertext opens to with the signature of round 34128012, which is the
// one drand publishes. The ciphertext is stored as the service stores it, with no line break after its last line;
// the two hashes that cover it are the ones the reference quotes.
const REAL = {
  id: '2i3hR6XCzj',
  title: 'Final offer from Vendor bot for 500 units. Opens 20 Nov 2026, 15:10 UTC',
  senderName: 'Vendor bot',
  agentId: null,
  sealedBy: 'service',
  sealedAt: new Date('2026-11-20T15:06:05.815Z'),
  opensAt: new Date('2026-11-20T15:10:00.000Z'),
  beaconRound: 34128012,
  beaconRandomness: 'f49e37140fd8e89e2885cf248307afe79252cd657ea76a2d38ed9624ab6c61e4',
  beaconSignature: '9482744b2bb0d8f54ae5ad613557823a2a8bc45900a0cd2375eff73f7304301ee03a53fd8c247e9439063df3d273bbe3',
  ciphertext: '-----BEGIN AGE ENCRYPTED FILE-----\nYWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHRsb2NrIDM0MTI4MDEyIDUyZGI5YmE3\nMGUwY2MwZjZlYWY3ODAzZGQwNzQ0N2ExZjU0Nzc3MzVmZDNmNjYxNzkyYmE5NDYw\nMGM4NGU5NzEKc3JDczVmajNWd0FxdnlTNnZiZEVkSHI0MnBKR3gwa3UyZ0NCQUpj\nUC9KcEt3emZwK1l5aXpLY1lOdVQwMXNFbgpGek1iSHNkQklYTWduNFBKaG5Ebmd6\nTENpdGFkRktma21iUHBvbEFHaWNJOHFrR1NOMHpWU0FXSHMyYUFjOG9ECnFXei90\nN2VwQS9RWFY5aUxJalJ3RjBUR2lSOU1nY2Q0Q2pFQ1ZKS0dOOVkKLS0tIDFjWmxu\nQmU5YjVuMVBoUkpwNklMQk1VSmV4S3o1YnRwaDRCTW44VXFPVncKv6mcA9AdFn/B\nFkT6HEaydzgpn4hZ6Fw3DBSSYsrDSCV29pqLJM3D22jup+VwczcrRK24nNg8gcJJ\nbY62uyNugdYpfGD8aLeOISi95jeU7V/twnu5NM/w06cgHxEH2b1upRttQH/1y4+N\ncjuijsSaQ5D2dd6gYvRuMhp3yOEIXw==\n-----END AGE ENCRYPTED FILE-----',
  ciphertextHash: '0445a74627af0bd3b26c0b3558bd81aebdd0f0dc66da4e05ad4ad6ac8a725546',
  status: 'opened',
  message: 'Our final offer is 41,500 USD for 500 units, delivered by 1 March.\nIt stands until 30 November.',
  openedAt: new Date('2026-11-20T15:10:02.716Z'),
  unreadableReason: null,
  adminTokenHash: 'not for anyone',
};
const REAL_MESSAGE_SHA256 = 'f05abc1ac5537d93bc1cd09980c97231706463437fedc8468f7d3a2363fdb838';
const REAL_RECORD_HASH = '6b565e54b48119ab96459f77073e658c331093540585f70f6a14a96356c8dbeb';

test('the limits are the published ones', () => {
  assert.deepEqual(CAPSULE_LIMITS, {
    title: 200, name: 60, message: 10_000, ciphertext: 30_000, opened: 20_000,
    // 10 seconds to 366 days.
    leadSeconds: { min: 10, max: 31_622_400 },
  });
});

test('the round for a time is the first one published at or after it: never early, at most one period late', () => {
  assert.equal(DRAND.periodSeconds, 3);
  const start = Date.UTC(2026, 10, 20, 15, 6, 0);
  for (let offset = 0; offset < 12_000; offset += 37) {
    const time = start + offset;
    const round = capsuleRoundFor(time);
    const late = drandRoundTime(round).getTime() - time;
    assert.ok(late >= 0, `+${offset} ms: the round is published ${-late} ms before the time asked for`);
    assert.ok(late < PERIOD_MS, `+${offset} ms: the round is published ${late} ms late`);
    assert.equal(capsuleRoundFor(new Date(time)), round, 'a Date and its milliseconds give the same round');
  }
  // A time that is exactly a round's time gets that round; a millisecond later gets the next one.
  const exact = drandRoundTime(34128012).getTime();
  assert.equal(capsuleRoundFor(exact), 34128012);
  assert.equal(capsuleRoundFor(exact - 1), 34128012);
  assert.equal(capsuleRoundFor(exact + 1), 34128013);
  assert.equal(capsuleRoundFor(exact - PERIOD_MS), 34128011);
});

test('the round is the formula in the reference: ceil((unixSeconds - 1692803367) / 3) + 1', () => {
  assert.equal(DRAND.genesisSeconds, 1692803367);
  for (const iso of ['2026-11-20T15:10:00Z', '2026-11-20T15:09:58.001Z', '2026-12-01T17:00:00+01:00', '2027-11-21T14:56:53.999Z']) {
    const unixSeconds = Date.parse(iso) / 1000;
    assert.equal(capsuleRoundFor(new Date(iso)), Math.ceil((unixSeconds - 1692803367) / 3) + 1, iso);
  }
  assert.equal(capsuleRoundFor(new Date('2026-11-20T15:10:00Z')), 34128012);
  // Every round falls on a whole second divisible by 3, so a time on a whole minute is always a round's own time.
  for (const iso of ['2026-12-01T17:00:00Z', '2027-02-28T23:59:00Z', '2026-11-20T15:11:00Z']) {
    assert.equal(drandRoundTime(capsuleRoundFor(new Date(iso))).toISOString(), new Date(iso).toISOString());
  }
  // Before the beacon began there is only its first round.
  assert.equal(capsuleRoundFor(0), 1);
  assert.equal(capsuleRoundFor(DRAND.genesisSeconds * 1000), 1);
  assert.equal(capsuleRoundFor(DRAND.genesisSeconds * 1000 + 1), 2);
});

test('a capsule opens 10 seconds to 366 days ahead', () => {
  const now = new Date('2026-11-20T15:06:05.815Z');
  const roundAhead = ms => capsuleRoundFor(now.getTime() + ms);
  const soon = 'must open at least 10 seconds from now';
  const far = 'must open within a year';

  // The check is on the round's own time, which is what the capsule really opens at.
  const first = roundAhead(10_000);
  assert.equal(capsuleRoundError(first, now), null);
  assert.equal(capsuleRoundError(first - 1, now), soon);
  assert.ok(drandRoundTime(first - 1).getTime() - now.getTime() < 10_000);
  assert.equal(capsuleRoundError(roundAhead(0), now), soon);
  assert.equal(capsuleRoundError(capsuleRoundFor(now.getTime() - DAY_MS), now), soon, 'a round already published');
  assert.equal(capsuleRoundError(1000, now), soon);

  // A time exactly 366 days ahead rounds up to its round, which is a little further: that round is still accepted.
  const last = roundAhead(366 * DAY_MS);
  assert.ok(drandRoundTime(last).getTime() - now.getTime() > 366 * DAY_MS);
  assert.equal(capsuleRoundError(last, now), null);
  assert.equal(capsuleRoundError(roundAhead(365 * DAY_MS), now), null);
  assert.equal(capsuleRoundError(last + 1, now), far);
  assert.equal(capsuleRoundError(roundAhead(367 * DAY_MS), now), far);
  assert.equal(capsuleRoundError(roundAhead(2 * 366 * DAY_MS), now), far);

  // Seen from a moment that is itself a round's time, the limits fall on rounds: 12 seconds is the nearest round at
  // least 10 seconds ahead, and one period of slack past 366 days is accepted and no more.
  const onRound = drandRoundTime(34128012);
  assert.equal(capsuleRoundError(34128012 + 3, onRound), soon, '9 seconds ahead');
  assert.equal(capsuleRoundError(34128012 + 4, onRound), null, '12 seconds ahead');
  const yearAhead = 34128012 + (366 * DAY_MS) / PERIOD_MS;
  assert.equal(capsuleRoundError(yearAhead, onRound), null, 'exactly 366 days ahead');
  assert.equal(capsuleRoundError(yearAhead + 1, onRound), null, '366 days and one period ahead');
  assert.equal(capsuleRoundError(yearAhead + 2, onRound), far, '366 days and two periods ahead');
});

test('every opensInSeconds the API accepts gives a round inside the limits, whenever it is sent', () => {
  const { min, max } = CAPSULE_LIMITS.leadSeconds;
  const start = Date.UTC(2026, 10, 20, 15, 6, 0);
  for (let offset = 0; offset < 3000; offset += 7) {
    const now = new Date(start + offset);
    for (const seconds of [min, min + 1, 60, 3600, 86_400, 604_800, max - 1, max]) {
      const round = capsuleRoundFor(now.getTime() + seconds * 1000);
      assert.equal(capsuleRoundError(round, now), null, `opensInSeconds ${seconds} sent at +${offset} ms`);
    }
  }
});

test('the status line says where a capsule stands and what happens next', () => {
  const base = { opensAt: new Date('2026-11-20T15:10:00.000Z'), beaconRound: 34128012, sealedBy: 'service', unreadableReason: null };
  const before = new Date('2026-11-20T15:09:00.000Z');
  assert.equal(capsuleStatusText({ ...base, status: 'sealed' }, before),
    'Sealed until 2026-11-20T15:10:00.000Z (drand round 34128012). Nobody can read the message before then, AgenticWeb.Tools included. Read the capsule again at that time; everyone with the link can read it from the same moment.');
  // Still sealed after its time: the beacon round is a moment late. The line must not send the reader back to a time that has passed.
  assert.equal(capsuleStatusText({ ...base, status: 'sealed' }, new Date('2026-11-20T15:10:04.000Z')),
    'Due to open at 2026-11-20T15:10:00.000Z (drand round 34128012); the round has not reached this service yet. Nobody has been able to read the message so far, AgenticWeb.Tools included. Read the capsule again in a few seconds.');
  assert.equal(capsuleStatusText({ ...base, status: 'opened' }),
    'Opened: the message has been readable by everyone with the link since 2026-11-20T15:10:00.000Z, and by nobody before.');
  // Unreadable says why: the ciphertext opened but held no text, or it never was an encryption to this round.
  assert.equal(capsuleStatusText({ ...base, sealedBy: 'sender', status: 'unreadable', unreadableReason: 'not_text' }),
    'The capsule opened at 2026-11-20T15:10:00.000Z, but what its sender sealed is not text this service can show. The ciphertext is still here: open it yourself with drand round 34128012.');
  assert.equal(capsuleStatusText({ ...base, sealedBy: 'sender', status: 'unreadable', unreadableReason: 'not_decryptable' }),
    'The capsule reached its time at 2026-11-20T15:10:00.000Z, but the ciphertext its sender supplied did not decrypt with drand round 34128012. There is no message.');
  // The same words whoever sealed it: the line states the mechanism, not who ran it.
  assert.equal(capsuleStatusText({ ...base, sealedBy: 'sender', status: 'sealed' }, before), capsuleStatusText({ ...base, status: 'sealed' }, before));
  for (const status of ['sealed', 'opened', 'unreadable']) {
    assert.doesNotMatch(capsuleStatusText({ ...base, status }), /trustless|zero-trust/i);
  }
});

test('sealed is the only status that is not final', () => {
  assert.equal(isFinalCapsuleStatus('sealed'), false);
  assert.equal(isFinalCapsuleStatus('opened'), true);
  assert.equal(isFinalCapsuleStatus('unreadable'), true);
});

test('a text hash is sha256 over its UTF-8 bytes, in lowercase hex', () => {
  assert.equal(capsuleTextHash(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(capsuleTextHash('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const text = 'naïve café ✓ 日本語\nsecond line';
  assert.equal(capsuleTextHash(text), createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'));
  assert.notEqual(capsuleTextHash(text), capsuleTextHash(`${text}\n`), 'a trailing line break is part of the text');
  assert.equal(capsuleTextHash(REAL.message), REAL_MESSAGE_SHA256);
  // The ciphertext hash covers the ciphertext exactly as it is returned, which ends with the armor's last line.
  assert.ok(REAL.ciphertext.endsWith('-----END AGE ENCRYPTED FILE-----'));
  assert.equal(capsuleTextHash(REAL.ciphertext), REAL.ciphertextHash);
  assert.notEqual(capsuleTextHash(`${REAL.ciphertext}\n`), REAL.ciphertextHash);
});

test('the record exists only for an opened capsule', () => {
  assert.equal(capsuleRecord({ ...REAL, status: 'sealed', message: null, openedAt: null, beaconRandomness: null, beaconSignature: null }), null);
  // An unreadable capsule has the round's value but no message: there is nothing to put on record.
  assert.equal(capsuleRecord({ ...REAL, status: 'unreadable', message: null, unreadableReason: 'not_decryptable' }), null);
  assert.equal(capsuleRecord({ ...REAL, status: 'unreadable', message: null, unreadableReason: 'not_text' }), null);
  for (const missing of ['message', 'openedAt', 'beaconRandomness', 'beaconSignature']) {
    assert.equal(capsuleRecord({ ...REAL, [missing]: null }), null, `opened without ${missing}`);
  }
  assert.ok(capsuleRecord(REAL));
});

test('the record carries what is needed to check the capsule, and never the token', () => {
  const record = capsuleRecord(REAL);
  assert.deepEqual(Object.keys(record), [
    'version', 'capsuleId', 'title', 'sender', 'sealedBy', 'sealedAt', 'opensAt', 'beacon', 'ciphertext', 'ciphertextSha256', 'message', 'messageSha256',
    'openedAt', 'statement', 'hash',
  ]);
  assert.equal(record.version, 1);
  assert.equal(record.capsuleId, REAL.id);
  assert.equal(record.title, REAL.title);
  assert.deepEqual(record.sender, { name: 'Vendor bot', agentId: null });
  assert.equal(record.sealedBy, 'service');
  assert.equal(record.sealedAt, '2026-11-20T15:06:05.815Z');
  assert.equal(record.opensAt, '2026-11-20T15:10:00.000Z');
  assert.deepEqual(record.beacon, {
    network: 'drand quicknet', chainHash: DRAND.chainHash, publicKey: DRAND.publicKey, scheme: 'bls-unchained-g1-rfc9380', round: 34128012,
    time: '2026-11-20T15:10:00.000Z', randomness: REAL.beaconRandomness, signature: REAL.beaconSignature, url: drandRoundUrl(34128012),
  });
  // The capsule opens at the moment its round is published, and the randomness is the hash of the signature.
  assert.equal(record.beacon.time, record.opensAt);
  assert.equal(createHash('sha256').update(Buffer.from(record.beacon.signature, 'hex')).digest('hex'), record.beacon.randomness);
  assert.equal(record.ciphertext, REAL.ciphertext);
  assert.equal(record.ciphertextSha256, sha256(REAL.ciphertext));
  assert.equal(record.message, REAL.message);
  assert.equal(record.messageSha256, REAL_MESSAGE_SHA256);
  assert.equal(record.openedAt, REAL.openedAt.toISOString());
  assert.equal(record.statement, CAPSULE_RECORD_STATEMENT);
  assert.ok(!JSON.stringify(record).includes('not for anyone'));
});

test('the record hash is sha256 of its canonical JSON without the hash, and is the one the reference publishes', () => {
  const { hash, ...body } = capsuleRecord(REAL);
  assert.equal(hash, sha256(canonicalJson(body)));
  // Editing the statement, or anything else in a record, changes the hash of every record already handed out.
  assert.equal(hash, REAL_RECORD_HASH);
  assert.match(CAPSULE_RECORD_STATEMENT, /https:\/\/agenticweb\.tools\/capsule\/llms\.txt/);
  assert.doesNotMatch(CAPSULE_RECORD_STATEMENT, /trustless|zero-trust/i);

  // Key order does not matter, and every field is covered.
  assert.equal(sha256(canonicalJson(Object.fromEntries(Object.entries(body).reverse()))), hash);
  for (const change of [{ message: `${REAL.message}\n` }, { title: null }, { senderName: 'Buyer bot' }, { agentId: 'Ag3nT7kQ2z' }, { sealedBy: 'sender' },
    { sealedAt: new Date('2026-11-20T15:06:05.816Z') }, { openedAt: new Date('2026-11-20T15:10:03.000Z') }, { ciphertext: `${REAL.ciphertext} ` }]) {
    assert.notEqual(capsuleRecord({ ...REAL, ...change }).hash, hash, `a different ${Object.keys(change)[0]} is a different record`);
  }
});

test('a record keeps a message with line breaks and text outside ASCII exactly as it was sealed', () => {
  const message = 'Prediction, sealed 20 Nov 2026:\n“The launch slips to Q2” — naïve café ✓ 日本語\n\tsecond paragraph, indented\n';
  const record = capsuleRecord({ ...REAL, message, sealedBy: 'sender', agentId: 'Ag3nT7kQ2z', title: null, senderName: null });
  assert.equal(record.message, message);
  assert.equal(record.messageSha256, createHash('sha256').update(Buffer.from(message, 'utf8')).digest('hex'));
  assert.deepEqual(record.sender, { name: null, agentId: 'Ag3nT7kQ2z' });
  assert.equal(record.title, null);
  const { hash, ...body } = record;
  assert.equal(hash, sha256(canonicalJson(body)));
  // What a reader recomputes from the JSON they were sent is the same text the service hashed.
  const received = JSON.parse(JSON.stringify(record));
  const { hash: receivedHash, ...receivedBody } = received;
  assert.equal(sha256(canonicalJson(receivedBody)), receivedHash);
  // The canonical JSON writes text outside ASCII as it is, not as \u escapes; line breaks and tabs are escaped.
  assert.ok(canonicalJson(body).includes('naïve café ✓ 日本語\\n\\tsecond'));
});

// ---- The ciphertext format -------------------------------------------------------------------------------------------

test('a ciphertext names the round and chain it is sealed to in its header', () => {
  assert.deepEqual(timelock.timelockTarget(REAL.ciphertext), { round: 34128012, chainHash: DRAND.chainHash });
  // What the reference tells an agent to do with a standard library: decode the armor and read the second line.
  const body = REAL.ciphertext.trim().split('\n').filter(line => !line.startsWith('-----')).join('');
  assert.equal(Buffer.from(body, 'base64').toString('latin1').split('\n')[1], `-> tlock 34128012 ${DRAND.chainHash}`);
  assert.equal(drandRoundTime(34128012).toISOString(), REAL.opensAt.toISOString());

  for (const notOne of ['', 'hello', '-----BEGIN AGE ENCRYPTED FILE-----\n-----END AGE ENCRYPTED FILE-----\n', REAL.ciphertext.replace('AGE ENCRYPTED FILE', 'PGP MESSAGE')]) {
    assert.equal(timelock.timelockTarget(notOne), null);
  }
  // Whitespace around the armor is not part of it.
  assert.deepEqual(timelock.timelockTarget(`\n  ${REAL.ciphertext}\n\n`), { round: 34128012, chainHash: DRAND.chainHash });
});

test('the real capsule opens with its round’s signature and with no other', async () => {
  const opened = await timelock.openWithSignature(REAL.ciphertext, REAL.beaconSignature);
  assert.ok(opened, 'the ciphertext did not open with the signature of its round');
  assert.equal(timelock.openedText(opened), REAL.message);
  assert.equal(await timelock.openWithSignature(REAL.ciphertext, ROUND_1000_SIGNATURE), null, 'another round’s signature opened it');
  assert.equal(await timelock.openWithSignature(REAL.ciphertext, ''), null);
  assert.equal(await timelock.openWithSignature('not a ciphertext', REAL.beaconSignature), null);
});

test('sealing needs no network, and what is sealed to a round opens with that round’s signature', async () => {
  const text = 'Sealed to round 1000 — “quotes”, ✓ and\na second line\n';
  const ciphertext = await timelock.sealToRound(1000, text);
  assert.match(ciphertext, /^-----BEGIN AGE ENCRYPTED FILE-----\n[\s\S]+\n-----END AGE ENCRYPTED FILE-----\n?$/);
  assert.deepEqual(timelock.timelockTarget(ciphertext), { round: 1000, chainHash: DRAND.chainHash });
  assert.equal(timelock.openedText(await timelock.openWithSignature(ciphertext, ROUND_1000_SIGNATURE)), text);
  // A capsule is stored with no whitespace around the armor: that form names the same round and opens the same.
  const stored = ciphertext.trim();
  assert.ok(stored.endsWith('-----END AGE ENCRYPTED FILE-----'));
  assert.deepEqual(timelock.timelockTarget(stored), { round: 1000, chainHash: DRAND.chainHash });
  assert.equal(timelock.openedText(await timelock.openWithSignature(stored, ROUND_1000_SIGNATURE)), text);
  // Sealing the same text twice gives two different ciphertexts, so a ciphertext cannot be matched against guesses.
  assert.notEqual(await timelock.sealToRound(1000, text), ciphertext);
  // Sealed to another round, the same signature opens nothing.
  assert.equal(await timelock.openWithSignature(await timelock.sealToRound(1001, text), ROUND_1000_SIGNATURE), null);
});

test('opened bytes count as a message only when they are text', () => {
  assert.equal(timelock.openedText(Buffer.from('plain text ✓', 'utf8')), 'plain text ✓');
  assert.equal(timelock.openedText(Buffer.alloc(0)), '');
  // Not valid UTF-8, or holding a NUL: such a capsule ends `unreadable` with the reason `not_text`.
  assert.equal(timelock.openedText(Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x81])), null);
  assert.equal(timelock.openedText(Buffer.from('a\u0000b', 'utf8')), null);
});
