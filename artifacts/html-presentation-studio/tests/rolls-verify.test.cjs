// Fair Dice Roll: the roll page's verifier (src/rolls/rollVerify.ts) derives exactly what the server does
// (lib/db/src/schema/rolls.ts), checks a real drand signature, and its certificate checks catch what they should.
// Run from the repo root: node --test "artifacts/html-presentation-studio/tests/rolls-verify.test.cjs"
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const ts = require('typescript');

// Transpiles a TypeScript source on the fly. Relative imports are loaded the same way; packages are resolved from
// the source file's own folder, as Node would (drizzle-orm is a dependency of lib/db, @noble/curves of this package).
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

const page = load(path.resolve(__dirname, '../src/rolls/rollVerify.ts'));
const server = load(path.resolve(__dirname, '../../../lib/db/src/schema/rolls.ts'));

// A real round of drand quicknet (https://api.drand.sh/<chainHash>/public/1000), and the documented test vectors
// that are derived from it for roll id aB3dE5fG7h.
const ROLL_ID = 'aB3dE5fG7h';
const ROUND_1000 = {
  round: 1000,
  randomness: 'fe290beca10872ef2fb164d2aa4442de4566183ec51c56ff3cd603d930e54fdd',
  signature: 'b44679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e39',
};
const VECTORS = [
  {
    spec: { kind: 'dice', sides: 6, count: 2 },
    specHash: 'e462a66c4cb5ac4d0bcc379c8a7b4bbc68839c3e639210495098423c263509e4',
    seed: '59b114ad8f895641d36843f3abc87bd1a01104d7a39cf5233483dc9fc8e3ed8c',
    result: { values: [3, 5], total: 8, summary: 'Rolled 3 and 5 (total 8)' },
  },
  {
    spec: { kind: 'coin', count: 1 },
    specHash: '4850cf9f2ac266124fea5a11334c00be11ea5f94f61077463605dcb08412076b',
    seed: '2025ed4b5ed84731c47d48f77785bfc6609b6cd8f5397210a0ddb3189449d0b3',
    result: { values: ['tails'], summary: 'The coin landed tails' },
  },
  {
    spec: { kind: 'number', min: 0, max: 100 },
    specHash: 'ee0bf8ea2a882583d0a518c4fd6e713c921f690120fe57cb9b95edb848f3fb3d',
    seed: '705be63720ef2c5d7a12483bbb5e732f2f67073a83efebbda95707bf9f9a1bba',
    result: { values: [0], summary: 'Drew 0 (from 0 to 100)' },
  },
  {
    spec: { kind: 'pick', options: ['Ada', 'Grace', 'Linus'], count: 3 },
    specHash: '85a958f7933f1a723fab0b75f2ef69949311baf50f39aeb56472d0dba16f6ccf',
    seed: 'd2ef7b5879969bf079e35aded6278f4ade3dcdc38d2dce512357347fac3273ff',
    result: { values: ['Grace', 'Linus', 'Ada'], indexes: [1, 2, 0], summary: 'Picked, in order: “Grace”, “Linus”, “Ada”' },
  },
];

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));

// A small seeded generator, so a failing case can be run again.
function generator(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const whole = (min, max) => min + Math.floor(next() * (max - min + 1));
  return { next, whole, pick: items => items[whole(0, items.length - 1)] };
}

const OPTION_TEXTS = ['Ada', 'Grace', 'Linus', 'é', '日本語', '\u{1F3B2} dice', 'a "quoted" one', 'back\\slash', 'tab\there', 'line\nbreak', ' padded ', 'Zoë', 'z'];
function randomSpec(random, kind) {
  const L = server.ROLL_LIMITS;
  switch (kind) {
    case 'dice':
      return { kind, sides: random.pick([2, 3, 6, 20, 100, 999_983, L.sides.max, random.whole(L.sides.min, L.sides.max)]), count: random.whole(L.count.min, L.count.max) };
    case 'coin':
      return { kind, count: random.whole(L.count.min, L.count.max) };
    case 'number': {
      const [a, b] = random.pick([
        [L.number.min, L.number.max], [0, 1], [-5, 5], [0, 100], [L.number.max - 1, L.number.max],
        [random.whole(-1_000_000, 0), random.whole(1, 1_000_000)],
        [random.whole(L.number.min, -1), random.whole(0, L.number.max)],
      ]);
      return { kind, min: a, max: b };
    }
    default: {
      const options = Array.from({ length: random.whole(L.options.min, L.options.max) }, (_, index) => `${random.pick(OPTION_TEXTS)} ${index}`);
      return { kind: 'pick', options, count: random.pick([1, options.length, random.whole(1, options.length)]) };
    }
  }
}

