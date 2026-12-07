import { spawn } from "node:child_process";
import { lookup as dnsLookup, Resolver } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import type { TLSSocket } from "node:tls";
import zlib from "node:zlib";

// The one place the Agent-Readiness Checker touches the network. The server fetches URLs a stranger supplies, so
// everything that keeps it off private networks (SSRF) lives in this file and nowhere else:
//
//   1. validateTargetUrl   which URLs may be fetched at all (scheme, port, credentials, host name shape)
//   2. classifyAddress     which IP addresses count as public, decided on the address bytes
//   3. assessAddresses     a host is refused if ANY of its addresses is not public
//   4. requestOnce         connects to the address that was just validated (pinned), never a second DNS answer
//   5. safeFetch           follows redirects by hand, putting every hop through 1-4 again
//
// Nothing here returns a raw error message or an address to the caller: failures are one of a fixed set of reasons.

export const CHECKER_USER_AGENT = "AgenticWebToolsChecker/1.0 (+https://agenticweb.tools/check)";
// A run probes the page, up to five more pages and some 25 well-known agent files; most of those are quick 404s.
export const MAX_REQUESTS = 45;
export const TOTAL_BUDGET_MS = 40_000;
export const REQUEST_TIMEOUT_MS = 8_000;
export const MAX_BODY_BYTES = 1_500_000;
export const MAX_REDIRECTS = 4;
const DNS_TIMEOUT_MS = 4_000;
const MAX_URL_LENGTH = 2048;

// ---------------------------------------------------------------------------------------------------------------
// 1. Addresses: parse to bytes, classify the bytes
// ---------------------------------------------------------------------------------------------------------------

export type AddressClass =
  | "public" | "invalid" | "unspecified" | "loopback" | "private" | "link_local" | "cgnat" | "multicast"
  | "broadcast" | "reserved" | "documentation" | "unique_local";

const isDigit = (code: number) => code >= 48 && code <= 57;
const hexValue = (code: number) =>
  isDigit(code) ? code - 48 : code >= 97 && code <= 102 ? code - 87 : code >= 65 && code <= 70 ? code - 55 : -1;

/** One part of an IPv4 literal the way inet_aton and browsers read it: `0x7f` hex, `0177` octal, `127` decimal. */
function parseIPv4Part(part: string): number | null {
  if (part === "") return null;
  let radix = 10;
  let digits = part;
  if (part.length >= 2 && part[0] === "0" && (part[1] === "x" || part[1] === "X")) {
    radix = 16;
    digits = part.slice(2);
  } else if (part.length > 1 && part[0] === "0") {
    radix = 8;
    digits = part.slice(1);
  }
  let value = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = hexValue(digits.charCodeAt(i));
    if (digit < 0 || digit >= radix) return null;
    value = value * radix + digit;
    if (value > 0xffffffff) return null;
  }
  return value;
}

/**
 * Reads a host name as an IPv4 literal in any notation a resolver or browser accepts: dotted decimal, octal
 * (`0177.0.0.1`), hex (`0x7f.0.0.1`, `0x7f000001`), a single number (`2130706433`) and the short forms where the
 * last part fills the remaining bytes (`127.1`, `10.1.257`). Returns the four bytes, or null when it is not one.
 */
export function parseIPv4Literal(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  if (parts.length === 0 || parts.length > 4) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    const value = parseIPv4Part(part);
    if (value === null) return null;
    numbers.push(value);
  }
  const last = numbers.pop()!;
  if (numbers.some((value) => value > 255)) return null;
  if (last >= 256 ** (4 - numbers.length)) return null;
  const bytes = [...numbers];
  for (let shift = 3 - numbers.length; shift >= 0; shift--) bytes.push(Math.floor(last / 256 ** shift) % 256);
  return bytes;
}

/** Strict dotted decimal, as DNS answers and embedded IPv4 tails are written: four parts, 0-255, no other radix. */
function parseDottedQuad(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (part.length === 0 || part.length > 3) return null;
    let value = 0;
    for (let i = 0; i < part.length; i++) {
      const code = part.charCodeAt(i);
      if (!isDigit(code)) return null;
      value = value * 10 + (code - 48);
    }
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

/** An IPv6 address as 16 bytes: `::` compression, an IPv4 tail (`::ffff:10.0.0.1`), brackets and a zone id. */
export function parseIPv6(text: string): number[] | null {
  let source = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  const zone = source.indexOf("%");
  if (zone >= 0) source = source.slice(0, zone);
  if (source.length < 2 || source.length > 45) return null;

  let tail: number[] | null = null;
  if (source.includes(".")) {
    const lastColon = source.lastIndexOf(":");
    tail = parseDottedQuad(source.slice(lastColon + 1));
    if (lastColon < 0 || !tail) return null;
    // The IPv4 tail stands for the last two groups; put placeholders there and write the bytes in afterwards.
    source = `${source.slice(0, lastColon + 1)}0:0`;
  }

  const halves = source.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const group of part.split(":")) {
      if (group.length === 0 || group.length > 4) return null;
      let value = 0;
      for (let i = 0; i < group.length; i++) {
        const digit = hexValue(group.charCodeAt(i));
        if (digit < 0) return null;
        value = value * 16 + digit;
      }
      groups.push(value);
    }
    return groups;
  };
  const left = groupsOf(halves[0]!);
  const right = halves.length === 2 ? groupsOf(halves[1]!) : [];
  if (!left || !right) return null;
  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }
  const bytes: number[] = [];
  for (const group of groups) bytes.push(group >> 8, group & 0xff);
  if (tail) bytes.splice(12, 4, ...tail);
  return bytes;
}

