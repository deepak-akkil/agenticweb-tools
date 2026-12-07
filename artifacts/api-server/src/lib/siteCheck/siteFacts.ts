import { excerpt } from "./documents";
import { decodeEntities, extractHtml, readAttributes } from "./html";

// Facts about a site that its home page HTML and response headers give away without running anything: which
// platform serves it, whether it sits behind an age gate, whether it offers WebMCP tools or schema.org actions,
// and raw evidence about the organisation behind it. Used by the checker and by the agent-readiness study of the
// most visited sites. Every rule is a fixed pattern: no network, no scoring model, no randomness. Pages can be up
// to about 1.5 MB, so each function makes one or a few linear passes and every list it returns is capped.

const MAX_HTML = 3_000_000;
const sortedUnique = (values: Iterable<string>): string[] => [...new Set(values)].sort();

/** Header names in lower case, so lookups do not depend on how the fetcher spelled them. */
function lowerHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) out[name.toLowerCase()] = String(value ?? "");
  return out;
}

type Tag = { name: string; attrs: Record<string, string>; start: number; end: number };
// The end tags of elements whose content is text, not markup.
const SKIP_CONTENT: Record<string, RegExp> = { script: /<\/script/gi, style: /<\/style/gi, textarea: /<\/textarea/gi, title: /<\/title/gi };
// A comment opener, or "<" followed by a tag name. End tags, doctypes and stray "<" do not match.
const TAG_START = /<(?:!--|([A-Za-z][^\s/>]*))/g;

/**
 * One forward pass over the markup that hands every tag named in `wanted` to `visit`, with the raw content of
 * script, style, textarea and title elements. Comments are skipped, and markup inside scripts is not mistaken for
 * tags. `visit` returns false to stop early. The scan is driven by the regex engine: a hand-written character loop
 * here ran into a V8 optimisation cliff (minutes on a 1.5 MB page after certain call sequences).
 */
function scanTags(html: string, wanted: Set<string>, visit: (tag: Tag, content: string | null) => boolean | void): void {
  const length = html.length;
  const tagStart = new RegExp(TAG_START.source, "g");
  let seen = 0;
  let i = 0;
  while (i < length) {
    tagStart.lastIndex = i;
    const match = tagStart.exec(html);
    if (!match) return;
    const open = match.index;
    if (match[1] === undefined) {
      const close = html.indexOf("-->", open + 4);
      i = close < 0 ? length : close + 3;
      continue;
    }
    const name = match[1].toLowerCase();
    const nameEnd = open + 1 + match[1].length;
    const closer = SKIP_CONTENT[name];
    if (!wanted.has(name) && !closer) {
      i = nameEnd;
      continue;
    }
    const { attributes, end } = readAttributes(html, nameEnd);
    i = end;
    let content: string | null = null;
    if (closer) {
      closer.lastIndex = end;
      const found = closer.exec(html);
      const close = found ? found.index : -1;
      content = html.slice(end, close < 0 ? length : close);
      const after = close < 0 ? -1 : html.indexOf(">", close);
      i = close < 0 || after < 0 ? length : after + 1;
    }
    if (wanted.has(name)) {
      seen += 1;
      if (seen > 50_000 || visit({ name, attrs: attributes, start: open, end }, content) === false) return;
    }
  }
}

/** All text in the document with tags removed, script and hidden content included, lower case, spaces collapsed. */
function allTextLower(html: string): string {
  return decodeEntities(html.slice(0, MAX_HTML).replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^<>]{0,4000}>/g, " "))
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const BLOCK_TAG = /<(?:br|\/?(?:p|div|li|ul|ol|tr|td|th|table|h[1-6]|footer|header|section|article|nav|aside|address|main|form|dd|dt|dl|blockquote|pre|hr))\b[^<>]{0,2000}>/gi;

/** The text a reader would see, one line per block element: scripts, styles and comments removed. */
function blockTextLines(html: string): string[] {
  const text = html.slice(0, MAX_HTML)
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "\n")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "\n")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(BLOCK_TAG, "\n")
    .replace(/<[^<>]{0,4000}>/g, " ");
  return decodeEntities(text).split("\n", 100_000).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------------------------------------------
// Platforms
// ---------------------------------------------------------------------------------------------------------------

type HeaderRule = (h: Record<string, string>) => boolean;
const has = (name: string): HeaderRule => (h) => name in h;
const valueMatches = (name: string, pattern: RegExp): HeaderRule => (h) => name in h && pattern.test(h[name]!);
const anyHeaderName = (pattern: RegExp): HeaderRule => (h) => Object.keys(h).some((name) => pattern.test(name));

type PlatformRule = { id: string; headers?: HeaderRule[]; html?: RegExp[]; generator?: RegExp };