// ---- The same rules as the server ----------------------------------------------------------------------------------

test('the beacon parameters and the limits are the server\'s', () => {
  assert.deepEqual({ ...page.DRAND }, { ...server.DRAND });
  assert.deepEqual(page.ROLL_LIMITS, server.ROLL_LIMITS);
  assert.equal(page.drandRoundUrl(1000), server.drandRoundUrl(1000));
  assert.equal(page.drandRoundUrl(1000), `https://api.drand.sh/${server.DRAND.chainHash}/public/1000`);
  assert.equal(page.DRAND_RELAYS[0], 'https://api.drand.sh');
});

test('the round arithmetic is the server\'s, for dates and for milliseconds', () => {
  const genesis = server.DRAND.genesisSeconds * 1000;
  const random = generator(7);
  const times = [
    0, genesis - 10_000, genesis - 1, genesis, genesis + 1, genesis + 2999, genesis + 3000, genesis + 3001,
    Date.parse('2026-11-19T16:07:08.789Z'), Date.now(),
    ...Array.from({ length: 300 }, () => genesis + random.whole(0, 20 * 365 * 24 * 3600 * 1000)),
  ];
  for (const time of times) {
    assert.equal(page.drandRoundAt(time), server.drandRoundAt(time), `round at ${time}`);
    assert.equal(page.drandRoundAt(new Date(time)), server.drandRoundAt(new Date(time)));
    assert.equal(page.beaconRoundForLock(time), server.beaconRoundForLock(time), `round for a lock at ${time}`);
    assert.equal(page.beaconRoundForLock(new Date(time)), server.beaconRoundForLock(time));
    const round = page.beaconRoundForLock(time);
    assert.equal(page.drandRoundTime(round).getTime(), server.drandRoundTime(round).getTime());
    // From the genesis on, the round a roll uses is published more than 3 and at most 6 seconds after joining ended.
    if (time >= genesis) {
      const wait = page.drandRoundTime(round).getTime() - time;
      assert.ok(wait > 3000 && wait <= 6000, `a lock at ${time} waits ${wait} ms`);
    }
  }
  assert.equal(page.drandRoundAt(genesis), 1);
  assert.equal(page.drandRoundTime(1).getTime(), genesis);
  assert.equal(page.drandRoundTime(1000).toISOString(), new Date(genesis + 999 * 3000).toISOString());
});

test('canonical JSON is the server\'s', () => {
  const { canonicalJson } = load(path.resolve(__dirname, '../../../lib/db/src/schema/runs.ts'));
  const samples = [
    ...VECTORS.map(vector => vector.spec),
    { count: 2, sides: 6, kind: 'dice' },
    { kind: 'pick', options: OPTION_TEXTS, count: 3 },
    { b: 1, a: { d: [3, { z: 1, y: 2 }], c: null }, dropped: undefined },
    [1.5, -0, 1e21, true, null, undefined],
    'a "quoted"\nline é \u{1F600}',
    null,
  ];
  for (const sample of samples) assert.equal(page.canonicalJson(sample), canonicalJson(sample));
  assert.equal(page.canonicalJson({ kind: 'dice', sides: 6, count: 2 }), '{"count":2,"kind":"dice","sides":6}');
});

test('the documented test vectors: spec hash, seed and result', async () => {
  assert.equal(createHash('sha256').update(Buffer.from(ROUND_1000.signature, 'hex')).digest('hex'), ROUND_1000.randomness);
  for (const vector of VECTORS) {
    const kind = vector.spec.kind;
    const specHash = await page.rollSpecHash(vector.spec);
    assert.equal(specHash, vector.specHash, `${kind}: spec hash`);
    assert.equal(specHash, server.rollSpecHash(vector.spec));
    const seed = await page.rollSeed(ROLL_ID, specHash, ROUND_1000.round, ROUND_1000.randomness);
    assert.equal(seed, vector.seed, `${kind}: seed`);
    assert.equal(seed, server.rollSeed(ROLL_ID, specHash, ROUND_1000.round, ROUND_1000.randomness));
    assert.equal(seed, sha256(`${ROLL_ID}:${specHash}:1000:${ROUND_1000.randomness}`));
    const result = await page.rollResult(vector.spec, seed);
    assert.deepEqual(result, vector.result, `${kind}: result`);
    assert.deepEqual(result, server.rollResult(vector.spec, seed));
  }
});

