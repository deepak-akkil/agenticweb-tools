// Checks a Fair Dice Roll certificate in the browser, without asking AgenticWeb.Tools anything. The rules are the
// published ones (lib/db/src/schema/rolls.ts, /dice/llms.txt), written again with WebCrypto and BigInt so they run in
// a page: no React, no Node. tests/rolls-verify.test.cjs compares the two on the documented test vectors and on
// random seeds: they must stay in step.
import type { RollCertificate, RollResult, RollSpec } from './api';

/** The service's limits. The same numbers as ROLL_LIMITS on the server. */
export const ROLL_LIMITS = {
  sides: { min: 2, max: 1_000_000 },
  // Dice and coins per roll.
  count: { min: 1, max: 20 },
  // `number` bounds: well inside what a JSON number holds exactly.
  number: { min: -1_000_000_000_000_000, max: 1_000_000_000_000_000 },
  options: { min: 2, max: 100, length: 100 },
  title: 200,
  name: 60,
  players: { min: 1, max: 100 },
  joinSeconds: { min: 5, max: 7 * 24 * 60 * 60 },
} as const;

// ---- The beacon ----------------------------------------------------------------------------------------------------

/**
 * drand "quicknet", the League of Entropy's public randomness beacon: its fixed parameters, as published at
 * https://api.drand.sh/<chainHash>/info. A certificate is checked against these, not against the copy it carries.
 */
export const DRAND = {
  network: 'drand quicknet',
  chainHash: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971',
  publicKey:
    '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a',
  scheme: 'bls-unchained-g1-rfc9380',
  genesisSeconds: 1_692_803_367,
  periodSeconds: 3,
} as const;

/** Public relays of the chain, tried in order. Any of them serves the same rounds, and CORS is open on all. */
export const DRAND_RELAYS = ['https://api.drand.sh', 'https://api2.drand.sh', 'https://api3.drand.sh', 'https://drand.cloudflare.com'] as const;

// quicknet's scheme: signatures on G1, the public key on G2, hashed to the curve with this domain separation tag.
const DRAND_DST = 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_';

/** The round that is current (already published) at `time`. */
export function drandRoundAt(time: Date | number) {
  const seconds = Math.floor((typeof time === 'number' ? time : time.getTime()) / 1000);
  return Math.max(1, Math.floor((seconds - DRAND.genesisSeconds) / DRAND.periodSeconds) + 1);
}

/** When a round is published. */
export function drandRoundTime(round: number) {
  return new Date((DRAND.genesisSeconds + (round - 1) * DRAND.periodSeconds) * 1000);
}

/**
 * The round a roll uses, given when joining ended: the second round after the one current at that moment. It is
 * published 3 to 6 seconds later, so it does not exist while anyone can still join.
 */
export function beaconRoundForLock(lockedAt: Date | number) {
  return drandRoundAt(lockedAt) + 2;
}

export const drandRoundUrl = (round: number, relay: string = DRAND_RELAYS[0]) => `${relay}/${DRAND.chainHash}/public/${round}`;

// ---- Hashing -------------------------------------------------------------------------------------------------------

const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

function hexToBytes(hex: string) {
  if (typeof hex !== 'string' || !/^(?:[0-9a-fA-F]{2})*$/.test(hex)) throw new Error('not a hex string');
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index++) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

/** SHA-256 of a text (as UTF-8), lowercase hex. */
export const sha256Hex = async (text: string) => bytesToHex(await sha256(new TextEncoder().encode(text)));

/** JSON with object keys sorted and no whitespace: the same text the server hashed, whatever order keys arrive in. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).filter(key => object[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

// ---- From beacon to result -----------------------------------------------------------------------------------------

/** `sha256(canonical JSON of the spec)`, lowercase hex. */
export const rollSpecHash = (spec: RollSpec) => sha256Hex(canonicalJson(spec));

/** `seed = sha256("<rollId>:<specHash>:<round>:<randomness>")`, lowercase hex. */
export const rollSeed = (rollId: string, specHash: string, round: number, randomness: string) => sha256Hex(`${rollId}:${specHash}:${round}:${randomness}`);

const TWO_256 = 1n << 256n;

/**
 * A stream of fair draws from a seed. Draw number i (0, 1, 2…) reads `sha256("<seed>:<i>")` as one 256-bit
 * big-endian number. `below(n)` returns that number modulo n, after skipping any draw at or above the largest
 * multiple of n (so every outcome is exactly equally likely; a skip has a chance below 2^-200). Each call uses the
 * next draw.
 */
function fairDraws(seed: string) {
  let draw = 0;
  return {
    async below(n: number) {
      const size = BigInt(n);
      const limit = TWO_256 - (TWO_256 % size);
      for (;;) {
        const value = BigInt(`0x${await sha256Hex(`${seed}:${draw++}`)}`);
        if (value < limit) return Number(value % size);
      }
    },
  };
}

