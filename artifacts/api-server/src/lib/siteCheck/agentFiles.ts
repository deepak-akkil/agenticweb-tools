// Pure validators for the machine-readable "agent protocol" files a website can publish: commerce profiles, agent
// cards, MCP server cards and endpoints, OAuth discovery documents, catalogs, key directories and API descriptions.
// Each takes a body that has already been fetched (a 200, non-HTML answer unless said otherwise) and says three things:
// is it valid, what breaks the published standard (errors), and what makes it harder for an agent to use (warnings).
// No network, no dependencies. Where a standard is still a draft, only clear breaks of the text are errors.

import { excerpt, looksLikeHtml } from "./documents";

export type FileVerdict = {
  /** Parsed and has the minimum the spec requires. */
  valid: boolean;
  /** Breaks the published standard. Plain English, each <= 160 chars. Max 12. */
  errors: string[];
  /** Allowed by the standard but makes the file harder for an agent to use. Max 12. */
  warnings: string[];
  /** Small facts for the report and the research dataset: counts, names, versions. Only primitives or string arrays (<= 20 items, each excerpted <= 80 chars). */
  facts: Record<string, string | number | boolean | string[]>;
};

export type HttpContext = {
  /** Lower-cased names. */
  headers: Record<string, string>;
  redirected: boolean;
  /** e.g. "https://shop.example" */
  origin: string;
};

// ---------------------------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------------------------

/** No list in a remote file is read past this many items. */
const MAX_ITEMS = 2000;
const MAX_NOTES = 12;
const NOT_JSON = "Does not parse as JSON.";

type Obj = Record<string, unknown>;
type Level = "error" | "warn";
type FactValue = string | number | boolean | string[];

const quote = (text: string, max = 60) => `“${excerpt(text, max)}”`;
const isObj = (value: unknown): value is Obj => !!value && typeof value === "object" && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value.slice(0, MAX_ITEMS) : []);
const objects = (value: unknown): Obj[] => list(value).filter(isObj);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const keysOf = (value: unknown): string[] => (isObj(value) ? Object.keys(value).slice(0, MAX_ITEMS) : []);
const strings = (value: unknown): string[] => list(value).filter((item): item is string => typeof item === "string");
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Collects errors, warnings and facts, keeping each list short and each line within 160 characters. */
class Notes {
  readonly errors: string[] = [];
  readonly warnings: string[] = [];
  readonly facts: Record<string, FactValue> = {};
  private readonly tallies = new Map<string, { level: Level; one: string; many: (count: number) => string; count: number }>();

  error(line: string): void { add(this.errors, line); }
  warn(line: string): void { add(this.warnings, line); }
  note(level: Level, line: string): void { if (level === "error") this.error(line); else this.warn(line); }

  /**
   * The same problem on many items becomes one line: `one` when it happens once, `many(count)` otherwise. The text
   * of the first occurrence is kept, so `many` usually names it as the example.
   */
  tally(level: Level, key: string, one: string, many: (count: number) => string): void {
    const seen = this.tallies.get(`${level}:${key}`);
    if (seen) seen.count += 1;
    else this.tallies.set(`${level}:${key}`, { level, one, many, count: 1 });
  }

  fact(name: string, value: FactValue | null | undefined): void {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) this.facts[name] = [...new Set(value.map((item) => excerpt(item, 80)).filter(Boolean))].slice(0, 20);
    else this.facts[name] = typeof value === "string" ? excerpt(value, 80) : value;
  }

  done(valid: boolean): FileVerdict {
    for (const entry of this.tallies.values()) this.note(entry.level, entry.count === 1 ? entry.one : entry.many(entry.count));
    this.tallies.clear();
    return { valid, errors: this.errors, warnings: this.warnings, facts: this.facts };
  }
}

function add(target: string[], line: string): void {
  const clean = excerpt(line, 160);
  if (target.length < MAX_NOTES && !target.includes(clean)) target.push(clean);
}

function notJson(): FileVerdict {
  return { valid: false, errors: [NOT_JSON], warnings: [], facts: {} };
}

/** JSON.parse that answers `undefined` instead of throwing. A leading byte-order mark is allowed. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^﻿/, "")) as unknown;
  } catch {
    return undefined;
  }
}

/** The media type of a Content-Type header, lower-cased and without parameters. */
function mediaTypeOf(headers: Record<string, string>): string {
  return (headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
}

/**
 * True for hosts no outside agent can reach: localhost, *.local, *.internal, *.localhost, and IP literals in
 * 127.0.0.0/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 0/8, ::1, fc00::/7 and fe80::/10 (IPv4-mapped forms too).
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || /\.(local|internal|localhost)$/.test(host)) return true;
  const v4 = (value: string) => {
    const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
    if (!parts) return null;
    const a = Number(parts[1]);
    const b = Number(parts[2]);
    return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  };
  const plain = v4(host);
  if (plain !== null) return plain;
  if (!host.includes(":")) return false;
  if (host === "::1" || host === "::") return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true;
  const mapped = /^::ffff:(?:(\d{1,3}(?:\.\d{1,3}){3})|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(host);
  if (mapped) {
    if (mapped[1]) return v4(mapped[1]) ?? false;
    const high = parseInt(mapped[2]!, 16);
    const low = parseInt(mapped[3]!, 16);
    return v4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`) ?? false;
  }
  return false;
}

const hasScheme = (value: string) => /^[a-z][a-z0-9+.-]*:/i.test(value);

function toUrl(value: string, base?: string): URL | null {
  try {
    // Server templates such as https://{region}.api.example are filled with a placeholder so they still parse.
    return new URL(value.replace(/\{[^{}]{0,60}\}/g, "x"), base);
  } catch {
    return null;
  }
}

type UrlRule = {
  /** How plain http is reported. */
  http: Level;
  /** How a localhost / private-network host is reported, or "ignore". */
  internal: Level | "ignore";
  /** Relative URLs are resolved against this; without it they are skipped. */
  base?: string;
};

/**
 * Checks one URL found in a file: plain http and unreachable hosts are tallied (one line per kind, however many
 * URLs share the problem). Answers the parsed URL, or null when the value is missing, relative without a base, or
 * not a URL.
 */
function screenUrl(notes: Notes, label: string, raw: unknown, rule: UrlRule): URL | null {
  const value = text(raw);
  if (!value) return null;
  if (!hasScheme(value) && !rule.base) return null;
  const url = toUrl(value, rule.base);
  if (!url) {
    notes.tally("warn", "bad-url", `${label} is not a valid URL: ${quote(value)}.`, (count) => `${count} URLs do not parse, e.g. ${label} ${quote(value)}.`);
    return null;
  }
  if (url.protocol === "http:") {
    notes.tally(rule.http, "http", `${label} uses plain http: ${quote(value)}.`, (count) => `${count} URLs use plain http instead of https, e.g. ${label} ${quote(value)}.`);
  }
  if (rule.internal !== "ignore" && isPrivateHost(url.hostname)) {
    notes.tally(rule.internal, "internal", `${label} points at a private or local host no agent can reach: ${quote(url.host)}.`,
      (count) => `${count} URLs point at private or local hosts no agent can reach, e.g. ${label} on ${quote(url.host)}.`);
  }
  return url;
}

/** Splits on a separator character, ignoring separators inside double quotes (with backslash escapes). */
function splitOutsideQuotes(value: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]!;
    if (quoted && char === "\\" && i + 1 < value.length) {
      current += char + value[i + 1]!;
      i += 1;
      continue;
    }
    if (char === "\"") quoted = !quoted;
    if (char === separator && !quoted) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

const unquote = (value: string) => {
  const trimmed = value.trim();
  return trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"") ? trimmed.slice(1, -1).replace(/\\(.)/g, "$1") : trimmed;
};

