import type { StudioFiles } from './preview';
import { readEmbeddedSlides, replaceEmbeddedHtml } from './embeddedSlides';

const imageExtension = /\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;
const imageTypes = new Set(['img', 'image']);
const localScheme = /^[a-z][a-z\d+.-]*:/i;

export type MissingImageSource = { path: string; slide?: number };
export type MissingImageReference = {
  expectedPath: string;
  path: string;
  occurrenceCount: number;
  sources: MissingImageSource[];
};

type Reference = { value: string; start: number; end: number };
type Edit = { start: number; end: number; value: string };

function imageFile(path: string, file?: StudioFiles[string]) {
  return imageExtension.test(path) || !!file?.blob.type.toLowerCase().startsWith('image/');
}

function decodePath(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

function normalizeReferencePath(from: string, value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || localScheme.test(trimmed)) return null;
  const rawPath = trimmed.split(/[?#]/, 1)[0];
  const decoded = decodePath(rawPath);
  if (decoded === null) return null;
  const absolute = decoded.startsWith('/');
  const parts = absolute ? [] : from.replace(/\\/g, '/').split('/').slice(0, -1);
  for (const part of decoded.replace(/\\/g, '/').replace(/^\/+/, '').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/');
}

function validateProjectPath(path: string): string {
  const raw = path.trim();
  if (!raw) throw new Error('Enter a project-relative image path.');
  if (raw.startsWith('/') || raw.startsWith('//') || localScheme.test(raw) || /[?#]/.test(raw)) {
    throw new Error('Use a project-relative filename, not a URL or rooted path.');
  }
  const decoded = decodePath(raw);
  if (decoded === null) throw new Error('The image path contains invalid URL encoding.');
  const normalized = decoded.replace(/\\/g, '/');
  if (normalized.startsWith('/')) throw new Error('Use a project-relative path, not a rooted path.');
  const segments = normalized.split('/');
  if (segments.some(segment => segment === '..')) throw new Error('Image paths cannot traverse outside the project.');
  const safe = segments.filter(segment => segment && segment !== '.').join('/');
  if (!safe) throw new Error('Enter a project-relative image path.');
  return safe;
}

function pathParts(value: string) {
  const index = value.search(/[?#]/);
  return index < 0 ? { pathname: value, suffix: '' } : { pathname: value.slice(0, index), suffix: value.slice(index) };
}

function encodePath(path: string) {
  return path.split('/').map(segment => encodeURIComponent(segment)).join('/');
}

function replacementUrl(original: string, from: string, targetPath: string): string {
  const { pathname, suffix } = pathParts(original.trim());
  const rooted = pathname.startsWith('/');
  const sourceDirectory = from.replace(/\\/g, '/').split('/').slice(0, -1).filter(Boolean);
  const targetSegments = targetPath.split('/');
  let relative: string;
  if (rooted) relative = `/${encodePath(targetSegments.join('/'))}`;
  else {
    let common = 0;
    while (common < sourceDirectory.length && common < targetSegments.length && sourceDirectory[common] === targetSegments[common]) common++;
    const segments = [...sourceDirectory.slice(common).map(() => '..'), ...targetSegments.slice(common)];
    relative = encodePath(segments.join('/'));
    if (!relative.startsWith('../')) relative = `./${relative}`;
  }
  return `${relative}${suffix}`;
}

function srcsetReferences(value: string): Reference[] {
  const refs: Reference[] = [];
  let index = 0;
  while (index < value.length) {
    while (index < value.length && /[\s,]/.test(value[index])) index++;
    if (index >= value.length) break;
    const start = index;
    const isDataUrl = /^data:/i.test(value.slice(index));
    if (isDataUrl) {
      while (index < value.length && !/\s/.test(value[index])) index++;
      let end = index;
      if (value[end - 1] === ',') end--;
      if (end > start) refs.push({ value: value.slice(start, end), start, end });
      if (end < index) continue;
    } else {
      while (index < value.length && !/[\s,]/.test(value[index])) index++;
      if (index > start) refs.push({ value: value.slice(start, index), start, end: index });
    }
    while (index < value.length && value[index] !== ',') index++;
    if (value[index] === ',') index++;
  }
  return refs;
}

function cssReferences(css: string): Reference[] {
  const refs: Reference[] = [];
  const expression = /url\(\s*(?:(["'])(.*?)\1|([^)]*?))\s*\)/gi;
  for (const match of css.matchAll(expression)) {
    const rawValue = match[2] ?? match[3] ?? '';
    const value = rawValue.trim();
    const full = match[0];
    const relativeStart = full.indexOf(rawValue) + rawValue.indexOf(value);
    refs.push({ value, start: match.index! + relativeStart, end: match.index! + relativeStart + value.length });
  }
  return refs;
}

function applyEdits(source: string, edits: Edit[]) {
  if (!edits.length) return source;
  let result = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
  }
  return result;
}

type OnReference = (path: string, isImageReference?: boolean) => void;

function cssResourceReferences(
  css: string,
  from: string,
  onReference: OnReference,
  targetPath?: string,
  wantedPath?: string,
  replacements?: ReadonlyMap<string, string>,
) {
  const edits: Edit[] = [];
  for (const ref of cssReferences(css)) {
    const path = normalizeReferencePath(from, ref.value);
    if (!path) continue;
    const declarationStart = Math.max(css.lastIndexOf(';', ref.start), css.lastIndexOf('{', ref.start)) + 1;
    const declaration = css.slice(declarationStart, ref.start);
    const isImageReference = imageFile(path) || /(?:background|mask|image|cursor|content|list-style|border-image|shape-outside)/i.test(declaration);
    if (!isImageReference) continue;
    onReference(path, isImageReference);
    const replacement=replacements?.get(path)||(targetPath&&path===wantedPath?targetPath:undefined);
    if (replacement) edits.push({
      start: ref.start,
      end: ref.end,
      value: replacementUrl(ref.value, from, replacement),
    });
  }
  return applyEdits(css, edits);
}

function parseAttributes(tag: string) {
  const attrs: { name: string; value: string; start: number; end: number }[] = [];
  let index = 1;
  while (index < tag.length && !/[\s/>]/.test(tag[index])) index++;
  while (index < tag.length) {
    while (/\s/.test(tag[index] || '')) index++;
    if (!tag[index] || tag[index] === '>' || tag[index] === '/') break;
    const startName = index;
    while (index < tag.length && !/[\s=/>]/.test(tag[index])) index++;
    const name = tag.slice(startName, index).toLowerCase();
    while (/\s/.test(tag[index] || '')) index++;
    if (tag[index] !== '=') continue;
    index++;
    while (/\s/.test(tag[index] || '')) index++;
    let valueStart: number;
    let valueEnd: number;
    if (tag[index] === '"' || tag[index] === "'") {
      const quote = tag[index++];
      valueStart = index;
      while (index < tag.length && tag[index] !== quote) index++;
      valueEnd = index;
      if (tag[index] === quote) index++;
    } else {
      valueStart = index;
      while (index < tag.length && !/[\s>]/.test(tag[index])) index++;
      valueEnd = index;
    }
    attrs.push({ name, value: tag.slice(valueStart, valueEnd), start: valueStart, end: valueEnd });
  }
  return attrs;
}

function attrValue(attrs: ReturnType<typeof parseAttributes>, name: string) {
  return attrs.find(item => item.name === name)?.value || '';
}

function rewriteHtml(
  source: string,
  from: string,
  onReference: OnReference,
  targetPath?: string,
  wantedPath?: string,
  replacements?: ReadonlyMap<string, string>,
) {
  const edits: Edit[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf('<', cursor);
    if (start < 0) break;
    if (source.startsWith('<!--', start)) {
      const endComment = source.indexOf('-->', start + 4);
      cursor = endComment < 0 ? source.length : endComment + 3;
      continue;
    }
    let end = start + 1;
    let quote = '';
    while (end < source.length) {
      const char = source[end];
      if (quote) {
        if (char === quote) quote = '';
      } else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
      end++;
    }
    if (end >= source.length) break;
    const tag = source.slice(start, end + 1);
    if (/^<\s*[!?/]/.test(tag)) {
      cursor = end + 1;
      continue;
    }
    const tagName = /^<\s*([^\s/>]+)/.exec(tag)?.[1].toLowerCase();
    if (!tagName) {
      cursor = end + 1;
      continue;
    }
    const closing = new RegExp(`<\\/\\s*${tagName}\\s*>`, 'ig');
    closing.lastIndex = end + 1;
    const closeMatch = closing.exec(source);
    if (tagName === 'script') {
      cursor = closeMatch ? closing.lastIndex : end + 1;
      continue;
    }
    if (tagName === 'style') {
      if (closeMatch) {
        const cssStart = end + 1;
        const nextCss = cssResourceReferences(source.slice(cssStart, closeMatch.index), from, onReference, targetPath, wantedPath, replacements);
        if (nextCss !== source.slice(cssStart, closeMatch.index)) edits.push({ start: cssStart, end: closeMatch.index, value: nextCss });
        cursor = closing.lastIndex;
      } else cursor = end + 1;
      continue;
    }
    const attrs = parseAttributes(tag);
    const attrEdits: Edit[] = [];
    for (const item of attrs) {
      let references: Reference[] = [];
      let forcedImage = false;
      if (item.name === 'srcset') {
        if (tagName !== 'img' && tagName !== 'source') continue;
        references = srcsetReferences(item.value);
        forcedImage = tagName === 'img' || tagName === 'source';
      } else if (item.name === 'style') {
        const next = cssResourceReferences(item.value, from, onReference, targetPath, wantedPath, replacements);
        if (next !== item.value) attrEdits.push({ start: start + item.start, end: start + item.end, value: next });
        continue;
      } else if (item.name === 'src' || item.name === 'poster') {
        const previousPictureOpen = source.toLowerCase().lastIndexOf('<picture', start);
        const previousPictureClose = source.toLowerCase().lastIndexOf('</picture', start);
        const resolved = normalizeReferencePath(from, item.value) || '';
        const resourceTag = ['img', 'source', 'input', 'object', 'embed', 'image'].includes(tagName);
        forcedImage = tagName === 'img' || (tagName === 'source' && previousPictureOpen > previousPictureClose)
          || item.name === 'poster' || (resourceTag && imageFile(resolved))
          || (tagName === 'input' && attrValue(attrs, 'type').toLowerCase() === 'image');
        if (!forcedImage) continue;
        references = [{ value: item.value, start: item.start, end: item.end }];
      } else if (item.name === 'href' || item.name === 'xlink:href') {
        const resolved = normalizeReferencePath(from, item.value) || '';
        const linkIcon = tagName === 'link' && /(?:^|\s)(?:icon|apple-touch-icon)/i.test(attrValue(attrs, 'rel'));
        forcedImage = imageTypes.has(tagName) || (tagName === 'use' && imageFile(resolved)) || linkIcon;
        if (!forcedImage) continue;
        references = [{ value: item.value, start: item.start, end: item.end }];
      } else continue;
      for (const ref of references) {
        const path = normalizeReferencePath(from, ref.value);
        if (!path || (!forcedImage && !imageFile(path))) continue;
        onReference(path, forcedImage || imageFile(path));
        const replacement=replacements?.get(path)||(targetPath&&path===wantedPath?targetPath:undefined);
        if (replacement) attrEdits.push({
          start: start + (item.name === 'srcset' ? item.start : 0) + ref.start,
          end: start + (item.name === 'srcset' ? item.start : 0) + ref.end,
          value: replacementUrl(ref.value, from, replacement),
        });
      }
    }
    edits.push(...attrEdits);
    cursor = end + 1;
  }
  return applyEdits(source, edits);
}

function visitHtml(text: string, path: string, visit: (html: string, source: MissingImageSource) => void) {
  const embedded = readEmbeddedSlides(text);
  if (embedded) {
    embedded.slides.forEach((slide, index) => visit(slide.html, { path, slide: index + 1 }));
  } else visit(text, { path });
}

export function collectMissingImages(files: StudioFiles): MissingImageReference[] {
  const collected = new Map<string, MissingImageReference>();
  const record = (resolved: string, source: MissingImageSource, isImageReference = false) => {
    if (files[resolved] || (!isImageReference && !imageFile(resolved))) return;
    let entry = collected.get(resolved);
    if (!entry) {
      entry = { expectedPath: resolved, path: resolved, occurrenceCount: 0, sources: [] };
      collected.set(resolved, entry);
    }
    entry.occurrenceCount++;
    if (!entry.sources.some(item => item.path === source.path && item.slide === source.slide)) entry.sources.push(source);
  };
  for (const [path, file] of Object.entries(files)) {
    const text = file.text;
    if (text === undefined) continue;
    if (/\.html?$/i.test(path)) visitHtml(text, path, (html, source) => {
      rewriteHtml(html, path, (resolved, isImageReference) => record(resolved, source, isImageReference));
    });
    else if (/\.css$/i.test(path)) cssResourceReferences(text, path, (resolved, isImageReference) => record(resolved, { path }, isImageReference));
  }
  return [...collected.values()].sort((a, b) => a.expectedPath.localeCompare(b.expectedPath, undefined, { numeric: true }));
}

export function repairImageReferences(files: StudioFiles, missingPath: string, targetPath: string): StudioFiles {
  return repairImageReferencesBatch(files,{[missingPath]:targetPath});
}

export function repairImageReferencesBatch(files: StudioFiles, replacements: Record<string,string>): StudioFiles {
  const resolved=new Map<string,string>();
  for(const [missingPath,targetPath] of Object.entries(replacements)){
    const missing=validateProjectPath(missingPath);
    const target=validateProjectPath(targetPath);
    if(!files[target])throw new Error(`The selected image does not exist: ${target}.`);
    if(!imageFile(target,files[target]))throw new Error(`The selected file is not an image: ${target}.`);
    const previous=resolved.get(missing);
    if(previous&&previous!==target)throw new Error(`Conflicting image repair targets were selected for ${missing}.`);
    resolved.set(missing,target);
  }
  const next: StudioFiles = { ...files };
  if(!resolved.size)return next;
  for (const [path, file] of Object.entries(files)) {
    if (file.text === undefined) continue;
    if (/\.html?$/i.test(path)) {
      const embedded = readEmbeddedSlides(file.text);
      if (embedded) {
        let updated = file.text;
        for (let i = embedded.slides.length - 1; i >= 0; i--) {
          const slide = embedded.slides[i];
          const changed = rewriteHtml(slide.html, path, () => {}, undefined, undefined, resolved);
          if (changed !== slide.html) updated = replaceEmbeddedHtml(updated, i, changed);
        }
        if (updated !== file.text) next[path] = { ...file, text: updated, blob: new Blob([updated], { type: file.blob.type || 'text/html' }) };
      } else {
        const updated = rewriteHtml(file.text, path, () => {}, undefined, undefined, resolved);
        if (updated !== file.text) next[path] = { ...file, text: updated, blob: new Blob([updated], { type: file.blob.type || 'text/html' }) };
      }
    } else if (/\.css$/i.test(path)) {
      const updated = cssResourceReferences(file.text, path, () => {}, undefined, undefined, resolved);
      if (updated !== file.text) next[path] = { ...file, text: updated, blob: new Blob([updated], { type: file.blob.type || 'text/css' }) };
    }
  }
  return next;
}

export function renameImageAsset(files: StudioFiles, oldPath: string, newPath: string): StudioFiles {
  const oldName = validateProjectPath(oldPath);
  const newName = validateProjectPath(newPath);
  const source = files[oldName];
  if (!source) throw new Error(`The image does not exist: ${oldName}.`);
  if (!imageFile(oldName, source)) throw new Error(`The selected file is not an image: ${oldName}.`);
  if (oldName === newName) return files;
  if (files[newName]) throw new Error(`An asset already exists at ${newName}. Rename cancelled; no files were changed.`);
  const rewritten = repairReferencesToExisting(files, oldName, newName);
  delete rewritten[oldName];
  rewritten[newName] = { ...source, path: newName };
  return rewritten;
}

function repairReferencesToExisting(files: StudioFiles, oldName: string, newName: string): StudioFiles {
  const next: StudioFiles = { ...files };
  for (const [path, file] of Object.entries(files)) {
    if (file.text === undefined) continue;
    if (/\.html?$/i.test(path)) {
      const embedded = readEmbeddedSlides(file.text);
      if (embedded) {
        let updated = file.text;
        for (let i = embedded.slides.length - 1; i >= 0; i--) {
          const slide = embedded.slides[i];
          const changed = rewriteHtml(slide.html, path, () => {}, newName, oldName);
          if (changed !== slide.html) updated = replaceEmbeddedHtml(updated, i, changed);
        }
        if (updated !== file.text) next[path] = { ...file, text: updated, blob: new Blob([updated], { type: file.blob.type || 'text/html' }) };
      } else {
        const updated = rewriteHtml(file.text, path, () => {}, newName, oldName);
        if (updated !== file.text) next[path] = { ...file, text: updated, blob: new Blob([updated], { type: file.blob.type || 'text/html' }) };
      }
    } else if (/\.css$/i.test(path)) {
      const updated = cssResourceReferences(file.text, path, () => {}, newName, oldName);
      if (updated !== file.text) next[path] = { ...file, text: updated, blob: new Blob([updated], { type: file.blob.type || 'text/css' }) };
    }
  }
  return next;
}

export function addMissingImage(files: StudioFiles, missingPath: string, file: File): StudioFiles {
  const path = validateProjectPath(missingPath);
  if (files[path]) throw new Error(`An asset already exists at ${path}. Upload cancelled; no files were changed.`);
  if (!file || (!file.type.toLowerCase().startsWith('image/') && !imageFile(file.name))) {
    throw new Error('Choose a valid image file to upload.');
  }
  return { ...files, [path]: { path, blob: file } };
}