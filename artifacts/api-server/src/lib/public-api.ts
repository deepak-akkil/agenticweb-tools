import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";

// Shared by the public, account-free agent tools (polls, questions): ids, admin tokens, browser cookies, errors.

// No 0/O/1/l/I so ids survive being read aloud or retyped.
const ID_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const VOTER_ID_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
export const MAX_CLOSES_AT_MS = 366 * 24 * 60 * 60 * 1000;

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export function newPublicId(length = 10) {
  let id = "";
  for (let i = 0; i < length; i++) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return id;
}

/** A fresh admin token; only its sha256 is stored. */
export const newAdminToken = () => `pt_${randomBytes(32).toString("base64url")}`;

export function sendError(res: Response, status: number, error: string, message: string) {
  res.status(status).json({ error, message });
}

export function validationMessage(error: { issues: { path: (string | number)[]; message: string }[] }) {
  const issue = error.issues[0];
  if (!issue) return "Invalid input.";
  return issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
}

export function publicBaseUrl(req: Request) {
  const configured = process.env["PUBLIC_BASE_URL"];
  if (configured) return configured.replace(/\/+$/, "");
  return `${req.protocol}://${req.host}`;
}

/**
 * The address limits and per-network caps count by. IPv4 as it is; an IPv6 client is its /64, because one home or
 * phone gets a whole /64 and could otherwise use a new address for every request.
 */
export function clientKey(req: Request): string | null {
  const ip = req.ip;
  if (!ip) return null;
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1]!;
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.split("%")[0]!.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * For actions a person takes on our own pages (vote, comment, answer, heart): refuses a browser request made from
 * another site, which could otherwise cast them from each of its visitors' browsers and addresses. Browsers always
 * send Origin on a cross-site POST and page script can't forge it or Sec-Fetch-Site; server-side clients send neither
 * and pass.
 */
export const ownOriginOnly: RequestHandler = (req, res, next) => {
  const origin = req.get("origin");
  if (!origin || req.get("sec-fetch-site") === "same-origin") return next();
  let host: string | null = null;
  try {
    host = new URL(origin).host;
  } catch { /* "null" (sandboxed frame) or malformed: not ours */ }
  let configured: string | null = null;
  try {
    configured = process.env["PUBLIC_BASE_URL"] ? new URL(process.env["PUBLIC_BASE_URL"]).host : null;
  } catch { /* ignore a malformed setting */ }
  if (host && (host === req.host || host === configured)) return next();
  sendError(res, 403, "cross_site", "This action has to come from the item's own page, or from a client that is not a browser on another site.");
};

/** Checks the request's Bearer token against a stored sha256, in constant time. */
export function hasBearerToken(req: Request, tokenHash: string) {
  const token = req.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const expected = Buffer.from(tokenHash, "hex");
  const given = token ? Buffer.from(sha256(token), "hex") : null;
  return !!given && given.length === expected.length && timingSafeEqual(given, expected);
}

/** A per-tool browser cookie (one vote / one answer per browser), scoped to that tool's API path. */
export function browserCookie(name: string, path: string) {
  const read = (req: Request): string | null => {
    const value: unknown = req.cookies?.[name];
    return typeof value === "string" && VOTER_ID_PATTERN.test(value) ? value : null;
  };
  return {
    read,
    /** The browser's id, issuing one in an httpOnly cookie if it has none yet. */
    ensure(req: Request, res: Response): string {
      const existing = read(req);
      if (existing) return existing;
      const id = randomBytes(18).toString("base64url");
      res.cookie(name, id, { httpOnly: true, sameSite: "lax", secure: req.secure, maxAge: 365 * 24 * 60 * 60 * 1000, path });
      return id;
    },
    /** Hash of (item id, browser id): stored instead of the cookie itself. */
    hash: (itemId: string, browserId: string) => sha256(`${itemId}:${browserId}`),
  };
}

// The browser cookie alone is easy to dodge (just never store it), so each vote, answer and heart also records a
// salted hash of (item, client IP), and one network may add only a few per item. Not one per IP: people behind an
// office or mobile-carrier NAT share an address. Relies on req.ip being trustworthy (see "trust proxy" in app.ts).
const IP_HASH_SALT = process.env["IP_HASH_SALT"] ?? "agentbench-network";
export const PER_NETWORK_LIMIT = { vote: 5, answer: 3, heart: 3 } as const;
export function networkHash(itemId: string, req: Request) {
  const key = clientKey(req);
  return key ? sha256(`${IP_HASH_SALT}:${itemId}:${key}`) : null;
}

/** The answer when one network has used up its entries for an item: waiting does not help, so no Retry-After. */
export function sendNetworkLimit(res: Response, message: string) {
  sendError(res, 429, "network_limit", message);
}

/** Validates an optional closing time; returns an error message or null. */
export function closesAtError(closesAt: Date | null) {
  if (!closesAt) return null;
  const ahead = closesAt.getTime() - Date.now();
  if (Number.isNaN(ahead) || ahead <= 0) return "closesAt: must be in the future";
  if (ahead > MAX_CLOSES_AT_MS) return "closesAt: must be within a year";
  return null;
}