/** RFC 9110 WWW-Authenticate challenges: each scheme with its auth-params (names lower-cased). */
function parseChallenges(value: string): { scheme: string; params: Map<string, string> }[] {
  const challenges: { scheme: string; params: Map<string, string> }[] = [];
  for (const raw of splitOutsideQuotes(value.slice(0, 8000), ",")) {
    let part = raw.trim();
    if (!part) continue;
    const start = /^([A-Za-z0-9!#$%&'*+.^_`|~-]+)(?:\s+([\s\S]*))?$/.exec(part);
    if (start && !/^[^\s=]+\s*=/.test(part)) {
      challenges.push({ scheme: start[1]!, params: new Map() });
      part = (start[2] ?? "").trim();
      if (!part) continue;
    }
    const current = challenges[challenges.length - 1];
    const param = /^([^\s=]+)\s*=\s*([\s\S]*)$/.exec(part);
    if (current && param) current.params.set(param[1]!.toLowerCase(), unquote(param[2]!));
  }
  return challenges;
}

/** Cache-Control directives, names lower-cased, values unquoted ("" for a bare directive). */
function cacheDirectives(value: string): Map<string, string> {
  const directives = new Map<string, string>();
  for (const part of splitOutsideQuotes(value.slice(0, 2000), ",")) {
    const [name, ...rest] = part.split("=");
    const key = (name ?? "").trim().toLowerCase();
    if (key) directives.set(key, unquote(rest.join("=")));
  }
  return directives;
}

// --- JSON Web Keys ---------------------------------------------------------------------------------------------

/** JWK members that only a private or symmetric key has (RFC 7518 §6). Publishing them gives away the key. */
const PRIVATE_JWK_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"];

/**
 * Public halves of keys printed in RFCs as examples (RFC 7515 A.3, RFC 7517 A.1, RFC 7520 §3.1, RFC 8037 A.1,
 * RFC 9421 B.1). Their private halves are public too, so anyone can sign with them.
 */
const TEST_KEY_X = new Set([
  "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
  "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4",
  "AHKZLLOsCOzz5cY97ewNUajB957y-C-U88c3v13nmGZx6sYl_oJXu9A5RkTKqjqvjyekWF-7ytDyRXYgCF5cj0Kt",
  "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  "JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs",
  "qIVYZVLCrPZHGHjP17CTW0_-D9Lfw0EkjqF7xB4FivA",
]);
const TEST_KEY_N_PREFIXES = ["0vx7agoebGcQSuuPiLJXZptN9nndrQ", "r4tmm3r20Wd_PbqvP1s2-QEtvpuRaV8Yq40g"];

/** The size in bits of an RSA modulus given as base64url, or null when it does not decode. */
function rsaBits(modulus: string): number | null {
  if (!/^[A-Za-z0-9_-]+$/.test(modulus)) return null;
  const bytes = Buffer.from(modulus, "base64url");
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) start += 1;
  if (start >= bytes.length) return null;
  return (bytes.length - start - 1) * 8 + (32 - Math.clz32(bytes[start]!));
}

/**
 * Checks a list of public JWKs (RFC 7517) for the mistakes that hand out signing power: private members, keys
 * copied from an RFC, RSA moduli under 2048 bits (RFC 7518 §3.3 requires at least 2048) and the "none" algorithm.
 */
function screenKeys(notes: Notes, label: string, value: unknown): { count: number; algorithms: string[] } {
  const keys = objects(value);
  const algorithms: string[] = [];
  keys.forEach((key, index) => {
    const name = text(key["kid"]) ? quote(String(key["kid"]), 40) : `#${index + 1}`;
    const kty = text(key["kty"]);
    const alg = text(key["alg"]);
    algorithms.push(alg ?? (text(key["crv"]) ?? kty ?? "unknown"));
    if (!kty) notes.tally("error", "jwk-kty", `${label} key ${name} has no “kty”, which RFC 7517 requires.`, (count) => `${count} ${label} keys have no “kty”, which RFC 7517 requires.`);
    const leaked = PRIVATE_JWK_MEMBERS.filter((member) => key[member] !== undefined);
    if (leaked.length) {
      notes.tally("error", "jwk-private", `${label} key ${name} includes private key material (${leaked.join(", ")}): anyone can sign as you. Remove it and rotate the key.`,
        (count) => `${count} ${label} keys include private key material (e.g. key ${name}): anyone can sign as you. Remove it and rotate the keys.`);
    }
    const x = text(key["x"]);
    const n = text(key["n"]);
    if ((x && TEST_KEY_X.has(x)) || (n && TEST_KEY_N_PREFIXES.some((prefix) => n.startsWith(prefix)))) {
      notes.tally("error", "jwk-test", `${label} key ${name} is an example key printed in an RFC; its private half is public, so anyone can sign with it.`,
        (count) => `${count} ${label} keys are example keys printed in RFCs; their private halves are public.`);
    }
    if (kty === "RSA" && n) {
      const bits = rsaBits(n);
      if (bits !== null && bits < 2048) notes.tally("error", "jwk-rsa", `${label} key ${name} is a ${bits}-bit RSA key; RFC 7518 requires at least 2048 bits.`, (count) => `${count} ${label} RSA keys are under the 2048 bits RFC 7518 requires.`);
    }
    if (alg && alg.toLowerCase() === "none") notes.tally("error", "jwk-none", `${label} key ${name} declares the “none” algorithm, which means unsigned.`, (count) => `${count} ${label} keys declare the “none” algorithm, which means unsigned.`);
  });
  return { count: keys.length, algorithms };
}

// ---------------------------------------------------------------------------------------------------------------
// Universal Commerce Protocol
// ---------------------------------------------------------------------------------------------------------------

/** True for a real calendar date written YYYY-MM-DD. */
function isIsoDate(value: string): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return false;
  const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
  return date.getUTCFullYear() === Number(parts[1]) && date.getUTCMonth() === Number(parts[2]) - 1 && date.getUTCDate() === Number(parts[3]);
}

/**
 * The entries of a UCP registry. The current shape is keyed by reverse-domain name with an array of bindings per
 * name ({"dev.ucp.shopping": [{…}]}); older profiles used one object per name or an array of {name, …}. All three
 * are read.
 */
function registryEntries(registry: unknown): { name: string; entry: Obj }[] {
  const entries: { name: string; entry: Obj }[] = [];
  if (isObj(registry)) {
    for (const name of keysOf(registry)) {
      const value = registry[name];
      if (Array.isArray(value)) for (const entry of objects(value)) entries.push({ name, entry });
      else if (isObj(value)) entries.push({ name, entry: value });
      else entries.push({ name, entry: {} });
      if (entries.length >= MAX_ITEMS) break;
    }
  } else {
    for (const entry of objects(registry)) entries.push({ name: text(entry["name"]) ?? text(entry["id"]) ?? "", entry });
  }
  return entries;
}

/** "dev.ucp.shopping.checkout" -> "ucp.dev": the domain a reverse-domain name claims. Null when it has one label. */
function namespaceAuthority(name: string): string | null {
  const labels = name.toLowerCase().split(".").filter(Boolean);
  return labels.length >= 2 ? `${labels[1]}.${labels[0]}` : null;
}

const UCP_TRANSPORTS = ["rest", "mcp", "a2a", "embedded"];

/**
 * Universal Commerce Protocol business profile at /.well-known/ucp.
 * Spec: https://ucp.dev/specification/overview/ (profile structure, namespace governance, HTTPS and caching rules)
 * and the Lumar UCP checks at https://agentic-readiness.lumar.io/docs/commerce/ucp.
 * Required: a top-level `ucp` object with `version` (YYYY-MM-DD), `services` and `payment_handlers` (both may be
 * empty). Signing keys live in a top-level `keys[]` array; `ucp.signing_keys` is also read for older profiles.
 */
export function checkUcpProfile(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(doc) || !isObj(doc["ucp"])) {
    notes.error("There is no top-level “ucp” object, so this is not a UCP business profile.");
    return notes.done(false);
  }
  const ucp = doc["ucp"];
  let valid = true;
  const rule: UrlRule = { http: "error", internal: "error", base: ctx.origin };

  const version = text(ucp["version"]);
  if (!version) {
    notes.error("ucp.version is missing; UCP requires the protocol version as a YYYY-MM-DD date.");
    valid = false;
  } else if (!isIsoDate(version)) {
    notes.error(`ucp.version ${quote(version, 30)} is not a YYYY-MM-DD date.`);
  }
  notes.fact("version", version);

  for (const name of ["services", "payment_handlers"]) {
    if (ucp[name] === undefined || ucp[name] === null) {
      notes.error(`ucp.${name} is missing; UCP requires it even when empty.`);
      valid = false;
    } else if (!isObj(ucp[name]) && !Array.isArray(ucp[name])) {
      notes.error(`ucp.${name} is not an object.`);
      valid = false;
    }
  }

  // The schema of a namespaced entity must live on the domain its name claims (dev.ucp.* on ucp.dev, com.example.* on
  // example.com), or a third party could redefine what it means.
  const checkAuthority = (kind: string, name: string, schema: URL | null) => {
    const authority = namespaceAuthority(name);
    if (!schema || !authority) return;
    const host = schema.hostname.toLowerCase();
    if (host !== authority && !host.endsWith(`.${authority}`)) {
      notes.tally("error", "authority", `The schema for ${kind} ${quote(name, 50)} is on ${quote(host, 40)}, not on ${authority} as its name claims.`,
        (count) => `${count} schemas are hosted off the domain their names claim, e.g. ${kind} ${quote(name, 50)} on ${quote(host, 40)}.`);
    }
  };

  const transports: string[] = [];
  const serviceEntries = registryEntries(ucp["services"]);
  for (const { name, entry } of serviceEntries) {
    // Older profiles nest one object per transport: {"rest": {"endpoint", "schema"}, "mcp": {…}}.
    const nested = UCP_TRANSPORTS.filter((transport) => isObj(entry[transport]));
    const bindings = nested.length ? nested.map((transport) => ({ transport, binding: entry[transport] as Obj })) : [{ transport: text(entry["transport"]), binding: entry }];
    for (const { transport, binding } of bindings) {
      if (transport) transports.push(transport);
      else notes.tally("error", "service-transport", `A binding of service ${quote(name, 50)} has no “transport”.`, (count) => `${count} service bindings have no “transport” (e.g. in ${quote(name, 50)}).`);
      screenUrl(notes, `the ${transport ?? ""} endpoint of ${name}`, binding["endpoint"], rule);
      checkAuthority("service", name, screenUrl(notes, `the schema of ${name}`, binding["schema"], rule));
      screenUrl(notes, `the spec link of ${name}`, binding["spec"], rule);
    }
  }
  if (transports.length === 0) notes.warn("No service lists a transport (rest, mcp, a2a or embedded), so an agent has no way to talk to the store.");

  const capabilities = registryEntries(ucp["capabilities"]);
  if (capabilities.length === 0) notes.warn("No capabilities are listed, so an agent cannot tell what it can do here (checkout, orders, identity linking…).");
  for (const { name, entry } of capabilities) {
    const schema = screenUrl(notes, `the schema of ${name}`, entry["schema"], rule);
    if (!text(entry["schema"])) notes.tally("warn", "cap-schema", `Capability ${quote(name, 50)} has no “schema” link.`, (count) => `${count} capabilities have no “schema” link (e.g. ${quote(name, 50)}).`);
    checkAuthority("capability", name, schema);
    screenUrl(notes, `the spec link of ${name}`, entry["spec"], rule);
  }

  const handlers = registryEntries(ucp["payment_handlers"]);
  for (const { name, entry } of handlers) {
    checkAuthority("payment handler", name, screenUrl(notes, `the schema of ${name}`, entry["schema"], rule));
    screenUrl(notes, `the spec link of ${name}`, entry["spec"], rule);
  }

  const keySource = doc["keys"] ?? ucp["signing_keys"] ?? doc["signing_keys"];
  const keys = screenKeys(notes, "signing", keySource);
  if (keys.count === 0 && capabilities.some(({ name }) => /ap2|mandate/i.test(name))) {
    notes.warn("AP2 payment mandates are offered, but there is no signing key in “keys”, so an agent cannot verify a mandate.");
  }

  if (ctx.redirected) notes.error("The profile is reached through a redirect; UCP says profile URLs must not redirect.");
  const cacheHeader = ctx.headers["cache-control"];
  if (!cacheHeader) {
    notes.error("No Cache-Control header; UCP requires “public” with “max-age” of at least 60 seconds.");
  } else {
    const directives = cacheDirectives(cacheHeader);
    const maxAge = Number(directives.get("max-age") ?? NaN);
    const banned = ["private", "no-store", "no-cache"].filter((name) => directives.has(name));
    if (banned.length || !directives.has("public") || !(maxAge >= 60)) {
      notes.error(`Cache-Control is ${quote(cacheHeader, 60)}; UCP requires “public” and “max-age” of at least 60 seconds, without private, no-store or no-cache.`);
    }
  }

  notes.fact("services", serviceEntries.map(({ name }) => name));
  notes.fact("capabilities", capabilities.map(({ name }) => name));
  notes.fact("paymentHandlers", handlers.map(({ name }) => name));
  notes.fact("transports", transports);
  notes.fact("signingKeys", keys.count);
  return notes.done(valid);
}