/** An address as written by a resolver or a socket: strict dotted decimal, or IPv6. */
export function parseIp(text: string): { family: 4 | 6; bytes: number[] } | null {
  if (text.includes(":")) {
    const bytes = parseIPv6(text);
    return bytes ? { family: 6, bytes } : null;
  }
  const bytes = parseDottedQuad(text);
  return bytes ? { family: 4, bytes } : null;
}

/** Classifies four IPv4 bytes. Anything in the IANA special-purpose registry is not public. */
export function classifyIPv4(bytes: readonly number[]): AddressClass {
  if (bytes.length !== 4 || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return "invalid";
  const [a, b, c, d] = bytes as [number, number, number, number];
  if (a === 0) return "unspecified"; // 0.0.0.0/8 "this network"; 0.0.0.0 reaches the local machine on Linux
  if (a === 10) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "cgnat"; // 100.64.0.0/10
  if (a === 127) return "loopback";
  if (a === 169 && b === 254) return "link_local"; // includes the cloud metadata address 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 0 && c === 0) return "reserved"; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return "documentation";
  if (a === 192 && b === 88 && c === 99) return "reserved"; // 6to4 relay anycast
  if (a === 192 && b === 168) return "private";
  if (a === 198 && (b === 18 || b === 19)) return "reserved"; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return "documentation";
  if (a === 203 && b === 0 && c === 113) return "documentation";
  if (a >= 224 && a <= 239) return "multicast";
  if (a === 255 && b === 255 && c === 255 && d === 255) return "broadcast";
  if (a >= 240) return "reserved"; // 240.0.0.0/4
  return "public";
}

/**
 * Classifies sixteen IPv6 bytes. Forms that carry an IPv4 address inside (IPv4-mapped, NAT64, 6to4, Teredo) take
 * the class of that IPv4 address, because that is where the packets end up. Outside 2000::/3, the only block
 * handed out for the public internet, everything is refused.
 */
export function classifyIPv6(bytes: readonly number[]): AddressClass {
  if (bytes.length !== 16 || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return "invalid";
  const zeroUntil = (end: number) => bytes.slice(0, end).every((byte) => byte === 0);
  const embedded = (offset: number) => classifyIPv4(bytes.slice(offset, offset + 4));

  if (zeroUntil(16)) return "unspecified";
  if (zeroUntil(15) && bytes[15] === 1) return "loopback";
  if (zeroUntil(10) && bytes[10] === 0xff && bytes[11] === 0xff) return embedded(12); // ::ffff:a.b.c.d
  if (zeroUntil(12)) return "reserved"; // ::a.b.c.d, the deprecated "IPv4-compatible" form
  // NAT64: 64:ff9b::/96 translates to the IPv4 address in the last four bytes; 64:ff9b:1::/48 is local-use.
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    return bytes.slice(4, 12).every((byte) => byte === 0) ? embedded(12) : "reserved";
  }
  if (bytes[0] === 0xff) return "multicast";
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return "link_local"; // fe80::/10
  if ((bytes[0]! & 0xfe) === 0xfc) return "unique_local"; // fc00::/7
  if ((bytes[0]! & 0xe0) !== 0x20) return "reserved"; // not global unicast (covers site-local fec0::/10, 100::/64)

  if (bytes[0] === 0x20 && bytes[1] === 0x02) return embedded(2); // 6to4: 2002:AABB:CCDD::/48
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    if (bytes[2] === 0 && bytes[3] === 0) {
      // Teredo 2001:0::/32: the server's IPv4 address, and the client's stored with every bit flipped.
      const server = embedded(4);
      if (server !== "public") return server;
      return classifyIPv4(bytes.slice(12, 16).map((byte) => byte ^ 0xff));
    }
    if (bytes[2] === 0x0d && bytes[3] === 0xb8) return "documentation"; // 2001:db8::/32
    if (bytes[2]! <= 0x01) return "reserved"; // the rest of 2001::/23, IETF protocol assignments
  }
  if (bytes[0] === 0x3f && bytes[1] === 0xff && (bytes[2]! & 0xf0) === 0) return "documentation"; // 3fff::/20
  return "public";
}

/** Classifies an address in resolver notation. Text that is not an address is "invalid", which is not public. */
export function classifyAddress(text: string): AddressClass {
  const parsed = parseIp(text);
  if (!parsed) return "invalid";
  return parsed.family === 4 ? classifyIPv4(parsed.bytes) : classifyIPv6(parsed.bytes);
}

// ---------------------------------------------------------------------------------------------------------------
// 2. URLs
// ---------------------------------------------------------------------------------------------------------------

export type UrlProblem =
  | "too_long" | "unparseable" | "scheme" | "credentials" | "port" | "ip_literal" | "hostname" | "single_label"
  | "private_name";

