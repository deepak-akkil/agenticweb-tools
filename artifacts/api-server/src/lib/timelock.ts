import { decryptAge, encryptAge } from "tlock-js/age/age-encrypt-decrypt";
import { readAge } from "tlock-js/age/age-reader-writer";
import { decodeArmor, encodeArmor, isProbablyArmored } from "tlock-js/age/armor";
import { decryptOnG2 } from "tlock-js/crypto/ibe";
import { createTimelockEncrypter } from "tlock-js/drand/timelock-encrypter";
// Pure rules only; needs no database (see the note in lib/beacon.ts).
import { DRAND } from "@workspace/db/schema";

// Timelock encryption for Time Capsule and for time-locked sealed bids: text encrypted to one future round of the
// drand beacon. The round's signature is the only key that opens it, and that signature does not exist until the
// beacon publishes the round.
//
// All of the cryptography is drand's own library (tlock-js): the file format is an armored "age" file with a single
// `tlock` recipient, the same thing drand's `tle` command line tool and its Timevault web page read and write, so
// anyone can open what is sealed here with those tools, and seal with them what is opened here. Only the pieces that
// need no network are used: sealing needs just the chain's public key, and opening is given the round's signature by
// the caller, who got it from lib/beacon.ts, where every round is verified against that key first.

const CHAIN_INFO = {
  public_key: DRAND.publicKey,
  period: DRAND.periodSeconds,
  genesis_time: DRAND.genesisSeconds,
  hash: DRAND.chainHash,
  groupHash: "",
  schemeID: DRAND.scheme,
  metadata: { beaconID: "quicknet" },
};
const offlineChain = { chain: () => ({ baseUrl: "", info: async () => CHAIN_INFO }) } as unknown as Parameters<typeof createTimelockEncrypter>[0];

// A tlock recipient holds one compressed G2 point and two halves as long as age's 16-byte file key.
const G2_POINT_BYTES = 96;
const FILE_KEY_BYTES = 16;

/** Seals text to a round. The result is armored text; nobody can open it before that round is published. */
export async function sealToRound(round: number, text: string): Promise<string> {
  return encodeArmor(await encryptAge(Buffer.from(text, "utf8"), createTimelockEncrypter(offlineChain, round)));
}

/**
 * What a ciphertext is sealed to, read from its header: the round and the chain. Null when it is not an armored age
 * file with exactly one well-formed tlock recipient. Says nothing about whether it will decrypt: that cannot be
 * known before the round.
 */
export function timelockTarget(ciphertext: string): { round: number; chainHash: string } | null {
  try {
    if (!isProbablyArmored(ciphertext.trimStart())) return null;
    const { recipients } = readAge(decodeArmor(ciphertext)).header;
    const [stanza] = recipients;
    if (recipients.length !== 1 || !stanza || stanza.type !== "tlock" || stanza.args.length !== 2) return null;
    const [round, chainHash] = stanza.args as [string, string];
    if (!/^[1-9]\d{0,15}$/.test(round) || !/^[0-9a-f]{64}$/.test(chainHash)) return null;
    if (stanza.body.length !== G2_POINT_BYTES + 2 * FILE_KEY_BYTES) return null;
    return { round: Number(round), chainHash };
  } catch {
    return null;
  }
}

/**
 * Opens a ciphertext with the signature of the round it is sealed to (lowercase hex, from a verified beacon round).
 * Returns the bytes it held, or null when it does not decrypt: the signature is of another round, or the ciphertext
 * was never a real encryption.
 */
export async function openWithSignature(ciphertext: string, signature: string): Promise<Buffer | null> {
  try {
    const opened = await decryptAge(decodeArmor(ciphertext), async (recipients) => {
      const stanza = recipients.find((recipient) => recipient.type === "tlock");
      if (!stanza) throw new Error("No tlock recipient.");
      const rest = stanza.body.subarray(G2_POINT_BYTES);
      const half = rest.length / 2;
      return decryptOnG2(Buffer.from(signature, "hex"), { U: stanza.body.subarray(0, G2_POINT_BYTES), V: rest.subarray(0, half), W: rest.subarray(half) });
    });
    return Buffer.from(opened);
  } catch {
    return null;
  }
}

/** The text in opened bytes, or null when they are not text that can be stored and shown (invalid UTF-8, or a NUL). */
export function openedText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? null : text;
  } catch {
    return null;
  }
}