// ---------------------------------------------------------------------------------------------------------------
// A2A Agent Card
// ---------------------------------------------------------------------------------------------------------------

/** 1.0 wraps each security scheme in a typed key; 0.x used OpenAPI's `type` field. Both map to the OpenAPI names. */
const A2A_SCHEME_TYPES: Record<string, string> = {
  apiKeySecurityScheme: "apiKey",
  httpAuthSecurityScheme: "http",
  oauth2SecurityScheme: "oauth2",
  openIdConnectSecurityScheme: "openIdConnect",
  mtlsSecurityScheme: "mutualTLS",
};

/** Reads OAuth flows (OpenAPI style, used by A2A and OpenAPI 3): flow names, plus every URL checked with `rule`. */
function screenOAuthFlows(notes: Notes, flows: unknown, rule: UrlRule, where: string): string[] {
  const names = keysOf(flows);
  for (const flowName of names) {
    const flow = isObj(flows) ? flows[flowName] : undefined;
    if (!isObj(flow)) continue;
    for (const field of ["authorizationUrl", "tokenUrl", "refreshUrl", "deviceAuthorizationUrl"]) screenUrl(notes, `the ${flowName} ${field} of ${where}`, flow[field], rule);
  }
  const retired = names.filter((name) => name === "implicit" || name === "password");
  if (retired.length) {
    notes.tally("warn", "retired-flow", `${where} offers the ${retired.join(" and ")} OAuth flow, a retired sign-in method (RFC 9700).`,
      (count) => `${count} security schemes offer the implicit or password OAuth flow, retired sign-in methods (RFC 9700).`);
  }
  return names;
}

/**
 * A2A Agent Card at /.well-known/agent-card.json (legacy /.well-known/agent.json).
 * Spec: https://a2a-protocol.org/latest/specification/ (§4.4 AgentCard, §4.4.5 AgentSkill, §4.4.6 AgentInterface,
 * §4.5 security schemes, §8.5 sample card). Required in 1.0: name, description, version, capabilities,
 * defaultInputModes, defaultOutputModes, skills and supportedInterfaces; 0.2/0.3 cards carry `url` (+
 * preferredTransport, additionalInterfaces) instead of supportedInterfaces. Either endpoint form is accepted.
 */
export function checkAgentCard(body: string, ctx: HttpContext): FileVerdict {
  const card = parseJson(body);
  if (card === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(card)) {
    notes.error("The file is not a JSON object, so it is not an Agent Card.");
    return notes.done(false);
  }
  const shapes: [string, (value: unknown) => boolean, string][] = [
    ["name", (value) => !!text(value), "a string"],
    ["description", (value) => !!text(value), "a string"],
    ["version", (value) => !!text(value), "a string"],
    ["capabilities", isObj, "an object"],
    ["defaultInputModes", Array.isArray, "a list"],
    ["defaultOutputModes", Array.isArray, "a list"],
    ["skills", Array.isArray, "a list"],
  ];
  const missing = shapes.filter(([field]) => card[field] === undefined || card[field] === null).map(([field]) => field);
  if (missing.length) notes.error(`Required field${missing.length === 1 ? " is" : "s are"} missing: ${missing.join(", ")}.`);
  const misshapen = shapes.filter(([field, ok]) => card[field] !== undefined && card[field] !== null && !ok(card[field]));
  for (const [field, , shape] of misshapen) notes.error(`“${field}” should be ${shape}.`);

  const rule: UrlRule = { http: "warn", internal: "warn" };
  const interfaces = objects(card["supportedInterfaces"]);
  const transports: string[] = [];
  let endpoints = 0;
  let protocolVersion = text(card["protocolVersion"]);
  for (const entry of interfaces) {
    const url = text(entry["url"]);
    if (url) endpoints += 1;
    else notes.tally("error", "iface-url", "An entry in supportedInterfaces has no “url”.", (count) => `${count} entries in supportedInterfaces have no “url”.`);
    const binding = text(entry["protocolBinding"]) ?? text(entry["transport"]);
    if (binding) transports.push(binding);
    else notes.tally("warn", "iface-binding", "An entry in supportedInterfaces has no “protocolBinding” (JSONRPC, GRPC or HTTP+JSON).", (count) => `${count} entries in supportedInterfaces have no “protocolBinding”.`);
    protocolVersion ??= text(entry["protocolVersion"]);
    screenUrl(notes, "the A2A endpoint", url, rule);
  }
  if (text(card["url"])) {
    endpoints += 1;
    transports.push(text(card["preferredTransport"]) ?? "JSONRPC");
    screenUrl(notes, "the A2A endpoint", card["url"], rule);
    for (const extra of objects(card["additionalInterfaces"])) {
      const transport = text(extra["transport"]);
      if (transport) transports.push(transport);
      screenUrl(notes, "an additional A2A endpoint", extra["url"], rule);
    }
  }
  if (endpoints === 0) notes.error("There is no endpoint: neither “supportedInterfaces” (A2A 1.0) nor “url” (A2A 0.2/0.3).");

  const skills = objects(card["skills"]);
  if (Array.isArray(card["skills"]) && skills.length === 0) notes.warn("The skills list is empty, so an agent cannot tell what this agent does.");
  skills.forEach((skill, index) => {
    const label = text(skill["name"]) ?? text(skill["id"]) ?? `#${index + 1}`;
    const gaps = ["id", "name", "description"].filter((field) => !text(skill[field]));
    if (!Array.isArray(skill["tags"])) gaps.push("tags");
    if (gaps.length) notes.tally("error", `skill-${gaps.join()}`, `Skill ${quote(label, 50)} is missing ${gaps.join(", ")}.`, (count) => `${count} skills are missing ${gaps.join(", ")} (e.g. ${quote(label, 50)}).`);
  });

  const schemeTypes: string[] = [];
  const schemes = isObj(card["securitySchemes"]) ? card["securitySchemes"] : {};
  for (const schemeName of keysOf(schemes)) {
    const scheme = schemes[schemeName];
    if (!isObj(scheme)) continue;
    const wrapper = Object.keys(A2A_SCHEME_TYPES).find((key) => isObj(scheme[key]));
    const inner = wrapper ? (scheme[wrapper] as Obj) : scheme;
    schemeTypes.push(wrapper ? A2A_SCHEME_TYPES[wrapper]! : text(scheme["type"]) ?? "unknown");
    const where = `security scheme ${quote(schemeName, 40)}`;
    screenUrl(notes, `the OpenID Connect URL of ${where}`, inner["openIdConnectUrl"], rule);
    screenUrl(notes, `the OAuth metadata URL of ${where}`, inner["oauth2MetadataUrl"], rule);
    screenOAuthFlows(notes, inner["flows"], rule, where);
  }

  const signatures = list(card["signatures"]);
  signatures.forEach((signature) => {
    const ok = isObj(signature) && !!text(signature["protected"]) && !!text(signature["signature"]);
    if (!ok) {
      notes.tally("error", "signature", "A signature is malformed: each needs “protected” and “signature” (A2A §4.4.7).", (count) => `${count} signatures are malformed: each needs “protected” and “signature”.`);
      return;
    }
    const header = parseJson(Buffer.from(String(signature["protected"]), "base64url").toString("utf8"));
    if (isObj(header) && typeof header["alg"] === "string" && header["alg"].toLowerCase() === "none") notes.error("A signature uses the “none” algorithm, so the card is not really signed.");
  });

  notes.fact("name", text(card["name"]));
  notes.fact("version", text(card["version"]));
  notes.fact("protocolVersion", protocolVersion);
  notes.fact("skills", skills.length);
  notes.fact("skillNames", skills.map((skill) => text(skill["name"]) ?? text(skill["id"]) ?? "").filter(Boolean));
  notes.fact("transports", transports);
  notes.fact("securitySchemes", schemeTypes);
  notes.fact("signed", signatures.length > 0);
  return notes.done(missing.length === 0 && misshapen.length === 0 && endpoints > 0);
}

// ---------------------------------------------------------------------------------------------------------------
// MCP server card and endpoint
// ---------------------------------------------------------------------------------------------------------------

/**
 * MCP Server Card at /.well-known/mcp/server-card.json (legacy /.well-known/mcp.json).
 * Spec: SEP-1649 / SEP-2127 drafts, https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2127, shaped
 * like the MCP registry's server.json (name, version, remotes[{type, url}]); Cloudflare's checker reads
 * serverInfo{name, version} plus a transport endpoint. The format is not settled, so every known shape is accepted:
 * the only errors are no name, no way to reach the server, and broken tool entries.
 */
