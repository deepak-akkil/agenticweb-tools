import { excerpt } from "./documents";
import { attr, hasAttr, isHiddenByMarkup, openingTag, walk, type Dom, type DomNode } from "./dom";
import { decodeEntities } from "./html";

// "What a browser agent sees": most browser agents act on a page through its accessibility tree (roles, names,
// states), not its pixels. This module approximates that tree from the HTML as served, with a documented subset of
// the real rules, and lists the controls an agent would struggle with.
//
// What it cannot know: anything JavaScript adds or changes after load, anything CSS files hide, and focus or
// pointer behaviour. It is the tree of the served HTML, and says so in its results.

export const STATIC_TREE_NOTE =
  "This is the accessibility tree of the HTML as served. Controls that JavaScript creates after load are not in it, and elements hidden by a style sheet (rather than by the hidden attribute, aria-hidden or an inline style) still are.";

export type OffenderKind =
  | "unnamed-link" | "unnamed-button" | "icon-button" | "image-button" | "unlabelled-field" | "weak-name" | "duplicate-name"
  | "fake-button" | "dead-link" | "missing-autocomplete" | "no-submit" | "wrong-type" | "skipped-heading"
  | "captcha" | "login-wall" | "consent" | "canvas" | "foreign-frame";
export type Offender = { kind: OffenderKind; snippet: string; fix: string };
export type OutlineLine = { depth: number; role: string; name: string | null };
export type NameSource = "labelledby" | "aria-label" | "label" | "alt" | "content" | "value" | "default" | "title" | "placeholder";

export type Actionability = {
  counts: {
    /** Links, buttons and form fields in the tree. */
    controls: number;
    named: number;
    unnamed: number;
    /** Named only by a placeholder or a title attribute. */
    weakNames: number;
    links: number;
    buttons: number;
    fields: number;
    landmarks: number;
    headings: number;
  };
  /** "41 of 46 controls have a name an agent can use." */
  summary: string;
  landmarks: { main: boolean; navigation: boolean; banner: boolean; contentinfo: boolean };
  headings: { h1: number; skippedLevels: number };
  skipLink: boolean;
  /** The same name on several controls that do different things, most repeated first. */
  duplicateNames: { name: string; role: string; count: number }[];
  clickTargets: { fakeButtons: number; deadLinks: number };
  forms: { forms: number; fields: number; unlabelled: number; missingAutocomplete: number; withoutSubmit: number; mistyped: number; wellTyped: number };
  barriers: {
    /** CAPTCHA products whose markers are in the HTML. */
    captcha: string[];
    /** A CAPTCHA widget or challenge page is in the HTML itself, not just a script. */
    captchaWidget: boolean;
    loginWall: boolean;
    /** Cookie-consent products known by their scripts. */
    consent: string[];
    canvases: number;
    foreignFrames: number;
  };
  /** The specific elements behind the findings, capped; `offenderCount` is how many there were. */
  offenders: Offender[];
  offenderCount: number;
  /** The tree, trimmed: landmarks, headings and controls in document order. */
  outline: OutlineLine[];
  truncated: boolean;
};

const MAX_OFFENDERS = 25;
const MAX_PER_KIND = 5;
const MAX_OUTLINE = 60;
const MAX_SAME_ROLE = 6;

