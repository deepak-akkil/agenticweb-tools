import {
  applyTemplateToRoot, readAppliedTemplate, refreshTemplateNumber, type AppliedDeckTemplate, type DeckTemplate,
} from './deckTemplates';
import { editEmbeddedSlides, readEmbeddedSlides } from './embeddedSlides';
import { pageParts, pageRootElement, parseHtml, serializeHtml, type StudioFiles } from './preview';

export type NewSlideTemplate = { template:DeckTemplate; changes:Record<string,string> };

// Checked on the markup first, so decks that never used a template are not parsed at all.
const hasTemplate=(html:string)=>html.includes('data-studio-template-id');
const hasNumber=(html:string)=>html.includes('data-studio-template-number');

/** The template of the closest slide that has one: the slides before the new one (nearest first), then the ones after. */
function closestTemplate(files:StudioFiles,pages:string[],newPage:string):AppliedDeckTemplate|null {
  const at=pages.indexOf(newPage);
  const parsed=new Map<string,Document>();
  for(const page of [...pages.slice(0,at).reverse(),...pages.slice(at+1)]){
    const {path,index}=pageParts(page);
    const source=files[path]?.text||'';
    const deck=index===null?null:readEmbeddedSlides(source);
    const html=deck?deck.slides[index!]?.html:source;
    if(!html||!hasTemplate(html))continue;
    // A section deck or standalone file is one document for all of its pages; each embedded slide is its own.
    const key=deck?page:path;
    let doc=parsed.get(key);
    if(!doc){doc=parseHtml(html);parsed.set(key,doc)}
    const found=readAppliedTemplate(doc,pageRootElement(doc,!!deck,index));
    if(found)return found;
  }
  return null;
}

type UpdateSlide=(doc:Document,page:string,embedded:boolean)=>boolean;

/** Run the update on every slide of one file that needs it; returns the new source, or the old one when nothing changed. */
function rewriteFile(text:string,filePages:string[],newPage:string,update:UpdateSlide) {
  let changed=false;
  if(readEmbeddedSlides(text)){
    const next=editEmbeddedSlides(text,slides=>{
      for(const page of filePages){
        const slide=slides[pageParts(page).index!];
        if(!slide||(page!==newPage&&!hasNumber(slide.html)))continue;
        const doc=parseHtml(slide.html);
        if(!update(doc,page,true))continue;
        slide.html=serializeHtml(doc);
        changed=true;
      }
    });
    return changed?next:text;
  }
  const doc=parseHtml(text);
  for(const page of filePages)changed=update(doc,page,false)||changed;
  return changed?serializeHtml(doc):text;
}

/**
 * A slide was just added. Give it the template of the closest slide that already has one, and bring
 * the "03 / 05" numbers on the other templated slides up to date. `pages` is the presentation order
 * including the new slide. Returns the changed file sources, or null when no slide uses a template.
 */
export function applyDeckTemplateToNewSlide(files:StudioFiles,pages:string[],newPage:string):NewSlideTemplate|null {
  if(pages.indexOf(newPage)<0)return null;
  const found=closestTemplate(files,pages,newPage);
  if(!found)return null;
  const {template,forceUniform}=found;
  const total=pages.length;
  const update:UpdateSlide=(doc,page,embedded)=>{
    const root=pageRootElement(doc,embedded,pageParts(page).index);
    const position=pages.indexOf(page);
    if(page!==newPage)return refreshTemplateNumber(root,position,total);
    applyTemplateToRoot(doc,root,template,position,total,forceUniform,page);
    return true;
  };
  const byFile=new Map<string,string[]>();
  for(const page of pages){
    const {path}=pageParts(page);
    byFile.set(path,[...(byFile.get(path)||[]),page]);
  }
  const changes:Record<string,string>={};
  for(const [path,filePages] of byFile){
    const text=files[path]?.text||'';
    if(!filePages.includes(newPage)&&!hasNumber(text))continue;
    const next=rewriteFile(text,filePages,newPage,update);
    if(next!==text)changes[path]=next;
  }
  return {template,changes};
}