test('400 random rolls of every kind give the server\'s spec hash, seed and result', async () => {
  const random = generator(20261119);
  const kinds = ['dice', 'coin', 'number', 'pick'];
  const cases = Array.from({ length: 400 }, (_, index) => {
    const kind = kinds[index % kinds.length];
    const spec = randomSpec(random, kind);
    return {
      kind,
      spec,
      rollId: Array.from({ length: 10 }, () => random.pick([...'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'])).join(''),
      round: random.whole(1, 60_000_000),
      randomness: sha256(`randomness ${index} ${random.next()}`),
      label: `case ${index}: ${JSON.stringify(spec).slice(0, 120)}`,
    };
  });
  assert.deepEqual(kinds.map(kind => cases.filter(item => item.kind === kind).length), [100, 100, 100, 100]);

  // Checked side by side: each case is a chain of WebCrypto digests, which Node runs off the main thread.
  await Promise.all(cases.map(async ({ kind, spec, rollId, round, randomness, label }) => {
    const specHash = await page.rollSpecHash(spec);
    assert.equal(specHash, server.rollSpecHash(spec), label);
    const seed = await page.rollSeed(rollId, specHash, round, randomness);
    assert.equal(seed, server.rollSeed(rollId, specHash, round, randomness), label);
    const result = await page.rollResult(spec, seed);
    assert.deepEqual(result, server.rollResult(spec, seed), label);
    assert.equal(page.rollSpecProblem(spec), null, label);

    // The result is inside what the spec allows.
    if (kind === 'dice') assert.ok(result.values.every(value => value >= 1 && value <= spec.sides) && result.values.length === spec.count, label);
    if (kind === 'number') assert.ok(result.values[0] >= spec.min && result.values[0] <= spec.max, label);
    if (kind === 'pick') assert.equal(new Set(result.indexes).size, spec.count, label);
  }));
});

test('a spec outside the limits is refused before anything is drawn from it', () => {
  const bad = [
    null, 'dice', [], {}, { kind: 'cards' },
    { kind: 'dice', sides: 0, count: 1 }, { kind: 'dice', sides: 1, count: 1 }, { kind: 'dice', sides: 6.5, count: 1 }, { kind: 'dice', sides: 1_000_001, count: 1 },
    { kind: 'dice', sides: 6 }, { kind: 'dice', sides: 6, count: 0 }, { kind: 'dice', sides: 6, count: 21 }, { kind: 'dice', sides: '6', count: 1 },
    { kind: 'coin' }, { kind: 'coin', count: 1e9 }, { kind: 'coin', count: -1 },
    { kind: 'number', min: 5, max: 5 }, { kind: 'number', min: 6, max: 5 }, { kind: 'number', min: 0 }, { kind: 'number', min: 0, max: 1e16 }, { kind: 'number', min: 0.5, max: 2 },
    { kind: 'pick', options: ['a'], count: 1 }, { kind: 'pick', options: ['a', 'b'], count: 3 }, { kind: 'pick', options: ['a', 'b'], count: 0 },
    { kind: 'pick', options: ['a', 2], count: 1 }, { kind: 'pick', options: 'ab', count: 1 }, { kind: 'pick', options: Array.from({ length: 101 }, (_, i) => `o${i}`), count: 1 },
  ];
  for (const spec of bad) assert.equal(typeof page.rollSpecProblem(spec), 'string', JSON.stringify(spec));
  for (const vector of VECTORS) assert.equal(page.rollSpecProblem(vector.spec), null);
});

// ---- The beacon signature ------------------------------------------------------------------------------------------