export const OFFENDER_FIX: Record<OffenderKind, string> = {
  "unnamed-link": "Give the link text that says where it goes, or an aria-label.",
  "unnamed-button": "Give the button visible text, or an aria-label that says what it does.",
  "icon-button": "Add an aria-label (or visually hidden text) to the icon-only control, e.g. aria-label=\"Open menu\".",
  "image-button": "Give the image an alt that says what the control does, e.g. alt=\"Search\".",
  "unlabelled-field": "Connect a <label> to the field (for=\"id\", or wrap the field), or add an aria-label.",
  "weak-name": "A placeholder or title is a fragile name: add a <label> or an aria-label as well.",
  "duplicate-name": "Make each name say what it leads to (\"Read more about pricing\"), or add an aria-label that does.",
  "fake-button": "Use a <button> (or <a href>) instead, or add role=\"button\", tabindex=\"0\" and a name.",
  "dead-link": "Point the link at a real address, or make it a <button> if it only runs script.",
  "missing-autocomplete": "Add an autocomplete attribute (email, tel, name, street-address …) so the field's purpose is machine-readable.",
  "no-submit": "Add a submit control: <button type=\"submit\"> with a name.",
  "wrong-type": "Use the input type that matches the data (email, tel, url, date) instead of plain text.",
  "skipped-heading": "Do not skip heading levels: the heading after an <h2> should be an <h2> or an <h3>.",
  captcha: "Agents cannot pass a CAPTCHA. Keep it off pages and actions you want agents to complete, or offer an API for them.",
  "login-wall": "The page is a sign-in form. Publish what agents may read without an account, or document an API and its credentials.",
  consent: "A consent banner covers the page for a browser agent until it is dismissed. Make sure it has named buttons and does not trap focus.",
  canvas: "Whatever is drawn on a <canvas> is invisible to an agent. Provide the same information as text or controls.",
  "foreign-frame": "An agent may not be able to read or act inside a frame from another site. Link to the content or embed it as HTML.",
};

const KNOWN_ROLES = new Set([
  "link", "button", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "slider", "spinbutton", "switch", "tab", "menuitem", "menuitemcheckbox",
  "menuitemradio", "option", "heading", "img", "image", "navigation", "main", "banner", "contentinfo", "complementary", "search", "form", "region", "dialog",
  "alertdialog", "list", "listitem", "table", "tablist", "tabpanel", "menu", "menubar", "toolbar", "alert", "status", "article", "none", "presentation",
]);
const INTERACTIVE = new Set(["link", "button", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "slider", "spinbutton", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio"]);
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "slider", "spinbutton", "switch"]);
const LANDMARKS = new Set(["navigation", "main", "banner", "contentinfo", "complementary", "search", "form", "region"]);
const NAME_FROM_CONTENT = new Set(["link", "button", "heading", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "checkbox", "radio", "switch"]);
const SECTIONING = new Set(["article", "aside", "main", "nav", "section"]);
const INPUT_ROLES: Record<string, string> = {
  button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton",
  search: "searchbox", text: "textbox", email: "textbox", tel: "textbox", url: "textbox", password: "textbox", date: "textbox", "datetime-local": "textbox",
  month: "textbox", week: "textbox", time: "textbox", color: "textbox", file: "button",
};

const lower = (node: DomNode, name: string) => attr(node, name).toLowerCase();
const ariaHidden = (node: DomNode) => lower(node, "aria-hidden") === "true";

/**
 * The role an element has in the accessibility tree, or null when it has none of interest. An explicit `role`
 * attribute wins; otherwise the role comes from the element (a subset of the HTML-AAM mapping).
 */
export function roleOf(node: DomNode): string | null {
  const explicit = lower(node, "role").split(/\s+/)[0] ?? "";
  if (explicit && KNOWN_ROLES.has(explicit)) return explicit === "none" || explicit === "presentation" ? null : explicit === "img" ? "image" : explicit;
  switch (node.tag) {
    case "a": case "area": return hasAttr(node, "href") ? "link" : null;
    case "button": case "summary": return "button";
    case "input": {
      const type = lower(node, "type") || "text";
      return type === "hidden" ? null : INPUT_ROLES[type] ?? "textbox";
    }
    case "select": return hasAttr(node, "multiple") || Number(attr(node, "size")) > 1 ? "listbox" : "combobox";
    case "textarea": return "textbox";
    case "img": return hasAttr(node, "alt") && attr(node, "alt") === "" ? null : "image";
    case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": return "heading";
    case "nav": return "navigation";
    case "main": return "main";
    case "aside": return "complementary";
    case "search": return "search";
    case "dialog": return "dialog";
    case "iframe": return "iframe";
    case "canvas": return "canvas";
    case "header": case "footer": {
      // A page-level landmark only when it is not inside an article, section, aside, nav or main.
      for (let up = node.parent; up; up = up.parent) if (SECTIONING.has(up.tag)) return null;
      return node.tag === "header" ? "banner" : "contentinfo";
    }
    // A form or a section is a landmark only when it has a name.
    case "form": return attr(node, "aria-label") || attr(node, "aria-labelledby") ? "form" : null;
    case "section": return attr(node, "aria-label") || attr(node, "aria-labelledby") ? "region" : null;
    default: return null;
  }
}

