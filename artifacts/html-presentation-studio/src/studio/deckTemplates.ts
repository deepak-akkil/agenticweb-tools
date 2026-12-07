export type TemplateItemKind = 'logo'|'footer'|'number';
export type TemplateItemLayout = {x:number;y:number;size:number};
export type TemplateBackgroundFit = 'cover'|'contain'|'stretch'|'tile';

export type DeckTemplate = {
  id:string;
  name:string;
  headingFont:string;
  bodyFont:string;
  titleSize:number;
  bodySize:number;
  background:string;
  backgroundImage:string;
  backgroundFit:TemplateBackgroundFit;
  text:string;
  title:string;
  accent:string;
  muted:string;
  footerText:string;
  slideNumbers:boolean;
  logo:string;
  /** Position (% of the slide, top-left corner) and size (px on a 1280 × 720 slide) of each template item. */
  layout:Record<TemplateItemKind,TemplateItemLayout>;
};

export const DECK_TEMPLATES_FILE = '.studio/deck-templates.json';
export const DECK_TEMPLATES_STORAGE_KEY = 'html-presentation-studio:deck-templates:v1';
export const TEMPLATE_STAGE_WIDTH = 1280;
export const TEMPLATE_STAGE_HEIGHT = 720;
export const TEMPLATE_ITEM_KINDS:TemplateItemKind[] = ['logo','footer','number'];
export const TEMPLATE_BACKGROUND_FITS:{value:TemplateBackgroundFit;label:string}[] = [
  {value:'cover',label:'Fill the slide'},{value:'contain',label:'Fit inside'},
  {value:'stretch',label:'Stretch'},{value:'tile',label:'Tile'},
];
export const TEMPLATE_ITEM_SIZE_LIMITS:Record<TemplateItemKind,{min:number;max:number}> = {
  logo:{min:16,max:600},footer:{min:8,max:48},number:{min:8,max:48},
};
export const DEFAULT_TEMPLATE_LAYOUT:Record<TemplateItemKind,TemplateItemLayout> = {
  logo:{x:3,y:86,size:72},footer:{x:11,y:92,size:12},number:{x:90,y:92,size:12},
};
/** Background images are stored as data URLs inside the template, so they are kept small. */
export const MAX_BACKGROUND_DATA_URL_LENGTH = 6*1024*1024;

const DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[\da-z+/=]+$/i;

function cloneLayout(layout:Record<TemplateItemKind,TemplateItemLayout>) {
  return {logo:{...layout.logo},footer:{...layout.footer},number:{...layout.number}};
}

export const DEFAULT_DECK_TEMPLATE:DeckTemplate = {
  id:'',name:'',headingFont:'Arial',bodyFont:'Arial',titleSize:48,bodySize:22,
  background:'#ffffff',backgroundImage:'',backgroundFit:'cover',
  text:'#253047',title:'#17243b',accent:'#e6603e',muted:'#78818f',
  footerText:'',slideNumbers:false,logo:'',layout:cloneLayout(DEFAULT_TEMPLATE_LAYOUT),
};

const clampNumber = (raw:unknown,fallback:number,min:number,max:number)=>{
  const parsed=Number(raw);
  return Number.isFinite(parsed)?Math.min(max,Math.max(min,parsed)):fallback;
};
const round = (value:number)=>Math.round(value*100)/100;

/** The bounded, safe layout for one template item; missing or invalid values fall back to the defaults. */
export function templateItemLayout(template:{layout?:Partial<Record<TemplateItemKind,Partial<TemplateItemLayout>>>},kind:TemplateItemKind):TemplateItemLayout {
  const fallback=DEFAULT_TEMPLATE_LAYOUT[kind];
  const given=template.layout?.[kind];
  const limits=TEMPLATE_ITEM_SIZE_LIMITS[kind];
  return {
    x:round(clampNumber(given?.x,fallback.x,0,100)),
    y:round(clampNumber(given?.y,fallback.y,0,100)),
    size:round(clampNumber(given?.size,fallback.size,limits.min,limits.max)),
  };
}

export function templateItemEnabled(template:Pick<DeckTemplate,'logo'|'footerText'|'slideNumbers'>,kind:TemplateItemKind) {
  if(kind==='logo')return !!template.logo;
  if(kind==='footer')return !!template.footerText;
  return template.slideNumbers;
}

