// Fair Dice Roll: the rules that need no database (lib/db/src/schema/rolls.ts) and the beacon signature check
// (api-server/src/lib/beacon.ts). Nothing here opens a socket: the beacon round is a recorded one.
// Run from the repo root: node --test "artifacts/html-presentation-studio/tests/rolls-rules.test.cjs"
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
// the source file's own folder, as Node would. `stubs` replaces what a test must not load (the logger) and maps
// the workspace schema entry point to its source.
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

const rules = load(path.join(repo, 'lib/db/src/schema/rolls.ts'));
const {
  DRAND, ROLL_LIMITS, beaconRoundForLock, drandRoundAt, drandRoundTime, drandRoundUrl, isFinalRollStatus, rollAtDeadline, rollCertificate, rollResult,
  rollSeed, rollSpecHash, rollSpecText, rollStatusText,
} = rules;
const { canonicalJson } = load(path.join(repo, 'lib/db/src/schema/runs.ts'));
const warnings = [];
const beacon = load(path.join(repo, 'artifacts/api-server/src/lib/beacon.ts'), {
  '@workspace/db/schema': schemaIndex,
  './logger': { logger: { warn: (...args) => warnings.push(args) } },
});

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

// drand quicknet round 1000, as every relay serves it.
const ROUND = 1000;
const SIGNATURE = 'b44679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e39';
const RANDOMNESS = 'fe290beca10872ef2fb164d2aa4442de4566183ec51c56ff3cd603d930e54fdd';
const ROLL_ID = 'aB3dE5fG7h';

// The published test vectors (public/dice/llms.txt and seo/dice.html quote these).
const VECTORS = [
  { spec: { kind: 'dice', sides: 6, count: 2 }, specHash: 'e462a66c4cb5ac4d0bcc379c8a7b4bbc68839c3e639210495098423c263509e4', seed: '59b114ad8f895641d36843f3abc87bd1a01104d7a39cf5233483dc9fc8e3ed8c', result: { values: [3, 5], total: 8 } },
  { spec: { kind: 'coin', count: 1 }, specHash: '4850cf9f2ac266124fea5a11334c00be11ea5f94f61077463605dcb08412076b', seed: '2025ed4b5ed84731c47d48f77785bfc6609b6cd8f5397210a0ddb3189449d0b3', result: { values: ['tails'] } },
  { spec: { kind: 'number', min: 0, max: 100 }, specHash: 'ee0bf8ea2a882583d0a518c4fd6e713c921f690120fe57cb9b95edb848f3fb3d', seed: '705be63720ef2c5d7a12483bbb5e732f2f67073a83efebbda95707bf9f9a1bba', result: { values: [0] } },
  { spec: { kind: 'pick', options: ['Ada', 'Grace', 'Linus'], count: 3 }, specHash: '85a958f7933f1a723fab0b75f2ef69949311baf50f39aeb56472d0dba16f6ccf', seed: 'd2ef7b5879969bf079e35aded6278f4ade3dcdc38d2dce512357347fac3273ff', result: { values: ['Grace', 'Linus', 'Ada'], indexes: [1, 2, 0] } },
];

test('the published test vectors hold', () => {
  for (const vector of VECTORS) {
    const specHash = rollSpecHash(vector.spec);
    assert.equal(specHash, vector.specHash);
    const seed = rollSeed(ROLL_ID, specHash, ROUND, RANDOMNESS);
    assert.equal(seed, vector.seed);
    const { summary, ...result } = rollResult(vector.spec, seed);
    assert.deepEqual(result, vector.result);
    assert.equal(typeof summary, 'string');
  }
});

test('the spec hash and the seed are what the reference says they are', () => {
  const spec = { count: 2, kind: 'dice', sides: 6 };
  // Key order does not matter: the hash is over the canonical JSON.
  assert.equal(rollSpecHash(spec), sha256('{"count":2,"kind":"dice","sides":6}'));
  assert.equal(rollSpecHash(spec), rollSpecHash({ kind: 'dice', sides: 6, count: 2 }));
  assert.equal(rollSeed('abc', 'ff', 7, '00'), sha256('abc:ff:7:00'));
});