const list = (items: (number | string)[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/**
 * The result of a roll, given its spec and seed. Pure: the same spec and seed always give the same result.
 *
 * - dice: one draw per die, `1 + below(sides)`
 * - coin: one draw per coin, `below(2)`: 0 is heads, 1 is tails
 * - number: one draw, `min + below(max - min + 1)`
 * - pick: a partial Fisher-Yates shuffle of the option positions 0…n-1: for i = 0…count-1, swap position i with
 *   position `i + below(n - i)`; the first `count` positions are the picks, in order
 */
export async function rollResult(spec: RollSpec, seed: string): Promise<RollResult> {
  const draws = fairDraws(seed);
  switch (spec.kind) {
    case 'dice': {
      const values: number[] = [];
      for (let die = 0; die < spec.count; die++) values.push(1 + await draws.below(spec.sides));
      const total = values.reduce((sum, value) => sum + value, 0);
      return { values, total, summary: values.length === 1 ? `Rolled ${values[0]}` : `Rolled ${list(values)} (total ${total})` };
    }
    case 'coin': {
      const values: string[] = [];
      for (let coin = 0; coin < spec.count; coin++) values.push(await draws.below(2) === 0 ? 'heads' : 'tails');
      return { values, summary: values.length === 1 ? `The coin landed ${values[0]}` : `The coins landed ${list(values)}` };
    }
    case 'number': {
      const value = spec.min + await draws.below(spec.max - spec.min + 1);
      return { values: [value], summary: `Drew ${value} (from ${spec.min} to ${spec.max})` };
    }
    case 'pick': {
      const order = spec.options.map((_, index) => index);
      for (let i = 0; i < spec.count; i++) {
        const j = i + await draws.below(order.length - i);
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      const indexes = order.slice(0, spec.count);
      const values = indexes.map(index => spec.options[index]!);
      return { values, indexes, summary: values.length === 1 ? `Picked “${values[0]}”` : `Picked, in order: ${values.map(value => `“${value}”`).join(', ')}` };
    }
  }
}

const isWhole = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/**
 * Why a spec is not one the service accepts, or null when it is. A certificate's spec is checked with this before
 * a result is derived from it, so a made-up spec (a die with no sides, a million coins) is refused instead of run.
 */
export function rollSpecProblem(spec: unknown): string | null {
  if (spec === null || typeof spec !== 'object') return 'it is not an object';
  const given = spec as Record<string, unknown>;
  const L = ROLL_LIMITS;
  switch (given['kind']) {
    case 'dice':
      if (!isWhole(given['sides'], L.sides.min, L.sides.max)) return `sides must be a whole number from ${L.sides.min} to ${L.sides.max}`;
      return isWhole(given['count'], L.count.min, L.count.max) ? null : `count must be a whole number from ${L.count.min} to ${L.count.max}`;
    case 'coin':
      return isWhole(given['count'], L.count.min, L.count.max) ? null : `count must be a whole number from ${L.count.min} to ${L.count.max}`;
    case 'number':
      if (!isWhole(given['min'], L.number.min, L.number.max) || !isWhole(given['max'], L.number.min, L.number.max)) return 'min and max must be whole numbers within the allowed range';
      return given['min'] < given['max'] ? null : 'max must be greater than min';
    case 'pick': {
      const options = given['options'];
      if (!Array.isArray(options) || options.length < L.options.min || options.length > L.options.max || options.some(option => typeof option !== 'string')) {
        return `options must be a list of ${L.options.min} to ${L.options.max} texts`;
      }
      return isWhole(given['count'], 1, options.length) ? null : 'count must be a whole number from 1 to the number of options';
    }
    default:
      return 'kind must be dice, coin, number or pick';
  }
}

// ---- The beacon round, checked ---------------------------------------------------------------------------------------

export type DrandRound = { round: number; randomness: string; signature: string };

/**
 * A round as one of the public drand relays serves it, or null when none of them answered with it. Nothing about
 * the page is sent along: no cookies, no referrer.
 */
export async function fetchDrandRound(round: number, fetcher: typeof fetch = fetch, timeoutMs = 4000): Promise<DrandRound | null> {
  for (const relay of DRAND_RELAYS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(drandRoundUrl(round, relay), { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) continue;
      const data = await response.json() as Partial<Record<keyof DrandRound, unknown>> | null;
      if (data && Number(data.round) === round && typeof data.randomness === 'string' && typeof data.signature === 'string') {
        return { round, randomness: data.randomness.toLowerCase(), signature: data.signature.toLowerCase() };
      }
    } catch {
      // This relay did not answer in time, or not with JSON: the next one is asked.
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * Whether `signature` is the drand group's BLS signature for `round`: a 48-byte G1 point over
 * `sha256(round as 8 bytes, big-endian)`, checked against the group's 96-byte G2 public key. The curve library is
 * loaded only when this runs, so it stays out of the page's own bundle; the promise rejects when it cannot be loaded.
 */
export async function verifyBeaconSignature(round: number, signature: string, publicKey: string = DRAND.publicKey): Promise<boolean> {
  if (!Number.isSafeInteger(round) || round < 1) return false;
  let signatureBytes: Uint8Array;
  let publicKeyBytes: Uint8Array;
  try {
    signatureBytes = hexToBytes(signature);
    publicKeyBytes = hexToBytes(publicKey);
  } catch {
    return false;
  }
  if (signatureBytes.length !== 48 || publicKeyBytes.length !== 96) return false;
  const roundBytes = new Uint8Array(8);
  new DataView(roundBytes.buffer).setBigUint64(0, BigInt(round));
  const message = await sha256(roundBytes);
  const { bls12_381 } = await import('@noble/curves/bls12-381.js');
  const signatures = bls12_381.shortSignatures;
  try {
    return signatures.verify(signatureBytes, signatures.hash(message, DRAND_DST), publicKeyBytes);
  } catch {
    // A signature that is not a point on the curve throws while it is decoded.
    return false;
  }
}

// ---- The certificate -----------------------------------------------------------------------------------------------

/** `unavailable`: the check could not be run (drand or the curve library could not be reached). It says nothing either way. */
export type CheckStatus = 'passed' | 'failed' | 'unavailable';

export type CertificateCheck = {
  id: 'spec-hash' | 'join-times' | 'beacon-chain' | 'beacon-round' | 'drand-round' | 'randomness' | 'signature' | 'seed' | 'result' | 'certificate-hash';
  /** What the check establishes when it passes. */
  name: string;
  status: CheckStatus;
  /** One plain sentence or two: what was found. */
  detail: string;
};

export type VerifyOptions = {
  /** Reads a round from drand; null when drand could not be reached. Defaults to the public relays. */
  fetchRound?: (round: number) => Promise<DrandRound | null>;
};

type Outcome = Pick<CertificateCheck, 'status' | 'detail'>;
const passed = (detail: string): Outcome => ({ status: 'passed', detail });
const failed = (detail: string): Outcome => ({ status: 'failed', detail });
const unavailable = (detail: string): Outcome => ({ status: 'unavailable', detail });
const short = (hex: string) => `${hex.slice(0, 16)}…`;

/**
 * Checks a certificate, step by step, the way anyone can: every value in it is recomputed from the values before
 * it, and the beacon round is checked against the drand public key. Returns one entry per check, in reading order.
 *
 * What it shows when everything passes: the result follows from the roll id, the spec and a drand round that was
 * named when joining ended and published afterwards, so nobody chose it. What it cannot show: that the join times
 * and the moment joining ended are true. Those are recorded by AgenticWeb.Tools.
 */
export async function verifyCertificate(certificate: RollCertificate, options: VerifyOptions = {}): Promise<CertificateCheck[]> {
  const fetchRound = options.fetchRound ?? (round => fetchDrandRound(round));
  const run = async (id: CertificateCheck['id'], name: string, check: () => Outcome | Promise<Outcome>): Promise<CertificateCheck> => {
    try {
      return { id, name, ...(await check()) };
    } catch {
      return { id, name, ...failed('This check could not be run: the certificate is not in the expected form.') };
    }
  };
  const { beacon } = certificate;
  const lockedMs = Date.parse(certificate.lockedAt);

  return Promise.all([
    run('spec-hash', 'The spec hash matches the spec', async () => {
      const actual = await rollSpecHash(certificate.spec);
      return actual === certificate.specHash
        ? passed(`SHA-256 of the spec’s canonical JSON is ${short(actual)}, the spec hash in the certificate.`)
        : failed(`The spec hashes to ${short(actual)}, not to the spec hash in the certificate.`);
    }),

    run('join-times', 'Every player joined before joining ended', () => {
      const { players } = certificate;
      if (!Array.isArray(players) || !players.length) return failed('The certificate lists no players.');
      if (Number.isNaN(lockedMs)) return failed('The time joining ended is not a valid date.');
      for (const player of players) {
        const joinedMs = Date.parse(player.joinedAt);
        if (Number.isNaN(joinedMs)) return failed(`The join time of seat ${player.seat} is not a valid date.`);
        if (joinedMs > lockedMs) return failed(`Seat ${player.seat} joined at ${player.joinedAt}, after joining ended at ${certificate.lockedAt}.`);
      }
      return passed(`${players.length === 1 ? 'The one player' : `All ${players.length} players`} joined at or before ${certificate.lockedAt}, when joining ended. These times are recorded by AgenticWeb.Tools.`);
    }),

    run('beacon-chain', 'The beacon is drand quicknet', () => (
      beacon.chainHash === DRAND.chainHash && beacon.publicKey === DRAND.publicKey && beacon.scheme === DRAND.scheme
        ? passed('The chain hash, public key and scheme in the certificate are the published ones of drand quicknet.')
        : failed('The certificate names a chain hash, public key or scheme that is not drand quicknet’s. The other checks use the published quicknet values.')
    )),

    run('beacon-round', 'The round was named when joining ended', () => {
      if (Number.isNaN(lockedMs)) return failed('The time joining ended is not a valid date.');
      if (!Number.isSafeInteger(beacon.round) || beacon.round < 1) return failed('The round is not a round number.');
      const expected = beaconRoundForLock(lockedMs);
      if (beacon.round !== expected) return failed(`Joining ended at ${certificate.lockedAt}, which gives round ${expected}. The certificate uses round ${beacon.round}.`);
      const publishedMs = drandRoundTime(beacon.round).getTime();
      if (publishedMs <= lockedMs) return failed(`Round ${beacon.round} was published before joining ended.`);
      if (Date.parse(beacon.time) !== publishedMs) return failed(`Round ${beacon.round} was published at ${new Date(publishedMs).toISOString()}, not at the time the certificate gives.`);
      return passed(`Round ${beacon.round} is the second round after the one current when joining ended. It was published ${((publishedMs - lockedMs) / 1000).toFixed(1)} seconds later, so its value did not exist while anyone could still join.`);
    }),

    run('drand-round', 'drand publishes the same round', async () => {
      const published = await fetchRound(beacon.round).catch(() => null);
      if (!published) return unavailable('Could not reach drand, so the round was not compared with drand’s own copy. The signature check does not need drand to answer.');
      return published.randomness === beacon.randomness && published.signature === beacon.signature
        ? passed(`drand returned round ${beacon.round} with the same randomness and signature.`)
        : failed(`drand’s round ${beacon.round} does not have the randomness and signature in the certificate.`);
    }),

    run('randomness', 'The randomness is the hash of the signature', async () => {
      const actual = bytesToHex(await sha256(hexToBytes(beacon.signature)));
      return actual === beacon.randomness
        ? passed(`SHA-256 of the signature bytes is ${short(actual)}, the randomness in the certificate.`)
        : failed('SHA-256 of the signature bytes is not the randomness in the certificate.');
    }),

    run('signature', 'The signature is the drand group’s', async () => {
      let valid: boolean;
      try {
        valid = await verifyBeaconSignature(beacon.round, beacon.signature);
      } catch {
        return unavailable('The code that checks the signature could not be loaded, so the signature was not checked. Check your connection and try again.');
      }
      return valid
        ? passed(`The BLS signature verifies against the drand quicknet public key for round ${beacon.round}. Only the drand group, acting together, can produce it.`)
        : failed(`This is not a valid drand quicknet signature for round ${beacon.round}.`);
    }),

    run('seed', 'The seed recomputes', async () => {
      const actual = await rollSeed(certificate.rollId, certificate.specHash, beacon.round, beacon.randomness);
      return actual === certificate.seed
        ? passed(`SHA-256 of “roll id:spec hash:round:randomness” is ${short(actual)}, the seed in the certificate.`)
        : failed('The roll id, spec hash, round and randomness do not hash to the seed in the certificate.');
    }),

    run('result', 'The result recomputes', async () => {
      const problem = rollSpecProblem(certificate.spec);
      if (problem) return failed(`The spec is not one the service accepts (${problem}), so no result follows from it.`);
      const { summary, ...drawn } = await rollResult(certificate.spec, certificate.seed);
      const { summary: statedSummary, ...stated } = certificate.result;
      if (canonicalJson(drawn) !== canonicalJson(stated)) return failed('The draws from the seed give a different result than the one in the certificate.');
      if (summary !== statedSummary) return failed('The values match, but the summary line is not the one those values give.');
      return passed('The draws from the seed give exactly the result in the certificate.');
    }),

    run('certificate-hash', 'The certificate hash recomputes', async () => {
      const { hash, ...body } = certificate;
      const actual = await sha256Hex(canonicalJson(body));
      return actual === hash
        ? passed(`SHA-256 of the certificate without its hash is ${short(actual)}. Two parties can compare this one value.`)
        : failed('The certificate does not hash to the hash it carries.');
    }),
  ]);
}

/** `failed` when any check failed; `incomplete` when none failed but one could not be run; else `passed`. */
export function checksVerdict(checks: CertificateCheck[]): 'passed' | 'failed' | 'incomplete' {
  if (checks.some(check => check.status === 'failed')) return 'failed';
  return checks.some(check => check.status === 'unavailable') ? 'incomplete' : 'passed';
}