test('the BLS check accepts the real round 1000 signature and rejects anything else', async () => {
  assert.equal(await page.verifyBeaconSignature(1000, ROUND_1000.signature), true);
  assert.equal(await page.verifyBeaconSignature(1000, ROUND_1000.signature, server.DRAND.publicKey), true);

  // One bit of the signature changed, at several places.
  for (const at of [0, 1, 20, 47, 95]) {
    const flipped = (Number.parseInt(ROUND_1000.signature[at], 16) ^ 1).toString(16);
    const tampered = ROUND_1000.signature.slice(0, at) + flipped + ROUND_1000.signature.slice(at + 1);
    assert.equal(await page.verifyBeaconSignature(1000, tampered), false, `signature changed at hex digit ${at}`);
  }
  // The real signature, claimed for another round.
  assert.equal(await page.verifyBeaconSignature(1001, ROUND_1000.signature), false);
  assert.equal(await page.verifyBeaconSignature(999, ROUND_1000.signature), false);
  // Not a signature at all.
  for (const junk of ['', 'zz', ROUND_1000.signature.slice(2), `${ROUND_1000.signature}00`, '00'.repeat(48), 'ff'.repeat(48), ROUND_1000.randomness]) {
    assert.equal(await page.verifyBeaconSignature(1000, junk), false, `junk signature ${junk.slice(0, 12)}`);
  }
  for (const round of [0, -1, 1.5, Number.NaN, 2 ** 60]) assert.equal(await page.verifyBeaconSignature(round, ROUND_1000.signature), false, `round ${round}`);
  // A public key that is not the drand group's.
  assert.equal(await page.verifyBeaconSignature(1000, ROUND_1000.signature, 'ab'.repeat(96)), false);
  assert.equal(await page.verifyBeaconSignature(1000, ROUND_1000.signature, server.DRAND.publicKey.slice(2)), false);
});

// ---- The certificate -----------------------------------------------------------------------------------------------

// Round 998 is the current one 1.2 seconds after it is published, so a roll whose joining ends then uses round 1000.
const LOCKED_AT = new Date(server.drandRoundTime(998).getTime() + 1200);

/** A certificate exactly as the server builds it, after the JSON round trip the API puts it through. */
function serverCertificate(spec, change = {}) {
  const specHash = server.rollSpecHash(spec);
  const beacon = { ...ROUND_1000, ...change.beacon };
  const roll = {
    id: ROLL_ID,
    title: 'Who presents first?',
    spec,
    specHash,
    players: [
      { seat: 1, name: 'Planner bot', agentId: null, joinedAt: new Date(LOCKED_AT.getTime() - 7669).toISOString() },
      { seat: 2, name: 'Vendor bot', agentId: 'k3x9q2m7wa', joinedAt: LOCKED_AT.toISOString() },
    ],
    lockedAt: LOCKED_AT,
    beaconRound: beacon.round,
    beaconRandomness: beacon.randomness,
    beaconSignature: beacon.signature,
    result: server.rollResult(spec, server.rollSeed(ROLL_ID, specHash, beacon.round, beacon.randomness)),
    rolledAt: new Date(server.drandRoundTime(beacon.round).getTime() + 640),
    ...change.roll,
  };
  return clone(server.rollCertificate(roll));
}
/** Recomputes the certificate's own hash, as someone who edits a certificate carefully would. */
const rehash = certificate => {
  const { hash: _old, ...body } = certificate;
  return { ...body, hash: sha256(page.canonicalJson(body)) };
};
const drandAnswers = async round => (round === 1000 ? { ...ROUND_1000 } : null);
const verify = (certificate, fetchRound = drandAnswers) => page.verifyCertificate(certificate, { fetchRound });
const statuses = checks => Object.fromEntries(checks.map(check => [check.id, check.status]));
const failing = checks => checks.filter(check => check.status !== 'passed').map(check => `${check.id}:${check.status}`).sort();
const CHECK_IDS = ['spec-hash', 'join-times', 'beacon-chain', 'beacon-round', 'drand-round', 'randomness', 'signature', 'seed', 'result', 'certificate-hash'];