export type TargetCheck = { ok: true; url: URL } | { ok: false; problem: UrlProblem; message: string };

// Names that never belong to a public website: special-use domains (RFC 6761/6762/7686/8375/9476), and the
// suffixes private networks and cloud platforms use for their own machines.
const PRIVATE_SUFFIXES = [
  "localhost", "local", "localdomain", "internal", "intranet", "private", "corp", "home", "lan", "onion", "i2p",
  "alt", "test", "invalid", "example", "arpa",
];
const refusal = (problem: UrlProblem, message: string): TargetCheck => ({ ok: false, problem, message });

/**
 * Decides whether a URL may be fetched at all, before any DNS lookup. The same parsed URL object that passes here
 * is the one used for the request, so there is no second parser that could read the address differently.
 */
export function validateTargetUrl(input: string): TargetCheck {
  if (typeof input !== "string" || input.length === 0 || input.length > MAX_URL_LENGTH) {
    return refusal("too_long", `url: must be 1-${MAX_URL_LENGTH} characters`);
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return refusal("unparseable", "url: not a valid URL; use the form https://example.com/page");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return refusal("scheme", "url: only http:// and https:// addresses can be checked");
  if (url.username !== "" || url.password !== "") return refusal("credentials", "url: must not contain a username or password");
  // The URL parser drops a default port, so anything left here is a non-default one.
  if (url.port !== "") return refusal("port", "url: only the default ports (80 for http, 443 for https) can be checked");

  const host = url.hostname.toLowerCase();
  // By now the parser has already rewritten decimal, octal, hex and short IPv4 forms to dotted decimal; the literal
  // parser is run as well so the rule does not depend on that.
  if (host.startsWith("[") || parseIPv4Literal(host) !== null) return refusal("ip_literal", "url: enter a domain name, not an IP address");
  if (host.length === 0 || host.length > 253 || host.endsWith(".")) return refusal("hostname", "url: the host name is not a valid domain name");
  const labels = host.split(".");
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || label.startsWith("-") || label.endsWith("-")) {
      return refusal("hostname", "url: the host name is not a valid domain name");
    }
    for (let i = 0; i < label.length; i++) {
      const code = label.charCodeAt(i);
      const allowed = isDigit(code) || (code >= 97 && code <= 122) || code === 45;
      if (!allowed) return refusal("hostname", "url: the host name is not a valid domain name");
    }
  }
  if (labels.length < 2) return refusal("single_label", "url: enter a full domain name such as example.com");
  const tld = labels[labels.length - 1]!;
  if (PRIVATE_SUFFIXES.includes(tld)) return refusal("private_name", "url: this name belongs to a private network, not the public web");
  // A top-level domain is letters, or punycode: a numeric last label would be an IP address in disguise.
  let tldIsAlpha = tld.length >= 2;
  for (let i = 0; i < tld.length; i++) {
    const code = tld.charCodeAt(i);
    if (!(code >= 97 && code <= 122)) tldIsAlpha = false;
  }
  if (!tldIsAlpha && !tld.startsWith("xn--")) return refusal("hostname", "url: the host name is not a valid domain name");

  url.hash = "";
  return { ok: true, url };
}

// ---------------------------------------------------------------------------------------------------------------
// 3. DNS: every address of the host must be public
// ---------------------------------------------------------------------------------------------------------------

export type FetchFailure =
  | "invalid_target" | "bad_redirect" | "blocked_address" | "dns_failed" | "downgrade" | "too_many_redirects"
  | "timeout" | "tls_error" | "connect_failed" | "protocol_error" | "budget_requests" | "budget_time"
  /** Never produced by safeFetch itself: the caller chose not to send the request because robots.txt disallows it. */
  | "robots_disallowed";

export type PinnedAddress = { address: string; family: 4 | 6 };
export type Resolution = { ok: true; addresses: PinnedAddress[]; via?: "system" | "public-resolver" } | { ok: false; reason: "dns_failed" | "blocked_address" };

/**
 * Study mode: when the system resolver gives no public answer, ask public resolvers (Cloudflare and Google). Internet
 * providers filter some names at the DNS level (sanctioned or blocked domains); this separates that filtering from a
 * name that really does not exist. Answers go through the same public-address check.
 */
const PUBLIC_RESOLVERS = ["1.1.1.1", "8.8.8.8"];
async function lookupViaPublicResolvers(hostname: string): Promise<string[]> {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  resolver.setServers(PUBLIC_RESOLVERS);
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
  return [...(v4.status === "fulfilled" ? v4.value : []), ...(v6.status === "fulfilled" ? v6.value : [])];
}

/**
 * Takes every address a host resolved to (A and AAAA together) and refuses the host if any one of them is not
 * public. A name with one public and one private record is exactly what a DNS-based attack looks like.
 */
export function assessAddresses(addresses: readonly string[]): Resolution {
  if (addresses.length === 0) return { ok: false, reason: "dns_failed" };
  const pinned: PinnedAddress[] = [];
  for (const address of addresses) {
    const parsed = parseIp(address);
    const kind = !parsed ? "invalid" : parsed.family === 4 ? classifyIPv4(parsed.bytes) : classifyIPv6(parsed.bytes);
    if (!parsed || kind !== "public") return { ok: false, reason: "blocked_address" };
    pinned.push({ address, family: parsed.family });
  }
  // IPv4 first: plenty of hosts publish an AAAA record this server has no route to.
  pinned.sort((one, other) => one.family - other.family);
  return { ok: true, addresses: pinned };
}