/** Text an element contributes to a name: its visible text, the alt of images inside it, and labels on nested icons. */
function contentName(node: DomNode): string {
  const parts: string[] = [];
  const collect = (current: DomNode) => {
    for (const child of current.children) {
      if (typeof child === "string") {
        parts.push(child);
        continue;
      }
      if (isHiddenByMarkup(child) || ariaHidden(child) || child.tag === "script" || child.tag === "style" || child.tag === "template") continue;
      const label = attr(child, "aria-label");
      if (label) parts.push(label);
      else if (child.tag === "img" || (child.tag === "input" && lower(child, "type") === "image")) parts.push(attr(child, "alt"));
      else if (child.tag === "svg") {
        // An inline SVG names itself through its <title> child, if it has one.
        for (const inner of child.children) if (typeof inner !== "string" && inner.tag === "title") parts.push(visibleTextOfRaw(inner));
      } else if (child.tag !== "select" && child.tag !== "textarea") collect(child);
    }
  };
  collect(node);
  return excerpt(decodeEntities(parts.join(" ")), 80);
}
const visibleTextOfRaw = (node: DomNode) => node.children.filter((child): child is string => typeof child === "string").join(" ");

/** A name made of one symbol ("×", "☰", "›") tells an agent nothing about what the control does. */
const isBareGlyph = (name: string) => [...name].length === 1 && !/[\p{L}\p{N}]/u.test(name);

export type NamedBy = { name: string; source: NameSource } | null;

/**
 * The accessible name, by a subset of the accessible-name computation, in this order:
 *   1. `aria-labelledby` (the text of the elements it points to)   2. `aria-label`
 *   3. for form fields: `<label for>`, then a wrapping `<label>`; for input buttons: `value` (or the browser's
 *      default for submit and reset); for images and image buttons: `alt`
 *   4. for links, buttons, headings and the like: their text content, including the alt of images inside
 *   5. `title`   6. `placeholder` (fields only). The last two are weak: they are hints, not labels.
 */
export function accessibleName(node: DomNode, role: string | null, ids: Map<string, DomNode>, labels: Map<string, DomNode>): NamedBy {
  const named = (name: string, source: NameSource): NamedBy => {
    const clean = excerpt(name, 80);
    return clean ? { name: clean, source } : null;
  };
  const labelledBy = attr(node, "aria-labelledby");
  if (labelledBy) {
    const text = labelledBy.split(/\s+/).map((id) => ids.get(id)).filter((target): target is DomNode => !!target).map((target) => contentName(target)).join(" ");
    const result = named(text, "labelledby");
    if (result) return result;
  }
  const ariaLabel = named(attr(node, "aria-label"), "aria-label");
  if (ariaLabel) return ariaLabel;

  const type = node.tag === "input" ? lower(node, "type") || "text" : "";
  if (node.tag === "input" && (type === "submit" || type === "reset" || type === "button")) {
    const value = named(attr(node, "value"), "value");
    if (value) return value;
    if (type !== "button") return { name: type === "submit" ? "Submit" : "Reset", source: "default" };
  } else if (node.tag === "img" || type === "image") {
    const alt = named(attr(node, "alt"), "alt");
    if (alt) return alt;
  } else if (node.tag === "input" || node.tag === "select" || node.tag === "textarea") {
    const id = attr(node, "id");
    const forLabel = id ? labels.get(id) : undefined;
    const viaFor = forLabel ? named(contentName(forLabel), "label") : null;
    if (viaFor) return viaFor;
    for (let up = node.parent; up; up = up.parent) {
      if (up.tag !== "label") continue;
      const wrapped = named(contentName(up), "label");
      if (wrapped) return wrapped;
      break;
    }
  }
  if (role && NAME_FROM_CONTENT.has(role) && node.tag !== "input" && node.tag !== "select" && node.tag !== "textarea") {
    const content = named(contentName(node), "content");
    if (content) return content;
  }
  const title = named(attr(node, "title"), "title");
  if (title) return title;
  if (role && FIELD_ROLES.has(role)) return named(attr(node, "placeholder"), "placeholder");
  return null;
}