export function checkMcpServerCard(body: string, ctx: HttpContext): FileVerdict {
  const card = parseJson(body);
  if (card === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(card)) {
    notes.error("The file is not a JSON object, so it is not a server card.");
    return notes.done(false);
  }
  const info = isObj(card["serverInfo"]) ? card["serverInfo"] : {};
  const name = text(card["name"]) ?? text(info["name"]) ?? text(card["title"]) ?? text(info["title"]);
  const version = text(card["version"]) ?? text(info["version"]);
  if (!name) notes.error("The card has no server name (“name” or “serverInfo.name”).");
  if (!version) notes.warn("The card has no server version (“version” or “serverInfo.version”).");

  const endpoints: string[] = [];
  const transports: string[] = [];
  let requiresAuth = false;
  const rule: UrlRule = { http: "warn", internal: "warn", base: ctx.origin };
  const addEndpoint = (raw: unknown, type: unknown) => {
    const url = screenUrl(notes, "the MCP endpoint", raw, rule);
    if (url) endpoints.push(url.href);
    const transport = text(type);
    if (transport) transports.push(transport);
  };
  const readEndpoint = (value: unknown, fallbackType?: string) => {
    if (typeof value === "string") {
      if (/^[a-z][a-z0-9-]*$/i.test(value)) transports.push(value); // a bare transport name, e.g. "streamable-http"
      else addEndpoint(value, fallbackType);
    } else if (isObj(value)) {
      addEndpoint(value["url"] ?? value["endpoint"] ?? value["uri"], value["type"] ?? value["transport"] ?? fallbackType);
      if (value["authentication"] !== undefined || value["auth"] !== undefined) requiresAuth = requiresAuth || authDeclared(value["authentication"] ?? value["auth"]);
      for (const header of objects(value["headers"])) screenCredentialHeader(notes, header);
    }
  };
  for (const remote of list(card["remotes"])) readEndpoint(remote);
  const declared = card["endpoints"];
  if (Array.isArray(declared)) for (const entry of list(declared)) readEndpoint(entry);
  else if (isObj(declared)) for (const key of keysOf(declared)) readEndpoint(declared[key], key);
  else readEndpoint(declared);
  readEndpoint(card["transport"]);
  readEndpoint(info["transport"]);
  if (typeof card["url"] === "string") addEndpoint(card["url"], null);
  if (typeof card["endpoint"] === "string") addEndpoint(card["endpoint"], null);
  if (endpoints.length === 0) notes.error("There is no endpoint URL, so an agent has no way to reach the server.");

  requiresAuth = requiresAuth || authDeclared(card["authentication"] ?? card["auth"] ?? (isObj(card["requires"]) ? card["requires"]["authentication"] : undefined));

  const tools = list(card["tools"]);
  const seen = new Set<string>();
  tools.forEach((tool, index) => {
    if (!isObj(tool)) return; // e.g. ["dynamic"]: tools are listed at run time
    const toolName = text(tool["name"]);
    if (!toolName) {
      notes.tally("error", "tool-name", `Tool #${index + 1} has no “name”, which MCP requires.`, (count) => `${count} tools have no “name”, which MCP requires.`);
      return;
    }
    if (seen.has(toolName)) notes.tally("warn", "tool-dup", `Tool name ${quote(toolName, 40)} appears more than once.`, (count) => `${count} tool names appear more than once (e.g. ${quote(toolName, 40)}).`);
    seen.add(toolName);
    if (!text(tool["description"])) notes.tally("warn", "tool-desc", `Tool ${quote(toolName, 40)} has no description, so an agent has to guess what it does.`, (count) => `${count} tools have no description (e.g. ${quote(toolName, 40)}), so an agent has to guess what they do.`);
  });

  notes.fact("name", name);
  notes.fact("version", version);
  notes.fact("transports", transports);
  if (endpoints[0]) notes.fact("endpoint", endpoints[0]);
  notes.fact("tools", tools.filter(isObj).length);
  notes.fact("requiresAuth", requiresAuth);
  return notes.done(!!name && endpoints.length > 0);
}

/** True when an authentication declaration asks for credentials (anything but absent, false or type "none"). */
function authDeclared(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === "string") return value.toLowerCase() !== "none";
  if (Array.isArray(value)) return value.length > 0;
  if (isObj(value)) return (text(value["type"]) ?? "").toLowerCase() !== "none" && Object.keys(value).length > 0;
  return !!value;
}

/** A header declared on a remote that carries what looks like a real secret instead of a {placeholder}. */
function screenCredentialHeader(notes: Notes, header: Obj): void {
  const name = text(header["name"]) ?? "";
  const value = text(header["value"]) ?? text(header["default"]);
  if (!value || !/authorization|api[-_]?key|token|secret|cookie/i.test(name)) return;
  if (/[{<$]/.test(value) || value.length < 12) return;
  notes.error(`The header ${quote(name, 40)} carries what looks like a real credential. Publish a placeholder and rotate the secret.`);
}

/** The JSON-RPC body to POST for the endpoint probe: an MCP `initialize` request. */
export const MCP_INITIALIZE_BODY: string = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "AgenticWebToolsChecker", version: "1.0" },
  },
});

/** The JSON messages in a response body: one JSON value, or the `data:` payloads of an SSE stream. */
function jsonRpcMessages(body: string, contentType: string): unknown[] {
  const trimmed = body.replace(/^﻿/, "").trimStart();
  const isStream = contentType === "text/event-stream" || /^(event|data|id|retry)\s*:|^:/.test(trimmed);
  if (!isStream) {
    const value = parseJson(trimmed);
    if (value === undefined) return [];
    return Array.isArray(value) ? list(value) : [value];
  }
  const messages: unknown[] = [];
  let data: string[] = [];
  const flush = () => {
    if (data.length) {
      const value = parseJson(data.join("\n"));
      if (value !== undefined) messages.push(...(Array.isArray(value) ? list(value) : [value]));
    }
    data = [];
  };
  for (const line of trimmed.split(/\r\n|\r|\n/, 20_000)) {
    if (line === "") flush();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    if (messages.length >= 50) break;
  }
  flush();
  return messages;
}

/**
 * The answer to a signed-out POST of MCP_INITIALIZE_BODY to /mcp. Unlike the other validators this one is given the
 * status, since 401 and 404 carry the meaning.
 * Spec: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports (Streamable HTTP: JSON or SSE
 * answers), .../basic/lifecycle (initialize result) and .../basic/authorization (401 + WWW-Authenticate with
 * resource_metadata, RFC 9728 §5.1).
 */
export function checkMcpEndpoint(status: number, body: string, ctx: HttpContext): FileVerdict {
  const notes = new Notes();
  const challenges = parseChallenges(ctx.headers["www-authenticate"] ?? "");
  const bearer = challenges.find((challenge) => challenge.scheme.toLowerCase() === "bearer");
  if (status === 401 || (status === 403 && bearer)) {
    notes.fact("requiresAuth", true);
    if (!bearer) {
      notes.warn("Answers 401 without a Bearer challenge, so an agent cannot tell how to sign in.");
      return notes.done(false);
    }
    const metadata = bearer.params.get("resource_metadata");
    if (metadata) {
      screenUrl(notes, "resource_metadata", metadata, { http: "error", internal: "error" });
      notes.fact("resourceMetadata", metadata);
    } else {
      notes.warn("Answers 401 but asks an agent to sign in without saying where: the WWW-Authenticate header has no resource_metadata link (RFC 9728).");
    }
    return notes.done(true);
  }
  if (status < 200 || status >= 300 || looksLikeHtml(body)) return notes.done(false);

  const messages = jsonRpcMessages(body, mediaTypeOf(ctx.headers));
  const reply = messages.filter(isObj).find((message) => "result" in message || "error" in message);
  if (!reply) return notes.done(false);
  if (reply["jsonrpc"] !== "2.0") notes.error("The reply does not say “jsonrpc”: “2.0”, so it is not a JSON-RPC 2.0 response.");
  if (ctx.headers["mcp-session-id"]) notes.fact("session", true);
  if (isObj(reply["error"])) {
    const error = reply["error"];
    notes.warn(`Answers initialize with a JSON-RPC error${typeof error["code"] === "number" ? ` ${error["code"]}` : ""}: ${quote(text(error["message"]) ?? "no message", 80)}.`);
    if (typeof error["code"] === "number") notes.fact("jsonRpcError", error["code"]);
    return notes.done(false);
  }
  const result = isObj(reply["result"]) ? reply["result"] : null;
  if (!result) {
    notes.error("The initialize result is not an object.");
    return notes.done(false);
  }
  const info = isObj(result["serverInfo"]) ? result["serverInfo"] : null;
  const protocolVersion = text(result["protocolVersion"]);
  if (!protocolVersion) notes.error("The initialize result has no “protocolVersion”, which MCP requires.");
  else if (!isIsoDate(protocolVersion)) notes.warn(`The protocol version ${quote(protocolVersion, 30)} is not one of MCP's dated versions (e.g. 2025-06-18).`);
  if (!info || !text(info["name"])) notes.error("The initialize result has no “serverInfo.name”, which MCP requires.");
  if (!isObj(result["capabilities"])) notes.warn("The initialize result lists no “capabilities”, so an agent cannot tell whether there are tools, resources or prompts.");

  notes.fact("serverName", info ? text(info["name"]) : null);
  notes.fact("serverVersion", info ? text(info["version"]) : null);
  notes.fact("protocolVersion", protocolVersion);
  notes.fact("capabilities", keysOf(result["capabilities"]));
  notes.fact("requiresAuth", false);
  return notes.done(reply["jsonrpc"] === "2.0" && (!!info || !!protocolVersion));
}

// ---------------------------------------------------------------------------------------------------------------
// OAuth discovery
// ---------------------------------------------------------------------------------------------------------------

/**
 * OAuth 2.0 Protected Resource Metadata at /.well-known/oauth-protected-resource.
 * Spec: RFC 9728, https://www.rfc-editor.org/rfc/rfc9728 (§2 fields, §3.3 the resource must match the URL the
 * metadata was fetched for) and the MCP authorization spec, which needs at least one authorization server.
 */
export function checkProtectedResource(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(doc)) {
    notes.error("The file is not a JSON object.");
    return notes.done(false);
  }
  const rule: UrlRule = { http: "error", internal: "error" };
  const resource = text(doc["resource"]);
  if (!resource) {
    notes.error("“resource” is missing; RFC 9728 requires it.");
  } else {
    const url = toUrl(resource);
    const site = toUrl(ctx.origin);
    if (!url) notes.error(`“resource” is not a URL: ${quote(resource)}.`);
    else {
      if (url.protocol !== "https:") notes.error(`“resource” must be an https URL: ${quote(resource)}.`);
      if (url.hash) notes.error("“resource” must not have a fragment (#…).");
      if (isPrivateHost(url.hostname)) notes.error(`“resource” points at a private or local host: ${quote(url.host)}.`);
      if (site && url.host.toLowerCase() !== site.host.toLowerCase()) {
        notes.error(`Sign-in server mismatch: “resource” is ${quote(resource)} but the file is on ${quote(site.origin)}; agents must reject it (RFC 9728 §3.3).`);
      }
    }
  }
  const servers = doc["authorization_servers"];
  if (servers === undefined) notes.warn("No “authorization_servers”, so an agent does not know where to sign in.");
  else if (!Array.isArray(servers) || strings(servers).length === 0) notes.warn("“authorization_servers” is empty or not a list of URLs, so an agent does not know where to sign in.");
  for (const server of strings(servers)) {
    if (!screenUrl(notes, "the authorization server", server, rule)) notes.error(`Authorization server ${quote(server)} is not an absolute URL.`);
  }
  screenUrl(notes, "jwks_uri", doc["jwks_uri"], rule);
  const bearerMethods = strings(doc["bearer_methods_supported"]);
  if (bearerMethods.includes("query")) notes.warn("bearer_methods_supported includes “query”: tokens in URLs leak into logs, and MCP forbids them.");

  notes.fact("resource", resource);
  notes.fact("authorizationServers", strings(servers));
  notes.fact("scopesSupported", strings(doc["scopes_supported"]).length);
  notes.fact("bearerMethods", bearerMethods);
  if (text(doc["resource_name"])) notes.fact("resourceName", text(doc["resource_name"]));
  return notes.done(!!resource && !!toUrl(resource));
}