async function lookupPublicAddresses(hostname: string, publicFallback = false): Promise<Resolution> {
  let timer: NodeJS.Timeout | undefined;
  let system: Resolution;
  try {
    const records = await Promise.race([
      dnsLookup(hostname, { all: true }),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("dns timeout")), DNS_TIMEOUT_MS); }),
    ]);
    system = assessAddresses(records.map((record) => record.address));
  } catch {
    system = { ok: false, reason: "dns_failed" };
  } finally {
    clearTimeout(timer);
  }
  if (system.ok || !publicFallback) return system.ok ? { ...system, via: "system" } : system;
  try {
    const addresses = await lookupViaPublicResolvers(hostname);
    if (!addresses.length) return system;
    const assessed = assessAddresses(addresses);
    return assessed.ok ? { ...assessed, via: "public-resolver" } : system;
  } catch {
    return system;
  }
}

/** One check's allowance: how many requests and how much time are left, the hosts it has already resolved, and the user agent it sends. */
/**
 * How requests go out. "node": Node's own HTTP and TLS (OpenSSL), the default and the only one the public checker
 * uses. "curl": the curl program (on Windows, its system TLS library), for the study's second try at a site that
 * refused the first: some bot protection refuses Node's TLS handshake whatever the request says. Same headers, same
 * pinned address, same limits; only the TLS client differs.
 */
export type Transport = "node" | "curl";
/** A cookie the site set during this check, kept only for the check (study mode), as a browser or agent would. */
type JarCookie = { domain: string; hostOnly: boolean; name: string; value: string };
export type FetchSession = {
  requestsLeft: number; deadline: number; hosts: Map<string, Promise<Resolution>>; userAgent: string; transport: Transport;
  /** Study mode: fall back to public resolvers when the system resolver gives no public answer. */
  dnsFallback: boolean;
  /** null: no cookies at all (the public checker). A list: cookies sites set are sent back to them within this check. */
  cookies: JarCookie[] | null;
};
export type SessionOptions = { maxRequests?: number; budgetMs?: number; userAgent?: string; transport?: Transport; cookies?: boolean; dnsFallback?: boolean };

/** Remembers the Set-Cookie answers of one response (name=value and Domain only; nothing is kept past the check). */
function storeCookies(session: FetchSession, url: URL, setCookies: readonly string[] | undefined) {
  if (!session.cookies || !setCookies?.length) return;
  for (const line of setCookies.slice(0, 50)) {
    const [pair = "", ...attributes] = line.split(";");
    const equals = pair.indexOf("=");
    if (equals <= 0) continue;
    const name = pair.slice(0, equals).trim();
    const value = pair.slice(equals + 1).trim().slice(0, 4096);
    const domainAttribute = attributes.map((part) => part.trim()).find((part) => /^domain=/i.test(part))?.slice(7).replace(/^\./, "").toLowerCase();
    const host = url.hostname.toLowerCase();
    // A Domain attribute must cover the host that set it; anything else is ignored, as browsers do.
    const domain = domainAttribute && (host === domainAttribute || host.endsWith(`.${domainAttribute}`)) ? domainAttribute : host;
    const expired = attributes.some((part) => /^max-age=\s*(?:0|-\d+)\s*$/i.test(part.trim()));
    session.cookies = session.cookies.filter((cookie) => !(cookie.name === name && cookie.domain === domain));
    if (!expired) session.cookies.push({ domain, hostOnly: !domainAttribute, name, value });
  }
  if (session.cookies.length > 100) session.cookies = session.cookies.slice(-100);
}
function cookieHeader(session: FetchSession, url: URL): string | null {
  if (!session.cookies?.length) return null;
  const host = url.hostname.toLowerCase();
  const matching = session.cookies.filter((cookie) => (cookie.hostOnly ? host === cookie.domain : host === cookie.domain || host.endsWith(`.${cookie.domain}`)));
  return matching.length ? matching.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ").slice(0, 8000) : null;
}

export function createFetchSession(now = Date.now(), options: SessionOptions = {}): FetchSession {
  return {
    requestsLeft: options.maxRequests ?? MAX_REQUESTS,
    deadline: now + (options.budgetMs ?? TOTAL_BUDGET_MS),
    hosts: new Map(),
    userAgent: options.userAgent ?? CHECKER_USER_AGENT,
    transport: options.transport ?? "node",
    cookies: options.cookies ? [] : null,
    dnsFallback: !!options.dnsFallback,
  };
}

/** Resolves a host once per check. Later requests reuse the validated addresses, so the answer cannot change midway. */
export function resolveHost(session: FetchSession, hostname: string): Promise<Resolution> {
  let pending = session.hosts.get(hostname);
  if (!pending) {
    pending = lookupPublicAddresses(hostname, session.dnsFallback);
    session.hosts.set(hostname, pending);
  }
  return pending;
}

// ---------------------------------------------------------------------------------------------------------------
// 4. One request, to the validated address
// ---------------------------------------------------------------------------------------------------------------