test('a certificate the server builds passes every check, for every kind', async () => {
  assert.equal(server.beaconRoundForLock(LOCKED_AT), 1000);
  for (const vector of VECTORS) {
    const certificate = serverCertificate(vector.spec);
    assert.equal(certificate.seed, vector.seed);
    assert.equal(certificate.statement, server.ROLL_CERTIFICATE_STATEMENT);
    const checks = await verify(certificate);
    assert.deepEqual(checks.map(check => check.id), CHECK_IDS);
    assert.deepEqual(failing(checks), [], `${vector.spec.kind}: ${JSON.stringify(checks.filter(check => check.status !== 'passed'))}`);
    assert.equal(page.checksVerdict(checks), 'passed');
    // Every check says what it found, in words.
    for (const check of checks) assert.ok(check.name.length > 10 && check.detail.length > 20, check.id);
  }
});

test('when drand cannot be reached only that check is left open', async () => {
  const certificate = serverCertificate(VECTORS[0].spec);
  for (const fetchRound of [async () => null, async () => { throw new TypeError('Failed to fetch'); }]) {
    const checks = await verify(certificate, fetchRound);
    assert.deepEqual(failing(checks), ['drand-round:unavailable']);
    assert.match(checks.find(check => check.id === 'drand-round').detail, /Could not reach drand/);
    assert.equal(page.checksVerdict(checks), 'incomplete');
  }
});

test('a changed result is caught, also when the certificate hash is redone', async () => {
  const certificate = serverCertificate(VECTORS[0].spec);
  const better = { ...certificate, result: { values: [6, 6], total: 12, summary: 'Rolled 6 and 6 (total 12)' } };
  assert.deepEqual(failing(await verify(better)), ['certificate-hash:failed', 'result:failed']);
  assert.deepEqual(failing(await verify(rehash(better))), ['result:failed']);
  assert.equal(page.checksVerdict(await verify(rehash(better))), 'failed');
  // The right values under a summary line that says something else.
  const misleading = rehash({ ...certificate, result: { ...certificate.result, summary: 'Rolled 6 and 6 (total 12)' } });
  assert.deepEqual(failing(await verify(misleading)), ['result:failed']);
  // A pick whose order was swapped.
  const pick = serverCertificate(VECTORS[3].spec);
  const swapped = rehash({ ...pick, result: { ...pick.result, values: ['Linus', 'Grace', 'Ada'], indexes: [2, 1, 0] } });
  assert.deepEqual(failing(await verify(swapped)), ['result:failed']);
});

test('a changed spec, seed or player list is caught', async () => {
  const certificate = serverCertificate(VECTORS[0].spec);
  // Two-sided dice under the old spec hash: the hash no longer matches, and the values no longer follow.
  const spec = rehash({ ...certificate, spec: { kind: 'dice', sides: 2, count: 2 } });
  assert.deepEqual(failing(await verify(spec)), ['result:failed', 'spec-hash:failed']);
  // A spec the service would never have accepted is not run at all.
  const endless = rehash({ ...certificate, spec: { kind: 'coin', count: 1e9 } });
  assert.deepEqual(failing(await verify(endless)), ['result:failed', 'spec-hash:failed']);
  const seed = rehash({ ...certificate, seed: sha256('another seed') });
  assert.deepEqual(failing(await verify(seed)), ['result:failed', 'seed:failed']);
  // A player whose join time is after joining ended.
  const late = clone(certificate);
  late.players[1].joinedAt = new Date(LOCKED_AT.getTime() + 1).toISOString();
  assert.deepEqual(failing(await verify(rehash(late))), ['join-times:failed']);
  assert.deepEqual(failing(await verify(rehash({ ...certificate, players: [] }))), ['join-times:failed']);
  // Editing a name changes nothing that is derived, only the certificate's own hash.
  const renamed = clone(certificate);
  renamed.players[0].name = 'Someone else';
  assert.deepEqual(failing(await verify(renamed)), ['certificate-hash:failed']);
});

test('a round that is not the one the lock time gives is caught', async () => {
  const certificate = serverCertificate(VECTORS[0].spec);
  // Joining "ended" three seconds later than the round allows: the rule gives round 1001.
  const moved = rehash({ ...certificate, lockedAt: new Date(LOCKED_AT.getTime() + 3000).toISOString() });
  const checks = await verify(moved);
  assert.deepEqual(failing(checks), ['beacon-round:failed']);
  assert.match(checks.find(check => check.id === 'beacon-round').detail, /round 1001/);
  // The right round under a wrong publication time.
  const time = rehash({ ...certificate, beacon: { ...certificate.beacon, time: new Date(LOCKED_AT.getTime() - 60_000).toISOString() } });
  assert.deepEqual(failing(await verify(time)), ['beacon-round:failed']);
});