/**
 * OAuth 2.0 Authorization Server Metadata (/.well-known/oauth-authorization-server) or OpenID Connect discovery
 * (/.well-known/openid-configuration).
 * Spec: RFC 8414, https://www.rfc-editor.org/rfc/rfc8414 (§2 fields, §3.3 issuer must match), OpenID Connect
 * Discovery 1.0, RFC 9700 (implicit and password grants retired) and the MCP authorization spec (PKCE S256;
 * dynamic registration or Client ID Metadata Documents).
 */
export function checkAuthServerMetadata(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(doc)) {
    notes.error("The file is not a JSON object.");
    return notes.done(false);
  }
  const rule: UrlRule = { http: "error", internal: "error" };
  let valid = true;

  const issuer = text(doc["issuer"]);
  if (!issuer) {
    notes.error("“issuer” is missing; RFC 8414 requires it.");
    valid = false;
  } else {
    const url = toUrl(issuer);
    const site = toUrl(ctx.origin);
    if (!url) {
      notes.error(`“issuer” is not a URL: ${quote(issuer)}.`);
      valid = false;
    } else {
      if (url.protocol !== "https:") notes.error(`“issuer” must be an https URL: ${quote(issuer)}.`);
      if (url.search || url.hash) notes.error("“issuer” must not have a query or fragment.");
      if (isPrivateHost(url.hostname)) notes.error(`“issuer” points at a private or local host: ${quote(url.host)}.`);
      if (site && url.host.toLowerCase() !== site.host.toLowerCase()) {
        notes.error(`Issuer mismatch: “issuer” is ${quote(issuer)} but this metadata is on ${quote(site.origin)}; clients must reject it (RFC 8414 §3.3).`);
      }
    }
  }

  // grant_types_supported defaults to authorization_code and implicit (RFC 8414 §2).
  const listedGrants = Array.isArray(doc["grant_types_supported"]) ? strings(doc["grant_types_supported"]) : null;
  const grants = listedGrants ?? ["authorization_code", "implicit"];
  const usesAuthorize = grants.includes("authorization_code") || grants.includes("implicit");
  if (usesAuthorize && !text(doc["authorization_endpoint"])) {
    notes.error("“authorization_endpoint” is missing, but the listed grant types need it.");
    valid = false;
  }
  const onlyImplicit = grants.length > 0 && grants.every((grant) => grant === "implicit");
  if (!onlyImplicit && !text(doc["token_endpoint"])) {
    notes.error("“token_endpoint” is missing; RFC 8414 requires it unless only the implicit grant is offered.");
    valid = false;
  }
  if (!Array.isArray(doc["response_types_supported"])) {
    notes.error("“response_types_supported” is missing; RFC 8414 requires it.");
    valid = false;
  }

  for (const field of keysOf(doc)) {
    if (field.endsWith("_endpoint") || field === "jwks_uri") screenUrl(notes, field, doc[field], rule);
    if (field.endsWith("_signing_alg_values_supported") && strings(doc[field]).some((alg) => alg.toLowerCase() === "none")) {
      // RFC 8414 forbids "none" for client authentication; elsewhere it allows unsigned tokens.
      notes.note(/endpoint_auth_signing_alg_values_supported$/.test(field) ? "error" : "warn", `${field} lists “none”, which means unsigned.`);
    }
  }

  const retired = (listedGrants ?? []).filter((grant) => grant === "implicit" || grant === "password");
  if (retired.length || strings(doc["response_types_supported"]).some((type) => type.split(" ").includes("token"))) {
    notes.warn(`Offers ${retired.length ? `the ${retired.join(" and ")} grant` : "the implicit “token” response type"}, a retired sign-in method (RFC 9700).`);
  }
  const pkce = strings(doc["code_challenge_methods_supported"]);
  if (!pkce.includes("S256")) notes.warn("code_challenge_methods_supported does not list S256; MCP clients need PKCE with S256 and will refuse to sign in.");
  const registration = !!text(doc["registration_endpoint"]);
  const cimd = doc["client_id_metadata_document_supported"] === true;
  if (!registration && !cimd) notes.warn("No registration_endpoint and no client_id_metadata_document_supported, so an agent has no way to register as a client.");

  notes.fact("issuer", issuer);
  if (listedGrants) notes.fact("grantTypes", listedGrants);
  notes.fact("pkceS256", pkce.includes("S256"));
  notes.fact("dynamicRegistration", registration);
  notes.fact("cimd", cimd);
  return notes.done(valid);
}

// ---------------------------------------------------------------------------------------------------------------
// Catalogs and indexes
// ---------------------------------------------------------------------------------------------------------------

/**
 * Agentic Resource Discovery manifest (/.well-known/ard.json) and AI Catalog (/.well-known/ai-catalog.json).
 * Spec: AI Catalog data model, https://github.com/Agent-Card/ai-catalog/blob/main/specification/ai-catalog.md
 * (specVersion, host{displayName}, entries[{identifier, type, url | data, displayName?}]); ARD v0.91,
 * https://github.com/ards-project/ard-spec; Lumar's ARD checks, https://agentic-readiness.lumar.io/docs/capabilities/ard.
 * Both are drafts: the identifier form and a missing display name are warnings, not errors.
 */
export function checkArdManifest(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  const entriesValue = Array.isArray(doc) ? doc : isObj(doc) ? doc["entries"] : undefined;
  if (!Array.isArray(entriesValue)) {
    notes.error("There is no “entries” list, so this is not an ARD / AI Catalog manifest.");
    return notes.done(false);
  }
  const manifest = isObj(doc) ? doc : {};
  if (isObj(doc) && !text(manifest["specVersion"])) notes.warn("No “specVersion”, so an agent cannot tell which version of the catalog format this is.");
  const host = manifest["host"];
  if (host !== undefined && (!isObj(host) || !text(host["displayName"]))) notes.warn("The “host” object has no “displayName”.");
  const entries = list(entriesValue);
  if (entries.length === 0) notes.warn("The manifest lists no entries.");

  const rule: UrlRule = { http: "warn", internal: "warn", base: ctx.origin };
  const kinds: string[] = [];
  const seen = new Set<string>();
  let wellFormed = 0;
  entries.forEach((raw, index) => {
    const entry = isObj(raw) ? raw : {};
    const identifier = text(entry["identifier"]);
    const label = identifier ? quote(identifier, 50) : `#${index + 1}`;
    const type = text(entry["type"]);
    const hasUrl = text(entry["url"]) !== null;
    const hasData = entry["data"] !== undefined;
    if (!identifier) notes.tally("error", "ard-id", `Entry #${index + 1} has no “identifier”.`, (count) => `${count} entries have no “identifier”.`);
    if (!type) notes.tally("error", "ard-type", `Entry ${label} has no “type”.`, (count) => `${count} entries have no “type” (e.g. ${label}).`);
    if (hasUrl && hasData) notes.tally("error", "ard-both", `Entry ${label} has both “url” and “data”; it must have exactly one.`, (count) => `${count} entries have both “url” and “data”; each must have exactly one.`);
    if (!hasUrl && !hasData) notes.tally("error", "ard-none", `Entry ${label} has neither “url” nor “data”, so there is nothing to fetch.`, (count) => `${count} entries have neither “url” nor “data” (e.g. ${label}).`);
    if (identifier && !identifierLooksRight(identifier)) {
      notes.tally("warn", "ard-id-form", `Entry identifier in the wrong form: ${label}; use a URI such as urn:air:{publisher}:{namespace}:{name}.`,
        (count) => `${count} entry identifiers are in the wrong form (e.g. ${label}); use urn:air:{publisher}:{namespace}:{name}.`);
    }
    if (identifier) {
      const key = `${identifier}\u0000${text(entry["version"]) ?? ""}`;
      if (seen.has(key)) notes.tally("error", "ard-dup", `Identifier ${label} is used by more than one entry.`, (count) => `${count} entries repeat an identifier already used (e.g. ${label}).`);
      seen.add(key);
    }
    if (!text(entry["displayName"]) && !text(entry["name"])) notes.tally("warn", "ard-name", `Entry ${label} has no name to show people (“displayName”).`, (count) => `${count} entries have no name to show people (“displayName”).`);
    if (type && !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(type)) notes.tally("warn", "ard-mt", `Entry ${label} has type ${quote(type, 40)}, which is not a media type such as application/mcp-server-card+json.`, (count) => `${count} entry types are not media types (e.g. ${quote(type, 40)}).`);
    if (hasUrl) screenUrl(notes, `the URL of entry ${label}`, entry["url"], rule);
    if (type) kinds.push(type);
    if (identifier && type && hasUrl !== hasData) wellFormed += 1;
  });

  notes.fact("entries", entries.length);
  notes.fact("kinds", kinds);
  notes.fact("specVersion", text(manifest["specVersion"]));
  if (isObj(host)) notes.fact("host", text(host["displayName"]));
  return notes.done(wellFormed === entries.length);
}

/** Any absolute URI is allowed; a URN should be the urn:air:{publisher-domain}:{namespace…}:{name} form. */
function identifierLooksRight(identifier: string): boolean {
  if (!/^[a-z][a-z0-9+.-]*:\S+$/i.test(identifier)) return false;
  if (!/^urn:/i.test(identifier)) return true;
  const parts = identifier.split(":");
  return parts[1]?.toLowerCase() === "air" && parts.length >= 4 && (parts[2] ?? "").includes(".") && parts.slice(3).every(Boolean);
}

/**
 * Agent Skills discovery index at /.well-known/agent-skills/index.json.
 * Spec: the Agent Skills discovery schema, https://schemas.agentskills.io/discovery/0.2.0/schema.json, as served at
 * https://isitagentready.com/.well-known/agent-skills/index.json (skills[{name, type, description, url, digest}]);
 * skill names follow the Agent Skills rule (https://agentskills.io/specification): lower-case words joined by
 * hyphens, at most 64 characters.
 */
