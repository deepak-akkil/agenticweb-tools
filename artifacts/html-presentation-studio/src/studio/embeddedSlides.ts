import type { StudioFiles } from './preview';
import { readJavaScriptString } from './javascriptString';

export type EmbeddedSlide = { title:string; html:string; htmlStart:number; htmlEnd:number };
export type EmbeddedDeck = { slides:EmbeddedSlide[]; arrayStart:number; arrayEnd:number };
let cachedSource:string|undefined;
let cachedDeck:EmbeddedDeck|null=null;

/**
 * The embedded deck in a file, or null. A `slides` array that is not literal titles and HTML (a list of DOM nodes,
 * template literals, spreads) makes the file an ordinary page, not an import error.
 */
export function readEmbeddedSlides(source:string):EmbeddedDeck|null {
  if(source===cachedSource)return cachedDeck;
  let deck:EmbeddedDeck|null=null;
  try{deck=parseEmbeddedSlides(source)}catch{/* Not literal slide data. */}
  cachedSource=source;
  cachedDeck=deck;
  return deck;
}

// Parse literal slide data without evaluating imported JavaScript. The source stays one file.
// Throws when the file has a slides array that cannot be read literally.
export function parseEmbeddedSlides(source:string):EmbeddedDeck|null {
  const marker=/(?:const|let|var)\s+slides\s*=\s*\[/.exec(source);
  if(!marker || !source.includes('srcdoc'))return null;
  let index=marker.index+marker[0].length;
  const skip=()=>{while(/\s/.test(source[index]||''))index++};
  const expect=(token:string)=>{
    skip();
    if(!source.startsWith(token,index))throw new Error(`Unsupported embedded slide format near character ${index}.`);
    index+=token.length;
  };
  const readString=()=>{
    skip();
    if(source[index]!=='"')throw new Error('Embedded slides must have literal quoted titles and HTML.');
    const start=index++;
    while(index<source.length){
      if(source[index]==='\\'){index+=2;continue}
      if(source[index++]==='"')return {value:readJavaScriptString(source.slice(start,index)),start,end:index};
    }
    throw new Error('Unterminated embedded slide content.');
  };
  const slides:EmbeddedSlide[]=[];
  while(index<source.length){
    skip();
    if(source[index]===']')return slides.length?{slides,arrayStart:marker.index+marker[0].length,arrayEnd:index}:null;
    if(slides.length>=500)throw new Error('This deck has more than 500 embedded slides.');
    expect('{');expect('title');expect(':');
    const title=readString().value;
    expect(',');expect('html');expect(':');
    const html=readString();
    expect('}');
    slides.push({title,html:html.value,htmlStart:html.start,htmlEnd:html.end});
    skip();
    if(source[index]===',')index++;
    else if(source[index]!==']')throw new Error('Unsupported embedded slide entry.');
  }
  throw new Error('Unterminated embedded slides array.');
}

export function replaceEmbeddedHtml(source:string,slideIndex:number,html:string){
  const slide=readEmbeddedSlides(source)?.slides[slideIndex];
  if(!slide)throw new Error('Embedded slide not found.');
  return source.slice(0,slide.htmlStart)+scriptString(html)+source.slice(slide.htmlEnd);
}

export function scriptString(value:string){
  // A literal </script> inside a JS string still terminates the outer HTML script.
  return JSON.stringify(value).replace(/<\/script/gi,'<\\/script');
}

export function editEmbeddedSlides(source:string,change:(slides:{title:string;html:string}[])=>void){
  const deck=readEmbeddedSlides(source);
  if(!deck)throw new Error('This presentation has no editable embedded slides.');
  const slides=deck.slides.map(({title,html})=>({title,html}));
  change(slides);
  if(!slides.length)throw new Error('Keep at least one slide in the presentation.');
  const literal=slides.map(slide=>`{ title: ${scriptString(slide.title)}, html: ${scriptString(slide.html)} }`).join(',\n      ');
  return source.slice(0,deck.arrayStart)+'\n      '+literal+'\n    '+source.slice(deck.arrayEnd);
}

const dataImage=/data:image\/(png|jpeg|jpg|webp|gif|svg\+xml|avif);base64,[a-z0-9+/=]+/gi;
const extensions:Record<string,string>={png:'png',jpeg:'jpg',jpg:'jpg',webp:'webp',gif:'gif','svg+xml':'svg',avif:'avif'};

function imageBlob(uri:string,mime:string){
  const encoded=uri.slice(uri.indexOf(',')+1);
  if(encoded.length>100*1024*1024)throw new Error('An embedded image is too large to unpack in the browser.');
  const chunks:BlobPart[]=[];
  for(let i=0;i<encoded.length;i+=131072){
    const decoded=atob(encoded.slice(i,i+131072));
    const bytes=new Uint8Array(new ArrayBuffer(decoded.length));
    for(let j=0;j<decoded.length;j++)bytes[j]=decoded.charCodeAt(j);
    chunks.push(bytes);
  }
  return new Blob(chunks,{type:`image/${mime}`});
}

// Asset copies make embedded images reusable in the editor without changing the source.
export function collectEmbeddedImages(source:string,sourcePath:string):StudioFiles{
  const files:StudioFiles={};
  const seen=new Set<string>();
  const dir=sourcePath.split('/').slice(0,-1).join('/');
  const prefix=sourcePath.split('/').pop()!.replace(/\.[^.]+$/,'').replace(/[^a-z0-9-]/gi,'-').slice(0,32);
  for(const match of source.matchAll(dataImage)){
    const uri=match[0];
    if(seen.has(uri))continue;
    seen.add(uri);
    const mime=match[1].toLowerCase();
    const path=`${dir?dir+'/':''}assets/${prefix}-embedded-${String(seen.size).padStart(2,'0')}.${extensions[mime]}`;
    // The copies are a convenience; one malformed data URI must not stop the import.
    let blob:Blob;
    try{blob=imageBlob(uri,mime)}catch{continue}
    files[path]={path,blob};
  }
  return files;
}