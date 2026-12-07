// Per-element interaction effects. Settings live on the element as data attributes in
// the saved HTML; the script that performs them is added only to Present and exports
// (see effectsRuntime.ts), so editing never has to deal with it.

export const EFFECT_ATTRIBUTE = 'data-studio-effect';
export const EFFECT_BACKDROP_ATTRIBUTE = 'data-studio-effect-backdrop';
export const EFFECT_CAPTION_ATTRIBUTE = 'data-studio-effect-caption';
export const MAX_EFFECT_CAPTION = 240;

export type EffectId = 'none' | 'lightbox';
export type LightboxBackdrop = 'dark' | 'black' | 'light' | 'blur';
export type EffectSettings = { effect: EffectId; backdrop: LightboxBackdrop; caption: string };

export const EFFECT_CHOICES: { id: EffectId; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'lightbox', label: 'Click to expand' },
];
export const BACKDROP_CHOICES: { id: LightboxBackdrop; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'black', label: 'Black' },
  { id: 'light', label: 'Light' },
  { id: 'blur', label: 'Blurred' },
];
export const DEFAULT_EFFECT_SETTINGS: EffectSettings = { effect: 'none', backdrop: 'dark', caption: '' };

type AttributeElement = Pick<Element, 'tagName' | 'getAttribute' | 'setAttribute' | 'removeAttribute'>;

export function normalizeCaption(value: string | null | undefined) {
  return (value || '').replace(/\s+/g, ' ').trim().slice(0, MAX_EFFECT_CAPTION);
}

export function readEffectSettings(element: Pick<Element, 'getAttribute'> | null): EffectSettings {
  if (!element) return { ...DEFAULT_EFFECT_SETTINGS };
  const effect = element.getAttribute(EFFECT_ATTRIBUTE);
  const backdrop = element.getAttribute(EFFECT_BACKDROP_ATTRIBUTE);
  return {
    effect: EFFECT_CHOICES.some(choice => choice.id === effect) ? effect as EffectId : 'none',
    backdrop: BACKDROP_CHOICES.some(choice => choice.id === backdrop) ? backdrop as LightboxBackdrop : 'dark',
    caption: normalizeCaption(element.getAttribute(EFFECT_CAPTION_ATTRIBUTE)),
  };
}

/** Only non-default values are written, so turning an effect off leaves the markup clean. */
export function writeEffectSettings(element: AttributeElement, settings: Partial<EffectSettings>) {
  const next = { ...readEffectSettings(element), ...settings };
  if (next.effect === 'none') {
    element.removeAttribute(EFFECT_ATTRIBUTE);
    element.removeAttribute(EFFECT_BACKDROP_ATTRIBUTE);
    element.removeAttribute(EFFECT_CAPTION_ATTRIBUTE);
    return;
  }
  element.setAttribute(EFFECT_ATTRIBUTE, next.effect);
  if (next.backdrop === 'dark') element.removeAttribute(EFFECT_BACKDROP_ATTRIBUTE);
  else element.setAttribute(EFFECT_BACKDROP_ATTRIBUTE, next.backdrop);
  const caption = normalizeCaption(next.caption);
  if (caption) element.setAttribute(EFFECT_CAPTION_ATTRIBUTE, caption);
  else element.removeAttribute(EFFECT_CAPTION_ATTRIBUTE);
}

// Elements whose own click behavior (playback, typing, form actions, embedded pages) would
// fight with an effect, plus document-level nodes that are never visible objects.
const UNSUPPORTED_TAGS = new Set([
  'html', 'head', 'body', 'script', 'style', 'link', 'meta', 'title', 'noscript', 'template',
  'iframe', 'video', 'audio', 'object', 'embed', 'input', 'textarea', 'select', 'option', 'button',
]);
const TABLE_PART_TAGS = new Set(['td', 'th', 'tr', 'thead', 'tbody', 'tfoot', 'caption', 'colgroup', 'col']);

/** The element an effect should be stored on, or null when the selection cannot take one. */
export function effectTarget(element: Element | null): Element | null {
  if (!element) return null;
  const tag = element.tagName.toLowerCase();
  // A table effect applies to the whole table, not to the cell that happened to be clicked.
  if (TABLE_PART_TAGS.has(tag)) return element.closest('table');
  return UNSUPPORTED_TAGS.has(tag) ? null : element;
}
