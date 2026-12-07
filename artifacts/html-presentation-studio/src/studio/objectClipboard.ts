export type ClipboardAction = 'cut' | 'copy' | 'paste';
export type ClipboardResourceBinding = { originalPath: string; blob: unknown | null };

type ClipboardAssetFile = { blob?: unknown };

function isImageAsset(path: string, file?: ClipboardAssetFile) {
  const type=(file?.blob as {type?:unknown}|undefined)?.type;
  return /\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i.test(path)
    || (typeof type==='string'&&type.toLowerCase().startsWith('image/'));
}

export function bindClipboardResources(paths: string[], files: Record<string, ClipboardAssetFile>): ClipboardResourceBinding[] {
  return [...new Set(paths)].map(originalPath=>({
    originalPath,
    blob: files[originalPath]?.blob ?? null,
  }));
}

export function resolveClipboardResourcePath(
  binding: ClipboardResourceBinding,
  files: Record<string, ClipboardAssetFile>,
  imageRepairs: Record<string, unknown> = {},
): { path: string | null; blocked: boolean; missing: boolean } {
  const findBlob=(blob:unknown) => Object.entries(files)
    .find(([path,file])=>file.blob===blob&&isImageAsset(path,file))?.[0]||null;
  if(binding.blob!==null){
    if(files[binding.originalPath]?.blob===binding.blob&&isImageAsset(binding.originalPath,files[binding.originalPath]))
      return {path:binding.originalPath,blocked:false,missing:false};
    const path=findBlob(binding.blob);
    return path
      ? {path,blocked:false,missing:false}
      : {path:null,blocked:true,missing:false};
  }
  const repairedBlob=imageRepairs[binding.originalPath];
  const repairedPath=repairedBlob===undefined?null:findBlob(repairedBlob);
  if(repairedPath)return {path:repairedPath,blocked:false,missing:false};
  if(files[binding.originalPath]&&isImageAsset(binding.originalPath,files[binding.originalPath]))
    return {path:binding.originalPath,blocked:false,missing:false};
  return {path:null,blocked:false,missing:true};
}

const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const svgNamespace = 'http://www.w3.org/2000/svg';