export type FetchedResponse = {
  /** The URL this response came from (the last one after redirects). */
  url: string;
  status: number;
  /** Lower-cased header names; repeated headers joined with ", ". For deriving findings only, never returned whole. */
  headers: Record<string, string>;
  /** The body decoded as UTF-8, at most MAX_BODY_BYTES of it. For deriving findings only, never returned whole. */
  body: string;
  /** Bytes after decompression (capped) and bytes as sent. */
  bytes: number;
  wireBytes: number;
  truncated: boolean;
  /** The Content-Encoding the server used, or null; decodeFailed when it could not be unpacked. */
  encoding: string | null;
  decodeFailed: boolean;
  /** Milliseconds until the response headers arrived, and until the body was read. */
  ttfbMs: number;
  totalMs: number;
  /** Who the site's TLS certificate names (https only; null when it could not be read). */
  tls?: TlsSubject | null;
  /** The Set-Cookie lines, one per cookie (they cannot be read back from the joined header). */
  setCookies?: string[];
};

/**
 * The parts of a TLS certificate that say who runs a site. A domain-validated certificate names no organisation;
 * an organisation- or extended-validated one carries the organisation, its country and locality as checked by the CA,
 * and an EV one also the country of incorporation and a business category ("Private Organization", "Government
 * Entity", "Non-Commercial Entity", "Business Entity").
 */
export type TlsSubject = {
  subjectOrg: string | null; subjectCountry: string | null; subjectLocality: string | null; subjectState: string | null;
  jurisdictionCountry: string | null; businessCategory: string | null; issuerOrg: string | null;
};
const field = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : Array.isArray(value) && typeof value[0] === "string" ? value[0].slice(0, 200) : null);
function tlsSubject(subject: Record<string, unknown> | undefined, issuer: Record<string, unknown> | undefined): TlsSubject | null {
  if (!subject) return null;
  return {
    subjectOrg: field(subject["O"]), subjectCountry: field(subject["C"]), subjectLocality: field(subject["L"]), subjectState: field(subject["ST"]),
    jurisdictionCountry: field(subject["jurisdictionC"] ?? subject["1.3.6.1.4.1.311.60.2.1.3"]),
    businessCategory: field(subject["businessCategory"] ?? subject["2.5.4.15"]),
    issuerOrg: field(issuer?.["O"]),
  };
}
/** curl's "Subject:C=US, ST=California, O=PayPal, Inc., CN=…" line as fields (values may contain ", "). */
export function parseDistinguishedName(line: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const part of line.split(/,\s*(?=[A-Za-z0-9.]+=)/)) {
    const equals = part.indexOf("=");
    if (equals > 0) fields[part.slice(0, equals).trim()] ??= part.slice(equals + 1).trim();
  }
  return fields;
}

export type Hop = { url: string; status: number };
export type FetchOutcome =
  | { ok: true; response: FetchedResponse; hops: Hop[] }
  | { ok: false; reason: FetchFailure; hops: Hop[] };

class Refusal extends Error {
  constructor(readonly reason: FetchFailure) {
    super(reason);
  }
}

/** Maps any error to a fixed reason. Node's own messages can carry addresses ("connect ECONNREFUSED 10.0.0.1:443"). */
function failureReason(err: unknown): FetchFailure {
  if (err instanceof Refusal) return err.reason;
  const code = String((err as { code?: unknown } | null)?.code ?? "");
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return "timeout";
  if (code.startsWith("HPE_")) return "protocol_error";
  if (code.startsWith("ERR_TLS") || code.startsWith("ERR_SSL") || code.includes("CERT") || code.includes("SIGNATURE") || code === "EPROTO") return "tls_error";
  return "connect_failed";
}

