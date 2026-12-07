import { groupSelectionBridge } from './groupSelectionBridge';
import { STYLE_PATCH_RUNTIME } from './styling';
import { NON_TEXT_TAGS, TEXT_SEGMENT_RUNTIME } from './textEditing';
import { columnLayoutBridge } from './columnLayoutBridge';
import { dragBridge } from './dragBridge';
import { contextMenuBridge } from './contextMenuBridge';
import { readEmbeddedSlides } from './embeddedSlides';
import { installPresentEffects } from './effectsRuntime';
import { stageFitSource } from './stageFit';
import { clipboardShortcutAction, isNativeClipboardTarget, mapSrcset } from './objectClipboard';
import { PRESENT_SLIDE_ATTRIBUTE, presentBridge } from './presentBridge';
import { isStudioLauncher, mimeForPath, urlPathCandidates } from './projectFiles';
import { installDesignCanvas } from './designCanvasBridge';
import { richTextBridgeSource } from './richTextBridge';
import { textSegmentBridge } from './textSegmentBridge';
export type StudioFile = { path: string; blob: Blob; text?: string };
export type StudioFiles = Record<string, StudioFile>;

export const MOTION_CSS = `
@keyframes studio-fade { from { opacity: 0 } to { opacity: 1 } }
@keyframes studio-slide { from { opacity: 0; transform: translateY(36px) } to { opacity: 1; transform: translateY(0) } }
@keyframes studio-zoom { from { opacity: 0; scale: .8 } to { opacity: 1; scale: 1 } }
@keyframes studio-pop { 0% { scale: .8 } 65% { scale: 1.08 } 100% { scale: 1 } }
@keyframes studio-pulse { 50% { scale: 1.08 } }
@keyframes studio-spin { to { rotate: 360deg } }
`;

