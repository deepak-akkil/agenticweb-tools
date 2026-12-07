export function cssPropertyName(property: string) {
  return property.startsWith('--') ? property : property.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
}

export function applyStylePatch(element: HTMLElement, patch: Record<string, string>) {
  for (const [property, raw] of Object.entries(patch)) {
    const name = cssPropertyName(property);
    if (!/^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/i.test(name)) continue;
    const important = /\s*!\s*important\s*$/i.test(raw);
    const value = raw.replace(/\s*!\s*important\s*$/i, '').trim();
    if (!value) { element.style.removeProperty(name); continue; }
    element.style.setProperty(name, value, important ? 'important' : '');
  }
}

/**
 * A width or height the user sets has to win over a max-width / max-height that is in force
 * (inserted media starts with a 70% max-height, and imported decks often cap images or text).
 * Returns the `none` overrides to add to the patch for each axis that is being sized.
 * `computed` is the element's computed max-width / max-height; a cap the patch sets itself is kept.
 */
export function sizeCapReleases(patch: Record<string, string>, computed?: Record<string, string | undefined>) {
  const named = new Map(Object.entries(patch).map(([property, value]) => [cssPropertyName(property), value]));
  const releases: Record<string, string> = {};
  for (const [size, cap, inForce] of [['width', 'max-width', computed?.maxWidth], ['height', 'max-height', computed?.maxHeight]] as const) {
    const value = named.get(size)?.trim().toLowerCase();
    if (value && value !== 'auto' && !named.has(cap) && inForce && inForce !== 'none') releases[cap] = 'none';
  }
  return releases;
}

// The same semantics in the isolated preview, without evaluating imported code.
export const STYLE_PATCH_RUNTIME = `
    function applyStylePatch(element,patch){
      for(const [property,raw] of Object.entries(patch)){
        const name=property.startsWith('--')?property:property.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase());
        if(!/^(?:--[\\w-]+|-?[a-z][a-z0-9-]*)$/i.test(name))continue;
        const important=/\\s*!\\s*important\\s*$/i.test(raw);
        const value=raw.replace(/\\s*!\\s*important\\s*$/i,'').trim();
        if(!value){element.style.removeProperty(name);continue}
        element.style.setProperty(name,value,important?'important':'');
      }
    }
`;

/** Split declarations without breaking quoted strings, comments, or functions. */
export function splitCssDeclarations(text: string): { declarations: string[]; error: string | null } {
  const declarations: string[] = [];
  let part = '', quote = '', comment = false, escaped = false, depth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i], next = text[i + 1];
    if (comment) { if (char === '*' && next === '/') { comment = false; i++; part += ' '; } continue; }
    if (escaped) { part += char; escaped = false; continue; }
    if (char === '\\') { part += char; escaped = true; continue; }
    if (quote) { part += char; if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'") { part += char; quote = char; continue; }
    if (char === '/' && next === '*') { comment = true; i++; continue; }
    if (char === '{' || char === '}') return { declarations: [], error: 'Enter CSS declarations only, without selectors or braces.' };
    if (char === '(' || char === '[') depth++;
    if (char === ')' || char === ']') { if (!depth) return { declarations: [], error: 'Unexpected closing bracket in CSS.' }; depth--; }
    if (char === ';' && !depth) { if (part.trim()) declarations.push(part.trim()); part = ''; }
    else part += char;
  }
  if (quote || comment || depth || escaped) return { declarations: [], error: 'Finish the quoted value, comment, or CSS function before applying.' };
  if (part.trim()) declarations.push(part.trim());
  return { declarations, error: null };
}

export function parseCssDeclarations(text: string): { styles: Record<string, string>; error: string | null } {
  const split = splitCssDeclarations(text);
  if (split.error) return { styles: {}, error: split.error };
  const validated: string[] = [];
  for (const declaration of split.declarations) {
    const colon = declaration.indexOf(':');
    if (colon < 1) return { styles: {}, error: `Expected property: value in "${declaration.slice(0, 70)}".` };
    const rawName = declaration.slice(0, colon).trim();
    const name = rawName.startsWith('--') ? rawName : rawName.toLowerCase();
    const raw = declaration.slice(colon + 1).trim();
    const important = /\s*!\s*important\s*$/i.test(raw);
    const value = raw.replace(/\s*!\s*important\s*$/i, '').trim();
    if (!/^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/i.test(name) || !value
      || !CSS.supports(name, value)) {
      return { styles: {}, error: `Invalid or unsupported CSS: ${name}: ${raw || '(empty)'}.` };
    }
    validated.push(`${name}: ${value}${important ? ' !important' : ''};`);
  }
  // Let the browser resolve shorthand/longhand order and important priorities.
  const declaration = document.createElement('div').style;
  declaration.cssText = validated.join('\n');
  const styles = Object.fromEntries(Array.from({ length: declaration.length }, (_, i) => {
    const name = declaration.item(i);
    return [name, declaration.getPropertyValue(name) + (declaration.getPropertyPriority(name) ? ' !important' : '')];
  }));
  return { styles, error: null };
}