export function checkAgentSkillsIndex(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(doc) || !Array.isArray(doc["skills"])) {
    notes.error("There is no “skills” list, so this is not an Agent Skills index.");
    return notes.done(false);
  }
  const skills = list(doc["skills"]);
  if (skills.length === 0) notes.warn("The index lists no skills.");
  if (!text(doc["$schema"])) notes.warn("No “$schema”, so an agent cannot tell which version of the index format this is.");
  const rule: UrlRule = { http: "warn", internal: "warn", base: ctx.origin };
  const names: string[] = [];
  let complete = 0;
  skills.forEach((raw, index) => {
    const skill = isObj(raw) ? raw : {};
    const name = text(skill["name"]);
    const label = name ? quote(name, 40) : `#${index + 1}`;
    const gaps = [name ? null : "name", text(skill["description"]) ? null : "description", text(skill["url"]) ?? text(skill["path"]) ? null : "url"].filter((gap): gap is string => gap !== null);
    if (gaps.length) notes.tally("error", `skill-${gaps.join()}`, `Skill ${label} is missing ${gaps.join(", ")}.`, (count) => `${count} skills are missing ${gaps.join(", ")} (e.g. ${label}).`);
    else complete += 1;
    if (name) {
      names.push(name);
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) notes.tally("warn", "skill-name", `Skill name ${label} is not lower-case words joined by hyphens (max 64 characters).`, (count) => `${count} skill names are not lower-case words joined by hyphens (e.g. ${label}).`);
    }
    const description = text(skill["description"]);
    if (description && description.length > 1024) notes.tally("warn", "skill-long", `The description of skill ${label} is over 1024 characters.`, (count) => `${count} skill descriptions are over 1024 characters.`);
    const digest = text(skill["digest"]);
    if (!digest) notes.tally("warn", "skill-digest", `Skill ${label} has no “digest”, so an agent cannot check the file it downloads.`, (count) => `${count} skills have no “digest”, so an agent cannot check the files it downloads.`);
    else if (!/^sha256:[0-9a-f]{64}$/i.test(digest)) notes.tally("warn", "skill-digest-form", `The digest of skill ${label} is not of the form sha256:<64 hex digits>.`, (count) => `${count} skill digests are not of the form sha256:<64 hex digits>.`);
    screenUrl(notes, `the URL of skill ${label}`, skill["url"] ?? skill["path"], rule);
  });
  notes.fact("skills", skills.length);
  notes.fact("names", names);
  if (text(doc["$schema"])) notes.fact("schema", text(doc["$schema"]));
  return notes.done(complete === skills.length);
}

// ---------------------------------------------------------------------------------------------------------------
// Web Bot Auth and Personal Agent Protocol
// ---------------------------------------------------------------------------------------------------------------

const DIRECTORY_TYPES = ["application/http-message-signatures-directory+json", "application/http-message-signatures-directory"];

/**
 * Web Bot Auth key directory at /.well-known/http-message-signatures-directory.
 * Spec: draft-meunier-http-message-signatures-directory,
 * https://datatracker.ietf.org/doc/html/draft-meunier-http-message-signatures-directory (§3: a JWKS served as
 * application/http-message-signatures-directory+json; the draft's own later sections drop "+json", so both are
 * accepted; signing the response is RECOMMENDED) and draft-meunier-web-bot-auth-architecture (Ed25519 keys).
 */
export function checkWebBotAuthDirectory(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(doc) || !Array.isArray(doc["keys"])) {
    notes.error("There is no “keys” list, so this is not a JSON Web Key Set.");
    return notes.done(false);
  }
  const keys = objects(doc["keys"]);
  if (keys.length === 0) notes.error("The key set is empty; the directory must hold at least one public key.");
  const screened = screenKeys(notes, "directory", keys);
  const nonEd25519 = keys.filter((key) => !(key["kty"] === "OKP" && key["crv"] === "Ed25519")).length;
  if (nonEd25519) notes.warn(`${plural(nonEd25519, "key is", "keys are")} not Ed25519; Web Bot Auth verifiers such as Cloudflare expect Ed25519 keys.`);
  const type = mediaTypeOf(ctx.headers);
  if (!DIRECTORY_TYPES.includes(type)) notes.warn(`Served as ${type ? quote(type, 50) : "an unnamed type"}, not application/http-message-signatures-directory+json.`);
  const signed = !!ctx.headers["signature"] && !!ctx.headers["signature-input"];
  if (!signed) notes.warn("The response is not signed with these keys; verifiers are told to ignore keys without a matching signature.");

  notes.fact("keys", screened.count);
  notes.fact("algorithms", screened.algorithms);
  notes.fact("signed", signed);
  return notes.done(keys.length > 0 && keys.every((key) => !!text(key["kty"])));
}

/**
 * Personal Agent Protocol ("Poppy") discovery document at /.well-known/poppy.json.
 * Spec: https://personalagentprotocol.org/docs/spec#3-discovery (protocol_version "major.minor", organization{name,
 * domain} where domain matches the serving host, and at least one of agent, apis or web). Still a draft, so
 * unknown fields are ignored; a leading "www." is ignored when comparing domains, as Cloudflare's checker does.
 */
export function checkPoppy(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(doc)) {
    notes.error("The file is not a JSON object.");
    return notes.done(false);
  }
  let valid = true;
  const version = text(doc["protocol_version"]) ?? (typeof doc["protocol_version"] === "number" ? String(doc["protocol_version"]) : null);
  if (!version) {
    notes.error("“protocol_version” is missing.");
    valid = false;
  } else if (!/^\d+\.\d+$/.test(version)) {
    notes.error(`“protocol_version” ${quote(version, 20)} is not of the form major.minor.`);
  }
  const organization = isObj(doc["organization"]) ? doc["organization"] : null;
  const orgName = organization ? text(organization["name"]) : null;
  const domain = organization ? text(organization["domain"]) : null;
  if (!orgName || !domain) {
    notes.error(organization ? "“organization” needs both a “name” and a “domain”." : "“organization” is missing; it needs a “name” and a “domain”.");
    valid = false;
  }
  const site = toUrl(ctx.origin);
  const bare = (host: string) => host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (domain && site && bare(domain) !== bare(site.host)) {
    notes.error(`organization.domain is ${quote(domain, 50)} but the file is served from ${quote(site.host, 50)}.`);
  }
  const surfaces = ["agent", "apis", "web"].filter((key) => doc[key] !== undefined && doc[key] !== null);
  if (surfaces.length === 0) {
    notes.error("None of “agent”, “apis” or “web” is declared; the document must offer at least one.");
    valid = false;
  }

  const rule: UrlRule = { http: "error", internal: "error" };
  const agent = isObj(doc["agent"]) ? doc["agent"] : {};
  const protocols = objects(agent["protocols"]);
  for (const protocol of protocols) {
    if (!screenUrl(notes, "an agent protocol endpoint", protocol["endpoint"], rule)) notes.tally("error", "pap-endpoint", "An agent protocol has no absolute https “endpoint”.", (count) => `${count} agent protocols have no absolute https “endpoint”.`);
  }
  const apis = objects(doc["apis"]);
  for (const api of apis) screenUrl(notes, "an API description", api["url"], rule);
  const web = isObj(doc["web"]) ? doc["web"] : {};
  screenUrl(notes, "the browser session endpoint", web["browser_session_endpoint"], rule);
  const auth = isObj(doc["auth"]) ? doc["auth"] : {};
  screenUrl(notes, "auth.issuer", auth["issuer"], rule);
  if (isObj(doc["tasks"])) screenUrl(notes, "the tasks endpoint", doc["tasks"]["endpoint"], rule);
  const sessionSurfaces = protocols.length > 0 || apis.length > 0 || !!text(web["browser_session_endpoint"]);
  if (sessionSurfaces && !text(auth["issuer"]) && auth["disabled"] !== true) notes.warn("Session interfaces are declared but there is no auth.issuer, so an agent may not know which sign-in server to use.");

  notes.fact("protocolVersion", version);
  notes.fact("organization", orgName);
  notes.fact("domain", domain);
  notes.fact("surfaces", surfaces);
  notes.fact("agentProtocols", protocols.map((protocol) => text(protocol["type"]) ?? "unknown"));
  notes.fact("apis", apis.length);
  notes.fact("authIssuer", text(auth["issuer"]));
  notes.fact("extensions", keysOf(doc["extensions"]));
  return notes.done(valid);
}

// ---------------------------------------------------------------------------------------------------------------
// OpenAPI
// ---------------------------------------------------------------------------------------------------------------

/** A line with its comment removed (text) and as written (raw, trimmed), for block scalars where # is literal. */
type YamlLine = { indent: number; text: string; raw: string };

