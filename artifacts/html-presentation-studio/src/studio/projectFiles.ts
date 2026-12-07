// Pure helpers for moving files in and out of a project: import guards, MIME types, text decoding and export names.

export const IMPORT_LIMIT_BYTES = 250 * 1024 * 1024;
export const IMPORT_MAX_ENTRIES = 5000;

const MIME_TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', txt: 'text/plain', md: 'text/markdown', pdf: 'application/pdf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
};

/** The MIME type a file name implies, or '' when unknown. ZIP entries carry no type of their own. */
export function mimeForPath(path: string) {
  return MIME_TYPES[/\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() || ''] || '';
}

/** Files that are already compressed; deflating them again only costs time. */
export function isCompressedMedia(path: string) {
  return /\.(?:png|jpe?g|gif|webp|avif|mp4|m4v|webm|ogv|mov|mp3|ogg|oga|m4a|aac|flac|woff2?|zip|pdf)$/i.test(path);
}

/** Rooted, drive-letter and parent-directory paths must never be imported. */
export function isUnsafeEntryPath(path: string) {
  return /^\/|^[a-z]:|(?:^|\/)\.\.(?:\/|$)/i.test(path.replace(/\\/g, '/'));
}

/** Counts files and bytes as they are read, and stops an import that grows past the limits. */
export function createImportBudget(limitBytes = IMPORT_LIMIT_BYTES, maxEntries = IMPORT_MAX_ENTRIES) {
  let bytes = 0, entries = 0;
  return {
    add(size: number) {
      entries++;
      if (entries > maxEntries) throw new Error(`This import has more than ${maxEntries} files.`);
      if (!Number.isFinite(size) || size < 0) throw new Error('This import reports an invalid file size.');
      bytes += size;
      if (bytes > limitBytes) throw new Error(`This presentation is over the ${Math.round(limitBytes / 1024 / 1024)} MB browser import limit.`);
    },
    get bytes() { return bytes; },
    get entries() { return entries; },
  };
}

/** Paths that differ only by letter case: both are kept here, but collide when extracted on Windows or macOS. */
export function caseCollisions(paths: string[]) {
  const seen = new Map<string, string>(), collisions: string[] = [];
  for (const path of paths) {
    const key = path.toLowerCase();
    if (seen.has(key)) collisions.push(path);
    else seen.set(key, path);
  }
  return collisions;
}

function declaredCharset(bytes: Uint8Array, path: string) {
  let head = '';
  for (let i = 0; i < Math.min(bytes.length, 4096); i++) head += String.fromCharCode(bytes[i]);
  if (/\.css$/i.test(path)) return /^\s*@charset\s+["']([^"']+)["']/i.exec(head)?.[1] || '';
  if (/\.html?$/i.test(path)) return /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_:.-]+)/i.exec(head)?.[1] || '';
  return '';
}

/**
 * Decodes a text file. UTF-8 is tried first; a file that is not valid UTF-8 is read with the charset it declares
 * (or windows-1252), so its text survives instead of turning into replacement characters.
 */
export function decodeText(bytes: Uint8Array, path: string) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { /* Not UTF-8: fall through to the declared or the most common legacy charset. */ }
  for (const label of [declaredCharset(bytes, path), 'windows-1252']) {
    if (!label || /^utf-?8$/i.test(label)) continue;
    try { return new TextDecoder(label).decode(bytes); } catch { /* Unknown label. */ }
  }
  return new TextDecoder().decode(bytes);
}

type NamedText = Record<string, { text?: string } | undefined>;
const owns = (files: NamedText, path: string) => Object.prototype.hasOwnProperty.call(files, path);

/** The launcher page a ZIP export writes for decks made of separate pages. */
export function isStudioLauncher(text: string | undefined) {
  return /^\s*<!doctype html><html[^>]*data-studio-launcher/i.test(text || '');
}

function isOrderManifest(text: string | undefined) {
  try {
    return Array.isArray((JSON.parse(text || '') as { slides?: unknown }).slides);
  } catch {
    return false;
  }
}

function freeName(files: NamedText, base: string, ext: string, reusable: (text: string | undefined) => boolean) {
  let n = 1, path = `${base}.${ext}`;
  // A file the studio wrote earlier is replaced; anything else with that name belongs to the user and is kept.
  while (owns(files, path) && !reusable(files[path]?.text)) path = `${base}-${++n}.${ext}`;
  return path;
}

/** Where an export writes its launcher page without overwriting a project file of the same name. */
export function launcherPath(files: NamedText) {
  return freeName(files, 'presentation', 'html', isStudioLauncher);
}

/** Where an export writes the slide-order manifest without overwriting an unrelated project file. */
export function orderManifestPath(files: NamedText) {
  return freeName(files, 'presentation-order', 'json', isOrderManifest);
}

/** A project path as a relative URL: each segment percent-encoded, so spaces, # and ? stay part of the file name. */
export function encodeUrlPath(path: string) {
  return path.split('/').map(segment => segment === '..' || segment === '.' ? segment : encodeURIComponent(segment)).join('/');
}

/** Percent-decodes a URL path; a stray % (as in "50%.png") leaves the text as written instead of throwing. */
export function decodeUrlPath(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * The project paths a local URL may refer to, most likely first: percent-decoded or as written, without or with
 * the part after ? or # (a file name can contain those when the reference was not encoded).
 */
export function urlPathCandidates(url: string) {
  const bare = url.split(/[?#]/)[0];
  return [...new Set([decodeUrlPath(bare), bare, decodeUrlPath(url), url])].filter(Boolean);
}