function sameAddress(one: string | undefined, other: string): boolean {
  const a = one ? parseIp(one) : null;
  const b = parseIp(other);
  if (!a || !b) return false;
  // A socket may report an IPv4 peer in its IPv4-mapped IPv6 form (::ffff:a.b.c.d).
  const plain = (bytes: number[]) => {
    const mapped = bytes.length === 16 && bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
    return mapped ? bytes.slice(12) : bytes;
  };
  const left = plain(a.bytes);
  const right = plain(b.bytes);
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Reads a response body through its decompressor, stopping at the cap on both the wire and the unpacked side. */
function readBody(res: IncomingMessage): Promise<{ buffer: Buffer; wireBytes: number; truncated: boolean; encoding: string | null; decodeFailed: boolean }> {
  return new Promise((resolve, reject) => {
    const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase() || null;
    const decoder = encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip()
      : encoding === "br" ? zlib.createBrotliDecompress()
        : encoding === "deflate" ? zlib.createInflate()
          : null;
    const chunks: Buffer[] = [];
    let size = 0;
    let wireBytes = 0;
    let truncated = false;
    let decodeFailed = false;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      res.destroy();
      decoder?.destroy();
      resolve({ buffer: Buffer.concat(chunks, size), wireBytes, truncated, encoding, decodeFailed });
    };
    const keep = (chunk: Buffer) => {
      if (settled) return;
      const room = MAX_BODY_BYTES - size;
      if (chunk.length > room) {
        // Past the cap: keep what fits and stop reading. Nothing beyond the cap is ever held in memory.
        if (room > 0) chunks.push(chunk.subarray(0, room));
        size = MAX_BODY_BYTES;
        truncated = true;
        finish();
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    };

    // An encoding we did not ask for and cannot unpack (zstd, stacked encodings): report it, read nothing.
    if (encoding && encoding !== "identity" && !decoder) {
      decodeFailed = true;
      finish();
      return;
    }
    decoder?.on("data", keep);
    decoder?.on("end", finish);
    decoder?.on("error", () => { decodeFailed = true; finish(); });
    res.on("data", (chunk: Buffer) => {
      if (settled) return;
      wireBytes += chunk.length;
      if (!decoder) {
        keep(chunk);
      } else if (wireBytes > MAX_BODY_BYTES) {
        // Compressed input is capped too, so a stream that unpacks to very little cannot be read forever.
        truncated = true;
        finish();
      } else if (!decoder.write(chunk)) {
        // The decompressor is behind: stop reading from the socket until it catches up.
        res.pause();
        decoder.once("drain", () => res.resume());
      }
    });
    res.on("end", () => (decoder ? decoder.end() : finish()));
    res.on("error", (err) => { if (!settled) { settled = true; decoder?.destroy(); reject(err); } });
    res.on("close", () => { if (!settled && !res.complete) { settled = true; decoder?.destroy(); reject(new Refusal("connect_failed")); } });
  });
}

/** What one request sends. Only the checker's own fixed probes use POST (a JSON-RPC `initialize` to /mcp). */
type RequestSpec = { accept: string; userAgent: string; method: "GET" | "POST"; body: string | null; contentType: string | null; cookie?: string | null };

/**
 * A single request (a GET, or one of the checker's fixed POST probes) with no redirect following. The connection goes to `pinned`, the address that was validated, by way
 * of a lookup function that ignores DNS; the URL's host name is still used for the Host header, TLS SNI and
 * certificate check. No cookies, no credentials, a fresh connection every time.
 */
function requestOnce(url: URL, pinned: PinnedAddress, spec: RequestSpec, timeoutMs: number): Promise<FetchedResponse> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const lookup = ((_hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
      const done = typeof options === "function" ? (options as typeof callback) : callback;
      if (typeof options === "object" && options !== null && (options as { all?: boolean }).all) done(null, [{ address: pinned.address, family: pinned.family }]);
      else done(null, pinned.address, pinned.family);
    }) as unknown as LookupFunction;

    const options: https.RequestOptions & { autoSelectFamily: boolean } = {
      protocol: url.protocol,
      host: url.hostname,
      port: url.protocol === "https:" ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: spec.method,
      // No shared agent: no connection reuse between hosts, and nothing left open afterwards.
      agent: false,
      lookup,
      // One address was chosen and validated; do not let the socket layer try others.
      autoSelectFamily: false,
      headers: {
        "user-agent": spec.userAgent,
        accept: spec.accept,
        "accept-language": "en;q=0.9, *;q=0.5",
        "accept-encoding": "gzip, br",
        connection: "close",
        ...(spec.cookie ? { cookie: spec.cookie } : {}),
        ...(spec.body !== null ? { "content-type": spec.contentType ?? "application/json", "content-length": String(Buffer.byteLength(spec.body)) } : {}),
      },
    };
    const req = url.protocol === "https:" ? https.request({ ...options, servername: url.hostname }) : http.request(options);

    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      reject(err);
    };
    // One timer for the whole exchange (connect, headers and body), not an idle timer a slow drip could reset.
    const timer = setTimeout(() => fail(new Refusal("timeout")), Math.max(1, timeoutMs));

    req.on("socket", (socket) => {
      // Second lock on the same door: the peer the socket really connected to must be the pinned address.
      const verify = () => { if (!sameAddress(socket.remoteAddress, pinned.address)) fail(new Refusal("blocked_address")); };
      if (socket.connecting) socket.once("connect", verify);
      else verify();
    });
    req.on("error", fail);
    req.on("response", (res) => {
      const ttfbMs = Date.now() - started;
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(res.headers)) {
        if (value !== undefined) headers[name.toLowerCase()] = (Array.isArray(value) ? value.join(", ") : value).slice(0, 4000);
      }
      const status = res.statusCode ?? 0;
      const rawSetCookie = res.headers["set-cookie"];
      const setCookies = Array.isArray(rawSetCookie) ? rawSetCookie.slice(0, 50) : [];
      let tls: TlsSubject | null = null;
      try {
        const peer = (res.socket as TLSSocket | null)?.getPeerCertificate?.();
        if (peer && Object.keys(peer).length) tls = tlsSubject(peer.subject as unknown as Record<string, unknown>, peer.issuer as unknown as Record<string, unknown>);
      } catch { /* no certificate to read */ }
      const respond = (body: { buffer: Buffer; wireBytes: number; truncated: boolean; encoding: string | null; decodeFailed: boolean }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.destroy();
        resolve({
          url: url.href, status, headers,
          body: decodeBody(body.buffer, headers["content-type"]),
          bytes: body.buffer.length, wireBytes: body.wireBytes, truncated: body.truncated,
          encoding: body.encoding, decodeFailed: body.decodeFailed,
          ttfbMs, totalMs: Date.now() - started, tls, setCookies,
        });
      };
      // A redirect's body is never needed: drop the connection instead of reading it.
      if (isRedirect(status) && headers["location"]) {
        respond({ buffer: Buffer.alloc(0), wireBytes: 0, truncated: false, encoding: null, decodeFailed: false });
        return;
      }
      readBody(res).then(respond, fail);
    });
    req.end(spec.body ?? undefined);
  });
}