test('a draw is sha256("<seed>:<i>") as a 256-bit number, modulo the range', () => {
  const seed = sha256('any seed');
  const draw = i => BigInt(`0x${sha256(`${seed}:${i}`)}`);
  assert.deepEqual(rollResult({ kind: 'dice', sides: 20, count: 3 }, seed).values, [0, 1, 2].map(i => 1 + Number(draw(i) % 20n)));
  assert.deepEqual(rollResult({ kind: 'coin', count: 4 }, seed).values, [0, 1, 2, 3].map(i => (draw(i) % 2n === 0n ? 'heads' : 'tails')));
  assert.deepEqual(rollResult({ kind: 'number', min: -5, max: 5 }, seed).values, [-5 + Number(draw(0) % 11n)]);
  // pick: a partial Fisher-Yates shuffle over the option positions.
  const options = ['a', 'b', 'c', 'd', 'e'];
  const order = [0, 1, 2, 3, 4];
  for (let i = 0; i < 2; i++) {
    const j = i + Number(draw(i) % BigInt(5 - i));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const picked = rollResult({ kind: 'pick', options, count: 2 }, seed);
  assert.deepEqual(picked.indexes, order.slice(0, 2));
  assert.deepEqual(picked.values, order.slice(0, 2).map(index => options[index]));
});

test('results stay inside what the spec allows, and the same seed always gives the same result', () => {
  for (let i = 0; i < 400; i++) {
    const seed = sha256(`seed ${i}`);
    const dice = rollResult({ kind: 'dice', sides: 6, count: 20 }, seed);
    assert.equal(dice.values.length, 20);
    assert.ok(dice.values.every(value => Number.isInteger(value) && value >= 1 && value <= 6));
    assert.equal(dice.total, dice.values.reduce((sum, value) => sum + value, 0));

    const wide = rollResult({ kind: 'dice', sides: ROLL_LIMITS.sides.max, count: 1 }, seed).values[0];
    assert.ok(wide >= 1 && wide <= ROLL_LIMITS.sides.max);

    const number = rollResult({ kind: 'number', min: ROLL_LIMITS.number.min, max: ROLL_LIMITS.number.max }, seed).values[0];
    assert.ok(Number.isSafeInteger(number) && number >= ROLL_LIMITS.number.min && number <= ROLL_LIMITS.number.max);
    const narrow = rollResult({ kind: 'number', min: 7, max: 8 }, seed).values[0];
    assert.ok(narrow === 7 || narrow === 8);

    const options = Array.from({ length: 10 }, (_, index) => `option ${index}`);
    const pick = rollResult({ kind: 'pick', options, count: 10 }, seed);
    assert.deepEqual([...pick.indexes].sort((a, b) => a - b), options.map((_, index) => index), 'picking every option is a permutation');
    assert.deepEqual(pick.values, pick.indexes.map(index => options[index]));

    assert.deepEqual(rollResult({ kind: 'dice', sides: 6, count: 20 }, seed), dice);
  }
});

test('outcomes are evenly spread', () => {
  const faces = Array(6).fill(0);
  const first = Array(4).fill(0);
  let heads = 0;
  const rounds = 12000;
  for (let i = 0; i < rounds; i++) {
    const seed = rollSeed('spread', 'spec', i, 'beacon');
    faces[rollResult({ kind: 'dice', sides: 6, count: 1 }, seed).values[0] - 1]++;
    first[rollResult({ kind: 'pick', options: ['a', 'b', 'c', 'd'], count: 1 }, seed).indexes[0]]++;
    if (rollResult({ kind: 'coin', count: 1 }, seed).values[0] === 'heads') heads++;
  }
  // Fixed inputs, so this cannot flake: each share is within 10% of its expected value.
  for (const count of faces) assert.ok(Math.abs(count - rounds / 6) < rounds / 60, `dice faces: ${faces}`);
  for (const count of first) assert.ok(Math.abs(count - rounds / 4) < rounds / 40, `first pick: ${first}`);
  assert.ok(Math.abs(heads - rounds / 2) < rounds / 20, `heads: ${heads}`);
});

test('a roll uses a beacon round that is published 3 to 6 seconds after joining ended', () => {
  assert.equal(DRAND.periodSeconds, 3);
  assert.equal(drandRoundAt(DRAND.genesisSeconds * 1000), 1);
  assert.equal(drandRoundAt(DRAND.genesisSeconds * 1000 + 2999), 1);
  assert.equal(drandRoundAt(DRAND.genesisSeconds * 1000 + 3000), 2);
  assert.equal(drandRoundTime(1).getTime(), DRAND.genesisSeconds * 1000);
  assert.equal(drandRoundAt(drandRoundTime(34100356)), 34100356);
  assert.equal(drandRoundUrl(7), `https://api.drand.sh/${DRAND.chainHash}/public/7`);

  const start = Date.UTC(2026, 10, 19, 16, 7, 0);
  for (let offset = 0; offset < 9000; offset += 37) {
    const lockedAt = start + offset;
    const round = beaconRoundForLock(lockedAt);
    const ahead = drandRoundTime(round).getTime() - lockedAt;
    assert.ok(ahead > 3000 && ahead <= 6000, `locked at +${offset} ms: round is ${ahead} ms ahead`);
    assert.equal(beaconRoundForLock(new Date(lockedAt)), round);
  }
});

test('an open roll whose join window ended is void if it waited for players, and rolls if it only had a window', () => {
  const deadline = new Date('2026-11-19T16:00:00.000Z');
  const before = new Date(deadline.getTime() - 1);
  const waiting = { status: 'open', playersNeeded: 3, joinDeadline: deadline };
  const windowed = { status: 'open', playersNeeded: null, joinDeadline: deadline };
  assert.equal(rollAtDeadline(waiting, before), null);
  assert.equal(rollAtDeadline(windowed, before), null);
  assert.deepEqual(rollAtDeadline(waiting, deadline), { status: 'void', lockedAt: deadline, voidReason: 'not_enough_players' });
  // Joining ended at the deadline itself, however much later somebody looks.
  assert.deepEqual(rollAtDeadline(windowed, new Date(deadline.getTime() + 60_000)), { status: 'rolling', lockedAt: deadline, voidReason: null });
  for (const status of ['rolling', 'rolled', 'void']) assert.equal(rollAtDeadline({ ...windowed, status }, new Date(deadline.getTime() + 1)), null);
  assert.equal(isFinalRollStatus('rolled'), true);
  assert.equal(isFinalRollStatus('void'), true);
  assert.equal(isFinalRollStatus('open'), false);
  assert.equal(isFinalRollStatus('rolling'), false);
});

test('the certificate exists only for a rolled roll, carries what is needed to check it, and never the token', () => {
  const spec = { kind: 'dice', sides: 6, count: 2 };
  const lockedAt = new Date('2026-11-19T16:07:08.789Z');
  const round = beaconRoundForLock(lockedAt);
  const seed = rollSeed(ROLL_ID, rollSpecHash(spec), round, RANDOMNESS);
  const roll = {
    id: ROLL_ID, title: 'Who goes first?', spec, specHash: rollSpecHash(spec), playersNeeded: 2, joinDeadline: new Date('2026-11-26T16:07:01.120Z'),
    players: [
      { seat: 1, name: 'Planner bot', agentId: null, joinedAt: '2026-11-19T16:07:01.120Z' },
      { seat: 2, name: 'Vendor bot', agentId: 'Ag3nT7kQ2z', joinedAt: '2026-11-19T16:07:08.789Z' },
    ],
    adminTokenHash: 'not for anyone', status: 'rolled', lockedAt, beaconRound: round, beaconRandomness: RANDOMNESS, beaconSignature: SIGNATURE,
    result: rollResult(spec, seed), rolledAt: new Date('2026-11-19T16:07:12.640Z'), voidReason: null, createdAt: new Date('2026-11-19T16:07:01.120Z'),
  };
  assert.equal(rollCertificate({ ...roll, result: null, rolledAt: null, beaconRandomness: null, beaconSignature: null }), null);
  assert.equal(rollCertificate({ ...roll, lockedAt: null, beaconRound: null }), null);

  const certificate = rollCertificate(roll);
  assert.equal(certificate.version, 1);
  assert.equal(certificate.rollId, ROLL_ID);
  assert.deepEqual(certificate.spec, spec);
  assert.deepEqual(certificate.players, roll.players);
  assert.equal(certificate.lockedAt, '2026-11-19T16:07:08.789Z');
  assert.deepEqual(certificate.beacon, {
    network: 'drand quicknet', chainHash: DRAND.chainHash, publicKey: DRAND.publicKey, scheme: 'bls-unchained-g1-rfc9380', round,
    time: drandRoundTime(round).toISOString(), randomness: RANDOMNESS, signature: SIGNATURE, url: drandRoundUrl(round),
  });
  assert.ok(new Date(certificate.beacon.time) > lockedAt, 'the round is published after joining ended');
  assert.equal(certificate.seed, seed);
  assert.deepEqual(certificate.result, roll.result);
  assert.ok(!JSON.stringify(certificate).includes('not for anyone'));

  const { hash, ...body } = certificate;
  assert.equal(hash, sha256(canonicalJson(body)));
  assert.notEqual(rollCertificate({ ...roll, players: [roll.players[0]] }).hash, hash, 'a different player list is a different certificate');
});

test('a spec reads as plain words', () => {
  assert.equal(rollSpecText({ kind: 'dice', sides: 6, count: 1 }), 'One die with 6 sides');
  assert.equal(rollSpecText({ kind: 'dice', sides: 20, count: 2 }), '2 dice with 20 sides each');
  assert.equal(rollSpecText({ kind: 'coin', count: 1 }), 'One coin toss');
  assert.equal(rollSpecText({ kind: 'number', min: 0, max: 100 }), 'A whole number from 0 to 100');
  assert.equal(rollSpecText({ kind: 'pick', options: ['a', 'b', 'c'], count: 1 }), 'One of 3 options');
  assert.equal(rollSpecText({ kind: 'pick', options: ['a', 'b', 'c'], count: 3 }), '3 of 3 options, in order');
});

test('the status line says who has joined, how many are missing and what happens next', () => {
  const deadline = new Date('2026-11-26T16:07:01.120Z');
  const planner = { seat: 1, name: 'Planner bot', agentId: null, joinedAt: '2026-11-19T16:07:01.120Z' };
  const vendor = { seat: 2, name: 'Vendor bot', agentId: 'Ag3nT7kQ2z', joinedAt: '2026-11-19T16:07:08.789Z' };
  const base = { playersNeeded: 3, joinDeadline: deadline, beaconRound: null, result: null };

  // Waiting for players: the count, the names of those who are in, and what the deadline means.
  assert.equal(rollStatusText({ ...base, status: 'open', players: [planner] }),
    'Open: 1 of 3 players joined so far: “Planner bot”. Waiting for 2 more: the roll happens the moment the last one joins. If it is not full by 2026-11-26T16:07:01.120Z it is void.');
  // A seat attributed to an agent profile says so: that one is verified, a bare name is not.
  assert.equal(rollStatusText({ ...base, status: 'open', players: [planner, vendor] }),
    'Open: 2 of 3 players joined so far: “Planner bot”, “Vendor bot” (agent profile Ag3nT7kQ2z). Waiting for 1 more: the roll happens the moment the last one joins. If it is not full by 2026-11-26T16:07:01.120Z it is void.');
  // A roll that happens when its window ends has nobody to wait for.
  assert.equal(rollStatusText({ ...base, playersNeeded: null, status: 'open', players: [planner] }),
    'Open: 1 player joined so far: “Planner bot”. The roll happens at 2026-11-26T16:07:01.120Z with whoever has joined by then.');

  const round = beaconRoundForLock(new Date('2026-11-19T16:07:08.789Z'));
  assert.equal(rollStatusText({ ...base, playersNeeded: 2, status: 'rolling', players: [planner, vendor], beaconRound: round }),
    `Joining has ended with 2 players: “Planner bot”, “Vendor bot” (agent profile Ag3nT7kQ2z). The result comes from beacon round ${round}, published at ${drandRoundTime(round).toISOString()}: read the roll again in a few seconds.`);
  assert.equal(rollStatusText({ ...base, playersNeeded: 2, status: 'rolled', players: [planner, vendor], beaconRound: round, result: { values: ['tails'], summary: 'The coin landed tails' } }),
    'Final: The coin landed tails. Joined before it rolled: “Planner bot”, “Vendor bot” (agent profile Ag3nT7kQ2z).');
  assert.equal(rollStatusText({ ...base, status: 'void', players: [planner, vendor] }),
    'Void: only 2 of 3 players had joined (“Planner bot”, “Vendor bot” (agent profile Ag3nT7kQ2z)) when the join window ended at 2026-11-26T16:07:01.120Z. There is no result.');

  // A crowded roll names the first five and counts the rest.
  const crowd = Array.from({ length: 8 }, (_, index) => ({ seat: index + 1, name: `P${index + 1}`, agentId: null, joinedAt: '2026-11-19T16:07:01.120Z' }));
  assert.match(rollStatusText({ ...base, playersNeeded: 10, status: 'open', players: crowd }), /^Open: 8 of 10 players joined so far: “P1”, “P2”, “P3”, “P4”, “P5” and 3 more. Waiting for 2 more:/);
});

test('a real beacon round verifies against the drand public key, and anything altered does not', () => {
  const genuine = { round: ROUND, randomness: RANDOMNESS, signature: SIGNATURE };
  assert.equal(beacon.isGenuineBeaconRound(genuine), true);
  // The signature is for round 1000 only.
  assert.equal(beacon.isGenuineBeaconRound({ ...genuine, round: 1001 }), false);
  // Randomness that is not the hash of the signature.
  assert.equal(beacon.isGenuineBeaconRound({ ...genuine, randomness: sha256('made up') }), false);
  // A different signature with its matching randomness: a consistent pair is not enough, the group must have signed it.
  const forged = `${SIGNATURE.slice(0, -2)}${SIGNATURE.endsWith('39') ? '38' : '39'}`;
  assert.equal(beacon.isGenuineBeaconRound({ round: ROUND, signature: forged, randomness: createHash('sha256').update(Buffer.from(forged, 'hex')).digest('hex') }), false);
  for (const broken of [{ ...genuine, signature: 'zz' }, { ...genuine, signature: '' }, { ...genuine, round: 0 }, { ...genuine, round: 1.5 }, { ...genuine, randomness: 'short' }]) {
    assert.equal(beacon.isGenuineBeaconRound(broken), false);
  }
});

test('a relay that returns a round that does not verify is passed over; a round not yet published gives nothing', async () => {
  const realFetch = globalThis.fetch;
  const asked = [];
  const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  try {
    // The first relay lies, the second is down, the third has the real round.
    const answers = [json(200, { round: ROUND, randomness: sha256('made up'), signature: SIGNATURE }), null, json(200, { round: ROUND, randomness: RANDOMNESS, signature: SIGNATURE })];
    globalThis.fetch = async url => {
      asked.push(String(url));
      const answer = answers.shift();
      if (!answer) throw new Error('connection refused');
      return answer;
    };
    assert.deepEqual(await beacon.fetchBeaconRound(ROUND), { round: ROUND, randomness: RANDOMNESS, signature: SIGNATURE });
    assert.equal(asked.length, 3);
    assert.ok(asked.every(url => url.endsWith(`/${DRAND.chainHash}/public/${ROUND}`)));
    assert.equal(new Set(asked).size, 3, 'three different relays');

    // A verified round never changes, so it is not fetched again.
    assert.deepEqual(await beacon.fetchBeaconRound(ROUND), { round: ROUND, randomness: RANDOMNESS, signature: SIGNATURE });
    assert.equal(asked.length, 3);

    // Not published yet: no other relay is asked, and nothing is remembered.
    globalThis.fetch = async url => { asked.push(String(url)); return json(425, null); };
    assert.equal(await beacon.fetchBeaconRound(999_999_999), null);
    assert.equal(asked.length, 4);
    assert.equal(await beacon.fetchBeaconRound(999_999_999), null);
    assert.equal(asked.length, 5);

    // A relay that answers for another round is not believed.
    globalThis.fetch = async () => json(200, { round: ROUND, randomness: RANDOMNESS, signature: SIGNATURE });
    assert.equal(await beacon.fetchBeaconRound(2000), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});