// Fields whose purpose a browser, a password manager or an agent can be told with `autocomplete`.
const PERSONAL = /e-?mail|phone|mobile|\btel\b|first.?name|last.?name|full.?name|given.?name|family.?name|surname|\bname\b|address|street|\bcity\b|\bzip\b|postal|postcode|country|card.?number|\bcc-|password|birth|\bdob\b/i;
// "Website address", "IP address": a place on the network, not where a person lives, so not a personal field.
const NETWORK_ADDRESS = /\b(web ?site|web|site|url|link|ip|mac|server|wallet) address(es)?\b/gi;
const TYPE_HINTS: [RegExp, string][] = [[/e-?mail/i, "email"], [/phone|mobile|\btel\b/i, "tel"], [/birth|\bdob\b|\bdate\b/i, "date"], [/website|\burl\b|homepage/i, "url"]];
const TYPED_WELL = new Set(["email", "tel", "url", "date", "datetime-local", "month", "week", "time", "number", "search", "password"]);

const CAPTCHA_MARKERS: [RegExp, string][] = [
  [/recaptcha/i, "reCAPTCHA"], [/hcaptcha/i, "hCaptcha"], [/challenges\.cloudflare\.com\/turnstile|cf-turnstile/i, "Cloudflare Turnstile"],
  [/cdn-cgi\/challenge-platform/i, "Cloudflare challenge"], [/captcha-delivery\.com/i, "DataDome"], [/arkoselabs|funcaptcha/i, "Arkose Labs"], [/geetest/i, "GeeTest"],
];
const CAPTCHA_WIDGET_CLASSES = /(^|\s)(g-recaptcha|h-captcha|cf-turnstile)(\s|$)/i;
const CONSENT_MARKERS: [RegExp, string][] = [
  [/cookielaw\.org|onetrust|otSDKStub/i, "OneTrust"], [/cookiebot/i, "Cookiebot"], [/trustarc|truste\.com/i, "TrustArc"], [/didomi|privacy-center\.org/i, "Didomi"],
  [/usercentrics/i, "Usercentrics"], [/quantcast|consensu\.org/i, "Quantcast Choice"], [/cookieyes/i, "CookieYes"], [/osano/i, "Osano"], [/termly\.io/i, "Termly"],
  [/iubenda/i, "iubenda"], [/complianz/i, "Complianz"], [/sourcepoint|sp-prod\.net/i, "Sourcepoint"], [/klaro/i, "Klaro"], [/cookieconsent/i, "Cookie Consent"],
];
const FRAME_NOISE = /googletagmanager\.com|doubleclick\.net|recaptcha|hcaptcha|challenges\.cloudflare\.com|cookielaw|cookiebot/i;

type Control = { node: DomNode; role: string; named: NamedBy; usable: boolean };