export function clipboardShortcutAction(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): ClipboardAction | null {
  if ((!event.ctrlKey && !event.metaKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  return key === 'x' ? 'cut' : key === 'c' ? 'copy' : key === 'v' ? 'paste' : null;
}

export function isNativeClipboardTarget(target: unknown): boolean {
  let element = target as {
    tagName?: string;
    isContentEditable?: boolean;
    parentElement?: unknown;
    closest?: (selector: string) => unknown;
  } | null;
  if (!element) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName?.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  try {
    if (element.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return true;
  } catch {
    // Non-DOM test doubles may not implement closest().
  }
  while (element) {
    if (element.isContentEditable) return true;
    element = element.parentElement as typeof element;
  }
  return false;
}

export function shouldHandleClipboardShortcut(
  event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  target: unknown,
  hasTextSelection = false,
) {
  return !!clipboardShortcutAction(event) && !isNativeClipboardTarget(target) && !hasTextSelection;
}

export function normalizeSelectionPaths(paths: number[][]): number[][] {
  const valid = paths.filter(path => Array.isArray(path) && path.length > 0
    && path.every(part => Number.isInteger(part) && part >= 0));
  const unique = Array.from(new Map(valid.map(path => [path.join('.'), path])).values());
  unique.sort((left, right) => {
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (left[i] !== right[i]) return left[i] - right[i];
    }
    return left.length - right.length;
  });
  return unique.filter((path, index) => !unique.slice(0, index).some(parent =>
    parent.length < path.length && parent.every((part, i) => part === path[i])));
}

export function rebaseLocalUrl(value: string, fromDocument: string, toDocument: string): string {
  if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(value)) return value;
  const suffixAt = value.search(/[?#]/);
  const pathname = suffixAt < 0 ? value : value.slice(0, suffixAt);
  const suffix = suffixAt < 0 ? '' : value.slice(suffixAt);
  const source = fromDocument.split('/').slice(0, -1);
  const resolved: string[] = [];
  for (const part of [...source, ...pathname.replace(/\\/g, '/').split('/')]) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  const destination = toDocument.split('/').slice(0, -1);
  let common = 0;
  while (common < destination.length && common < resolved.length && destination[common] === resolved[common]) common++;
  const rebased = [
    ...destination.slice(common).map(() => '..'),
    ...resolved.slice(common),
  ].join('/');
  return `${rebased || '.'}${suffix}`;
}

export function rebaseCssUrls(css: string, fromDocument: string, toDocument: string): string {
  const rebase = (url: string) => rebaseLocalUrl(url.trim(), fromDocument, toDocument);
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote: string, url: string, offset: number) =>
      /@import\s+(?:url\(\s*['"]?|['"])[^;]*$/i.test(css.slice(Math.max(0, offset - 80), offset))
        ? full : `url(${quote}${rebase(url)}${quote})`)
    .replace(/(@import\s+(?:url\(\s*['"]?))([^'")\s]+)(['"]?\s*\)?)/gi,
      (_full, before: string, url: string, after: string) => `${before}${rebase(url)}${after}`)
    .replace(/(@import\s+)(['"])([^'"]+)\2/gi,
      (_full, before: string, quote: string, url: string) => `${before}${quote}${rebase(url)}${quote}`);
}

export function canContainObject(parentTag: string, childTag: string, parentNamespace = htmlNamespace, childNamespace = htmlNamespace): boolean {
  const parent = parentTag.toLowerCase();
  const child = childTag.toLowerCase();
  if (parentNamespace === svgNamespace) return childNamespace === svgNamespace;
  if (childNamespace === svgNamespace) return child === 'svg';
  if (['tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'caption', 'colgroup', 'col'].includes(child)
    && !(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup'].includes(parent))) return false;
  if (child === 'li' && !['ul', 'ol', 'menu', 'dir'].includes(parent)) return false;
  if (['dt', 'dd'].includes(child) && parent !== 'dl') return false;
  if (child === 'option' && !['select', 'optgroup'].includes(parent)) return false;
  if (child === 'optgroup' && parent !== 'select') return false;
  if (child === 'tr' && parent === 'table') return true;
  if (parent === 'table') return ['caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr', 'style', 'script', 'template'].includes(child);
  if (['thead', 'tbody', 'tfoot'].includes(parent)) return ['tr', 'style', 'script', 'template'].includes(child);
  if (parent === 'tr') return ['td', 'th', 'style', 'script', 'template'].includes(child);
  if (['ul', 'ol', 'menu', 'dir'].includes(parent)) return ['li', 'script', 'template'].includes(child);
  if (parent === 'dl') return ['dt', 'dd', 'div', 'script', 'template'].includes(child);
  if (parent === 'select') return ['option', 'optgroup', 'hr', 'script', 'template'].includes(child);
  if (parent === 'optgroup') return ['option', 'script', 'template'].includes(child);
  if (/^(?:h[1-6]|p|span|strong|b|em|i|small|label|button|option|textarea|title|summary|dt|dd|figcaption|legend|a)$/.test(parent)) {
    const flowOnly = /^(?:address|article|aside|blockquote|div|dl|fieldset|figure|footer|form|h[1-6]|header|hr|main|nav|ol|p|pre|section|table|ul)$/;
    return !flowOnly.test(child);
  }
  return true;
}

export function isCapturePath(path: number[]): boolean {
  return Array.isArray(path) && path.length > 0 && path.every(part => Number.isInteger(part) && part >= 0);
}

export function remapIdReferences(value: string, ids: Map<string, string>): string {
  if (!ids.size) return value;
  return value
    .replace(/url\(\s*(['"]?)#([^)'" ]+)\1\s*\)/gi, (full, quote: string, id: string) =>
      ids.has(id) ? `url(${quote}#${ids.get(id)}${quote})` : full)
    .replace(/(^|[\s"'(])#([A-Za-z_][\w:.-]*)/g, (full, prefix: string, token: string) => {
      let id=token;
      while(id&&!ids.has(id))id=id.slice(0,-1);
      const suffix=token.slice(id.length);
      return id&&(!suffix||/^[:.[\s>+~,{]/.test(suffix))?`${prefix}#${ids.get(id)}${suffix}`:full;
    });
}

export function rebaseSrcset(value: string, fromDocument: string, toDocument: string): string {
  return mapSrcset(value, url => rebaseLocalUrl(url, fromDocument, toDocument));
}

/** Rewrites each URL of a srcset. A data: URL contains commas, so candidates cannot simply be split on them. */
export function mapSrcset(value: string, map: (url: string) => string): string {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    while (cursor < value.length && /[\s,]/.test(value[cursor])) cursor++;
    if (cursor >= value.length) break;
    const start = cursor;
    const isData = value.slice(cursor, cursor + 5).toLowerCase() === 'data:';
    if (isData) {
      const headerComma=value.indexOf(',',cursor);
      cursor=headerComma<0?value.length:headerComma+1;
      while(cursor<value.length&&!/[\s,]/.test(value[cursor]))cursor++;
    } else while (cursor < value.length && !/[\s,]/.test(value[cursor])) cursor++;
    const url = value.slice(start, cursor);
    while (cursor < value.length && value[cursor] !== ',') cursor++;
    const descriptor = value.slice(start + url.length, cursor).trim();
    parts.push(`${map(url)}${descriptor ? ` ${descriptor}` : ''}`);
    if (value[cursor] === ',') cursor++;
  }
  return parts.join(', ');
}