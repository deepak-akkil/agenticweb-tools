import { readEmbeddedSlides, replaceEmbeddedHtml, scriptString } from './embeddedSlides';
import { installEffectsRuntime } from './effectsRuntime';
import { activatePreviewSlide, pageParts, parseHtml, resolvePath, serializeHtml, slideElements, type StudioFiles } from './preview';

export function hasOriginalSlideOrder(pages: string[], path: string, slideCount: number) {
  return slideCount > 1 && pages.length === slideCount
    && pages.every((page, index) => page === `${path}::${index}`);
}

const mimeTypes:Record<string,string>={
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',
  svg:'image/svg+xml',avif:'image/avif',mp4:'video/mp4',webm:'video/webm',
  mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',oga:'audio/ogg',
  woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',otf:'font/otf',
  css:'text/css',js:'text/javascript',mjs:'text/javascript',pdf:'application/pdf',
};
const emptyImage='data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
const imageFile=/\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;
const mediaFile=/\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico|mp4|webm|mov|m4v|mp3|wav|ogg|oga|m4a|aac)$/i;

/**
 * The project file a URL points at, or null when there is nothing to embed. A web address (fonts, a CDN script) is
 * not in the project: it is left as written and reported, so the export still works wherever there is a connection.
 */
function localPath(url:string,from:string,external?:Set<string>):string|null{
  const trimmed=url.trim();
  if(!trimmed || trimmed.startsWith('#') || trimmed.startsWith('data:'))return null;
  if(/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(trimmed)){
    if(/^(?:https?:)?\/\//i.test(trimmed))external?.add(trimmed.slice(0,160));
    return null;
  }
  let pathname=trimmed.split(/[?#]/)[0];
  try{pathname=decodeURIComponent(pathname)}catch{throw new Error(`Invalid resource path: ${trimmed.slice(0,160)}`)}
  return pathname.startsWith('/') ? pathname.replace(/^\/+/,'') : resolvePath(from,pathname);
}

function requireFile(files:StudioFiles,path:string){
  const file=files[path];
  if(!file)throw new Error(`Missing asset: ${path}. Add it to Project Files before exporting HTML.`);
  return file;
}

function asDataURL(blob:Blob,mime:string):Promise<string>{
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(reader.error || new Error('Could not read an asset.'));
    reader.onload=()=>{
      const encoded=String(reader.result);
      resolve(`data:${mime};base64,${encoded.slice(encoded.indexOf(',')+1)}`);
    };
    reader.readAsDataURL(blob);
  });
}

async function replaceAsync(source:string,expression:RegExp,replace:(match:RegExpExecArray)=>Promise<string>){
  expression.lastIndex=0;
  let cursor=0,result='';
  for(let match=expression.exec(source);match;match=expression.exec(source)){
    result+=source.slice(cursor,match.index)+await replace(match);
    cursor=match.index+match[0].length;
  }
  return result+source.slice(cursor);
}

function escapeClosingTag(value:string,tag:string){
  return value.replace(new RegExp(`</${tag}`,'gi'),`<\\/${tag}`);
}

export async function buildStandaloneHtml(files:StudioFiles,pages:string[]){
  if(!pages.length)throw new Error('Add or import a slide before exporting.');
  const dataCache=new Map<string,Promise<string>>();
  const missingMedia=new Set<string>();
  const externalResources=new Set<string>();
  const asset=async (path:string)=>{
    if(!dataCache.has(path)){
      const file=requireFile(files,path);
      const ext=path.split('.').pop()?.toLowerCase()||'';
      dataCache.set(path,asDataURL(file.blob,file.blob.type || mimeTypes[ext] || 'application/octet-stream'));
    }
    return dataCache.get(path)!;
  };
  const image=async (path:string)=>{
    if(files[path])return asset(path);
    missingMedia.add(path);
    return emptyImage;
  };
  const css=async (text:string,from:string,visited=new Set<string>(),hoisted?:string[]):Promise<string>=>{
    const imports=/@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)\s*([^;]*);/gi;
    // An @import only works before every other rule. Once local imports are replaced by their rules, the ones that
    // stay (web fonts) would follow rules, so they are moved to the top of the finished stylesheet.
    const kept=hoisted||[];
    const expanded=await replaceAsync(text,imports,async match=>{
      const url=match[2]||match[4];
      const path=localPath(url,from,externalResources);
      if(!path){kept.push(match[0]);return ''}
      if(visited.has(path))return '';
      const imported=requireFile(files,path).text;
      if(imported===undefined)throw new Error(`CSS import "${path}" is not a text file.`);
      const nested=await css(imported,path,new Set([...visited,path]),kept);
      return match[5]?.trim() ? `@media ${match[5].trim()}{${nested}}` : nested;
    });
    const inlined=await replaceAsync(expanded,/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,async match=>{
      const path=localPath(match[2],from,externalResources);
      return path ? `url("${imageFile.test(path)?await image(path):await asset(path)}")` : match[0];
    });
    return hoisted||!kept.length?inlined:`${kept.join('\n')}\n${inlined}`;
  };
  const inline=async (source:string,from:string):Promise<string>=>{
    const doc=parseHtml(source);
    let changed=false;
    for(const style of Array.from(doc.querySelectorAll('style'))){
      const next=await css(style.textContent||'',from);
      if(next!==style.textContent){style.textContent=escapeClosingTag(next,'style');changed=true}
    }
    for(const link of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'))){
      const href=link.getAttribute('href')||'';
      const path=localPath(href,from,externalResources);
      if(!path)continue;
      const stylesheet=requireFile(files,path).text;
      if(stylesheet===undefined)throw new Error(`Stylesheet "${path}" is not a text file.`);
      const style=doc.createElement('style');
      style.textContent=escapeClosingTag(await css(stylesheet,path,new Set([path])),'style');
      link.replaceWith(style);
      changed=true;
    }
    for(const script of Array.from(doc.querySelectorAll('script[src]'))){
      const path=localPath(script.getAttribute('src')||'',from,externalResources);
      if(!path)continue;
      const file=requireFile(files,path);
      const code=file.text??await file.blob.text();
      script.removeAttribute('src');
      script.textContent=escapeClosingTag(code,'script');
      changed=true;
    }
    for(const iframe of Array.from(doc.querySelectorAll('iframe[srcdoc]'))){
      const original=iframe.getAttribute('srcdoc')||'';
      const next=await inline(original,from);
      if(original!==next){iframe.setAttribute('srcdoc',next);changed=true}
    }
    for(const element of Array.from(doc.querySelectorAll('[src],[poster],[data],link[href],image[href],use[href]'))){
      for(const attribute of ['src','poster','data','href']){
        if(!element.hasAttribute(attribute))continue;
        if(attribute==='href' && !['LINK','IMAGE','USE'].includes(element.tagName.toUpperCase()))continue;
        if(attribute==='data' && element.tagName.toUpperCase()!=='OBJECT')continue;
        if(attribute==='src' && element.tagName.toUpperCase()==='SCRIPT')continue;
        const url=element.getAttribute(attribute)||'';
        if(attribute==='href' && element.tagName.toUpperCase()==='LINK' && element.getAttribute('rel')?.split(/\s+/).includes('stylesheet'))continue;
        // Curly quotes are not HTML attribute delimiters. Normalize them so
        // a missing image in malformed imported HTML is reported accurately.
        const malformedImage=attribute==='src' && element.tagName.toUpperCase()==='IMG'
          && /^[“”‘’].*[“”‘’]$/.test(url);
        const tag=element.tagName.toUpperCase();
        // A canonical, preconnect or alternate link names an address; nothing is loaded from it to show the slides.
        const loads=tag!=='LINK'||/\b(?:icon|preload|modulepreload|manifest)\b/i.test(element.getAttribute('rel')||'');
        const path=localPath(malformedImage?url.slice(1,-1):url,from,loads?externalResources:undefined);
        if(!path)continue;
        if(element.tagName.toUpperCase()==='IFRAME' && attribute==='src' && /\.html?$/i.test(path)){
          const html=requireFile(files,path).text;
          if(html===undefined)throw new Error(`Iframe "${path}" is not an HTML file.`);
          element.removeAttribute('src');
          element.setAttribute('srcdoc',await inline(html,path));
        }else if(!files[path] && (
          attribute==='poster' || ['IMG','IMAGE','VIDEO','AUDIO','SOURCE','TRACK'].includes(tag)
          || (tag==='LINK' && (element.getAttribute('rel')?.includes('icon') || mediaFile.test(path)))
          || (['OBJECT','USE'].includes(tag) && mediaFile.test(path))
        )){
          missingMedia.add(path);
          if(attribute==='poster' || ['IMG','IMAGE'].includes(tag) || (tag==='SOURCE' && !!element.closest('picture')) || (tag==='LINK' && imageFile.test(path)))
            element.setAttribute(attribute,emptyImage);
          else element.removeAttribute(attribute);
        }else element.setAttribute(attribute,await asset(path));
        changed=true;
      }
    }
    for(const element of Array.from(doc.querySelectorAll('[srcset]'))){
      const value=element.getAttribute('srcset')||'';
      // Keep already embedded data URLs intact; local candidates are inlined individually.
      if(value.trim().startsWith('data:'))continue;
      const candidates=await Promise.all(value.split(',').map(async candidate=>{
        const trimmed=candidate.trim();
        const match=/^(\S+)(\s+.*)?$/.exec(trimmed);
        if(!match)return trimmed;
        const path=localPath(match[1],from,externalResources);
        return `${path?await image(path):match[1]}${match[2]||''}`;
      }));
      element.setAttribute('srcset',candidates.join(', '));
      changed=true;
    }
    for(const element of Array.from(doc.querySelectorAll('[style]'))){
      const original=element.getAttribute('style')||'';
      const next=await css(original,from);
      if(next!==original){element.setAttribute('style',next);changed=true}
    }
    // Every document that is shown on its own (each slide frame, nested frame or the deck itself)
    // carries its own copy of the click-effects runtime when it uses an effect.
    if(installEffectsRuntime(doc))changed=true;
    return changed?serializeHtml(doc):source;
  };

  const paths=[...new Set(pages.map(page=>pageParts(page).path))];
  if(paths.length===1){
    const path=paths[0],original=requireFile(files,path).text;
    if(original===undefined)throw new Error(`HTML source "${path}" was not found.`);
    const deck=readEmbeddedSlides(original);
    if(deck){
      let html=original;
      // Replace from the end so earlier JS string offsets stay stable.
      for(let i=deck.slides.length-1;i>=0;i--){
        const slide=deck.slides[i];
        const embedded=await inline(slide.html,path);
        if(embedded!==slide.html)html=replaceEmbeddedHtml(html,i,embedded);
      }
      html=await inline(html,path);
      return {html,filename:path.split('/').pop()!.replace(/\.html?$/i,'')+'-standalone.html',missingMedia:[...missingMedia],externalResources:[...externalResources]};
    }
    // A native single-file deck already owns its navigation. Keep that wrapper
    // instead of embedding isolated copies whose playback states disagree.
    const originalSlideCount=slideElements(parseHtml(original)).length;
    if(pages.length===1||hasOriginalSlideOrder(pages,path,originalSlideCount))
      return {html:await inline(original,path),filename:path.split('/').pop()!.replace(/\.html?$/i,'')+'-standalone.html',missingMedia:[...missingMedia],externalResources:[...externalResources]};
  }

  const slides=await Promise.all(pages.map(async page=>{
    const {path,index}=pageParts(page);
    const original=requireFile(files,path).text;
    if(original===undefined)throw new Error(`HTML source "${path}" was not found.`);
    const deck=readEmbeddedSlides(original);
    if(deck && index!==null)return {title:deck.slides[index].title,html:await inline(deck.slides[index].html,path)};
    const doc=parseHtml(original);
    if(index!==null){
      activatePreviewSlide(slideElements(doc),index);
    }
    return {title:doc.title || path.split('/').pop()!,html:await inline(serializeHtml(doc),path)};
  }));
  const entries=slides.map(({title,html})=>`{ title: ${scriptString(title)}, html: ${scriptString(html)} }`).join(',\n');
  const html=`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Presentation</title><style>
    html,body{margin:0;height:100%;background:#161926;color:white;font:14px system-ui,sans-serif}body{display:flex;flex-direction:column}
    iframe{flex:1;min-height:0;width:100%;border:0;background:white}
    nav{min-height:48px;display:flex;align-items:center;justify-content:center;gap:14px;padding:4px 12px}
    nav button{background:#34394e;color:white;border:1px solid #66708d;border-radius:5px;padding:7px 12px;cursor:pointer}
    nav button:disabled{opacity:.45;cursor:default}#title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:45vw}
  </style></head><body><iframe id="frame" title="Slide"></iframe><nav><button id="prev" aria-label="Previous slide">← Previous</button><span id="counter"></span><button id="next" aria-label="Next slide">Next →</button><span id="title"></span></nav><script>
  const slides = [${entries}];
  let index=0;
  function show(next){index=Math.max(0,Math.min(slides.length-1,next));document.getElementById('frame').srcdoc=slides[index].html;
    document.getElementById('counter').textContent=(index+1)+' / '+slides.length;document.getElementById('title').textContent=slides[index].title;
    document.getElementById('prev').disabled=index===0;document.getElementById('next').disabled=index===slides.length-1}
  document.getElementById('prev').onclick=()=>show(index-1);document.getElementById('next').onclick=()=>show(index+1);
  const keys=event=>{if(event.key==='ArrowRight'||event.key===' ')show(index+1);if(event.key==='ArrowLeft')show(index-1)};
  document.addEventListener('keydown',keys);
  // After a click on the slide the keys go to its frame, so they are heard there too.
  document.getElementById('frame').addEventListener('load',event=>{try{event.target.contentWindow.addEventListener('keydown',keys)}catch(error){}});
  show(0);
  <\/script></body></html>`;
  return {html,filename:'presentation-standalone.html',missingMedia:[...missingMedia],externalResources:[...externalResources]};
}