/**
 * The body as text, in the character set the server declared (Content-Type charset, else a <meta charset> or
 * http-equiv in the first 2 KB), UTF-8 when none is declared or the name is unknown. Pages in windows-1251, Shift_JIS,
 * GBK, EUC-KR and the like would otherwise be read as garbage.
 */
export function decodeBody(buffer: Buffer, contentType: string | undefined): string {
  let charset = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType ?? "")?.[1]?.toLowerCase();
  if (!charset) {
    const head = buffer.subarray(0, 2048).toString("latin1");
    charset = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1]?.toLowerCase();
  }
  if (!charset || charset === "utf-8" || charset === "utf8") return buffer.toString("utf8");
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}

const isRedirect = (status: number) => status === 301 || status === 302 || status === 303 || status === 307 || status === 308;

/** The curl program the "curl" transport runs (SITE_CHECK_CURL overrides the one on the PATH). */
export const CURL_BINARY = process.env["SITE_CHECK_CURL"] || "curl";
// curl exit codes, mapped to the same fixed reasons as Node's errors.
const CURL_TLS_EXITS = new Set([35, 51, 53, 54, 58, 59, 60, 64, 66, 77, 80, 82, 83, 90, 91, 98]);
function curlFailure(exitCode: number | null): FetchFailure {
  if (exitCode === 28) return "timeout";
  if (exitCode !== null && CURL_TLS_EXITS.has(exitCode)) return "tls_error";
  if (exitCode === 8 || exitCode === 16 || exitCode === 92) return "protocol_error";
  return "connect_failed";
}

/**
 * The same single request as requestOnce, sent by the curl program: the same headers, to the same pinned address
 * (--resolve, so curl does no lookup of its own), no redirects, no cookies, no config files (-q), at most
 * MAX_BODY_BYTES of body kept. curl unpacks gzip and br itself (--compressed with our own Accept-Encoding).
 */
function requestOnceCurl(url: URL, pinned: PinnedAddress, spec: RequestSpec, timeoutMs: number): Promise<FetchedResponse> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const port = url.protocol === "https:" ? 443 : 80;
    const address = pinned.family === 6 ? `[${pinned.address}]` : pinned.address;
    const args = [
      "-q", "-s", "-S", "--compressed", "--max-redirs", "0", "--proto", "=http,https",
      "--resolve", `${url.hostname}:${port}:${address}`,
      "-m", String(Math.max(1, timeoutMs) / 1000),
      "-D", "-", "-w", "%{stderr}\n@@curl %{remote_ip}\n%{certs}",
      "-X", spec.method,
      "-H", `User-Agent: ${spec.userAgent}`, "-H", `Accept: ${spec.accept}`, "-H", "Accept-Language: en;q=0.9, *;q=0.5",
      "-H", "Accept-Encoding: gzip, br", "-H", "Connection: close",
      ...(spec.cookie ? ["-H", `Cookie: ${spec.cookie}`] : []),
      ...(spec.body !== null ? ["-H", `Content-Type: ${spec.contentType ?? "application/json"}`, "--data-binary", "@-"] : []),
      url.href,
    ];
    const child = spawn(CURL_BINARY, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let settled = false;
    let ttfbMs = 0;
    let stderr = "";
    // Header blocks first (one per interim 1xx answer, then the real one), then the body; the cap applies to the body.
    const limit = MAX_BODY_BYTES + 64 * 1024;
    const timer = setTimeout(() => { if (!settled) { settled = true; child.kill(); reject(new Refusal("timeout")); } }, Math.max(1, timeoutMs) + 2_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (!ttfbMs) ttfbMs = Date.now() - started;
      if (truncated) return;
      const room = limit - size;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, Math.max(0, room)));
        size = limit;
        truncated = true;
        child.kill();
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => { if (stderr.length < 64_000) stderr += chunk.toString("utf8"); });
    child.on("error", () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Refusal("connect_failed")); } });
    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let raw = Buffer.concat(chunks);
      // Skip interim answers (100 Continue, 103 Early Hints): the last header block is the real one.
      let head = "";
      for (;;) {
        const end = raw.indexOf("\r\n\r\n");
        if (end < 0) break;
        head = raw.subarray(0, end).toString("latin1");
        raw = raw.subarray(end + 4);
        if (!/^HTTP\/[\d.]+ 1\d\d\b/.test(head)) break;
      }
      const statusMatch = /^HTTP\/[\d.]+ (\d{3})/.exec(head);
      const decodeFailed = exitCode === 61;
      if (!statusMatch) return reject(new Refusal(curlFailure(exitCode)));
      const remote = /@@curl (\S*)/.exec(stderr)?.[1];
      const written = stderr.slice(Math.max(0, stderr.indexOf("@@curl")));
      const subjectLine = /^Subject:(.*)$/m.exec(written)?.[1];
      const issuerLine = /^Issuer:(.*)$/m.exec(written)?.[1];
      const tls = url.protocol === "https:" && subjectLine ? tlsSubject(parseDistinguishedName(subjectLine), issuerLine ? parseDistinguishedName(issuerLine) : undefined) : null;
      // Second lock: when curl reports the peer, it must be the pinned address (absent only when curl was cut off).
      if (remote && !sameAddress(remote, pinned.address)) return reject(new Refusal("blocked_address"));
      // A cut-off transfer (timeout, dropped connection) after the headers still answered: keep what arrived.
      const headers: Record<string, string> = {};
      const setCookies: string[] = [];
      for (const line of head.split("\r\n").slice(1)) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (name === "set-cookie" && setCookies.length < 50) setCookies.push(value);
        headers[name] = (headers[name] ? `${headers[name]}, ${value}` : value).slice(0, 4000);
      }
      const status = Number(statusMatch[1]);
      const body = isRedirect(status) && headers["location"] ? Buffer.alloc(0) : raw.subarray(0, MAX_BODY_BYTES);
      resolve({
        url: url.href, status, headers,
        body: decodeFailed ? "" : decodeBody(body, headers["content-type"]),
        bytes: body.length, wireBytes: body.length, truncated: truncated || raw.length > MAX_BODY_BYTES,
        encoding: (headers["content-encoding"] ?? "").trim().toLowerCase() || null, decodeFailed,
        ttfbMs, totalMs: Date.now() - started, tls, setCookies,
      });
    });
    child.stdin.end(spec.body ?? undefined);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// 5. The fetch the rest of the checker uses