export const DEMO_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Untitled presentation</title>
<style>
*{box-sizing:border-box}html,body{margin:0;min-height:100%;font-family:Arial,sans-serif;background:#101a35;color:#fff}
.slide{min-height:100vh;padding:8% 10%;position:relative;overflow:hidden;display:flex;flex-direction:column;justify-content:center}
.slide:nth-child(2){background:#faf4eb;color:#182349}.slide:nth-child(3){background:#e7ece7;color:#182349}
.eyebrow{font-size:17px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:#d9a78a}
h1{font-size:clamp(48px,7vw,104px);letter-spacing:-.065em;line-height:1.02;max-width:900px;margin:24px 0}
h2{font-size:clamp(42px,6vw,82px);letter-spacing:-.055em;margin:20px 0}
p{font-size:clamp(20px,2.3vw,30px);line-height:1.4;max-width:740px;opacity:.85}
.accent{width:100px;height:8px;background:#e7a17c;border-radius:20px}
.number{position:absolute;bottom:36px;right:50px;font-size:16px;opacity:.5}
</style></head><body>
<section class="slide"><span class="eyebrow">YOUR PRESENTATION</span><h1>Make your next idea impossible to ignore.</h1><p>Click any element to edit it. Drag, style and animate it directly on the slide.</p><div class="accent"></div><span class="number">01 / 03</span></section>
<section class="slide"><span class="eyebrow">THE BIG PICTURE</span><h2>A better way to tell your story.</h2><p>Every detail is yours to shape. Select text, change its look, or add something completely new.</p><span class="number">02 / 03</span></section>
<section class="slide"><span class="eyebrow">THE NEXT STEP</span><h2>Make it yours.</h2><p>Import your own HTML presentation to get started, then export a ready-to-run ZIP when you're done.</p><span class="number">03 / 03</span></section>
</body></html>`;

const textExtensions = /\.(html?|css|js|mjs|json|svg|txt|md)$/i;
export function isText(path: string) { return textExtensions.test(path); }
export function normalizePath(path: string) {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, '/').replace(/^\/+/, '').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}
export function resolvePath(from: string, relative: string) {
  return normalizePath(from.split('/').slice(0, -1).concat(relative.split('/')).join('/'));
}
export function parseHtml(html: string) { return new DOMParser().parseFromString(html, 'text/html'); }
function serializeDoctype(doctype: DocumentType) {
  const publicId = doctype.publicId ? ` PUBLIC "${doctype.publicId}"` : '';
  const systemId = doctype.systemId ? `${doctype.publicId ? '' : ' SYSTEM'} "${doctype.systemId}"` : '';
  return `<!DOCTYPE ${doctype.name}${publicId}${systemId}>`;
}
/**
 * The document as HTML source. It keeps the doctype it was written with (or none: a page without one renders in
 * quirks mode, and adding one would change its layout) and the comments outside <html>.
 */
export function serializeHtml(doc: Document) {
  let html = '';
  for (const node of Array.from(doc.childNodes)) {
    if (node.nodeType === 10) html += `${serializeDoctype(node as DocumentType)}\n`;
    else if (node.nodeType === 8) html += `<!--${(node as Comment).data}-->\n`;
    else if (node.nodeType === 1) html += (node as Element).outerHTML;
  }
  return html;
}
/** Edited HTML is always saved as UTF-8, so the charset it declares must say so (and exist, for file:// viewing). */
export function declareUtf8(doc: Document) {
  const declared = Array.from(doc.querySelectorAll('meta[charset],meta[http-equiv]'))
    .filter(meta => meta.hasAttribute('charset') || meta.getAttribute('http-equiv')?.trim().toLowerCase() === 'content-type');
  if (!declared.length) {
    const meta = doc.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    doc.head.prepend(meta);
    return;
  }
  for (const meta of declared) {
    if (meta.hasAttribute('charset')) {
      if (!/^utf-?8$/i.test(meta.getAttribute('charset')!.trim())) meta.setAttribute('charset', 'utf-8');
    } else {
      const content = meta.getAttribute('content') || '';
      const next = content.replace(/charset\s*=\s*[^\s;]+/i, 'charset=utf-8');
      if (next !== content) meta.setAttribute('content', next);
    }
  }
}
export function slideElements(doc: Document): Element[] {
  const selectors = ['.reveal .slides > section', '[data-slide]', '.slide'];
  for (const selector of selectors) {
    const matches = Array.from(doc.body.querySelectorAll(selector));
    const top = matches.filter(el => !matches.some(other => other !== el && other.contains(el)));
    if (top.length > 1) return top;
    // A single explicitly marked slide may contain many content sections.
    if (top.length === 1) return [];
  }
  // Unmarked nested sections are ordinary content (e.g. grid cards), not slides.
  // Retain support for older decks using multiple direct body-level sections.
  const sections = Array.from(doc.body.children).filter(el => el.tagName === 'SECTION');
  return sections.length > 1 ? sections : [];
}

// Only used on the parsed preview copy. Uploaded source and exports retain
// their original initial state and playback code.
export function activatePreviewSlide(slides: Element[], index: number) {
  slides.forEach((slide, i) => {
    const active = i === index;
    slide.classList.toggle('active', active);
    slide.classList.remove('exit');
    const style = (slide as HTMLElement).style;
    if (!active) style.setProperty('display', 'none', 'important');
    else if (style.display === 'none') style.removeProperty('display');
  });
}

/** Moves a slide in front of its siblings in the preview copy, so a script that always shows the first slide shows it. */
function presentFirst(slides: Element[], index: number) {
  const slide = slides[index], first = slides[0];
  if (!slide || !first || slide === first || slide.parentElement !== first.parentElement) return;
  first.parentElement!.insertBefore(slide, first);
}

export function pageParts(page: string): { path: string; index: number | null } {
  const match = page.match(/^(.*)::(\d+)$/);
  return match ? { path: match[1], index: Number(match[2]) } : { path: page, index: null };
}
/** The element design tools treat as the slide for a page: the marked slide, the indexed section, or the body. */
export function pageRootElement(doc: Document, embedded: boolean, index: number | null): HTMLElement {
  const candidates = Array.from(doc.body.querySelectorAll<HTMLElement>('[data-slide],.slide'));
  const marked = candidates.filter(element => !candidates.some(other => other !== element && other.contains(element)));
  if (embedded) return marked[0] || (slideElements(doc)[0] as HTMLElement | undefined) || doc.body;
  if (index === null) return marked.length === 1 ? marked[0] : doc.body;
  return (slideElements(doc)[index] as HTMLElement | undefined) || doc.body;
}
const slideCounts = new WeakMap<StudioFile, number>();
/** How many slide pages a file holds (0: the file itself is one page). Cached per file object; every edit makes a new one. */
function slideCount(file: StudioFile) {
  let count = slideCounts.get(file);
  if (count === undefined) {
    const text = file.text || '';
    count = readEmbeddedSlides(text)?.slides.length ?? slideElements(parseHtml(text)).length;
    slideCounts.set(file, count);
  }
  return count;
}
export function getPages(files: StudioFiles) {
  return Object.keys(files).filter(path => /\.html?$/i.test(path) && !isStudioLauncher(files[path].text))
    .sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))
    .flatMap(path => {
      const count = slideCount(files[path]);
      return count ? Array.from({ length: count }, (_, i) => `${path}::${i}`) : [path];
    });
}
export function getAtPath(doc: Document, path: number[]): Element | null {
  let node: Element = doc.body;
  for (const index of path) {
    const child = node.children.item(index);
    if (!child) return null;
    node = child;
  }
  return node;
}
export function pathOf(element: Element, body: Element): number[] | null {
  const path: number[] = [];
  let node: Element | null = element;
  while (node && node !== body) {
    if (!node.parentElement) return null;
    path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
    node = node.parentElement;
  }
  return node === body ? path : null;
}
function escapeScript(value: string) { return value.replace(/<\/script/gi, '<\\/script'); }
function escapeStyle(value: string) { return value.replace(/<\/style/gi, '<\\/style'); }
const dataUrls = new WeakMap<Blob, Promise<string>>();
/** A file as a data: URL. Read once per Blob: every preview and thumbnail of a deck shares the result. */
function toDataURL(blob: Blob, path: string) {
  let url = dataUrls.get(blob);
  if (!url) {
    // A typeless file (from a ZIP, or a format the system does not know) would not render as octet-stream.
    const typed = blob.type || !mimeForPath(path) ? blob : new Blob([blob], { type: mimeForPath(path) });
    url = new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(typed);
    });
    url.catch(() => dataUrls.delete(blob));
    dataUrls.set(blob, url);
  }
  return url;
}
function isLocal(url: string) { return !!url && !/^(?:[a-z]+:|#|\/\/)/i.test(url); }
/** The project path a local URL points at, if `known` has it. URLs may be percent-encoded ("my%20photo.png"). */
export function findProjectPath(known: Record<string, unknown>, from: string, url: string): string | null {
  for (const candidate of urlPathCandidates(url)) {
    for (const path of candidate.startsWith('/') ? [normalizePath(candidate), resolvePath(from, candidate)] : [resolvePath(from, candidate)]) {
      if (Object.prototype.hasOwnProperty.call(known, path)) return path;
    }
  }
  return null;
}
function replaceCssUrls(css: string, filePath: string, urls: Record<string,string>) {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, _quote, url: string) => {
    if (!isLocal(url)) return full;
    const resolved = findProjectPath(urls, filePath, url);
    return resolved ? `url("${urls[resolved]}")` : full;
  });
}
/** javascript: and vbscript: URLs run script when followed; browsers ignore whitespace and control characters in the scheme. */
export function isScriptUrl(value: string) {
  return /^(?:javascript|vbscript):/i.test(value.replace(/[\u0000-\u0020\u007f-\u009f]+/g, ''));
}
const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster', 'background']);
/**
 * Makes an editing or thumbnail copy inert. Scripts are disabled separately; this removes what would still run or
 * navigate without them: inline event handlers, script URLs and scripts inside nested frames. Running any of it
 * could change the page so that it no longer matches the saved HTML that edits are applied to.
 */
export function neutralizePreview(doc: Document) {
  for (const element of Array.from(doc.querySelectorAll('*'))) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on')) element.removeAttribute(attribute.name);
      else if (URL_ATTRIBUTES.has(name) && isScriptUrl(attribute.value)) {
        // A link keeps an href, so :link styles still apply.
        if (element.localName === 'a' && name !== 'src') element.setAttribute(attribute.name, '#');
        else element.removeAttribute(attribute.name);
      }
    }
    if (element.localName === 'iframe') element.setAttribute('sandbox', '');
  }
}
/** A timed refresh would replace the preview with another address; no preview keeps one. */
export function removeMetaRefresh(doc: Document) {
  for (const meta of Array.from(doc.querySelectorAll('meta[http-equiv]'))) {
    if (meta.getAttribute('http-equiv')?.trim().toLowerCase() === 'refresh') meta.remove();
  }
}
function inlineCssImports(css: string, filePath: string, files: StudioFiles, urls: Record<string,string>, seen = new Set<string>()): string {
  if (seen.has(filePath)) return '';
  const visited = new Set(seen);
  visited.add(filePath);
  const expanded = css.replace(/@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])\s*;/gi,
    (full, first: string | undefined, second: string | undefined) => {
      const url = first || second || '';
      if (!isLocal(url)) return full;
      const resolved = findProjectPath(files, filePath, url);
      const imported = resolved === null ? undefined : files[resolved].text;
      return imported === undefined ? full : inlineCssImports(imported,resolved!,files,urls,visited);
    });
  return replaceCssUrls(expanded,filePath,urls);
}
export async function buildPreview(files: StudioFiles, page: string, mode: 'edit'|'present', selectedPath: number[] | null, options: { thumbnail?: boolean } = {}) {
  const {path,index} = pageParts(page);
  const embedded=readEmbeddedSlides(files[path]?.text || '');
  const source = embedded && index!==null ? embedded.slides[index]?.html : files[path]?.text;
  if (!source) return '';
  const doc = parseHtml(source);
  // Whether the page has scripts of its own, decided on the whole page before any of it is left out.
  const scripted = Array.from(doc.querySelectorAll('script')).some(script =>
    (!script.type || /javascript|ecmascript|module/i.test(script.type)) && (script.hasAttribute('src') || !!script.textContent?.trim()));
  // The slide this page shows, found before anything is reordered.
  const pageSlides = index !== null && !embedded ? slideElements(doc) : [];
  const activeSlide = index !== null && !embedded ? pageSlides[index] || null : null;
  // Editing and thumbnails show one slide and never run the deck's script, so the content of the other slides (and
  // the media only they use) is left out. Their empty elements stay, so element paths still match the saved HTML.
  const pruned = mode === 'edit' && pageSlides.length > 0;
  if (pruned) for (const slide of pageSlides) if (slide !== activeSlide) slide.replaceChildren();
  const urls: Record<string,string> = {};
  const resourceText=(pruned ? doc.documentElement.outerHTML : source)+Object.entries(files).filter(([key])=>/\.css$/i.test(key)).map(([,file])=>file.text||'').join('');
  await Promise.all(Object.entries(files).filter(([key]) => !/\.html?$/i.test(key) && mentionsFile(resourceText, key)).map(async ([key,file]) => {
    urls[key] = await toDataURL(file.blob, key);
  }));
  // Imported files are kept unchanged. Only this temporary preview gets inlined resources.
  for (const style of Array.from(doc.querySelectorAll('style'))) {
    style.textContent = inlineCssImports(style.textContent || '', path, files, urls);
  }
  for (const link of Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]'))) {
    const resolved = findProjectPath(files, path, link.getAttribute('href')!);
    const css = resolved === null ? undefined : files[resolved].text;
    if (css) {
      const style = doc.createElement('style');
      style.textContent = escapeStyle(inlineCssImports(css, resolved!, files, urls));
      link.replaceWith(style);
    }
  }
  for (const el of Array.from(doc.querySelectorAll('[src],[poster]'))) {
    for (const attr of ['src','poster']) {
      const value = el.getAttribute(attr);
      if (!value || !isLocal(value)) continue;
      const script = el.tagName === 'SCRIPT' ? findProjectPath(files, path, value) : null;
      if (script !== null && files[script].text) {
        el.removeAttribute('src');
        el.textContent = escapeScript(files[script].text || '');
        continue;
      }
      const resolved = findProjectPath(urls, path, value);
      if (resolved !== null) el.setAttribute(attr, urls[resolved]);
    }
  }
  for (const el of Array.from(doc.querySelectorAll('[srcset]'))) {
    el.setAttribute('srcset', mapSrcset(el.getAttribute('srcset') || '', url => {
      const resolved = isLocal(url) ? findProjectPath(urls, path, url) : null;
      return resolved === null ? url : urls[resolved];
    }));
  }
  for (const el of Array.from(doc.querySelectorAll('[style]'))) {
    el.setAttribute('style', replaceCssUrls(el.getAttribute('style') || '', path, urls));
  }
  // Editing targets the saved HTML. Run original presentation scripts only in Present mode,
  // so scripted DOM changes cannot silently become edits to the wrong source element.
  if (mode === 'edit') {
    doc.querySelectorAll('script').forEach(script => {
      for (const attribute of ['src', 'href', 'xlink:href']) script.removeAttribute(attribute);
      script.setAttribute('type', 'application/x-studio-disabled');
      script.textContent = '';
    });
    neutralizePreview(doc);
  }
  removeMetaRefresh(doc);
  const studioDriven = mode === 'present' && scripted && index !== null && !embedded;
  if (index !== null && !embedded) {
    if (studioDriven) {
      // Lets the present bridge name the slide a deck script moved to, whatever order the slides are in by then.
      pageSlides.forEach((slide, i) => slide.setAttribute(PRESENT_SLIDE_ATTRIBUTE, String(i)));
      // A deck's own script shows its first slide; moving the chosen slide there lets that script present it.
      presentFirst(pageSlides, index);
    }
    activatePreviewSlide(pageSlides, index);
  }
  const csp = doc.createElement('meta');
  csp.httpEquiv = 'Content-Security-Policy';
  csp.content = "default-src data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; form-action 'none'; base-uri 'none'";
  doc.head.prepend(csp);
  if (mode === 'present') {
    // Click effects run only when presenting (and in exports); editing keeps clicks for selection.
    installPresentEffects(doc);
    // First in the page, so its key handling comes before the deck's own.
    const present = doc.createElement('script');
    present.dataset.studioBridge = 'true';
    present.textContent = presentBridge(studioDriven ? index : null);
    csp.after(present);
  }
  const bridge = doc.createElement('script');
  bridge.dataset.studioBridge = 'true';
  const candidates=Array.from(doc.body.querySelectorAll('[data-slide],.slide'));
  const roots=candidates.filter(el=>!candidates.some(other=>other!==el&&other.contains(el)));
  const rootPath=index!==null&&!embedded ? (activeSlide ? pathOf(activeSlide,doc.body) : null)
    : roots.length===1 ? pathOf(roots[0],doc.body) : null;
  if (mode === 'edit' && scripted) {
    // Decks whose script centres and scales a fixed canvas never get that script in Edit mode.
    const stageFit = doc.createElement('script');
    stageFit.dataset.studioStageFit = 'true';
    stageFit.textContent = stageFitSource(rootPath, !!options.thumbnail);
    doc.body.append(stageFit);
  }
  // New objects are inserted into the indexed slide, or the page body (activeContainer in usePresentationStudio).
  const containerPath = index !== null && !embedded && activeSlide ? pathOf(activeSlide, doc.body) : [];
  bridge.textContent = makeBridge(mode, selectedPath, rootPath, containerPath);
  doc.body.append(bridge);
  return serializeHtml(doc);
}

/** Whether text refers to a file by name, as written or percent-encoded ("my photo.png", "my%20photo.png"). */
export function mentionsFile(text: string, path: string) {
  const name = path.split('/').pop() || path;
  return text.includes(name) || text.includes(encodeURIComponent(name)) || text.includes(encodeURI(name));
}

function makeBridge(mode: 'edit'|'present', selectedPath: number[] | null, rootPath: number[] | null, containerPath: number[] | null = []) {
  return `(function(){
    const MODE=${JSON.stringify(mode)}, INITIAL=${JSON.stringify(selectedPath)};
    const ROOT=${JSON.stringify(rootPath)}, CONTAINER=${JSON.stringify(containerPath || [])};
    const NON_TEXT_TAGS=${JSON.stringify(NON_TEXT_TAGS)};
    const clipboardShortcutAction=${clipboardShortcutAction.toString()};
    const isNativeClipboardTarget=${isNativeClipboardTarget.toString()};
    function canEditText(el){return !!el&&el.childElementCount===0&&!NON_TEXT_TAGS.includes(el.tagName.toLowerCase())}
    window.addEventListener('load',async()=>{
      const fonts=document.fonts?.ready||Promise.resolve();
      const images=Promise.all([...document.images].map(image=>image.decode?.().catch(()=>{})||Promise.resolve()));
      await Promise.race([Promise.all([fonts,images]),new Promise(resolve=>setTimeout(resolve,1200))]);
      requestAnimationFrame(()=>requestAnimationFrame(()=>parent.postMessage({__studioPreviewReady:true,stage:MODE==='edit'?(window.__studioStage||null):undefined},'*')));
    },{once:true});
    if(MODE!=='edit')return;
    const style=document.createElement('style');
    style.textContent='[data-studio-outline]{position:fixed;z-index:2147483646;border:2px solid #e97d56;box-shadow:0 0 0 1px #fff;pointer-events:none;display:none}[data-studio-handle]{position:fixed;z-index:2147483647;width:13px;height:13px;background:#e97d56;border:2px solid white;border-radius:3px;cursor:nwse-resize;display:none}';
    document.head.append(style);
    const outline=document.createElement('div'),handle=document.createElement('div');
    outline.setAttribute('data-studio-outline','');handle.setAttribute('data-studio-handle','');
    document.body.append(outline,handle);
    let target=null, path=null, dragging=null, clipboardAvailable=false;
    ${STYLE_PATCH_RUNTIME}
    ${TEXT_SEGMENT_RUNTIME}
    ${groupSelectionBridge()}
    ${columnLayoutBridge()}
    ${dragBridge()}
    ${contextMenuBridge()}
    function getPath(el){const p=[];while(el&&el!==document.body){if(!el.parentElement)return null;p.unshift(Array.prototype.indexOf.call(el.parentElement.children,el));el=el.parentElement}return el===document.body?p:null}
    function byPath(p){let el=document.body;for(const i of p||[]){el=el.children[i];if(!el)return null}return el}
    function post(type,payload){parent.postMessage({__studio:true,type,...payload},'*')}
     ${installDesignCanvas()}
    function computedSnapshotTree(root,budget){
      const nodes=[root,...Array.from(root.querySelectorAll('*'))],declarations=[];
      let complete=nodes.length<=5000;
      for(const node of nodes.slice(0,5000)){
        const computed=getComputedStyle(node),styles={};
        for(let i=0;i<computed.length;i++){
          const property=computed.item(i),value=computed.getPropertyValue(property);
          if(!value||/url\\s*\\(/i.test(value))continue;
          if(budget.count<=0){complete=false;break}
          if(!/^(?:--[\\w-]+|-?[a-z][a-z0-9-]*)$/i.test(property)||value.length>4096)continue;
          styles[property]=value;budget.count--;
        }
        declarations.push(styles);
      }
      return {declarations,complete};
    }
    function paint(){if(group.length>1){paintGroup();return}if(!target||!target.isConnected){outline.style.display=handle.style.display='none';return}const r=target.getBoundingClientRect();outline.style.display='block';handle.style.display=isSlide(target)?'none':'block';Object.assign(outline.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});Object.assign(handle.style,{left:(r.right-7)+'px',top:(r.bottom-7)+'px'})}
    function releaseSizeCaps(el){const c=getComputedStyle(el),released={};if(c.maxWidth!=='none'){el.style.maxWidth='none';released['max-width']='none'}if(c.maxHeight!=='none'){el.style.maxHeight='none';released['max-height']='none'}return released}
    // A resize starts from the size CSS gives the element (its width property, which padding and borders are not
    // part of unless it is border-box) and follows the pointer along the element's own axes when it is rotated.
    // The bounding box is neither: it includes padding, and grows when the element turns.
    function resizeBox(el,rect){const c=getComputedStyle(el),w=parseFloat(c.width),h=parseFloat(c.height),turn=String(c.rotate||'').trim().split(/\\s+/).pop()||'',amount=parseFloat(turn)||0,angle=/grad$/.test(turn)?amount*Math.PI/200:/rad$/.test(turn)?amount:/turn$/.test(turn)?amount*2*Math.PI:amount*Math.PI/180;return {w:Number.isFinite(w)?w:rect.width,h:Number.isFinite(h)?h:rect.height,cos:Math.cos(angle),sin:Math.sin(angle)}}
    function baseSize(el){const parent=(getComputedStyle(el).position==='absolute'?el.offsetParent:null)||el.parentElement||document.body;const r=parent.getBoundingClientRect();return {w:r.width||innerWidth,h:r.height||innerHeight}}
    ${richTextBridgeSource()}
    ${textSegmentBridge()}
    // Preview-only hit rules: authored pointer-events:none must not prevent
    // editing visible text. Keep these rules out of the presentation source.
    const hitRules=[];
    for(const el of document.body.querySelectorAll('*')){
      if(!contentElement(el)||designIsLocked(el)||!(el.textContent||'').trim())continue;
      if(!canEditText(el)&&!/^(h[1-6]|p|li|td|th|caption|button|label|figcaption|dt|dd|summary|legend|output)$/i.test(el.tagName))continue;
      if(getComputedStyle(el).pointerEvents!=='none')continue;
      const p=getPath(el);if(p?.length)hitRules.push('body > '+p.map(i=>':nth-child('+(i+1)+')').join(' > ')+'{pointer-events:auto!important}');
    }
    style.textContent+='\\n'+hitRules.join('\\n')+'\\n[contenteditable="true"],[contenteditable="plaintext-only"]{user-select:text!important;-webkit-user-select:text!important;cursor:text!important}';
    function finishRichTextEditing(){
      // The rich-text plugin owns its editing node in a private closure. Deliver
      // its documented exit command before legacy blur and canvas-clear handling.
      try{window.dispatchEvent(new MessageEvent('message',{source:parent,data:{__studioDesignCommand:'exit'}}))}catch{}
    }
    window.addEventListener('message',event=>{
      const data=event.data;
      if(event.source!==parent)return;
      if(data?.__studioClipboardState){clipboardAvailable=data.canPaste===true;return}
      if(data?.__studioClipboardSnapshotRequest&&typeof data.requestId==='string'){
        flushTextSegment();
        const targets=group.length>1?group:target&&!isSlide(target)?[target]:[];
        const budget={count:30000};
        const snapshots=targets.map(element=>{
          const styleSnapshot=computedSnapshotTree(element,budget);
          return {path:getPath(element),...styleSnapshot};
        });
        post('clipboardSnapshot',{requestId:data.requestId,snapshots});
        return
      }
      if(data?.__studioContextAction){contextAction(data.action);return}
      if(data?.__studioClear){finishRichTextEditing();if(target?.isContentEditable)target.blur();dragging=null;marquee=null;box.style.display='none';setGroup([]);return}
      if(data?.__studioTool){selectionTool=data.tool==='marquee'?'marquee':'move';document.body.style.cursor=selectionTool==='marquee'?'crosshair':'';return}
      if(data?.__studioGroup&&Array.isArray(data.paths)&&data.paths.every(p=>Array.isArray(p)&&p.every(n=>Number.isInteger(n)&&n>=0))){setGroup(data.paths.map(byPath).filter(Boolean));return}
      if(event.source!==parent || !data?.__studioPatch || !Array.isArray(data.path) || !data.path.every(n=>Number.isInteger(n)&&n>=0))return;
       const el=byPath(data.path);if(!el||designIsLocked(el))return;
      if(typeof data.text==='string'&&canEditText(el))el.textContent=data.text;
      if(data.textSegments&&typeof data.textSegments==='object')for(const [index,text] of Object.entries(data.textSegments)){
        if(typeof text==='string')replaceTextSegment(el,Number(index),text);
      }
      if(data.styles && typeof data.styles==='object'){
        const patch=Object.fromEntries(Object.entries(data.styles).filter(([,value])=>typeof value==='string'));
        applyStylePatch(el,patch);
      }
      paint();
      if(data.styles?.gap!==undefined)postColumns(target||group[0]);
      if(data.refreshSelection)select(el,true,true);
    });
     function select(el,allowSlide=false,snapshotOnly=false){if(!el||el===document.documentElement||(el===document.body&&!isSlide(el))||(isSlide(el)&&!allowSlide)||el.hasAttribute('data-studio-bridge'))return;if(!snapshotOnly){clearGroup();target=el;path=getPath(el);if(!path)return;paint()}const c=getComputedStyle(el),b=baseSize(el),textEditable=!isSlide(el)&&canEditText(el);post(snapshotOnly?'styleSnapshot':'select',{path:getPath(el),isSlide:isSlide(el),tag:el.tagName.toLowerCase(),textEditable,textSegments:!isSlide(el)&&!textEditable?directTextSegments(el):[],text:textEditable?(el.innerText||el.textContent||''):'',columns:columnInfo(el),inlineStyles:Object.fromEntries(Array.from({length:el.style.length||0},(_,i)=>{const name=el.style.item(i);return [name,el.style.getPropertyValue(name)+(el.style.getPropertyPriority(name)?' !important':'')]})),styles:{boxShadow:c.boxShadow,borderLeftWidth:c.borderLeftWidth,borderLeftStyle:c.borderLeftStyle,borderLeftColor:c.borderLeftColor,marginTop:c.marginTop,marginRight:c.marginRight,marginBottom:c.marginBottom,marginLeft:c.marginLeft,paddingTop:c.paddingTop,paddingRight:c.paddingRight,paddingBottom:c.paddingBottom,paddingLeft:c.paddingLeft,color:c.color,backgroundColor:c.backgroundColor,borderRadius:c.borderRadius,borderWidth:c.borderWidth,borderColor:c.borderColor,fontFamily:c.fontFamily,fontSize:c.fontSize,fontWeight:c.fontWeight,fontStyle:c.fontStyle,lineHeight:c.lineHeight,letterSpacing:c.letterSpacing,textTransform:c.textTransform,textDecoration:c.textDecoration, textDecorationLine:c.textDecorationLine,textAlign:c.textAlign,position:c.position,opacity:c.opacity,maxWidth:c.maxWidth,maxHeight:c.maxHeight,width:el.style.width||c.width,height:el.style.height||c.height,left:el.style.left||c.left,top:el.style.top||c.top,objectFit:c.objectFit,objectPosition:c.objectPosition,clipPath:c.clipPath,__computedWidth:c.width,__computedHeight:c.height,__computedLeft:c.left,__computedTop:c.top,__baseWidth:String(b.w),__baseHeight:String(b.h),zIndex:c.zIndex,rotate:c.rotate,translate:c.translate,animationName:c.animationName,animationDuration:c.animationDuration,animationDelay:c.animationDelay}})}
    document.addEventListener('pointerdown',e=>{
      if(e.button!==0||e.target.isContentEditable)return;
      post('closeContext',{});
      if(selectionTool==='marquee'||e.shiftKey){beginRectangle(e);return}
      if(e.target!==handle&&isSlide(e.target)){e.preventDefault();e.stopPropagation();clearCanvasSelection();return}
      const clicked=e.target===handle?handle:resolveCanvasElement(e.target);
      if(!clicked){e.preventDefault();e.stopPropagation();clearCanvasSelection();return}
      if(designIsLocked(e.target)||e.target===handle&&target&&designIsLocked(target)){e.preventDefault();e.stopPropagation();return}
      const permanentGroup=e.target.closest?.('['+DESIGN_GROUP+']'),permanentGroupId=permanentGroup?.getAttribute(DESIGN_GROUP);
      if(permanentGroupId){
        const members=[...document.querySelectorAll('['+DESIGN_GROUP+']')].filter(el=>el.getAttribute(DESIGN_GROUP)===permanentGroupId);
        if(members.length>1){if(group.length!==members.length||!members.every(el=>group.includes(el)))setGroup(members);designBeginGroupMove(e);return}
      }
      if(group.length>1&&group.some(el=>el===e.target||el.contains(e.target))){designBeginGroupMove(e);return}
      if(e.target===handle&&target){e.preventDefault();e.stopPropagation();const r=target.getBoundingClientRect(),b=baseSize(target),size=resizeBox(target,r);dragging={kind:'resize',moved:false,x:e.clientX,y:e.clientY,w:size.w,h:size.h,cos:size.cos,sin:size.sin,bw:b.w,bh:b.h,widthPercent:target.style.width.endsWith('%'),heightPercent:target.style.height.endsWith('%')||target.style.left.endsWith('%')};handle.setPointerCapture(e.pointerId);return}
      if(target&&!isSlide(target)&&target.isConnected&&(e.target===target||target.contains(e.target))){beginSingleMove(target,e,clicked);return}
      if(e.target===document.body||e.target===document.documentElement||(!contentElement(e.target)&&e.target.children.length)){beginRectangle(e);return}
      const el=clicked;if(!el||el===outline||el===handle)return;select(el);beginSingleMove(el,e,null)
    },true);
    document.addEventListener('pointermove',e=>{if(marquee){moveRectangle(e);return}if(!dragging)return;let dx=e.clientX-dragging.x,dy=e.clientY-dragging.y;if(dragging.kind!=='resize'){const snapped=designSnapDelta(dx,dy);dx=snapped.dx;dy=snapped.dy}if(Math.abs(dx)+Math.abs(dy)<=2&&!dragging.moved)return;if(!dragging.moved&&dragging.capture)dragging.capture.setPointerCapture?.(dragging.pointerId);dragging.moved=true;if(dragging.kind==='group'){dragging.items.forEach(item=>item.el.style.translate=(item.tx+dx)+'px '+(item.ty+dy)+'px');paint();designSyncConnectors();return}if(!target)return;if(dragging.inline)target.style.display='inline-block';if(dragging.kind==='resize'){dragging.caps=dragging.caps||releaseSizeCaps(target);const w=Math.max(20,dragging.w+dx*dragging.cos+dy*dragging.sin),h=Math.max(20,dragging.h+dy*dragging.cos-dx*dragging.sin);target.style.width=dragging.widthPercent?(w/dragging.bw*100).toFixed(2)+'%':w+'px';target.style.height=dragging.heightPercent?(h/dragging.bh*100).toFixed(2)+'%':h+'px'}else if(dragging.kind==='movePercent'){target.style.left=(dragging.left+dx/dragging.bw*100).toFixed(2)+'%';target.style.top=(dragging.top+dy/dragging.bh*100).toFixed(2)+'%'}else target.style.translate=(dragging.tx+dx)+'px '+(dragging.ty+dy)+'px';paint();designSyncConnectors()},true);
    document.addEventListener('pointerup',()=>{if(marquee){finishRectangle();return}if(!dragging)return;if(dragging.kind==='group'){const changes=dragging.items.map(item=>({path:item.path,styles:{translate:item.el.style.translate}})),moved=dragging.moved;dragging=null;if(moved)post('stylesBatch',{changes});return}if(!target||!path)return;const styles=dragging.kind==='resize'?Object.assign({width:target.style.width,height:target.style.height},dragging.caps):dragging.kind==='movePercent'?{left:target.style.left,top:target.style.top}:{translate:target.style.translate},moved=dragging.moved,clickTarget=dragging.clickTarget;if(dragging.inline)styles.display=target.style.display;dragging=null;if(moved)post('style',{path,styles});else if(clickTarget&&clickTarget!==target)select(clickTarget)},true);
    document.addEventListener('pointercancel',()=>{if(marquee){marquee=null;box.style.display='none'}if(dragging?.kind==='group')dragging.items.forEach(item=>item.el.style.translate=item.original);else if(dragging?.original&&target)Object.assign(target.style,dragging.original);dragging=null;paint()},true);
    document.addEventListener('click',e=>{e.preventDefault();e.stopPropagation()},true);
    document.addEventListener('dblclick',e=>{const el=resolveCanvasElement(e.target);if(!el||designIsLocked(el)||!canEditText(el))return;e.preventDefault();e.stopPropagation();select(el);target.contentEditable='plaintext-only';target.focus();const range=document.createRange();range.selectNodeContents(target);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range)},true);
    document.addEventListener('focusout',e=>{if(e.target===target&&target.isContentEditable){target.contentEditable='false';post('html',{path,html:target.innerHTML,text:target.innerText||''})}},true);
    document.addEventListener('keydown',e=>{
      const clipboardAction=clipboardShortcutAction(e);
      const hasTextSelection=window.getSelection()?.isCollapsed===false;
      const hasObjectSelection=!!target&&!isSlide(target)||group.length>0;
      if(clipboardAction&&!isNativeClipboardTarget(e.target)&&!hasTextSelection
        &&(clipboardAction==='paste'?clipboardAvailable:hasObjectSelection)){
        e.preventDefault();e.stopPropagation();post('clipboard',{action:clipboardAction,path:[]});return
      }
      if((e.ctrlKey||e.metaKey)&&!isNativeClipboardTarget(e.target)&&['z','y'].includes(e.key.toLowerCase())){e.preventDefault();e.stopPropagation();post('history',{action:e.key.toLowerCase()==='y'||e.shiftKey?'redo':'undo',path:[]});return}
      // Focus is inside the frame after a click, so the editor's own Delete shortcut never sees the key.
      if((e.key==='Delete'||e.key==='Backspace')&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!isNativeClipboardTarget(e.target)&&hasObjectSelection){e.preventDefault();post('deleteKey',{path:[]});return}
      if(e.key==='Escape'){if(target?.isContentEditable)target.blur();else {setGroup([]);selectionTool='move';document.body.style.cursor='';post('tool',{tool:'move',path:[]})}}
    },true);
    window.addEventListener('scroll',paint);window.addEventListener('resize',paint);
    postColumns(null);
    // Whether the slide positions its children is decided by its stylesheet, which only the rendered page knows.
    post('container',{path:[],position:getComputedStyle(byPath(CONTAINER)||document.body).position||''});
    if(INITIAL){const el=byPath(INITIAL);if(el)select(el,true)}
  })();`;
}