/** Drops a YAML comment: a # at the start or after whitespace, outside quotes that open a value. */
function stripYamlComment(line: string): string {
  let quoteChar: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (quoteChar) {
      if (quoteChar === "\"" && char === "\\") i += 1;
      else if (char === quoteChar) quoteChar = null;
      continue;
    }
    const before = line.slice(0, i).trimEnd();
    if ((char === "\"" || char === "'") && (before === "" || ":-[{,".includes(before.slice(-1)))) {
      quoteChar = char;
    } else if (char === "#" && (i === 0 || /\s/.test(line[i - 1]!))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/** The non-blank lines of the first YAML document, with comments removed and indentation measured. */
function yamlLines(source: string): YamlLine[] {
  const lines: YamlLine[] = [];
  for (const raw of source.replace(/^﻿/, "").split(/\r\n|\r|\n/, 200_000)) {
    if (/^(---|\.\.\.)(\s|$)/.test(raw)) {
      if (lines.length) break;
      continue;
    }
    if (/^\s*%/.test(raw) && lines.length === 0) continue; // %YAML directives
    const untabbed = raw.replace(/\t/g, " ");
    const line = stripYamlComment(untabbed);
    if (line.trim() === "") continue;
    lines.push({ indent: line.length - line.trimStart().length, text: line.trim(), raw: untabbed.trim() });
  }
  return lines;
}

/** Sets a key without letting "__proto__" change the object's prototype. */
function setKey(target: Obj, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function yamlScalar(raw: string): unknown {
  const value = raw.replace(/^(?:&\S+|!\S*)\s*/, "").replace(/^(?:&\S+|!\S*)\s*/, "").trim();
  if (value.startsWith("\"")) {
    const end = value.lastIndexOf("\"");
    const inner = end > 0 ? value.slice(0, end + 1) : `${value}"`;
    try {
      return JSON.parse(inner) as unknown;
    } catch {
      return inner.slice(1, -1);
    }
  }
  if (value.startsWith("'")) {
    const end = value.lastIndexOf("'");
    return (end > 0 ? value.slice(1, end) : value.slice(1)).replace(/''/g, "'");
  }
  if (value === "" || value === "~" || value === "null" || value.startsWith("*")) return null;
  if (value === "true") return true;
  if (value === "false") return false;
  return value; // numbers stay strings: "3.0" must not become 3
}

/** A YAML flow collection ([a, b] or {a: b}) on one logical line. */
function yamlFlow(source: string): unknown {
  let at = 0;
  const space = () => { while (at < source.length && /\s/.test(source[at]!)) at += 1; };
  const value = (depth: number): unknown => {
    space();
    const char = source[at];
    if (depth > 64) return null;
    if (char === "[" || char === "{") {
      const close = char === "[" ? "]" : "}";
      at += 1;
      const items: unknown[] = [];
      const record: Obj = {};
      space();
      while (at < source.length && source[at] !== close) {
        const before = at;
        const item = value(depth + 1);
        space();
        if (char === "{") {
          let entry: unknown = null;
          if (source[at] === ":") {
            at += 1;
            entry = value(depth + 1);
          }
          setKey(record, String(item ?? ""), entry);
        } else {
          items.push(item);
        }
        space();
        if (source[at] === ",") at += 1;
        space();
        if (at === before) at += 1; // never stall on a stray character
      }
      at += 1;
      return char === "[" ? items : record;
    }
    if (char === "\"" || char === "'") {
      let end = at + 1;
      while (end < source.length && source[end] !== char) end += char === "\"" && source[end] === "\\" ? 2 : 1;
      const raw = source.slice(at, end + 1);
      at = end + 1;
      return yamlScalar(raw);
    }
    const start = at;
    while (at < source.length && !",]}".includes(source[at]!) && !(source[at] === ":" && (at + 1 >= source.length || /[\s,\]}]/.test(source[at + 1]!)))) at += 1;
    return yamlScalar(source.slice(start, at));
  };
  return value(0);
}

/** Splits "key: rest" (plain or quoted key). Null when the line is not a mapping entry. */
function yamlKey(line: string): { key: string; rest: string } | null {
  if (line === "-" || line.startsWith("- ") || /^[[{|>#?]/.test(line)) return null;
  if (line.startsWith("\"") || line.startsWith("'")) {
    const close = line.indexOf(line[0]!, 1);
    const after = close > 0 ? line.slice(close + 1) : "";
    const colon = /^\s*:(\s|$)/.exec(after);
    if (!colon) return null;
    return { key: String(yamlScalar(line.slice(0, close + 1)) ?? ""), rest: after.slice(colon[0].length).trim() };
  }
  const colon = /:(\s|$)/.exec(line);
  if (!colon) return null;
  return { key: line.slice(0, colon.index).trim(), rest: line.slice(colon.index + colon[0].length).trim() };
}

/**
 * A small, safe reader for the block-style YAML that OpenAPI documents use: mappings, sequences, plain and quoted
 * scalars, block scalars (| and >) and one-line or wrapped flow collections. Anchors and tags are dropped, aliases
 * read as null, only the first document is read. It never throws; what it cannot read it skips.
 */
export function readYamlSubset(source: string): unknown {
  const lines = yamlLines(source);
  let i = 0;
  const isItem = (line: string) => line === "-" || line.startsWith("- ");

  const continuation = (indent: number, first: string): string => {
    let value = first;
    const flow = /^[[{]/.test(first);
    const balance = (s: string) => (s.match(/[[{]/g)?.length ?? 0) - (s.match(/[\]}]/g)?.length ?? 0);
    while (i < lines.length && lines[i]!.indent > indent) {
      if (flow && balance(value) <= 0) break;
      value += ` ${lines[i]!.text}`;
      i += 1;
    }
    return value;
  };

  const node = (indent: number, depth: number): unknown => {
    const line = lines[i];
    if (!line || line.indent < indent) return null;
    if (depth > 100) {
      while (i < lines.length && lines[i]!.indent >= indent) i += 1;
      return null;
    }
    if (isItem(line.text)) return sequence(line.indent, depth);
    if (yamlKey(line.text)) return mapping(line.indent, depth);
    i += 1;
    const value = continuation(line.indent, line.text);
    return /^[[{]/.test(value) ? yamlFlow(value) : yamlScalar(value);
  };

  const sequence = (indent: number, depth: number): unknown[] => {
    const items: unknown[] = [];
    while (i < lines.length) {
      const line = lines[i]!;
      if (line.indent !== indent || !isItem(line.text)) break;
      const rest = line.text.replace(/^-\s*/, "");
      if (rest === "") {
        i += 1;
        const next = lines[i];
        items.push(next && next.indent > indent ? node(next.indent, depth + 1) : null);
        continue;
      }
      // "- key: value" opens a mapping whose further keys line up with "key".
      const offset = line.text.length - rest.length;
      lines[i] = { indent: indent + offset, text: rest, raw: line.raw.replace(/^-\s*/, "") };
      items.push(node(indent + offset, depth + 1));
    }
    return items;
  };

  const mapping = (indent: number, depth: number): Obj => {
    const record: Obj = {};
    while (i < lines.length) {
      const line = lines[i]!;
      if (line.indent < indent) break;
      if (line.indent > indent) {
        i += 1; // stray deeper line: skip it
        continue;
      }
      const entry = yamlKey(line.text);
      if (!entry) break;
      i += 1;
      const rest = entry.rest.replace(/^(?:&\S+|!\S*)\s*/, "").replace(/^(?:&\S+|!\S*)\s*/, "");
      let value: unknown;
      if (rest === "") {
        const next = lines[i];
        if (next && next.indent > indent) value = node(next.indent, depth + 1);
        else if (next && next.indent === indent && isItem(next.text)) value = sequence(indent, depth + 1);
        else value = null;
      } else if (/^[|>][-+0-9]*$/.test(rest)) {
        const parts: string[] = [];
        while (i < lines.length && lines[i]!.indent > indent) parts.push(lines[i++]!.raw);
        value = parts.join(rest.startsWith(">") ? " " : "\n");
      } else {
        const full = continuation(indent, rest);
        value = /^[[{]/.test(full) ? yamlFlow(full) : yamlScalar(full);
      }
      setKey(record, entry.key, value);
    }
    return record;
  };

  return lines.length ? node(lines[0]!.indent, 0) : null;
}

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];
const COMPOSITION = ["$ref", "allOf", "oneOf", "anyOf", "not", "const", "enum", "properties", "items"];

/**
 * Lints an OpenAPI 3.x or Swagger 2.0 description. JSON is parsed fully; YAML with the small reader above.
 * Spec: https://spec.openapis.org/oas/latest.html (version field, operationId unique, servers, security schemes),
 * Swagger 2.0 https://swagger.io/specification/v2/, RFC 9700 (implicit and password flows retired), and Lumar's
 * OpenAPI checks at https://agentic-readiness.lumar.io/docs/capabilities/open-api.
 */
export function lintOpenApi(body: string, isJson: boolean): FileVerdict {
  const source = body.replace(/^﻿/, "");
  let doc: unknown;
  if (isJson || source.trimStart().startsWith("{")) {
    doc = parseJson(source);
    if (doc === undefined && isJson) return notJson();
  }
  if (doc === undefined) doc = readYamlSubset(source);
  const notes = new Notes();
  if (!isObj(doc)) {
    notes.error("Invalid document: it is not a JSON or YAML object.");
    return notes.done(false);
  }

  const rawVersion = doc["openapi"] ?? doc["swagger"];
  const swagger = doc["openapi"] === undefined && doc["swagger"] !== undefined;
  const version = rawVersion === undefined || rawVersion === null ? null : String(rawVersion).trim();
  let realVersion = false;
  if (version === null) {
    notes.error("Invalid document: there is no “openapi” (or “swagger”) version field.");
  } else if (swagger) {
    realVersion = version === "2.0";
    if (!realVersion) notes.error(`swagger ${quote(version, 20)} is not a real version; Swagger documents say “2.0”.`);
  } else if (/^3\.[0-2]\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    realVersion = true;
  } else if (/^3\.[0-2]$/.test(version)) {
    realVersion = true;
    notes.warn(`openapi ${quote(version, 20)} should name a full version such as 3.1.0.`);
  } else {
    notes.error(`openapi ${quote(version, 20)} is not a real OpenAPI version (3.0.x, 3.1.x or 3.2.x).`);
  }

  const urlRule: UrlRule = { http: "error", internal: "error" };
  const servers: string[] = [];
  const readServers = (value: unknown) => {
    for (const server of objects(value)) {
      const url = text(server["url"]);
      if (!url) continue;
      servers.push(url);
      screenUrl(notes, "server URL", url, urlRule);
    }
  };
  readServers(doc["servers"]);
  if (swagger && text(doc["host"])) {
    const schemes = strings(doc["schemes"]);
    for (const scheme of schemes.length ? schemes : ["https"]) {
      const url = `${scheme}://${text(doc["host"])}${text(doc["basePath"]) ?? ""}`;
      servers.push(url);
      screenUrl(notes, "server URL", url, urlRule);
    }
  }

  let operations = 0;
  let withOperationId = 0;
  let withDescription = 0;
  const ids = new Map<string, number>();
  const paths = isObj(doc["paths"]) ? doc["paths"] : {};
  for (const path of keysOf(paths)) {
    const item = paths[path];
    if (!isObj(item)) continue;
    readServers(item["servers"]);
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!isObj(operation)) continue;
      operations += 1;
      const label = `${method.toUpperCase()} ${excerpt(path, 60)}`;
      const operationId = text(operation["operationId"]);
      if (operationId) {
        withOperationId += 1;
        ids.set(operationId, (ids.get(operationId) ?? 0) + 1);
      } else {
        notes.tally("warn", "no-id", `${label} has no operationId, so an agent has no stable name to call it by.`, (count) => `${count} operations have no operationId (e.g. ${label}), so an agent has no stable name to call them by.`);
      }
      if (text(operation["summary"]) || text(operation["description"])) withDescription += 1;
      else notes.tally("warn", "no-desc", `${label} has no summary or description.`, (count) => `${count} operations have no summary or description (e.g. ${label}).`);
      readServers(operation["servers"]);

      const schemas: unknown[] = [];
      const requestBody = operation["requestBody"];
      if (isObj(requestBody) && isObj(requestBody["content"])) {
        const content = requestBody["content"];
        for (const type of keysOf(content)) if (isObj(content[type])) schemas.push((content[type] as Obj)["schema"]);
      }
      for (const parameter of objects(operation["parameters"])) if (parameter["in"] === "body") schemas.push(parameter["schema"]);
      if (schemas.some((schema) => isObj(schema) && schema["type"] === undefined && !COMPOSITION.some((key) => key in schema))) {
        notes.tally("warn", "untyped", `The request body schema of ${label} has no type, so an agent cannot tell what to send.`, (count) => `${count} request body schemas have no type (e.g. ${label}), so an agent cannot tell what to send.`);
      }
      if (operations >= MAX_ITEMS * 4) break;
    }
  }
  const duplicates = [...ids].filter(([, count]) => count > 1).map(([id]) => id);
  if (duplicates.length) notes.error(`operationId must be unique, but ${duplicates.slice(0, 3).map((id) => quote(id, 40)).join(", ")}${duplicates.length > 3 ? ` and ${duplicates.length - 3} more are` : duplicates.length > 1 ? " are" : " is"} used more than once.`);
  if (operations === 0) notes.error("Invalid document: it lists no operations under “paths”, so an agent has nothing to call.");

  const schemeTypes: string[] = [];
  const components = isObj(doc["components"]) ? doc["components"] : {};
  const definitions = swagger ? doc["securityDefinitions"] : components["securitySchemes"];
  const authRule: UrlRule = { http: "error", internal: "error" };
  for (const name of keysOf(definitions)) {
    const scheme = isObj(definitions) ? definitions[name] : undefined;
    if (!isObj(scheme)) continue;
    const type = text(scheme["type"]) ?? "unknown";
    schemeTypes.push(type);
    const where = `security scheme ${quote(name, 40)}`;
    screenUrl(notes, `the OpenID Connect URL of ${where}`, scheme["openIdConnectUrl"], authRule);
    screenUrl(notes, `the OAuth metadata URL of ${where}`, scheme["oauth2MetadataUrl"], authRule);
    if (swagger) {
      const flow = text(scheme["flow"]);
      screenUrl(notes, `the authorizationUrl of ${where}`, scheme["authorizationUrl"], authRule);
      screenUrl(notes, `the tokenUrl of ${where}`, scheme["tokenUrl"], authRule);
      if (flow === "implicit" || flow === "password") notes.tally("warn", "retired-flow", `${where} uses the ${flow} OAuth flow, a retired sign-in method (RFC 9700).`, (count) => `${count} security schemes use the implicit or password OAuth flow, retired sign-in methods (RFC 9700).`);
    } else {
      screenOAuthFlows(notes, scheme["flows"], authRule, where);
    }
  }

  notes.fact("version", version);
  notes.fact("operations", operations);
  notes.fact("withOperationId", withOperationId);
  notes.fact("withDescription", withDescription);
  notes.fact("servers", servers);
  notes.fact("securitySchemes", schemeTypes);
  return notes.done(realVersion && operations > 0);
}

// ---------------------------------------------------------------------------------------------------------------
// API catalog, Link headers and payment protocols
// ---------------------------------------------------------------------------------------------------------------

/**
 * RFC 9727 API catalog at /.well-known/api-catalog: a linkset (RFC 9264) served as application/linkset+json (a
 * profile parameter is allowed).
 * Spec: https://www.rfc-editor.org/rfc/rfc9727 and https://www.rfc-editor.org/rfc/rfc9264#section-4.2.
 */
export function lintApiCatalog(body: string, ctx: HttpContext): FileVerdict {
  const doc = parseJson(body);
  if (doc === undefined) return notJson();
  const notes = new Notes();
  if (!isObj(doc) || !Array.isArray(doc["linkset"])) {
    notes.error("There is no “linkset” list, so this is not an RFC 9727 API catalog.");
    return notes.done(false);
  }
  const type = mediaTypeOf(ctx.headers);
  if (type !== "application/linkset+json") notes.warn(`Served as the wrong file type: ${type ? quote(type, 50) : "no type"} instead of application/linkset+json.`);
  const entries = list(doc["linkset"]);
  if (entries.length === 0) notes.warn("The linkset is empty, so the catalog points at no APIs.");
  const rule: UrlRule = { http: "error", internal: "warn", base: ctx.origin };
  const rels: string[] = [];
  entries.forEach((raw, index) => {
    const entry = isObj(raw) ? raw : {};
    const anchor = text(entry["anchor"]);
    if (!anchor) notes.tally("error", "anchor", `Linkset entry #${index + 1} has no “anchor” naming the API it describes.`, (count) => `${count} linkset entries have no “anchor” naming the API they describe.`);
    for (const rel of keysOf(entry)) {
      if (rel === "anchor") continue;
      rels.push(rel);
      for (const target of list(entry[rel])) {
        const href = isObj(target) ? text(target["href"]) : null;
        if (!href) notes.tally("error", "href", `A “${excerpt(rel, 40)}” link has no “href”.`, (count) => `${count} links have no “href”.`);
        else screenUrl(notes, `the ${excerpt(rel, 40)} link`, href, rule);
      }
    }
  });
  notes.fact("entries", entries.length);
  notes.fact("rels", rels);
  return notes.done(true);
}

/** Decodes an RFC 8187 extended value (UTF-8''text%20like%20this). */
function decodeExtended(value: string): string {
  const parts = /^[^']*'[^']*'(.*)$/.exec(value);
  try {
    return decodeURIComponent(parts ? parts[1]! : value);
  } catch {
    return parts ? parts[1]! : value;
  }
}

/**
 * Parses one or more RFC 8288 Link header values (https://www.rfc-editor.org/rfc/rfc8288#section-3) into entries.
 * Commas inside <…> and inside quoted parameters do not split links; only the first rel parameter counts; rel*= and
 * type*= extended values are decoded. Registered rel names are lower-cased.
 */
export function parseLinkHeader(value: string): { href: string; rel: string[]; type: string | null }[] {
  const links: { href: string; rel: string[]; type: string | null }[] = [];
  const source = value.slice(0, 20_000);
  let at = 0;
  while (at < source.length && links.length < MAX_ITEMS) {
    const open = source.indexOf("<", at);
    if (open < 0) break;
    const close = source.indexOf(">", open + 1);
    if (close < 0) break;
    const href = source.slice(open + 1, close).trim();
    at = close + 1;
    let params = "";
    let quoted = false;
    while (at < source.length) {
      const char = source[at]!;
      if (quoted) {
        if (char === "\\") {
          params += char + (source[at + 1] ?? "");
          at += 2;
          continue;
        }
        if (char === "\"") quoted = false;
      } else if (char === "\"") {
        quoted = true;
      } else if (char === "," || char === "<") {
        break;
      }
      params += char;
      at += 1;
    }
    if (source[at] === ",") at += 1;
    let rel: string[] | null = null;
    let type: string | null = null;
    for (const part of splitOutsideQuotes(params, ";")) {
      const match = /^\s*([^\s=*]+)(\*?)\s*=\s*([\s\S]*)$/.exec(part);
      if (!match) continue;
      const name = match[1]!.toLowerCase();
      const raw = match[2] ? decodeExtended(match[3]!.trim()) : unquote(match[3]!);
      if (name === "rel" && rel === null) rel = raw.split(/\s+/).filter(Boolean).map((token) => (token.includes(":") ? token : token.toLowerCase()));
      else if (name === "type" && type === null) type = raw.trim().toLowerCase() || null;
    }
    if (href || rel) links.push({ href, rel: rel ?? [], type });
  }
  return links;
}

/** Link relations an agent can follow to a machine-readable description of the site or its services. */
const AGENT_RELS = new Set([
  "api-catalog", "service-desc", "service-doc", "service-meta", "status", "describedby",
  "llms-txt", "llms.txt", "llms-full-txt", "mcp", "mcp-server", "mcp-server-card", "agent-card", "a2a", "a2a-agent-card",
  "ai-catalog", "ard", "agent-skills", "payment", "ucp", "poppy",
  "oauth-protected-resource", "oauth-authorization-server", "openid-configuration", "http-message-signatures-directory",
]);

/** The agent-relevant rels in a Link header, in order of appearance; a markdown alternate reads "alternate text/markdown". */
export function agentLinkRels(value: string): string[] {
  const found: string[] = [];
  for (const link of parseLinkHeader(value)) {
    for (const rel of link.rel) {
      const name = rel === "alternate" && link.type === "text/markdown" ? "alternate text/markdown" : AGENT_RELS.has(rel) ? rel : null;
      if (name && !found.includes(name)) found.push(name);
    }
  }
  return found;
}

/**
 * HTTP 402 payment protocols on any response:
 * - x402 (https://github.com/coinbase/x402): a 402 whose JSON body has x402Version or accepts[], or a
 *   PAYMENT-REQUIRED / X-PAYMENT-REQUIRED header (v2 moves the requirements into that header);
 * - MPP, Machine Payments Protocol (https://mpp.dev, https://paymentauth.org): a 402 with `WWW-Authenticate: Payment …`;
 * - L402 (https://docs.lightning.engineering/the-lightning-network/l402): `WWW-Authenticate: L402 …` or legacy LSAT.
 * Answers ids among "x402", "mpp", "l402", empty when none.
 */
export function detectPaymentProtocols(status: number, headers: Record<string, string>, body: string): string[] {
  const found: string[] = [];
  let x402 = !!headers["payment-required"] || !!headers["x-payment-required"];
  if (!x402 && status === 402 && body.trimStart().startsWith("{")) {
    const doc = parseJson(body.slice(0, 200_000));
    x402 = isObj(doc) && (doc["x402Version"] !== undefined || Array.isArray(doc["accepts"]));
  }
  if (x402) found.push("x402");
  const schemes = parseChallenges(headers["www-authenticate"] ?? "").map((challenge) => challenge.scheme.toLowerCase());
  if (status === 402 && schemes.includes("payment")) found.push("mpp");
  if (schemes.includes("l402") || schemes.includes("lsat")) found.push("l402");
  return found;
}
