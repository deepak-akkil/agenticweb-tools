import { decodeEntities } from "./html";
import type { OrgEvidence } from "./siteFacts";

// Which of a home page's links lead to the pages that say who runs the site: the legal notice (Impressum, mentions
// légales, aviso legal, 特定商取引法に基づく表記, company information), then contact and about pages, then terms and
// privacy policies (GDPR requires those to name the controller). Used by the study to read the operator's name,
// address, registration number and legal form. Pure; no network.

const TIERS: RegExp[] = [
  /impressum|imprint|legal[-_ ]?notice|mentions[-_ ]?l[ée]gales|aviso[-_ ]?legal|note[-_ ]?legali|colofon|kolofon|wettelijke|tokushoho|特定商取引|会社概要|会社情報|company[-_ ]?(?:info|information|details|profile)|corporate[-_ ]?information|disclosure/i,
  /about[-_ ]?us|^about$|\/about\/?$|über[-_ ]?uns|ueber[-_ ]?uns|qui[-_ ]?sommes|a[-_ ]?propos|quienes[-_ ]?somos|quiénes|chi[-_ ]?siamo|over[-_ ]?ons|om[-_ ]?oss|om[-_ ]?os|o[-_ ]?nas|sobre[-_ ]?n[óo]s|contact|kontakt|contacto|contatti|contato|お問い合わせ/i,
  /terms|agb|conditions|nutzungsbedingungen|cgu|cgv|condiciones|termini|privacy|datenschutz|confidentialit|privacidad|privacidade|informativa/i,
];
const ANCHOR = /<a\b([^>]{0,2000})>([\s\S]{0,600}?)<\/a/gi;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "");

/** Up to `max` same-site URLs, the most telling first: one legal notice if there is one, then the next best. */
export function pickLegalPages(html: string, pageUrl: string, max = 2): string[] {
  let base: URL;
  try { base = new URL(pageUrl); } catch { return []; }
  const ranked: { url: string; tier: number; order: number }[] = [];
  const seen = new Set<string>();
  let order = 0;
  ANCHOR.lastIndex = 0;
  let match: RegExpExecArray | null;
  const scanned = html.length > 2_000_000 ? html.slice(0, 2_000_000) : html;
  while ((match = ANCHOR.exec(scanned)) && order < 5000) {
    order += 1;
    const href = HREF.exec(match[1]!);
    const raw = href ? (href[1] ?? href[2] ?? href[3] ?? "").trim() : "";
    // Markup inside a script string comes with escaped quotes (href=\"…\"): not a link a person can follow.
    if (!raw || raw.includes("\\") || /^(?:#|javascript:|mailto:|tel:)/i.test(raw)) continue;
    let url: URL;
    try { url = new URL(decodeEntities(raw), base); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || !sameSite(url, base) || url.pathname === base.pathname) continue;
    url.hash = "";
    const key = url.href;
    if (seen.has(key)) continue;
    const text = decodeEntities(match[2]!.replace(/<[^<>]{0,600}>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 80);
    const tier = TIERS.findIndex((pattern) => pattern.test(url.pathname) || pattern.test(text));
    if (tier < 0) continue;
    seen.add(key);
    ranked.push({ url: key, tier, order });
  }
  ranked.sort((a, b) => a.tier - b.tier || a.order - b.order);
  return ranked.slice(0, max).map((entry) => entry.url);
}

/** Several pages' organisation evidence as one: the first value found for each field, lists joined without repeats. */
export function mergeOrgEvidence(parts: readonly OrgEvidence[]): OrgEvidence | null {
  if (parts.length === 0) return null;
  const merged = { ...parts[0]! };
  for (const part of parts.slice(1)) {
    for (const [key, value] of Object.entries(part) as [keyof OrgEvidence, unknown][]) {
      const current = merged[key] as unknown;
      if (Array.isArray(value)) {
        const list = [...(current as unknown[])];
        for (const item of value) if (!list.some((known) => JSON.stringify(known) === JSON.stringify(item))) list.push(item);
        (merged as Record<string, unknown>)[key] = list.slice(0, 30);
      } else if ((current === null || current === undefined) && value !== null && value !== undefined) {
        (merged as Record<string, unknown>)[key] = value;
      }
    }
  }
  return merged;
}