export function normalizeDeckTemplate(input:unknown):DeckTemplate|null {
  if(!input||typeof input!=='object')return null;
  const value=input as Partial<DeckTemplate>&{logoSize?:unknown};
  if(typeof value.name!=='string')return null;
  const suppliedId=typeof value.id==='string'?value.id.replace(/[^a-z0-9-]/gi,'').slice(0,64):'';
  const number=clampNumber;
  const text=(raw:unknown,fallback:string,max=240)=>typeof raw==='string'?raw.slice(0,max):fallback;
  const font=(raw:unknown,fallback:string)=>text(raw,fallback,120).replace(/[<>{};\u0000-\u001f]/g,'').trim()||fallback;
  const color=(raw:unknown,fallback:string)=>typeof raw==='string'&&/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(raw)?raw:fallback;
  const logo=typeof value.logo==='string'&&DATA_IMAGE.test(value.logo)
    ?value.logo.slice(0,8*1024*1024):'';
  const backgroundImage=typeof value.backgroundImage==='string'&&value.backgroundImage.length<=MAX_BACKGROUND_DATA_URL_LENGTH
    &&DATA_IMAGE.test(value.backgroundImage)?value.backgroundImage:'';
  const backgroundFit=TEMPLATE_BACKGROUND_FITS.some(item=>item.value===value.backgroundFit)
    ?value.backgroundFit as TemplateBackgroundFit:DEFAULT_DECK_TEMPLATE.backgroundFit;
  const name=text(value.name,'',80).trim();
  const id=suppliedId||`deck-${name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48)||'template'}`;
  const suppliedLayout=value.layout&&typeof value.layout==='object'?value.layout:{};
  const layoutFor=(kind:TemplateItemKind)=>{
    const given=(suppliedLayout as Partial<Record<TemplateItemKind,Partial<TemplateItemLayout>>>)[kind];
    const item=given&&typeof given==='object'?given:{};
    // Templates saved before items were separate stored the logo width as `logoSize`.
    const size=item.size??(kind==='logo'?value.logoSize as number|undefined:undefined);
    return templateItemLayout({layout:{[kind]:{...item,size}}},kind);
  };
  return {
    ...DEFAULT_DECK_TEMPLATE,id,name,
    headingFont:font(value.headingFont,DEFAULT_DECK_TEMPLATE.headingFont),
    bodyFont:font(value.bodyFont,DEFAULT_DECK_TEMPLATE.bodyFont),
    titleSize:number(value.titleSize,DEFAULT_DECK_TEMPLATE.titleSize,12,160),
    bodySize:number(value.bodySize,DEFAULT_DECK_TEMPLATE.bodySize,8,96),
    background:color(value.background,DEFAULT_DECK_TEMPLATE.background),
    backgroundImage,backgroundFit,
    text:color(value.text,DEFAULT_DECK_TEMPLATE.text),
    title:color(value.title,DEFAULT_DECK_TEMPLATE.title),
    accent:color(value.accent,DEFAULT_DECK_TEMPLATE.accent),
    muted:color(value.muted,DEFAULT_DECK_TEMPLATE.muted),
    footerText:text(value.footerText,'',240),
    slideNumbers:value.slideNumbers===true,logo,
    layout:{logo:layoutFor('logo'),footer:layoutFor('footer'),number:layoutFor('number')},
  };
}

export function parseDeckTemplateBundle(text:string):DeckTemplate[] {
  const parsed=JSON.parse(text) as unknown;
  const input=Array.isArray(parsed)?parsed:
    parsed&&typeof parsed==='object'&&Array.isArray((parsed as {templates?:unknown}).templates)
      ?(parsed as {templates:unknown[]}).templates:null;
  if(!input)throw new Error('Template JSON must contain a templates array.');
  return input.map(normalizeDeckTemplate).filter((item):item is DeckTemplate=>!!item&&!!item.name);
}

export function exportDeckTemplateBundle(templates:DeckTemplate[]) {
  return JSON.stringify({version:1,templates},null,2);
}

export function mergeDeckTemplates(...collections:DeckTemplate[][]):DeckTemplate[] {
  const byId=new Map<string,DeckTemplate>();
  for(const collection of collections)for(const template of collection){
    const normalized=normalizeDeckTemplate(template);
    if(normalized?.name)byId.set(normalized.id||normalized.name.toLocaleLowerCase(),normalized);
  }
  return [...byId.values()];
}

function cssFontStack(value:string) {
  return value.split(',').map(family=>
    `"${family.trim().replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/[\r\n]/g,' ')}"`
  ).join(', ');
}