test('a made-up beacon value is caught by the signature, with or without drand', async () => {
  // Someone picks a "signature" that leads to a result they like, and derives everything else from it correctly.
  const signature = `${ROUND_1000.signature.slice(0, 40)}${(Number.parseInt(ROUND_1000.signature[40], 16) ^ 1).toString(16)}${ROUND_1000.signature.slice(41)}`;
  const randomness = createHash('sha256').update(Buffer.from(signature, 'hex')).digest('hex');
  const forged = serverCertificate(VECTORS[0].spec, { beacon: { signature, randomness } });
  assert.deepEqual(failing(await verify(forged)), ['drand-round:failed', 'signature:failed']);
  assert.deepEqual(failing(await verify(forged, async () => null)), ['drand-round:unavailable', 'signature:failed']);
  assert.equal(page.checksVerdict(await verify(forged, async () => null)), 'failed');
  // A randomness that is not the hash of the signature.
  const mismatched = serverCertificate(VECTORS[0].spec, { beacon: { randomness: sha256('chosen') } });
  assert.deepEqual(failing(await verify(mismatched)), ['drand-round:failed', 'randomness:failed']);
});

test('the signature is checked against the published drand key, not the one a certificate carries', async () => {
  const certificate = serverCertificate(VECTORS[0].spec);
  const otherKey = rehash({ ...certificate, beacon: { ...certificate.beacon, publicKey: 'ab'.repeat(96) } });
  const checks = statuses(await verify(otherKey));
  assert.equal(checks['beacon-chain'], 'failed');
  assert.equal(checks.signature, 'passed');
  const otherChain = rehash({ ...certificate, beacon: { ...certificate.beacon, chainHash: '00'.repeat(32) } });
  assert.deepEqual(failing(await verify(otherChain)), ['beacon-chain:failed']);
});

test('a certificate that is not in the expected form fails its checks instead of throwing', async () => {
  const certificate = serverCertificate(VECTORS[0].spec);
  const { beacon: _beacon, ...noBeacon } = certificate;
  for (const broken of [{ ...noBeacon, beacon: {} }, { ...certificate, spec: null }, { ...certificate, result: null }, { ...certificate, lockedAt: 'yesterday' }]) {
    const checks = await verify(broken);
    assert.deepEqual(checks.map(check => check.id), CHECK_IDS);
    assert.equal(page.checksVerdict(checks), 'failed');
  }
});

// ---- Reading the round from drand ----------------------------------------------------------------------------------

test('the round is asked of the public relays in turn, until one answers with it', async () => {
  const json = body => ({ ok: true, json: async () => body });
  const asked = [];
  const answers = [
    () => { throw new TypeError('Failed to fetch'); },
    () => ({ ok: false, status: 500, json: async () => ({}) }),
    () => json({ round: 999, randomness: 'aa', signature: 'bb' }),
    () => json({ round: 1000, randomness: ROUND_1000.randomness.toUpperCase(), signature: ROUND_1000.signature }),
  ];
  const fetcher = async (url, init) => {
    asked.push(url);
    // Nothing about the page travels with the request.
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    return answers[asked.length - 1]();
  };
  assert.deepEqual(await page.fetchDrandRound(1000, fetcher), ROUND_1000);
  assert.deepEqual(asked, ['api.drand.sh', 'api2.drand.sh', 'api3.drand.sh', 'drand.cloudflare.com'].map(host => `https://${host}/${server.DRAND.chainHash}/public/1000`));

  assert.equal(await page.fetchDrandRound(1000, async () => { throw new TypeError('Failed to fetch'); }), null);
  assert.equal(await page.fetchDrandRound(1000, async () => ({ ok: true, json: async () => { throw new SyntaxError('not JSON'); } })), null);
  assert.equal(await page.fetchDrandRound(1000, async () => json(null)), null);
  // A relay that never answers is given up on.
  const hangs = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  assert.equal(await page.fetchDrandRound(1000, hangs, 20), null);
});