// ---------------------------------------------------------------------------------------------------------------

/**
 * Fetches a URL for the checker. Each hop, the first and every redirect, is validated as a URL, resolved, checked
 * address by address and then requested at the pinned address; each hop also uses up one of the check's requests.
 * A redirect from https to http is not followed: it comes back as the `downgrade` failure so it can be reported.
 */
export async function safeFetch(
  session: FetchSession,
  target: string,
  { accept = "*/*", maxRedirects = MAX_REDIRECTS, method = "GET", body = null, contentType = null, allowHop, allowDowngrade = false }:
    {
      accept?: string; maxRedirects?: number; method?: "GET" | "POST"; body?: string | null; contentType?: string | null;
      /** Study mode: follow a redirect from https to plain http (the site is still reachable); the public checker
       * reports it as a finding instead. */
      allowDowngrade?: boolean;
      /** Asked before each redirect is followed (study mode: does the target's own robots.txt allow it?). A refusal
       * ends the fetch as `robots_disallowed`, with the refused address as the last hop, status 0 (never requested). */
      allowHop?: (url: URL) => Promise<boolean>;
    } = {},
): Promise<FetchOutcome> {
  // A POST is never re-sent to a redirect target: the answer to the first request is the answer.
  if (method === "POST") maxRedirects = 0;
  const hops: Hop[] = [];
  const failed = (reason: FetchFailure): FetchOutcome => ({ ok: false, reason, hops });
  let current = target;

  for (let followed = 0; ; followed++) {
    const checked = validateTargetUrl(current);
    if (!checked.ok) return failed(followed === 0 ? "invalid_target" : "bad_redirect");
    const url = checked.url;

    // Counted before anything is awaited, so requests started together are served in the order they were asked for.
    if (session.requestsLeft <= 0) return failed("budget_requests");
    if (session.deadline - Date.now() < 300) return failed("budget_time");
    session.requestsLeft -= 1;

    // A lookup that outlasts the check's deadline is abandoned, so a slow resolver cannot stretch the run past its time budget.
    let lookupTimer: NodeJS.Timeout | undefined;
    const resolved = await Promise.race([
      resolveHost(session, url.hostname),
      new Promise<null>((resolve) => { lookupTimer = setTimeout(() => resolve(null), Math.max(1, session.deadline - Date.now())); }),
    ]);
    clearTimeout(lookupTimer);
    if (!resolved) return failed("budget_time");
    if (!resolved.ok) return failed(resolved.reason);
    const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, session.deadline - Date.now());
    if (timeoutMs < 300) return failed("budget_time");

    let response: FetchedResponse;
    try {
      const send = session.transport === "curl" ? requestOnceCurl : requestOnce;
      response = await send(url, resolved.addresses[0]!, { accept, userAgent: session.userAgent, method, body, contentType, cookie: cookieHeader(session, url) }, timeoutMs);
    } catch (err) {
      return failed(failureReason(err));
    }

    storeCookies(session, url, response.setCookies);
    const location = response.headers["location"];
    if (!isRedirect(response.status) || !location) return { ok: true, response, hops };

    hops.push({ url: url.href, status: response.status });
    if (followed >= maxRedirects) return failed("too_many_redirects");
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      return failed("bad_redirect");
    }
    if (url.protocol === "https:" && next.protocol === "http:" && !allowDowngrade) return failed("downgrade");
    if (allowHop && !(await allowHop(next))) {
      hops.push({ url: next.href, status: 0 });
      return failed("robots_disallowed");
    }
    current = next.href;
  }
}