/**
 * CSS declarations for one template item. Shared by the generated slide CSS and the
 * template-slide designer so the stage shows exactly what slides receive.
 */
export function templateItemDeclarations(template:DeckTemplate,kind:TemplateItemKind):[string,string][] {
  const {x,y,size}=templateItemLayout(template,kind);
  const common:[string,string][]=[
    ['position','absolute'],['z-index','20'],['box-sizing','border-box'],['margin','0'],['left',`${x}%`],['top',`${y}%`],
  ];
  if(kind==='logo')return [
    ...common,['display','block'],['width',`${size}px`],['height','auto'],['max-width',`calc(100% - ${x}%)`],['object-fit','contain'],
  ];
  if(kind==='footer')return [
    ...common,['max-width',`calc(100% - ${x}% - 12px)`],['color',template.muted],
    ['font',`${size}px/1.35 ${cssFontStack(template.bodyFont)}`],['overflow-wrap','anywhere'],
  ];
  return [
    ...common,['color',template.accent],['font',`700 ${size}px/1.35 ${cssFontStack(template.bodyFont)}`],['white-space','nowrap'],
  ];
}

const FIT_DECLARATIONS:Record<TemplateBackgroundFit,[string,string][]> = {
  cover:[['background-size','cover'],['background-position','center'],['background-repeat','no-repeat']],
  contain:[['background-size','contain'],['background-position','center'],['background-repeat','no-repeat']],
  stretch:[['background-size','100% 100%'],['background-position','center'],['background-repeat','no-repeat']],
  tile:[['background-size','auto'],['background-position','top left'],['background-repeat','repeat']],
};

export function templateBackgroundDeclarations(template:Pick<DeckTemplate,'backgroundImage'|'backgroundFit'>):[string,string][] {
  if(!template.backgroundImage.startsWith('data:image/'))return [];
  return [
    ['background-image',`url("${template.backgroundImage}")`],
    ...(FIT_DECLARATIONS[template.backgroundFit]||FIT_DECLARATIONS.cover),
  ];
}

let lastHashed:{value:string;hash:string}|null=null;
function contentHash(value:string) {
  if(lastHashed&&lastHashed.value===value)return lastHashed.hash;
  let hash=0x811c9dc5;
  for(let index=0;index<value.length;index++){hash^=value.charCodeAt(index);hash=Math.imul(hash,0x01000193)}
  const result=`${(hash>>>0).toString(36)}${value.length.toString(36)}`;
  lastHashed={value,hash:result};
  return result;
}

/**
 * Identifies one shared background-image rule. The image is stored once per document under this
 * key instead of being repeated in the CSS of every slide.
 */
export function templateImageKey(template:Pick<DeckTemplate,'backgroundImage'|'backgroundFit'>,forceUniform=false) {
  if(!template.backgroundImage.startsWith('data:image/'))return '';
  return `${contentHash(template.backgroundImage)}-${template.backgroundFit}${forceUniform?'-f':''}`;
}

export function templateImageCss(template:Pick<DeckTemplate,'backgroundImage'|'backgroundFit'>,forceUniform:boolean,key:string) {
  const important=forceUniform?' !important':'';
  const declarations=templateBackgroundDeclarations(template).map(([property,value])=>`${property}: ${value}${important}`).join('; ');
  return `[data-studio-template-root][data-studio-template-image-ref="${key}"] { ${declarations} }`;
}

export function deckTemplateCss(template:DeckTemplate,forceUniform=false,scopeId=template.id):string {
  const rootAttribute=`[data-studio-template-root="${scopeId}"]`;
  const root=forceUniform?`${rootAttribute}${rootAttribute}`:rootAttribute;
  const important=forceUniform?' !important':'';
  const font=cssFontStack;
  const items=TEMPLATE_ITEM_KINDS.map(kind=>
    `[data-studio-template-owned="${scopeId}"][data-studio-template-item="${kind}"] {\n${
      templateItemDeclarations(template,kind).map(([property,value])=>`  ${property}: ${value};`).join('\n')
    }\n}`
  ).join('\n');
  return `
${root} {
  background-color: ${template.background}${important};
  color: ${template.text}${important};
  font-family: ${font(template.bodyFont)}${important};
  position: relative;
  --studio-template-accent: ${template.accent};
  --studio-template-muted: ${template.muted};
}
${root} h1, ${root} h2, ${root} h3, ${root} h4, ${root} h5, ${root} h6 {
  color: ${template.title}${important};
  font-family: ${font(template.headingFont)}${important};
  font-size: ${template.titleSize}px${important};
}
${root} p, ${root} li, ${root} blockquote {
  color: ${template.text}${important};
  font-family: ${font(template.bodyFont)}${important};
  font-size: ${template.bodySize}px${important};
}
${items}
`.trim();
}