/** Builds the approximate accessibility tree of a page and everything the report says about it. */
export function buildActionability(html: string, dom: Dom, pageUrl: string, visibleChars: number): Actionability {
  const ids = new Map<string, DomNode>();
  const labels = new Map<string, DomNode>();
  walk(dom.root, (node) => {
    const id = attr(node, "id");
    if (id && !ids.has(id)) ids.set(id, node);
    if (node.tag === "label" && attr(node, "for") && !labels.has(attr(node, "for"))) labels.set(attr(node, "for"), node);
  });

  const found: Record<OffenderKind, DomNode[]> = {
    "unnamed-link": [], "unnamed-button": [], "icon-button": [], "image-button": [], "unlabelled-field": [], "weak-name": [], "duplicate-name": [], "fake-button": [],
    "dead-link": [], "missing-autocomplete": [], "no-submit": [], "wrong-type": [], "skipped-heading": [], captcha: [], "login-wall": [], consent: [], canvas: [], "foreign-frame": [],
  };
  const controls: Control[] = [];
  const outline: OutlineLine[] = [];
  let outlineTotal = 0;
  const landmarks = { main: false, navigation: false, banner: false, contentinfo: false };
  let landmarkCount = 0;
  let headingCount = 0;
  let h1 = 0;
  let lastLevel = 0;
  let skippedLevels = 0;
  let canvases = 0;
  let foreignFrames = 0;
  let passwordField = false;
  let wellTyped = 0;
  const forms: { node: DomNode; fields: number; submit: boolean }[] = [];
  const captcha = new Set<string>();
  const consent = new Set<string>();
  let captchaWidget = /just a moment/i.test(html.slice(0, 2000)) && /cdn-cgi\/challenge-platform/i.test(html);
  let pageHost = "";
  try { pageHost = new URL(pageUrl).host; } catch { /* a page without a usable address: frames are not classified */ }

  // Lines are counted per parent and role, so two hundred navigation links become six lines and "194 more links".
  const emit = (line: OutlineLine, siblings: Map<string, number>) => {
    const count = (siblings.get(line.role) ?? 0) + 1;
    siblings.set(line.role, count);
    outlineTotal += 1;
    if (count <= MAX_SAME_ROLE && outline.length < MAX_OUTLINE) outline.push(line);
  };
  const closeGroup = (depth: number, siblings: Map<string, number>) => {
    for (const [role, count] of siblings) {
      if (count > MAX_SAME_ROLE && outline.length < MAX_OUTLINE) outline.push({ depth, role: "more", name: `${count - MAX_SAME_ROLE} more: ${role}` });
    }
  };

  const visit = (parent: DomNode, depth: number, siblings: Map<string, number>, form: (typeof forms)[number] | null) => {
    for (const node of parent.children) {
      if (typeof node === "string") continue;
      if (node.tag === "script") {
        const source = `${attr(node, "src")} ${attr(node, "id")}`;
        for (const [pattern, vendor] of CAPTCHA_MARKERS) if (pattern.test(source)) { captcha.add(vendor); if (found.captcha.length < MAX_PER_KIND) found.captcha.push(node); }
        for (const [pattern, vendor] of CONSENT_MARKERS) if (pattern.test(source)) { consent.add(vendor); if (found.consent.length < MAX_PER_KIND) found.consent.push(node); }
        continue;
      }
      // <noscript> is skipped too: a browser agent runs JavaScript, so its fallback content is never in the tree.
      if (node.tag === "style" || node.tag === "template" || node.tag === "noscript") continue;
      // Hidden from everyone, or hidden from assistive technology: not in the tree, and neither is anything inside.
      if (isHiddenByMarkup(node) || ariaHidden(node)) continue;

      if (CAPTCHA_WIDGET_CLASSES.test(attr(node, "class")) || hasAttr(node, "data-sitekey")) {
        captchaWidget = true;
        const widgetClass = CAPTCHA_WIDGET_CLASSES.exec(attr(node, "class"))?.[2]?.toLowerCase();
        captcha.add(widgetClass === "g-recaptcha" ? "reCAPTCHA" : widgetClass === "h-captcha" ? "hCaptcha" : widgetClass === "cf-turnstile" ? "Cloudflare Turnstile" : "CAPTCHA widget");
        found.captcha.push(node);
      }

      const role = roleOf(node);
      let childDepth = depth;
      let childSiblings = siblings;
      let childForm = form;
      if (node.tag === "form") {
        childForm = { node, fields: 0, submit: false };
        forms.push(childForm);
      }

      if (role === "canvas") {
        canvases += 1;
        found.canvas.push(node);
      } else if (role === "iframe") {
        const source = attr(node, "src");
        for (const [pattern, vendor] of CAPTCHA_MARKERS) if (pattern.test(source)) { captcha.add(vendor); captchaWidget = true; found.captcha.push(node); }
        let host = "";
        try { host = /^(https?:)?\/\//i.test(source) ? new URL(source, "https://x.invalid").host : ""; } catch { /* not a URL */ }
        if (host && host !== pageHost && !FRAME_NOISE.test(source)) {
          foreignFrames += 1;
          found["foreign-frame"].push(node);
        }
      }

      if (role && role !== "canvas") {
        const named = accessibleName(node, role, ids, labels);
        const interactive = INTERACTIVE.has(role);
        if (role === "heading") {
          const level = /^h[1-6]$/.test(node.tag) ? Number(node.tag[1]) : Number(attr(node, "aria-level")) || 2;
          headingCount += 1;
          if (level === 1) h1 += 1;
          if (lastLevel && level > lastLevel + 1) {
            skippedLevels += 1;
            found["skipped-heading"].push(node);
          }
          lastLevel = level;
          emit({ depth, role: `heading ${level}`, name: named?.name ?? null }, siblings);
        } else if (LANDMARKS.has(role)) {
          landmarkCount += 1;
          if (role in landmarks) landmarks[role as keyof typeof landmarks] = true;
          emit({ depth, role, name: named?.name ?? null }, siblings);
          childDepth = depth + 1;
          childSiblings = new Map();
        } else if (interactive) {
          const usable = !!named && !(named.source === "content" && isBareGlyph(named.name));
          controls.push({ node, role, named, usable });
          emit({ depth, role, name: usable ? named!.name : null }, siblings);
          classifyControl(node, role, named, usable, childForm);
        } else if (role === "image" || role === "dialog" || role === "iframe") {
          if (named || role !== "image") emit({ depth, role, name: named?.name ?? null }, siblings);
        }
        // A control's own content is part of its name, not a place to look for more controls. Headings inside a
        // link (a card whose title is the link) still count as headings.
        if (interactive && role !== "tab" && node.tag !== "summary") {
          walk(node, (inner) => {
            if (!/^h[1-6]$/.test(inner.tag) || isHiddenByMarkup(inner) || ariaHidden(inner)) return true;
            const level = Number(inner.tag[1]);
            headingCount += 1;
            if (level === 1) h1 += 1;
            if (lastLevel && level > lastLevel + 1) {
              skippedLevels += 1;
              found["skipped-heading"].push(inner);
            }
            lastLevel = level;
            return false;
          });
          continue;
        }
      } else if (!role) {
        // Click targets no agent can recognise: a script handler or a tab stop on an element with no role.
        const tabbable = hasAttr(node, "tabindex") && Number(attr(node, "tabindex")) >= 0;
        const scripted = hasAttr(node, "onclick");
        const native = node.tag === "label" || node.tag === "details" || node.tag === "body" || node.tag === "html";
        if ((scripted || tabbable) && !native && !attr(node, "role")) found["fake-button"].push(node);
      }

      visit(node, childDepth, childSiblings, childForm);
      if (childSiblings !== siblings) closeGroup(childDepth, childSiblings);
    }
  };

  const classifyControl = (node: DomNode, role: string, named: NamedBy, usable: boolean, form: (typeof forms)[number] | null) => {
    const isField = FIELD_ROLES.has(role);
    if (role === "link") {
      const href = lower(node, "href");
      if (href === "#" || href === "" || href.startsWith("javascript:")) found["dead-link"].push(node);
    }
    if (isField) {
      const type = node.tag === "input" ? lower(node, "type") || "text" : node.tag;
      if (form) form.fields += 1;
      if (type === "password") passwordField = true;
      const describing = `${attr(node, "name")} ${attr(node, "id")} ${attr(node, "placeholder")} ${named?.name ?? ""}`;
      if ((PERSONAL.test(describing.replace(NETWORK_ADDRESS, " ")) || type === "email" || type === "tel" || type === "password") && !attr(node, "autocomplete")) found["missing-autocomplete"].push(node);
      if (TYPED_WELL.has(type)) wellTyped += 1;
      else if (type === "text") {
        const hint = TYPE_HINTS.find(([pattern]) => pattern.test(describing));
        if (hint) found["wrong-type"].push(node);
      }
      if (!usable) found["unlabelled-field"].push(node);
      else if (named!.source === "placeholder" || named!.source === "title") found["weak-name"].push(node);
      return;
    }
    if (form && (node.tag === "button" ? lower(node, "type") !== "button" && lower(node, "type") !== "reset" : node.tag === "input" && (lower(node, "type") === "submit" || lower(node, "type") === "image"))) form.submit = true;
    if (usable) {
      if (named!.source === "title") found["weak-name"].push(node);
      return;
    }
    // No usable name: say what kind of nameless control it is, because the fix differs.
    let hasImage = false;
    let hasIcon = false;
    walk(node, (inner) => {
      if (inner.tag === "img") hasImage = true;
      if (inner.tag === "svg" || inner.tag === "i" || /icon|glyph|fa-|material-symbols/i.test(attr(inner, "class"))) hasIcon = true;
      return inner.tag !== "svg";
    });
    if (node.tag === "input" && lower(node, "type") === "image") hasImage = true;
    if (/icon|glyph|fa-/i.test(attr(node, "class")) || (named && isBareGlyph(named.name))) hasIcon = true;
    found[hasImage ? "image-button" : hasIcon ? "icon-button" : role === "link" ? "unnamed-link" : "unnamed-button"].push(node);
  };

  const rootSiblings = new Map<string, number>();
  visit(dom.root, 0, rootSiblings, null);
  closeGroup(0, rootSiblings);

  // The same name on controls that do different things: links to three or more different places, or four or more
  // buttons. A control that points at a description (aria-describedby) has its distinguishing context and is left out.
  const groups = new Map<string, { name: string; role: string; nodes: DomNode[]; targets: Set<string> }>();
  for (const control of controls) {
    if (!control.usable || (control.role !== "link" && control.role !== "button") || attr(control.node, "aria-describedby")) continue;
    const key = `${control.role}:${control.named!.name.toLowerCase()}`;
    const group = groups.get(key) ?? { name: control.named!.name, role: control.role, nodes: [], targets: new Set<string>() };
    group.nodes.push(control.node);
    group.targets.add(control.role === "link" ? attr(control.node, "href") : String(group.nodes.length));
    groups.set(key, group);
  }
  const duplicates = [...groups.values()].filter((group) => group.targets.size >= (group.role === "link" ? 3 : 4)).sort((a, b) => b.nodes.length - a.nodes.length);
  for (const group of duplicates.slice(0, MAX_PER_KIND)) found["duplicate-name"].push(group.nodes[0]!);

  const formsWithFields = forms.filter((form) => form.fields > 0);
  for (const form of formsWithFields) if (!form.submit) found["no-submit"].push(form.node);
  // A sign-in page: a password field and next to nothing else to read.
  const loginWall = passwordField && visibleChars < 600;
  if (loginWall) {
    const password = controls.find((control) => control.node.tag === "input" && lower(control.node, "type") === "password");
    if (password) found["login-wall"].push(password.node);
  }
  const skipLink = controls.filter((control) => control.role === "link").slice(0, 3)
    .some((control) => attr(control.node, "href").startsWith("#") && attr(control.node, "href").length > 1 && /skip|jump to|zum inhalt|aller au contenu|saltar/i.test(control.named?.name ?? ""));

  const kinds = Object.keys(found) as OffenderKind[];
  const offenderCount = kinds.reduce((sum, kind) => sum + found[kind].length, 0);
  const offenders: Offender[] = [];
  for (const kind of kinds) {
    for (const node of found[kind].slice(0, MAX_PER_KIND)) {
      if (offenders.length < MAX_OFFENDERS) offenders.push({ kind, snippet: excerpt(openingTag(html, node), 120), fix: OFFENDER_FIX[kind] });
    }
  }

  const named = controls.filter((control) => control.usable).length;
  const fields = controls.filter((control) => FIELD_ROLES.has(control.role)).length;
  const links = controls.filter((control) => control.role === "link").length;
  return {
    counts: {
      controls: controls.length, named, unnamed: controls.length - named, weakNames: found["weak-name"].length,
      links, buttons: controls.filter((control) => control.role === "button").length, fields, landmarks: landmarkCount, headings: headingCount,
    },
    summary: controls.length === 0
      ? "The served HTML has no links, buttons or form fields for an agent to act on."
      : `${named} of ${controls.length} controls have a name an agent can use.`,
    landmarks,
    headings: { h1, skippedLevels },
    skipLink,
    duplicateNames: duplicates.slice(0, 5).map((group) => ({ name: group.name, role: group.role, count: group.nodes.length })),
    clickTargets: { fakeButtons: found["fake-button"].length, deadLinks: found["dead-link"].length },
    forms: {
      forms: formsWithFields.length, fields, unlabelled: found["unlabelled-field"].length, missingAutocomplete: found["missing-autocomplete"].length,
      withoutSubmit: found["no-submit"].length, mistyped: found["wrong-type"].length, wellTyped,
    },
    barriers: { captcha: [...captcha], captchaWidget, loginWall, consent: [...consent], canvases, foreignFrames },
    offenders, offenderCount,
    outline, truncated: outlineTotal > outline.filter((line) => line.role !== "more").length,
  };
}
