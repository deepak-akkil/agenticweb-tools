import { createHash } from "node:crypto";
import { bls12_381 } from "@noble/curves/bls12-381.js";
// The schema entry point, not "@workspace/db": it holds only table definitions and pure rules, so importing it does
// not need DATABASE_URL and the server still boots without a database.
import { DRAND } from "@workspace/db/schema";
import { logger } from "./logger";

// The public randomness beacon behind Fair Dice Roll (drand quicknet, see DRAND in lib/db/src/schema/rolls.ts).
// A round is fetched from one of the public relays and is used only after its signature checks out against the
// group's public key, so a relay (or anything between it and this server) cannot hand us a made-up value.

export type BeaconRound = { round: number; randomness: string; signature: string };

// Any relay serves the same rounds; they are tried in order.
const RELAYS = ["https://api.drand.sh", "https://api2.drand.sh", "https://api3.drand.sh", "https://drand.cloudflare.com"];
const RELAY_TIMEOUT_MS = 4000;
// quicknet's scheme (bls-unchained-g1-rfc9380): signatures on G1, the public key on G2, this domain separation tag.
const DST = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";
const PUBLIC_KEY = Buffer.from(DRAND.publicKey, "hex");

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();

/**
 * Whether these are the real contents of a quicknet round: the signature is the group's BLS signature over
 * `sha256(round as 8 bytes, big-endian)`, and the randomness is `sha256(signature)`.
 */
export function isGenuineBeaconRound(beacon: BeaconRound): boolean {
  if (!Number.isSafeInteger(beacon.round) || beacon.round < 1) return false;
  if (!/^[0-9a-f]{96}$/.test(beacon.signature) || !/^[0-9a-f]{64}$/.test(beacon.randomness)) return false;
  const signature = Buffer.from(beacon.signature, "hex");
  if (sha256(signature).toString("hex") !== beacon.randomness) return false;
  const round = Buffer.alloc(8);
  round.writeBigUInt64BE(BigInt(beacon.round));
  try {
    const signatures = bls12_381.shortSignatures;
    return signatures.verify(signature, signatures.hash(sha256(round), DST), PUBLIC_KEY);
  } catch {
    // A signature that is not a point on the curve throws while it is decoded.
    return false;
  }
}

async function askRelay(relay: string, round: number): Promise<BeaconRound | "not_yet" | null> {
  const response = await fetch(`${relay}/${DRAND.chainHash}/public/${round}`, {
    headers: { accept: "application/json", "user-agent": "agenticweb-tools (+https://agenticweb.tools/dice)" },
    redirect: "error",
    signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
  });
  // 425 Too Early: the round has not been produced yet. Some relays answer 404 for the same thing.
  if (response.status === 425 || response.status === 404) return "not_yet";
  if (!response.ok) return null;
  const data = (await response.json()) as Partial<BeaconRound> | null;
  const beacon = { round: Number(data?.round), randomness: String(data?.randomness ?? "").toLowerCase(), signature: String(data?.signature ?? "").toLowerCase() };
  if (beacon.round !== round || !isGenuineBeaconRound(beacon)) {
    logger.warn({ relay, round }, "A beacon relay returned a round that does not verify");
    return null;
  }
  return beacon;
}

// Rolls that end in the same three seconds share a round. A verified round never changes, so it is kept; a round
// that is not there yet is not.
const known = new Map<number, BeaconRound>();
const inFlight = new Map<number, Promise<BeaconRound | null>>();

/** The verified contents of a round, or null when it is not published yet or no relay could be reached. */
export function fetchBeaconRound(round: number): Promise<BeaconRound | null> {
  const cached = known.get(round);
  if (cached) return Promise.resolve(cached);
  let pending = inFlight.get(round);
  if (!pending) {
    pending = (async () => {
      for (const relay of RELAYS) {
        try {
          const beacon = await askRelay(relay, round);
          if (beacon === "not_yet") return null;
          if (beacon) {
            if (known.size >= 500) known.delete(known.keys().next().value!);
            known.set(round, beacon);
            return beacon;
          }
        } catch (err) {
          logger.warn({ relay, round, message: err instanceof Error ? err.message : String(err) }, "A beacon relay could not be reached");
        }
      }
      return null;
    })().finally(() => inFlight.delete(round));
    inFlight.set(round, pending);
  }
  return pending;
}