export function slideNumber(index:number,total:number) {
  return `${String(index+1).padStart(2,'0')} / ${String(total).padStart(2,'0')}`;
}

export function projectTemplateFile(templates:DeckTemplate[]) {
  const text=exportDeckTemplateBundle(templates);
  return {path:DECK_TEMPLATES_FILE,text,blob:new Blob([text],{type:'application/json'})};
}

/** Remove only the presentation-studio properties controlled by a template. */
export function resetLocalTemplateStyles(root:HTMLElement) {
  const backgroundParts=['background-image','background-position','background-size','background-repeat','background-origin','background-clip','background-attachment','background-blend-mode'];
  const elements=[root,...Array.from(root.querySelectorAll<HTMLElement>('*'))];
  for(const element of elements){
    const preserved=backgroundParts.map(property=>({
      property,value:element.style.getPropertyValue(property),priority:element.style.getPropertyPriority(property),
    })).filter(item=>item.value);
    for(const property of ['font-family','font-size','color','background-color','background'])element.style.removeProperty(property);
    for(const item of preserved)element.style.setProperty(item.property,item.value,item.priority);
  }
}

const ITEM_TAG:Record<TemplateItemKind,string> = {logo:'img',footer:'div',number:'div'};

/** Create, update or remove one independent template item as a direct child of the slide root. */
function syncTemplateItem(
  doc:Document,root:HTMLElement,template:DeckTemplate,scopeId:string,kind:TemplateItemKind,pageIndex:number,total:number,
) {
  const existing=Array.from(root.querySelectorAll<HTMLElement>(
    `[data-studio-template-owned="${scopeId}"][data-studio-template-item="${kind}"]`));
  existing.slice(1).forEach(element=>element.remove());
  let element=existing[0]||null;
  if(!templateItemEnabled(template,kind)){element?.remove();return}
  if(!element){
    element=doc.createElement(ITEM_TAG[kind]);
    element.dataset.studioTemplateOwned=scopeId;
    element.dataset.studioTemplateId=template.id;
    element.dataset.studioTemplateItem=kind;
    root.append(element);
  }
  if(kind==='logo'){
    if(element.getAttribute('src')!==template.logo)element.setAttribute('src',template.logo);
    element.setAttribute('alt','');
  }else if(kind==='footer')element.textContent=template.footerText;
  else{
    element.dataset.studioTemplateNumber='true';
    element.textContent=slideNumber(pageIndex,total);
  }
}

/** Drop shared background rules that no slide in the document references any more. */
export function pruneTemplateImageStyles(doc:Document) {
  doc.querySelectorAll('style[data-studio-template-image]').forEach(style=>{
    const key=style.getAttribute('data-studio-template-image')||'';
    if(!doc.querySelector(`[data-studio-template-image-ref="${key}"]`))style.remove();
  });
}