// Markers chosen to be specific to the platform's own code or infrastructure, not to text that merely names it.
const PLATFORMS: PlatformRule[] = [
  {
    // Lumar's rule: only Shopify's own headers or storefront code, never the word "shopify" in page text.
    id: "shopify",
    headers: [has("x-shopid"), has("x-shopify-stage"), has("x-sorting-hat-shopid"), valueMatches("powered-by", /shopify/i),
      valueMatches("set-cookie", /(?:^|[\s,;])_shopify_/i), valueMatches("server-timing", /shopify/i)],
    html: [/<(?:script|link)\b[^<>]{0,500}(?:src|href)\s*=\s*["']?(?:https?:)?\/\/cdn\.shopify\.com\//i, /\bShopify\.theme\s*=/, /\bwindow\.Shopify\b/,
      /\bShopify\.shop\s*=/, /<meta\s+name=["']shopify-(?:checkout-api-token|digital-wallet)["']/i,
      // Newer themes serve their assets from the shop's own domain under /cdn/shop/t/<theme>/assets/.
      /<(?:script|link)\b[^<>]{0,500}(?:src|href)\s*=\s*["'][^"'\s]{0,200}\/cdn\/shop\/t\/\d+\/assets\//i],
  },
  {
    id: "wordpress",
    headers: [valueMatches("x-pingback", /xmlrpc\.php/i), valueMatches("link", /rel=["']?https:\/\/api\.w\.org\//i)],
    html: [/\/wp-(?:content|includes)\//i, /rel=["']https:\/\/api\.w\.org\/["']/i],
    generator: /^wordpress/i,
  },
  {
    id: "woocommerce",
    html: [/\/plugins\/woocommerce\//i, /\bwoocommerce-no-js\b/, /\bwc_add_to_cart_params\b/],
    generator: /^woocommerce/i,
  },
  {
    id: "wix",
    headers: [has("x-wix-request-id"), valueMatches("server", /^pepyaka/i)],
    html: [/\/\/static\.wixstatic\.com\//i, /\/\/static\.parastorage\.com\//i],
    generator: /wix\.com/i,
  },
  {
    id: "squarespace",
    headers: [valueMatches("server", /squarespace/i)],
    html: [/\/\/(?:static1|assets|images)\.squarespace(?:-cdn)?\.com\//i, /\bSQUARESPACE_CONTEXT\b/],
    generator: /squarespace/i,
  },
  {
    id: "webflow",
    html: [/\bdata-wf-(?:site|page)\s*=/i, /\/\/(?:uploads-ssl\.webflow\.com|cdn\.prod\.website-files\.com|assets\.website-files\.com)\//i],
    generator: /^webflow/i,
  },
  {
    id: "bigcommerce",
    headers: [anyHeaderName(/^x-bc-/)],
    html: [/\/\/cdn\d*\.bigcommerce\.com\//i, /\bBCData\s*=/],
    generator: /bigcommerce/i,
  },
  {
    id: "magento",
    headers: [anyHeaderName(/^x-magento-/)],
    html: [/type=["']text\/x-magento-init["']/i, /\/static\/(?:version\d+\/)?frontend\/[A-Z][\w-]*\/[\w-]+\/[a-z]{2}_[A-Z]{2}\//, /\bMage\.Cookies\b/],
    generator: /magento|adobe commerce/i,
  },
  {
    id: "prestashop",
    headers: [valueMatches("powered-by", /prestashop/i), valueMatches("set-cookie", /PrestaShop-/)],
    html: [/\bvar prestashop\s*=/, /\/modules\/ps_[a-z_]+\//],
    generator: /prestashop/i,
  },
  {
    id: "shopware",
    headers: [has("sw-version-id"), has("sw-context-token"), has("sw-invalidation-states"), has("sw-language-id")],
    html: [/\/bundles\/storefront\//i],
    generator: /shopware/i,
  },
  {
    id: "salesforce-commerce-cloud",
    headers: [valueMatches("set-cookie", /\b(?:dwsid|dwanonymous_[0-9a-f]+)=/i)],
    html: [/demandware\.(?:static|store|net)\b/i, /\/on\/demandware\./i],
  },
  {
    id: "drupal",
    headers: [has("x-drupal-cache"), has("x-drupal-dynamic-cache"), valueMatches("x-generator", /drupal/i)],
    html: [/data-drupal-selector=/i, /\bdrupal-settings-json\b/i, /\bDrupal\.settings\b/, /\/sites\/(?:default|all)\/(?:files|themes|modules)\//],
    generator: /^drupal/i,
  },
  {
    id: "joomla",
    html: [/\bjoomla-script-options\b/i, /\/media\/jui\/js\//i],
    generator: /joomla/i,
  },
  {
    id: "ghost",
    headers: [has("x-ghost-cache-status")],
    html: [/<script\b[^<>]{0,500}\bdata-ghost=/i, /\/public\/ghost(?:-sdk)?(?:\.min)?\.js/i],
    generator: /^ghost\b/i,
  },
  {
    id: "hubspot-cms",
    headers: [has("x-hs-content-id"), has("x-hs-hub-id")],
    html: [/\bhs_cos_wrapper\b/, /\/\/[\w.-]*hubspotusercontent[\w-]*\.net\/hubfs\//i],
    generator: /^hubspot/i,
  },
  {
    id: "framer",
    headers: [valueMatches("server", /^framer/i)],
    html: [/\/\/framerusercontent\.com\//i, /\bdata-framer-[a-z-]+=/i],
    generator: /^framer/i,
  },
  {
    id: "duda",
    html: [/\/\/(?:l?irp(?:-cdn)?\.)?(?:multiscreensite|cdn-website)\.com\//i, /\bdmAlbum\b|\bdudamobile\b/i],
  },
  {
    id: "godaddy-website-builder",
    html: [/\/\/img1\.wsimg\.com\/isteam\//i],
    generator: /go ?daddy website builder|starfield technologies/i,
  },
  {
    id: "weebly",
    html: [/\/\/(?:cdn\d*\.)?editmysite\.com\//i, /\b_W\.configDomain\b/],
  },
  {
    id: "tilda",
    html: [/\/\/(?:static|thb|neo)\.tildacdn\.(?:com|one|pro)\//i, /\bdata-tilda-[a-z-]+=/i],
    generator: /^tilda/i,
  },
  {
    id: "nextjs",
    headers: [valueMatches("x-powered-by", /next\.js/i), has("x-nextjs-cache"), has("x-nextjs-prerender"), has("x-nextjs-stale-time")],
    html: [/\bid=["']?__NEXT_DATA__\b/, /\/_next\/static\//, /\bself\.__next_f\b/],
  },
  {
    id: "nuxt",
    headers: [valueMatches("x-powered-by", /nuxt/i)],
    html: [/\bwindow\.__NUXT__\b/, /\bid=["']?__NUXT_DATA__\b/, /\/_nuxt\//, /\bid=["']?__nuxt["'\s>]/],
  },
  {
    id: "gatsby",
    html: [/\bid=["']?___gatsby["'\s>]/, /\bwindow\.___webpackCompilationHash\b/],
    generator: /^gatsby/i,
  },
  {
    id: "astro",
    html: [/<astro-island\b/i, /\/_astro\/[^"'\s]+\.(?:js|css)/, /\bdata-astro-cid-[a-z0-9]+/],
    generator: /^astro/i,
  },
  { id: "vercel", headers: [has("x-vercel-id"), has("x-vercel-cache"), valueMatches("server", /^vercel/i)] },
  { id: "netlify", headers: [has("x-nf-request-id"), valueMatches("server", /^netlify/i)] },
  { id: "cloudflare", headers: [has("cf-ray"), has("cf-cache-status"), valueMatches("server", /^cloudflare/i)] },
  {
    id: "akamai",
    headers: [has("x-akamai-transformed"), has("akamai-grn"), has("x-akamai-request-id"), has("akamai-cache-status"), valueMatches("server", /^akamai/i)],
  },
  {
    id: "fastly",
    headers: [has("x-fastly-request-id"), has("fastly-debug-digest"), has("fastly-restarts"),
      (h) => /^cache-[a-z0-9-]+/i.test(h["x-served-by"] ?? "") && "x-timer" in h],
  },
  { id: "aws-cloudfront", headers: [has("x-amz-cf-id"), has("x-amz-cf-pop"), valueMatches("via", /cloudfront/i)] },
];

/** Hosting, CMS and commerce platforms recognised from response headers and markers in the page's own code. */
export function detectPlatforms(headers: Record<string, string>, html: string): string[] {
  const h = lowerHeaders(headers);
  const page = (html ?? "").slice(0, MAX_HTML);
  const generators: string[] = [];
  if (h["x-generator"]) generators.push(h["x-generator"]);
  scanTags(page, new Set(["meta"]), (tag) => {
    if ((tag.attrs["name"] ?? "").trim().toLowerCase() === "generator" && generators.length < 10) generators.push((tag.attrs["content"] ?? "").trim());
  });
  const found: string[] = [];
  for (const rule of PLATFORMS) {
    const hit = (rule.headers ?? []).some((test) => test(h))
      || (rule.generator ? generators.some((value) => rule.generator!.test(value)) : false)
      || (rule.html ?? []).some((pattern) => pattern.test(page));
    if (hit) found.push(rule.id);
  }
  // WooCommerce runs only on WordPress.
  if (found.includes("woocommerce") && !found.includes("wordpress")) found.push("wordpress");
  return sortedUnique(found);
}

// ---------------------------------------------------------------------------------------------------------------
// Age gates
// ---------------------------------------------------------------------------------------------------------------

export type AgeGate = {
  /** RTA label <meta name="rating" content="RTA-5042-1996-1400-1577-RTA"> (or the same string in a header/robots). */
  rtaLabel: boolean;
  /** <meta name="rating" content="adult|mature|restricted|18+"> or ICRA/SafeSurf-style labels. */
  adultRating: boolean;
  /** Age-verification gate text in visible or hidden HTML, in English, German, French, Spanish, Italian, Portuguese, Dutch or Japanese. */
  ageGateText: boolean;
  /** Known age-verification vendors' scripts. */
  ageVerificationVendor: string | null;
  /** Which of "adult", "alcohol", "tobacco-vape", "cannabis", "gambling", "firearms" the gate or labels point to. Sorted unique. */
  restrictedThemes: string[];
};

const RTA = /rta-5042-1996-1400-1577-rta/i;
const ADULT_RATING = /^(?:adult|adults(?: only)?|mature|restricted|explicit|xxx|18\+|r18|nc-17)$/i;
const AGE = "(?:16|18|19|20|21|25)";

// Phrases that only an age gate says: the site asks the reader about their own age. Matched on lower-case text.
const GATE_STRONG = new RegExp([
  // English
  `\\bare you (?:at least |over |older than )?${AGE}\\b`,
  `\\byou must be (?:at least |over |older than )?${AGE}(?:\\+| years| or (?:older|over)| to (?:enter|view|access|visit|use|continue))`,
  `\\bi(?: am|'m|’m) (?:at least |over |older than )?${AGE}(?:\\+| or (?:older|over)| and (?:older|over)| years (?:of age )?or (?:older|over)| years of age)`,
  `\\bi(?: am|'m|’m) of (?:legal|legal drinking|drinking|full) age\\b`,
  `\\bare you of (?:legal )?(?:drinking |smoking )?age\\b`,
  "\\blegal drinking age\\b", "\\bverify your age\\b", "\\bconfirm (?:your age|(?:that )?you are (?:at least |over )?(?:16|18|19|20|21|25|of legal))",
  "\\benter your (?:date of birth|birth ?date|birthday|age) to (?:enter|continue|proceed|access|view)", "\\bplease enter your date of birth\\b",
  "\\bage verification required\\b", "\\bover (?:18|21)s? only\\b",
  // German
  `\\b(?:bist du|sind sie) (?:mindestens |schon |über |ueber )?${AGE}\\b`, `\\b(?:du musst|sie müssen|sie muessen) (?:mindestens |über )?${AGE}\\b`,
  `\\bich bin (?:mindestens |schon |über |ueber )?${AGE}\\b`, "\\bich bin volljährig\\b", "\\b(?:bist du|sind sie) volljährig\\b",
  "\\balters(?:verifikation|überprüfung|ueberpruefung|prüfung|bestätigung|kontrolle|nachweis)\\b",
  "\\b(?:bestätige dein|bestätigen sie ihr) alter\\b", "\\bgeburtsdatum ein(?:geben|tragen)\\b",
  // French
  `\\b(?:avez-vous|as-tu|avez vous|as tu) (?:plus de |au moins )?${AGE} ans\\b`, `\\bvous devez (?:avoir|être âgée?) (?:au moins |plus de )?(?:de )?${AGE} ans\\b`,
  `\\bj'ai (?:plus de |au moins )?${AGE} ans\\b`, "\\bje suis majeure?\\b", "(?<![a-zà-ÿ])êtes-vous majeure?\\b", "\\bvérification (?:de l'|d')âge\\b",
  "\\bconfirmez votre âge\\b", "(?<![a-zà-ÿ])âge légal (?:pour (?:boire|consommer)|de consommation)\\b", "\\b(?:entrez|saisissez) votre date de naissance\\b",
  // Spanish
  "\\b¿?eres mayor de (?:edad|18|21)\\b", "\\b¿?es usted mayor de (?:edad|18|21)\\b", `\\btienes (?:al menos |más de )?${AGE} años\\b`,
  "\\bdebes ser mayor de (?:edad|18|21)\\b", "\\bsoy mayor de (?:edad|18|21)\\b", "\\bverificación de (?:la )?edad\\b",
  "\\bconfirma tu edad\\b", "\\bedad legal para (?:beber|consumir)\\b", "\\bintroduce tu fecha de nacimiento\\b",
  // Italian
  `\\bhai (?:almeno |più di )?${AGE} anni\\b`, "\\bsei maggiorenne\\b", "\\bdevi essere maggiorenne\\b", `\\bho (?:almeno |più di )?${AGE} anni\\b`,
  "\\bsono maggiorenne\\b", "\\bverifica (?:dell'|della )?età(?![a-zà-ÿ])", "\\bconferma la tua età(?![a-zà-ÿ])", "\\binserisci la tua data di nascita\\b",
  // Portuguese
  `\\b(?:você tem|tens|tem) (?:pelo menos |mais de )?${AGE} anos\\b`, "\\b(?:você é|és|é) maior de (?:idade|18|21)\\b",
  "\\bsou maior de (?:idade|18|21)\\b", `\\btenho (?:pelo menos |mais de )?${AGE} anos\\b`, "\\bverificação de idade\\b", "\\bconfirme (?:sua|a sua) idade\\b",
  // Dutch
  `\\b(?:ben je|bent u) (?:ouder dan |minimaal |al )?${AGE}\\b`, `\\b(?:je moet|u moet) (?:minimaal |ouder dan )?${AGE}\\b`,
  `\\bik ben (?:ouder dan |minimaal |al )?${AGE}\\b`, "\\bleeftijds(?:verificatie|controle|check)\\b", "\\bbevestig (?:je|uw) leeftijd\\b",
  // Japanese (no word boundaries in Japanese text)
  "(?:18|20)歳以上(?:です|の方)", "あなたは(?:18|20)歳以上", "(?:18|20)歳未満の方", "年齢確認", "年齢認証",
].join("|"));

// Phrases that also appear in news and policy pages, so they count only next to a gate's buttons.
const GATE_WEAK = /\b(?:age verification|adults only|(?:18|19|21)\+? (?:years )?(?:or|and) (?:older|over)|18\+ only|nur für erwachsene|réservé aux (?:adultes|majeurs)|solo para (?:adultos|mayores de edad)|vietato ai minori|alleen voor 18\+?)[^]{0,120}?\b(?:enter|exit|leave|confirm|yes|no|i agree|continue|proceed|ja|nein|oui|non|sí|sim|não|entrar|salir|sair|esci|entra|betreten|verlassen)(?![a-zà-ÿ0-9])/;

// Notices that themselves mark a restricted product, counted even without a gate.
const THEME_NOTICES: [string, RegExp][] = [
  ["gambling", /\b(?:begambleaware|gambleaware|gamcare|gamble responsibly|gambling can be addictive|when the fun stops,? stop|juego responsable|jugar con responsabilidad|glücksspiel kann süchtig machen|jouer comporte des risques)\b/],
  ["alcohol", /\b(?:drinkaware|please drink responsibly|drink responsibly|enjoy responsibly|l'abus d'alcool est dangereux|nix18|drink met mate|bebe con moderación|bevi responsabilmente|beba com moderação)\b|20歳未満の飲酒/],
  ["tobacco-vape", /\b(?:this product contains nicotine|nicotine is an addictive (?:chemical|substance)|smoking kills)\b/],
];
// Vocabulary that says what a gate protects, counted only when a gate or label is present.
const THEME_WORDS: [string, RegExp][] = [
  ["adult", /\b(?:porn\w*|xxx|nsfw|sexually explicit|adult content|explicit content|nude|nudity|erotic\w*|hentai|camgirls?|escorts?|sex (?:videos?|cams?|toys?))\b|成人向け|アダルト/],
  ["alcohol", /\b(?:drinking age|alcohol\w*|beers?|wines?|whisk(?:e)?y|vodka|gin|rum|tequila|brewery|distillery|liquor|spirits|biere?|weine?|spirituosen|sekt|vins?|vini|vinos?|vinhos?|alcool|alkohol|cervezas?|cervejas?|bières?|bieren|wijn(?:en)?|sake)\b|お酒|飲酒/],
  ["tobacco-vape", /\b(?:vapes?|vaping|e-liquids?|e-cig\w*|nicotine|tobacco|cigars?|cigarettes?|hookah|shisha|snus|tabak|heated tobacco)\b/],
  ["cannabis", /\b(?:cannabis|marijuana|weed|cbd|thc|dispensar(?:y|ies)|hemp|delta-8)\b/],
  ["gambling", /\b(?:casinos?|betting|bets?|wagers?|wagering|gambl\w+|poker|slots|sportsbook|bookmakers?|roulette|blackjack|apuestas|scommesse|wetten|paris sportifs)\b/],
  ["firearms", /\b(?:firearms?|guns?|ammunition|ammo|rifles?|pistols?|handguns?|shotguns?|gunsmith|ffl dealer)\b/],
];

// Script and plugin locations of age-verification services, checked in order.
const AGE_VENDORS: [string, RegExp][] = [
  ["agechecked", /\bagechecked\.com\b/i],
  ["yoti", /[/.]yoti\.com\b|@getyoti\//i],
  ["verifymy", /\bverifymy(?:age)?\.(?:io|com|co\.uk)\b/i],
  ["ageverif", /\bageverif\.com\b/i],
  ["go.cam", /[/.]go\.cam\b/i],
  ["agego", /\bagego\.com\b/i],
  ["agechecker.net", /\bagechecker\.net\b/i],
  ["ageverify.co", /\bageverify\.co\b/i],
  ["veriff", /\bveriff\.(?:com|me)\b/i],
  ["age-gate (wordpress)", /\/wp-content\/plugins\/age-gate\//i],
  ["dispensary-age-verification (wordpress)", /\/wp-content\/plugins\/dispensary-age-verification\//i],
];
const SHOPIFY_AGE_APP = /(?:src|href)\s*=\s*["'][^"'\s]{0,300}(?:age[-_]?verif|agecheck|age[-_]gate|ageverif)[^"'\s]{0,300}["']/i;

/** Age-restriction signals: content-rating labels, age-gate wording, verification vendors, and what they guard. */
export function detectAgeGate(html: string, headers: Record<string, string>): AgeGate {
  const page = (html ?? "").slice(0, MAX_HTML);
  const h = lowerHeaders(headers);
  const gate: AgeGate = { rtaLabel: false, adultRating: false, ageGateText: false, ageVerificationVendor: null, restrictedThemes: [] };

  if (Object.values(h).some((value) => RTA.test(value))) gate.rtaLabel = true;
  scanTags(page, new Set(["meta", "link"]), (tag) => {
    const key = (tag.attrs["name"] ?? tag.attrs["http-equiv"] ?? "").trim().toLowerCase();
    const content = (tag.attrs["content"] ?? "").trim();
    if (tag.name === "meta" && RTA.test(content)) gate.rtaLabel = true;
    if (key === "rating" || key === "voluntary content rating" || key === "content-rating") {
      if (content.split(/\s*[,;]\s*/).some((value) => ADULT_RATING.test(value))) gate.adultRating = true;
    } else if (key === "pics-label") {
      // ICRA labels code nudity (n*) and sex (s*) with a letter other than z when present; RSACi uses n/s levels above 0.
      const label = content.toLowerCase();
      if ((/icra\.org/.test(label) && /\b[ns][a-y] 1\b/.test(label)) || (/rsac/.test(label) && /\b[ns] [1-4]\b/.test(label))) gate.adultRating = true;
      if (/safesurf/.test(label) && /ss~~00[2-9] [1-9]/.test(label)) gate.adultRating = true;
    }
  });

  const text = allTextLower(page);
  gate.ageGateText = GATE_STRONG.test(text) || GATE_WEAK.test(text);

  for (const [vendor, pattern] of AGE_VENDORS) {
    if (pattern.test(page)) {
      gate.ageVerificationVendor = vendor;
      break;
    }
  }
  if (gate.ageVerificationVendor === null && SHOPIFY_AGE_APP.test(page) && detectPlatforms(h, page).includes("shopify")) {
    gate.ageVerificationVendor = "shopify-age-verification-app";
  }

  const themes = new Set<string>();
  for (const [theme, pattern] of THEME_NOTICES) if (pattern.test(text)) themes.add(theme);
  const gated = gate.rtaLabel || gate.adultRating || gate.ageGateText || gate.ageVerificationVendor !== null;
  if (gate.rtaLabel || gate.adultRating) themes.add("adult");
  if (gated) for (const [theme, pattern] of THEME_WORDS) if (pattern.test(text)) themes.add(theme);
  gate.restrictedThemes = sortedUnique(themes);
  return gate;
}

// ---------------------------------------------------------------------------------------------------------------
// WebMCP
// ---------------------------------------------------------------------------------------------------------------

// The imperative API: document.modelContext.registerTool() in the current draft, navigator.modelContext with
// provideContext()/registerTool() in Chrome's early preview, and the MCP-B polyfill that installs it.
const WEBMCP_OBJECT = /\b(?:navigator|document)\s*\.\s*modelContext\b/;
const WEBMCP_CALL = /\bmodelContext\s*\??\.\s*(?:registerTool|provideContext|unregisterTool|clearContext)\s*\(/;
const WEBMCP_POLYFILL = /@mcp-b\/(?:global|transports|webmcp)/;
const TOOL_NAME = /^[A-Za-z0-9_.\-]{1,64}$/;

/**
 * WebMCP tools the page offers, found without running it: inline code calling the modelContext API, and forms
 * carrying the declarative `toolname` attribute. Tools registered by external scripts cannot be seen this way.
 */
export function detectWebMcp(html: string): { imperative: boolean; declarativeForms: number; toolNames: string[] } {
  const page = (html ?? "").slice(0, MAX_HTML);
  const names = new Set<string>();
  let declarativeForms = 0;
  let imperative = false;
  scanTags(page, new Set(["form", "script"]), (tag, content) => {
    if (tag.name === "form") {
      const name = (tag.attrs["toolname"] ?? "").trim();
      if (name) {
        declarativeForms += 1;
        if (TOOL_NAME.test(name) && names.size < 50) names.add(name);
      }
      return;
    }
    if (!content || !/modelContext|@mcp-b\//.test(content)) return;
    if (WEBMCP_OBJECT.test(content) || WEBMCP_CALL.test(content) || WEBMCP_POLYFILL.test(content)) imperative = true;
    // Tool names written as `name: "…"` in the object passed to registerTool or in the tools of provideContext.
    const calls = /\b(registerTool|provideContext)\s*\(/g;
    let call: RegExpExecArray | null;
    let count = 0;
    while ((call = calls.exec(content)) && count < 100) {
      count += 1;
      const area = content.slice(call.index, call.index + (call[1] === "registerTool" ? 600 : 6000));
      const field = /\bname\s*:\s*["'`]([A-Za-z0-9_.\-]{1,64})["'`]/g;
      let match: RegExpExecArray | null;
      while ((match = field.exec(area)) && names.size < 50) {
        names.add(match[1]!);
        if (call[1] === "registerTool") break;
      }
    }
  });
  // A script tag loading the polyfill by URL also counts.
  if (!imperative && /<script\b[^<>]{0,500}src=["'][^"']{0,300}@mcp-b\/global/i.test(page)) imperative = true;
  return { imperative, declarativeForms, toolNames: sortedUnique(names).slice(0, 30) };
}

// ---------------------------------------------------------------------------------------------------------------
// JSON-LD
// ---------------------------------------------------------------------------------------------------------------

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => !!value && typeof value === "object" && !Array.isArray(value);

/** Parsed JSON-LD blocks of the page: at most 50, each at most 500 KB. Blocks that do not parse are skipped. */
function jsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  scanTags(html, new Set(["script"]), (tag, content) => {
    if ((tag.attrs["type"] ?? "").trim().toLowerCase() !== "application/ld+json" || !content) return;
    const body = content.slice(0, 500_000).trim().replace(/^<!--|-->$/g, "").replace(/^\/\/\s*<!\[CDATA\[|\/\/\s*\]\]>$/g, "").trim();
    try {
      blocks.push(JSON.parse(body));
    } catch {
      // A broken block says nothing reliable.
    }
    return blocks.length < 50;
  });
  return blocks;
}

/** Visits every object in the JSON-LD blocks, depth first, at most 8 deep and 5,000 objects in total. */
function walkJsonLd(blocks: unknown[], visit: (node: JsonRecord) => void): void {
  let budget = 5000;
  const step = (node: unknown, depth: number) => {
    if (depth > 8 || budget <= 0) return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 200)) step(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    budget -= 1;
    visit(node);
    for (const value of Object.values(node)) if (value && typeof value === "object") step(value, depth + 1);
  };
  for (const block of blocks) step(block, 0);
}

/** The @type names of a node, without a schema.org prefix. */
function typesOf(node: JsonRecord): string[] {
  const raw = node["@type"];
  return (Array.isArray(raw) ? raw : [raw])
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim().replace(/^(?:https?:\/\/schema\.org\/|schema:)/i, ""))
    .filter((value) => /^[A-Za-z][A-Za-z0-9]{0,60}$/.test(value));
}

/** schema.org Action types offered in JSON-LD, and whether a SearchAction gives a URL template with a placeholder. */
export function schemaActions(html: string): { actions: string[]; searchTemplate: boolean } {
  const actions = new Set<string>();
  let searchTemplate = false;
  const placeholder = /\{[^{}\s]{1,80}\}/;
  const targetHasPlaceholder = (target: unknown, depth = 0): boolean => {
    if (depth > 3) return false;
    if (typeof target === "string") return placeholder.test(target);
    if (Array.isArray(target)) return target.slice(0, 20).some((item) => targetHasPlaceholder(item, depth + 1));
    if (isRecord(target)) return typeof target["urlTemplate"] === "string" && placeholder.test(target["urlTemplate"]);
    return false;
  };
  walkJsonLd(jsonLdBlocks((html ?? "").slice(0, MAX_HTML)), (node) => {
    for (const type of typesOf(node)) {
      if (!/Action$/.test(type) || actions.size >= 50) continue;
      actions.add(type);
      if (type === "SearchAction" && targetHasPlaceholder(node["target"] ?? node["urlTemplate"])) searchTemplate = true;
    }
  });
  return { actions: sortedUnique(actions), searchTemplate };
}

// ---------------------------------------------------------------------------------------------------------------
// Organisation evidence
// ---------------------------------------------------------------------------------------------------------------

export type OrgEvidence = {
  jsonLdTypes: string[]; name: string | null; legalName: string | null; country: string | null; region: string | null; locality: string | null;
  vatId: string | null; taxId: string | null; lei: string | null; duns: string | null; sameAs: string[]; foundingDate: string | null; nonprofitStatus: string | null; isic: string | null; naics: string | null;
  htmlLang: string | null; hreflang: string[]; ogLocale: string | null; geoRegion: string | null; currencies: string[]; phoneCountryCodes: string[];
  registrationIds: { scheme: string; value: string }[]; legalForms: string[]; copyrightLine: string | null; legalLinks: string[];
};

// schema.org Organization and its common subtypes, plus anything whose name says it is a business or organisation.
const ORG_TYPES = new Set([
  "Organization", "Corporation", "LocalBusiness", "NGO", "GovernmentOrganization", "EducationalOrganization", "CollegeOrUniversity", "School",
  "HighSchool", "MiddleSchool", "ElementarySchool", "Preschool", "NewsMediaOrganization", "OnlineBusiness", "OnlineStore", "Store", "Restaurant",
  "MedicalOrganization", "Hospital", "Pharmacy", "Physician", "Dentist", "MedicalClinic", "LegalService", "Attorney", "Notary", "FinancialService",
  "BankOrCreditUnion", "InsuranceAgency", "AccountingService", "RealEstateAgent", "TravelAgency", "Hotel", "LodgingBusiness", "SportsOrganization",
  "SportsTeam", "PerformingGroup", "MusicGroup", "Airline", "Consortium", "FundingScheme", "LibrarySystem", "Library", "ResearchOrganization",
  "PoliticalParty", "WorkersUnion", "Cooperative", "ResearchProject", "FundingAgency", "Project", "SearchRescueOrganization", "AutoDealer",
  "AutomotiveBusiness", "FoodEstablishment", "HealthAndBeautyBusiness", "HomeAndConstructionBusiness", "ProfessionalService", "EntertainmentBusiness",
  "Brewery", "Winery", "Distillery", "CafeOrCoffeeShop", "BarOrPub", "Museum", "GovernmentOffice", "Casino",
]);
const isOrgType = (type: string) => ORG_TYPES.has(type) || /(?:Organization|Organisation|Business|Store|Corporation)$/.test(type);

// Country calling codes with two digits; 1 and 7 have one, and every other code has three (codes are prefix-free).
const TWO_DIGIT_CODES = new Set("20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98".split(" "));

/** The E.164 country calling code of an international number ("+44 20 …" or "0044 …"), or null for a local one. */
function callingCode(phone: string): string | null {
  const compact = phone.trim().replace(/^tel:/i, "").replace(/[\s().\- /]/g, "");
  const digits = compact.startsWith("+") ? compact.slice(1) : compact.startsWith("00") ? compact.slice(2) : null;
  if (digits === null || !/^[1-9]\d{6,14}/.test(digits)) return null;
  if (digits[0] === "1" || digits[0] === "7") return `+${digits[0]}`;
  if (TWO_DIGIT_CODES.has(digits.slice(0, 2))) return `+${digits.slice(0, 2)}`;
  return `+${digits.slice(0, 3)}`;
}

/** A JSON-LD value as short text: strings and numbers as they are, an object by its name or @id. */
function textValue(value: unknown, max = 120): string | null {
  if (Array.isArray(value)) return value.length > 0 ? textValue(value[0], max) : null;
  if (typeof value === "string") return value.trim() ? excerpt(decodeEntities(value), max) : null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (isRecord(value)) return textValue(value["name"] ?? value["@id"] ?? value["value"], max);
  return null;
}

// Company and tax registration numbers as printed in footers and legal notices. Each pattern is anchored on a
// fixed keyword and has bounded repetition. `scheme` names where the number comes from.
const REGISTRATIONS: { scheme: string; pattern: RegExp; value?: (match: RegExpExecArray) => string }[] = [
  { scheme: "de-handelsregister", pattern: /\b(HR[AB])\s?(?:Nr\.?\s?|-?)(\d{1,6}(?:\s?[A-Z]{1,2}\b)?)/g, value: (m) => `${m[1]} ${m[2]}` },
  { scheme: "de-registergericht", pattern: /\bAmtsgericht\s+([A-ZÄÖÜ][a-zäöüß]+(?:[- ](?:am|an der|im|in der)?\s?[A-ZÄÖÜ][a-zäöüß.]+)?)/g },
  { scheme: "fr-siret", pattern: /\bSIRET\s*(?:n°|nº|no\.?|:)?\s*:?\s*(\d{3}\s?\d{3}\s?\d{3}\s?\d{5})\b/gi },
  { scheme: "fr-siren", pattern: /\bSIREN\s*(?:n°|nº|no\.?|:)?\s*:?\s*(\d{3}\s?\d{3}\s?\d{3})\b/gi },
  { scheme: "fr-rcs", pattern: /\bR\.?C\.?S\.?\s+([A-Z][a-zéèê-]+(?:[- ][A-Z][a-zéèê-]+)?\s*(?:[AB]\s*)?\d{3}\s?\d{3}\s?\d{3})\b/g },
  { scheme: "in-cin", pattern: /\bCIN\s*(?:No\.?|Number)?\s*[:\-]?\s*([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6})\b/g },
  { scheme: "au-abn", pattern: /\bABN\s*(?:No\.?)?\s*[:\-]?\s*(\d{2}\s?\d{3}\s?\d{3}\s?\d{3})\b/g },
  { scheme: "au-acn", pattern: /\bACN\s*(?:No\.?)?\s*[:\-]?\s*(\d{3}\s?\d{3}\s?\d{3})\b/g },
  { scheme: "nl-kvk", pattern: /\bKvK(?:[- ]?(?:nummer|nr\.?|number|no\.?))?\s*[:.]?\s*(\d{8})\b/gi },
  { scheme: "ch-uid", pattern: /\b(CHE-?\d{3}\.\d{3}\.\d{3})\b/g },
  { scheme: "br-cnpj", pattern: /\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/g },
  { scheme: "it-piva", pattern: /\bP(?:artita)?\.?\s?IVA\s*[:.]?\s*((?:IT)?\s?\d{11})\b/gi },
  { scheme: "es-cif", pattern: /\b(?:CIF|NIF)\s*[:.]?\s*([A-HJ-NP-SUVW]-?\d{7}[0-9A-J])\b/g },
  {
    scheme: "vat",
    pattern: /\b(?:VAT(?: Reg(?:istration)?\.?)?(?: No\.?| Number| ID)?|USt-?Id(?:Nr)?\.?|Umsatzsteuer-Identifikationsnummer|TVA intracommunautaire|N° TVA|BTW(?:-nummer)?)\s*[:.]?\s*([A-Z]{2}\s?[0-9A-Z][0-9A-Z ]{6,13}[0-9A-Z])\b/g,
  },
  { scheme: "company-number", pattern: /\b(?:Company|Registered|Registration|Reg\.?)\s(?:No\.?|Number|Nr\.?|#)\s*[:.]?\s*([A-Z]{2}\d{6}|\d{6,8})\b/gi },
];
const UK_CONTEXT = /\bregistered in (?:england|wales|scotland|northern ireland)|\bcompanies house\b|\bregistered office\b[^.]{0,80}\b(?:uk|united kingdom|london)\b/i;

// Legal forms, longest first so "Pty Ltd" is read as one form, mapped to a single spelling.
const LEGAL_FORM = /(?<![\p{L}\d])(GmbH & Co\.? KG|gGmbH|GmbH|UG \(haftungsbeschränkt\)|AG|KGaA|e\.V\.|Pty\.? Ltd\.?|Pvt\.? Ltd\.?|Private Limited|Co\.,? Ltd\.?|Ltd\.?|Limited|PLC|plc|LLP|LLC|L\.L\.C\.|Inc\.?|Corp\.?|Corporation|S\.A\.S\.?|SAS|SARL|S\.à r\.l\.|S\.A\.|S\.p\.A\.|S\.r\.l\.|SRL|S\.L\.|B\.V\.|N\.V\.|Oy|Oyj|AB|ApS|A\/S|ASA|K\.K\.|Sp\. z o\.o\.|s\.r\.o\.|Kft\.)(?![\p{L}\d])/gu;
const LEGAL_FORM_NAMES: Record<string, string> = {
  "pty ltd": "Pty Ltd", "pvt ltd": "Pvt. Ltd", "private limited": "Pvt. Ltd", "co., ltd": "Co., Ltd.", "co ltd": "Co., Ltd.", ltd: "Ltd", limited: "Ltd",
  plc: "PLC", inc: "Inc.", corp: "Corp.", corporation: "Corp.", "l.l.c": "LLC", "s.a.s": "SAS",
};
const canonicalForm = (raw: string): string => {
  const key = raw.toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ").replace(/\.(?= )/g, "");
  return LEGAL_FORM_NAMES[key] ?? LEGAL_FORM_NAMES[raw.toLowerCase()] ?? raw.replace(/\s+/g, " ");
};

const LEGAL_LINK = /impressum|imprint|mentions[-_ ]?l[ée]gales|aviso[-_ ]?legal|legal[-_ ]?notice|nota[-_ ]?legale|note[-_ ]?legali|colofon|privacy|privacidad|privacidade|datenschutz|confidentialit|informativa|特定商取引|会社概要|プライバシー/i;
const COPYRIGHT = /©|\(c\)\s*(?:19|20)\d\d|\bcopyright\b/i;

/** The path of a link (no query or fragment), for absolute and relative hrefs alike. */
function linkPath(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || /^(?:javascript|mailto|tel|data):/i.test(trimmed)) return null;
  if (/^(?:https?:)?\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed.startsWith("//") ? `https:${trimmed}` : trimmed).pathname;
    } catch {
      return null;
    }
  }
  const path = trimmed.split(/[?#]/, 1)[0]!;
  return path || null;
}

/**
 * Raw evidence of where the organisation behind a site is based and what kind of body it is: JSON-LD organisation
 * fields, language and locale tags, currencies, international phone prefixes, registration numbers, legal forms,
 * the copyright line and links to legal pages. No classification happens here; everything is excerpted and capped.
 */
export function extractOrgEvidence(html: string): OrgEvidence {
  const page = (html ?? "").slice(0, MAX_HTML);
  const evidence: OrgEvidence = {
    jsonLdTypes: [], name: null, legalName: null, country: null, region: null, locality: null,
    vatId: null, taxId: null, lei: null, duns: null, sameAs: [], foundingDate: null, nonprofitStatus: null, isic: null, naics: null,
    htmlLang: null, hreflang: [], ogLocale: null, geoRegion: null, currencies: [], phoneCountryCodes: [],
    registrationIds: [], legalForms: [], copyrightLine: null, legalLinks: [],
  };
  const orgTypes = new Set<string>();
  const sameAs = new Set<string>();
  const currencies = new Set<string>();
  const phoneCodes = new Set<string>();
  const hreflang = new Set<string>();
  const legalLinks = new Set<string>();

  // JSON-LD: the first organisation node that gives a field wins for that field.
  const setOnce = <K extends keyof OrgEvidence>(key: K, value: OrgEvidence[K] | null) => {
    if (evidence[key] === null && value !== null) evidence[key] = value;
  };
  walkJsonLd(jsonLdBlocks(page), (node) => {
    if (typeof node["priceCurrency"] === "string" && /^[A-Za-z]{3}$/.test(node["priceCurrency"].trim()) && currencies.size < 10) {
      currencies.add(node["priceCurrency"].trim().toUpperCase());
    }
    const types = typesOf(node).filter(isOrgType);
    if (types.length === 0) return;
    for (const type of types) if (orgTypes.size < 10) orgTypes.add(type);
    setOnce("name", textValue(node["name"]));
    setOnce("legalName", textValue(node["legalName"]));
    const addresses = Array.isArray(node["address"]) ? node["address"] : [node["address"]];
    for (const address of addresses.slice(0, 5)) {
      if (!isRecord(address)) continue;
      setOnce("country", textValue(address["addressCountry"], 60));
      setOnce("region", textValue(address["addressRegion"], 80));
      setOnce("locality", textValue(address["addressLocality"], 80));
    }
    setOnce("vatId", textValue(node["vatID"], 40));
    setOnce("taxId", textValue(node["taxID"], 40));
    setOnce("lei", textValue(node["leiCode"], 40));
    setOnce("duns", textValue(node["duns"], 40));
    setOnce("foundingDate", textValue(node["foundingDate"], 40));
    const nonprofit = textValue(node["nonprofitStatus"], 80);
    setOnce("nonprofitStatus", nonprofit === null ? null : nonprofit.replace(/^https?:\/\/schema\.org\//i, ""));
    setOnce("isic", textValue(node["isicV4"], 20));
    setOnce("naics", textValue(node["naics"], 20));
    const links = Array.isArray(node["sameAs"]) ? node["sameAs"] : [node["sameAs"]];
    for (const link of links.slice(0, 50)) {
      if (typeof link === "string" && /^https?:\/\//i.test(link.trim()) && sameAs.size < 10) sameAs.add(excerpt(link.trim(), 200));
    }
    for (const phone of (Array.isArray(node["telephone"]) ? node["telephone"] : [node["telephone"]]).slice(0, 5)) {
      const code = typeof phone === "string" ? callingCode(phone) : null;
      if (code && phoneCodes.size < 10) phoneCodes.add(code);
    }
  });

  // Tags: language, alternates, locale and geo metadata, tel: links and legal links.
  scanTags(page, new Set(["html", "meta", "link", "a"]), (tag) => {
    const a = tag.attrs;
    if (tag.name === "html") {
      if (evidence.htmlLang === null && a["lang"]?.trim()) evidence.htmlLang = excerpt(a["lang"], 35);
    } else if (tag.name === "meta") {
      const key = (a["property"] ?? a["name"] ?? "").trim().toLowerCase();
      const content = (a["content"] ?? "").trim();
      if (!content) return;
      if (key === "og:locale" && evidence.ogLocale === null) evidence.ogLocale = excerpt(content, 35);
      else if (key === "geo.region") evidence.geoRegion = excerpt(content, 60);
      else if ((key === "geo.country" || key === "icbm" || key === "geo.position") && evidence.geoRegion === null) evidence.geoRegion = excerpt(content, 60);
    } else if (tag.name === "link") {
      const lang = (a["hreflang"] ?? "").trim();
      if (lang && /\balternate\b/i.test(a["rel"] ?? "") && /^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/.test(lang) && hreflang.size < 30) hreflang.add(lang);
    } else {
      const href = (a["href"] ?? "").trim();
      if (/^tel:/i.test(href)) {
        const code = callingCode(href);
        if (code && phoneCodes.size < 10) phoneCodes.add(code);
        return;
      }
      if (legalLinks.size >= 10) return;
      // The link text: the next stretch of markup up to </a>, tags removed.
      const close = page.indexOf("</a", tag.end);
      const inner = close < 0 || close - tag.end > 600 ? "" : decodeEntities(page.slice(tag.end, close).replace(/<[^<>]{0,600}>/g, " "));
      if (LEGAL_LINK.test(href) || LEGAL_LINK.test(inner) || /mentions l[ée]gales|aviso legal/i.test(inner)) {
        const path = linkPath(href);
        if (path) legalLinks.add(excerpt(path, 200));
      }
    }
  });

  // Footer text: registration numbers, legal forms and the copyright line.
  const lines = blockTextLines(page);
  const text = lines.join("\n");
  const registrations: { scheme: string; value: string }[] = [];
  const ukContext = UK_CONTEXT.test(text);
  for (const rule of REGISTRATIONS) {
    rule.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    let tries = 0;
    while ((match = rule.pattern.exec(text)) && tries < 50 && registrations.length < 10) {
      tries += 1;
      const value = excerpt((rule.value ? rule.value(match) : match[1]!).replace(/\s+/g, " ").trim(), 60);
      const scheme = rule.scheme === "company-number" && ukContext ? "uk-company-number" : rule.scheme;
      if (!registrations.some((entry) => entry.scheme === scheme && entry.value === value)) registrations.push({ scheme, value });
    }
  }
  evidence.registrationIds = registrations;

  // Legal-form tokens count only near a copyright line or a registration number, where they name the operator.
  const windows: string[] = [];
  let copyrightLine: string | null = null;
  for (const line of lines) {
    const at = line.search(COPYRIGHT);
    if (at < 0) continue;
    const start = line.length > 160 ? Math.max(0, at - 20) : 0;
    copyrightLine = excerpt(line.slice(start), 160);
    if (windows.length < 10) windows.push(line.slice(Math.max(0, at - 200), at + 300));
  }
  evidence.copyrightLine = copyrightLine;
  for (const rule of REGISTRATIONS) {
    rule.pattern.lastIndex = 0;
    const match = rule.pattern.exec(text);
    if (match && windows.length < 20) windows.push(text.slice(Math.max(0, match.index - 300), match.index + 300));
  }
  const forms = new Set<string>();
  for (const area of windows) {
    LEGAL_FORM.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LEGAL_FORM.exec(area)) && forms.size < 10) forms.add(canonicalForm(match[1]!));
  }

  evidence.jsonLdTypes = sortedUnique(orgTypes);
  evidence.sameAs = [...sameAs];
  evidence.currencies = sortedUnique(currencies);
  evidence.phoneCountryCodes = sortedUnique(phoneCodes);
  evidence.hreflang = sortedUnique(hreflang);
  evidence.legalForms = sortedUnique(forms);
  evidence.legalLinks = sortedUnique(legalLinks);
  return evidence;
}

// ---------------------------------------------------------------------------------------------------------------
// Summary text
// ---------------------------------------------------------------------------------------------------------------

/** The home page's title, meta description, og:site_name and h1 headings, cleaned and joined: at most 600 characters. */
export function pageSummaryText(html: string): string {
  const page = (html ?? "").slice(0, MAX_HTML);
  const facts = extractHtml(page);
  let siteName: string | null = null;
  scanTags(page, new Set(["meta"]), (tag) => {
    if ((tag.attrs["property"] ?? tag.attrs["name"] ?? "").trim().toLowerCase() !== "og:site_name") return;
    siteName = excerpt(tag.attrs["content"] ?? "", 120) || null;
    return false;
  });
  const parts: string[] = [];
  for (const part of [facts.title, facts.metaDescription, siteName as string | null, ...facts.h1]) {
    const clean = part ? excerpt(part, 400) : "";
    if (clean && !parts.some((seen) => seen.toLowerCase() === clean.toLowerCase())) parts.push(clean);
  }
  return excerpt(parts.join(" | "), 600);
}