export function applyTemplateToRoot(
  doc:Document,root:HTMLElement,template:DeckTemplate,pageIndex:number,total:number,forceUniform=false,pageKey='',
) {
  const previousScope=root.getAttribute('data-studio-template-root');
  const previousImage=root.getAttribute('data-studio-template-image-ref');
  const hash=pageKey?Array.from(pageKey).reduce((value,char)=>((value*31+char.charCodeAt(0))>>>0),7).toString(36):'default';
  const scopeId=`${template.id}-${hash}`;
  if(forceUniform)resetLocalTemplateStyles(root);
  if(previousScope&&previousScope!==scopeId){
    root.querySelectorAll(`[data-studio-template-owned="${previousScope}"]`).forEach(element=>element.remove());
  }
  root.setAttribute('data-studio-template-root',scopeId);
  root.setAttribute('data-studio-template-id',template.id);

  const imageKey=templateImageKey(template,forceUniform);
  if(imageKey){
    root.setAttribute('data-studio-template-image-ref',imageKey);
    if(!doc.head.querySelector(`style[data-studio-template-image="${imageKey}"]`)){
      const imageStyle=doc.createElement('style');
      imageStyle.dataset.studioTemplateImage=imageKey;
      imageStyle.textContent=templateImageCss(template,forceUniform,imageKey);
      doc.head.append(imageStyle);
    }
  }else if(previousImage)root.removeAttribute('data-studio-template-image-ref');

  const styleSelector=`style[data-studio-template-style="${scopeId}"]`;
  let style=doc.head.querySelector<HTMLStyleElement>(styleSelector);
  if(!style){style=doc.createElement('style');doc.head.append(style)}
  style.dataset.studioTemplateStyle=scopeId;
  // The images are stored once (logo on each slide, background once per document), not repeated here.
  const {logo,backgroundImage,...settings}=template;
  style.dataset.studioTemplateConfig=JSON.stringify({...settings,logo:logo?'embedded':'',backgroundImage:backgroundImage?'embedded':''});
  style.textContent=deckTemplateCss(template,forceUniform,scopeId);

  // Earlier versions placed logo, footer text and number inside one combined container.
  root.querySelectorAll('[data-studio-template-owned]:not([data-studio-template-item])').forEach(element=>element.remove());
  for(const kind of TEMPLATE_ITEM_KINDS)syncTemplateItem(doc,root,template,scopeId,kind,pageIndex,total);

  if(previousScope&&previousScope!==scopeId
    &&!doc.querySelector(`[data-studio-template-root="${previousScope}"]`)){
    doc.querySelector(`style[data-studio-template-style="${previousScope}"]`)?.remove();
  }
  if(imageKey||previousImage)pruneTemplateImageStyles(doc);
}

export type AppliedDeckTemplate = {template:DeckTemplate;forceUniform:boolean};

const attributeMatch = (elements:ArrayLike<Element>,name:string,value:string)=>
  Array.from(elements).find(element=>element.getAttribute(name)===value);

/**
 * Rebuilds the template applyTemplateToRoot gave a slide from the slide itself, so a new slide can
 * match it. Everything is validated again because the slide may come from an imported file.
 */
export function readAppliedTemplate(doc:Document,root:HTMLElement):AppliedDeckTemplate|null {
  const scopeId=root.getAttribute('data-studio-template-root');
  if(!scopeId)return null;
  const style=attributeMatch(doc.head.querySelectorAll('style[data-studio-template-style]'),'data-studio-template-style',scopeId);
  const stored=style?.getAttribute('data-studio-template-config');
  if(!style||!stored)return null;
  let config:unknown;
  try{config=JSON.parse(stored)}catch{return null}
  if(!config||typeof config!=='object')return null;
  const logo=attributeMatch(
    root.querySelectorAll('[data-studio-template-owned][data-studio-template-item="logo"]'),'data-studio-template-owned',scopeId,
  )?.getAttribute('src')||'';
  const imageKey=root.getAttribute('data-studio-template-image-ref')||'';
  const imageCss=imageKey
    ?attributeMatch(doc.head.querySelectorAll('style[data-studio-template-image]'),'data-studio-template-image',imageKey)?.textContent||''
    :'';
  const backgroundImage=/url\("(data:image\/[^"]+)"\)/.exec(imageCss)?.[1]||'';
  const template=normalizeDeckTemplate({...config,logo,backgroundImage});
  // Only a forced-uniform application writes !important rules.
  return template?{template,forceUniform:(style.textContent||'').includes('!important')}:null;
}

/** Rewrite the slide number a template placed on a slide. Returns whether the text changed. */
export function refreshTemplateNumber(root:HTMLElement,pageIndex:number,total:number) {
  const text=slideNumber(pageIndex,total);
  let changed=false;
  root.querySelectorAll('[data-studio-template-owned][data-studio-template-item="number"]').forEach(element=>{
    if(element.textContent!==text){element.textContent=text;changed=true}
  });
  return changed;
}

export function removeTemplateFromRoot(doc:Document,root:HTMLElement,templateId:string) {
  root.querySelectorAll(`[data-studio-template-id="${templateId}"]`).forEach(element=>element.remove());
  if(root.getAttribute('data-studio-template-id')!==templateId)return;
  const scopeId=root.getAttribute('data-studio-template-root');
  root.removeAttribute('data-studio-template-root');
  root.removeAttribute('data-studio-template-id');
  const hadImage=root.hasAttribute('data-studio-template-image-ref');
  root.removeAttribute('data-studio-template-image-ref');
  if(scopeId&&!doc.querySelector(`[data-studio-template-root="${scopeId}"]`))
    doc.querySelector(`style[data-studio-template-style="${scopeId}"]`)?.remove();
  if(hadImage)pruneTemplateImageStyles(doc);
}
