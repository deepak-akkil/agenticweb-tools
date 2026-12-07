import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { collectEmbeddedImages, editEmbeddedSlides, parseEmbeddedSlides, readEmbeddedSlides, replaceEmbeddedHtml } from './embeddedSlides';
import { buildStandaloneHtml } from './standaloneExport';
import { injectEffectsIntoSource } from './effectsRuntime';
import { addMissingImage, collectMissingImages, renameImageAsset, repairImageReferences, repairImageReferencesBatch } from './mediaRepair';
import { canEditText, directTextSegments, replaceTextSegment, type DirectTextSegment } from './textEditing';
import { applyStylePatch, cssPropertyName, sizeCapReleases } from './styling';
import { getColumnControls } from './columnControls';
import type { DesignToolsApi } from './designToolsApi';
import { isRichTextElement, normalizeRichHtml } from './richTextDesign';
import { remapDesignGroupIdentity } from './designCanvas';
import { placementOutsideFooter } from './insertionPoint';
import { flushDesignBridge } from './designBridgeFlush';
import { reorderLayout, type ReorderTarget } from './layoutReorder';
import { canReorderSlides, moveSlideInOrder, type SlideDropPlacement } from './slideReorder';
import type { ColumnContext } from './columns';
import {
  bindClipboardResources, canContainObject, isCapturePath, normalizeSelectionPaths, rebaseCssUrls, rebaseLocalUrl,
  rebaseSrcset, remapIdReferences, resolveClipboardResourcePath, type ClipboardAction, type ClipboardResourceBinding,
} from './objectClipboard';
import {
  buildPreview, declareUtf8, getAtPath, getPages, isText, MOTION_CSS,
  normalizePath, pageParts, pageRootElement, parseHtml, pathOf, resolvePath, serializeHtml, slideElements,
  type StudioFile, type StudioFiles,
} from './preview';
import {
  caseCollisions, createImportBudget, decodeText, encodeUrlPath, isCompressedMedia, isUnsafeEntryPath,
  launcherPath, mimeForPath, orderManifestPath, urlPathCandidates,
} from './projectFiles';
import { applyDeckTemplateToNewSlide } from './newSlideTemplate';

type Selected = { path: number[]; tag: string; text: string; textEditable: boolean; textSegments?:DirectTextSegment[]; isSlide?: boolean; styles: Record<string,string>; inlineStyles?: Record<string,string> };
export type CanvasContextMenu = { x: number; y: number; canParent: boolean; hasSelection: boolean; isSlide: boolean; groupCount: number; orderTargets: ReorderTarget[] };
type Project = { files: StudioFiles; page: string | null; order: string[]; imageRepairs?:Record<string,Blob> };
type History = { current: Project; past: Project[]; future: Project[] };
type LiveDraft = {page:string;path:number[];text?:string;segments?:Record<string,string>;styles:Record<string,string>};
type ObjectComputedSnapshot = { path:number[]; declarations:Record<string,string>[]; complete:boolean };
type ObjectClipboardItem = { html:string; portableHtml:string|null; snapshotComplete:boolean; sourcePage:string; sourcePath:number[]; resources:ClipboardResourceBinding[] };
type ObjectClipboard = { items:ObjectClipboardItem[]; count:number; pasteCount:number; cut:boolean };
type PendingClipboardSnapshot = { requestId:string; action:ClipboardAction; page:string; paths:number[][] };
const initial: Project = { files: {}, page:null, order:[] };
const animationNames = ['fade','slide','zoom','pop','pulse','spin'];
const transitionNames = ['none','fade','slide','zoom'];
const extensions: Record<string,string> = {
  'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/svg+xml':'svg',
  'video/mp4':'mp4','video/webm':'webm','video/ogg':'ogv',
  'audio/mpeg':'mp3','audio/wav':'wav','audio/ogg':'ogg','audio/webm':'webm',
};
const htmlFile = (path: string, text: string): StudioFile => ({path,text,blob:new Blob([text],{type:'text/html'})});
function dataURL(blob:Blob):Promise<string>{
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
function editFile(files: StudioFiles, path: string, edit: (doc: Document)=>void, slideIndex?:number|null) {
  const original=files[path].text || '';
  const embedded=slideIndex!=null ? readEmbeddedSlides(original) : null;
  const doc = parseHtml(embedded ? embedded.slides[slideIndex!].html : original);
  edit(doc);
  // The file is saved as UTF-8 from here on, whatever encoding it was imported in.
  if(!embedded)declareUtf8(doc);
  const text=embedded?replaceEmbeddedHtml(original,slideIndex!,serializeHtml(doc)):serializeHtml(doc);
  return {...files,[path]:htmlFile(path,text)};
}
const ownsFile=(files:StudioFiles,path:string)=>Object.prototype.hasOwnProperty.call(files,path);
/** Styles reported by the preview. Its page is imported content, so only plain strings of a sane size are kept. */
function readStyleRecord(value:unknown):Record<string,string> {
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  const styles:Record<string,string>={};
  for(const [key,item] of Object.entries(value as Record<string,unknown>).slice(0,400))
    if(typeof item==='string'&&item.length<=8192)styles[key]=item;
  return styles;
}
function readTextSegments(value:unknown):DirectTextSegment[] {
  if(!Array.isArray(value))return [];
  return value.slice(0,500).filter((item):item is DirectTextSegment=>!!item&&typeof item==='object'
    &&Number.isInteger((item as DirectTextSegment).index)&&(item as DirectTextSegment).index>=0
    &&typeof (item as DirectTextSegment).text==='string')
    .map(item=>({index:item.index,text:item.text}));
}
function mergeChangedFiles(latest:StudioFiles,baseline:StudioFiles,edited:StudioFiles) {
  const files={...latest};
  for(const path of new Set([...Object.keys(baseline),...Object.keys(edited)])){
    if(baseline[path]===edited[path])continue;
    if(edited[path])files[path]=edited[path];
    else delete files[path];
  }
  return files;
}
function sourceInlineStyles(files:StudioFiles,page:string,elementPath:number[]) {
  const {path,index}=pageParts(page), original=files[path]?.text||'';
  const embedded=index!==null?readEmbeddedSlides(original):null;
  const doc=parseHtml(embedded?embedded.slides[index!].html:original);
  const element=getAtPath(doc,elementPath) as HTMLElement|null;
  if(!element?.style)return {};
  return Object.fromEntries(Array.from({length:element.style.length},(_,i)=>{
    const name=element.style.item(i);
    return [name,element.style.getPropertyValue(name)+(element.style.getPropertyPriority(name)?' !important':'')];
  }));
}
function sourceObjectsLocked(files:StudioFiles,page:string,paths:number[][]) {
  const {path,index}=pageParts(page),original=files[path]?.text||'';
  const embedded=index!==null?readEmbeddedSlides(original):null;
  const doc=parseHtml(embedded?embedded.slides[index!].html:original);
  return paths.some(path=>!!getAtPath(doc,path)?.closest('[data-studio-locked="true"]'));
}
/** Every page in presentation order; pages missing from the saved order follow at the end. */
function orderedPages(project:Project){
  const actual=getPages(project.files);
  return [...project.order.filter(page=>actual.includes(page)),...actual.filter(page=>!project.order.includes(page))];
}
function embeddedOrder(project:Project,files:StudioFiles,path:string){
  const next=getPages(files).filter(page=>pageParts(page).path===path);
  const order=project.order.filter(page=>pageParts(page).path!==path);
  const at=project.order.findIndex(page=>pageParts(page).path===path);
  order.splice(at<0?order.length:at,0,...next);
  return order;
}
/**
 * The saved order after a slide was added to (delta 1, after `at`) or removed from (delta -1, at `at`) a file whose
 * slides are sections. Pages are named by position, so later sections of that file are renumbered and every other
 * page keeps its place.
 */
function sectionOrder(project:Project,files:StudioFiles,path:string,at:number,delta:1|-1){
  const actual=getPages(files);
  const shifted=project.order.flatMap(page=>{
    const parts=pageParts(page);
    if(parts.path!==path||parts.index===null)return [page];
    if(delta===1)return parts.index>at?[`${path}::${parts.index+1}`]:parts.index===at?[page,`${path}::${at+1}`]:[page];
    return parts.index===at?[]:[parts.index>at?`${path}::${parts.index-1}`:page];
  });
  return [...shifted.filter(page=>actual.includes(page)),...actual.filter(page=>!shifted.includes(page))];
}
function ensureMotion(doc: Document) {
  if (!doc.querySelector('style[data-studio-motion]')) {
    const style = doc.createElement('style');
    style.dataset.studioMotion = 'true';
    style.textContent = MOTION_CSS;
    doc.head.append(style);
  }
}
function uniqueName(files: StudioFiles, prefix: string, ext: string) {
  let n=1, path = `${prefix}.${ext}`;
  while (ownsFile(files,path)) path = `${prefix}-${++n}.${ext}`;
  return path;
}
/** The URL that reaches one project file from another; encoded, so a name with a space, # or ? still resolves. */
function relativePath(from: string, to: string) {
  const source=from.split('/').slice(0,-1);
  const target=to.split('/');
  while(source.length && target.length && source[0]===target[0]) {source.shift();target.shift()}
  return encodeUrlPath([...source.map(()=> '..'),...target].join('/'));
}
function activeContainer(doc: Document, index: number|null) {
  return (index === null ? doc.body : slideElements(doc)[index] || doc.body) as HTMLElement;
}
function within(root:Element, element:Element) { return root===element || root.contains(element); }
function isBridgeOverlay(element:Element) {
  return !!element.closest('[data-studio-bridge],[data-studio-outline],[data-studio-handle],[data-studio-marquee],[data-studio-group-outline]');
}
function applyComputedSnapshot(clone:Element,declarations:Record<string,string>[]) {
  const elements=[clone,...Array.from(clone.querySelectorAll('*'))];
  if(declarations.length>elements.length)return false;
  elements.forEach((element,index)=>{
    const style=(element as HTMLElement).style;
    for(const [property,value] of Object.entries(declarations[index])){
      if(/url\s*\(/i.test(value))continue;
      style.setProperty(property,value,'important');
    }
  });
  return true;
}
function rebaseElementReferences(root:Element,fromPath:string,toPath:string) {
  const elements=[root,...Array.from(root.querySelectorAll('*'))];
  for(const element of elements){
    for(const attribute of Array.from(element.attributes)){
      const name=attribute.name.toLowerCase();
      if(['src','poster','href','xlink:href'].includes(name)){
        if(attribute.value && !attribute.value.startsWith('#'))
          element.setAttribute(attribute.name,rebaseLocalUrl(attribute.value,fromPath,toPath));
      }else if(name==='srcset'){
        element.setAttribute(attribute.name,rebaseSrcset(attribute.value,fromPath,toPath));
      }else if(name==='style'){
        element.setAttribute(attribute.name,rebaseCssUrls(attribute.value,fromPath,toPath));
      }
    }
    if(element.tagName==='STYLE')element.textContent=rebaseCssUrls(element.textContent||'',fromPath,toPath);
  }
}
function remapClonedIds(doc:Document,roots:Element[]) {
  const existing=new Set(Array.from(doc.querySelectorAll('[id]'),element=>element.id));
  const elements=roots.flatMap(root=>[root,...Array.from(root.querySelectorAll('*'))]);
  const ids=new Map<string,string>();
  let suffix=1;
  for(const element of elements){
    const old=element.getAttribute('id');
    if(!old)continue;
    let next=`studio-object-${suffix++}`;
    while(existing.has(next))next=`studio-object-${suffix++}`;
    existing.add(next);
    if(!ids.has(old))ids.set(old,next);
    element.setAttribute('id',next);
  }
  const listAttributes=new Set(['aria-labelledby','aria-describedby','aria-controls','aria-owns','aria-flowto','headers','for','list']);
  for(const element of elements){
    for(const attribute of Array.from(element.attributes)){
      if(attribute.name==='data-studio-group'){
        const identity=remapDesignGroupIdentity(attribute.value,ids);
        if(identity)element.setAttribute(attribute.name,identity);
        else element.removeAttribute(attribute.name);
        continue;
      }
      let value=remapIdReferences(attribute.value,ids);
      if(listAttributes.has(attribute.name.toLowerCase()))value=value.split(/\s+/).map(id=>ids.get(id)||id).join(' ');
      if(/^(?:begin|end)$/i.test(attribute.name))value=value.replace(/\b([A-Za-z_][\w:.-]*)\./g,(match,id)=>ids.has(id)?`${ids.get(id)}.`:match);
      if(value!==attribute.value)element.setAttribute(attribute.name,value);
    }
    if(element.tagName==='STYLE')element.textContent=remapIdReferences(element.textContent||'',ids);
  }
}
function elementForMarkup(doc:Document,html:string):Element|null {
  const template=doc.createElement('template');
  template.innerHTML=html;
  return template.content.firstElementChild;
}
function prepareClipboardMarkup(item:ObjectClipboardItem,project:Project) {
  const sourcePath=pageParts(item.sourcePage).path;
  let html=item.sourcePage===project.page?item.html:item.portableHtml||item.html;
  const missing:string[]=[];
  const replacements=Object.create(null) as Record<string,string>;
  for(const binding of item.resources){
    const resolution=resolveClipboardResourcePath(binding,project.files,project.imageRepairs);
    if(resolution.blocked)throw new Error(`Copied image asset "${binding.originalPath}" is no longer available under its original identity. Restore the asset or undo the change, then paste again.`);
    if(!resolution.path){if(resolution.missing)missing.push(binding.originalPath);continue}
    replacements[binding.originalPath]=resolution.path;
  }
  if(Object.keys(replacements).length){
    const temporary={...project.files,[sourcePath]:htmlFile(sourcePath,html)};
    const rewritten=repairImageReferencesBatch(temporary,replacements);
    html=rewritten[sourcePath]?.text||html;
  }
  return {html,missing};
}
function readObjectComputedSnapshots(value:unknown,paths:number[][]):ObjectComputedSnapshot[]|null {
  if(!Array.isArray(value)||value.length!==paths.length||value.length>500)return null;
  const snapshots:ObjectComputedSnapshot[]=[];
  for(let index=0;index<value.length;index++){
    const item=value[index] as {path?:unknown;declarations?:unknown;complete?:unknown};
    const itemPath=item.path as number[];
    if(!isCapturePath(itemPath)||itemPath.join('.')!==paths[index].join('.')
      ||!Array.isArray(item.declarations)||item.declarations.length>5000||typeof item.complete!=='boolean')return null;
    const declarations:Record<string,string>[]=[];
    for(const declaration of item.declarations){
      if(!declaration||typeof declaration!=='object'||Array.isArray(declaration))return null;
      const styles:Record<string,string>={};
      for(const [property,propertyValue] of Object.entries(declaration as Record<string,unknown>)){
        if(!/^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/i.test(property)||typeof propertyValue!=='string'
          ||propertyValue.length>4096||/url\s*\(/i.test(propertyValue))continue;
        styles[property]=propertyValue;
      }
      declarations.push(styles);
    }
    snapshots.push({path:itemPath,declarations,complete:item.complete});
  }
  return snapshots;
}
function getTransitionFrom(project: Project) {
  if (!project.page) return 'none';
  const {path,index} = pageParts(project.page);
  const source=project.files[path]?.text || '';
  const doc = parseHtml((index!=null?readEmbeddedSlides(source)?.slides[index]?.html:null)||source);
  return activeContainer(doc,index).getAttribute('data-studio-transition') || 'none';
}

export function usePresentationStudio() {
  const [history,setHistoryState] = useState<History>({current:initial,past:[],future:[]});
  // Bridge events and multiple design operations can arrive before React renders.
  // Advance this authoritative history synchronously; the UI follows its snapshot.
  const historyRef=useRef(history);
  const setHistory=useCallback((update:History|((previous:History)=>History))=>{
    const next=typeof update==='function'?update(historyRef.current):update;
    historyRef.current=next;
    setHistoryState(next);
  },[]);
  const [selected,setSelected] = useState<Selected|null>(null);
  const [selectedGroup,setSelectedGroup] = useState<number[][]>([]);
  const [contextMenu,setContextMenu] = useState<CanvasContextMenu|null>(null);
  const [selectionTool,setSelectionToolState] = useState<'move'|'marquee'>('move');
  const [columnContext,setColumnContext] = useState<ColumnContext|null>(null);
  const [preview,setPreview] = useState({html:'',version:0});
  const [previewLoading,setPreviewLoading] = useState(false);
  const [previewRefresh,setPreviewRefresh] = useState(0);
  const previewHtml=preview.html;
  const [status,setStatus] = useState('Start with a blank slide or open an HTML presentation.');
  const [exportWarning,setExportWarning] = useState<string[]>([]);
  const [mode,setModeState] = useState<'edit'|'present'>('edit');
  const previewRef = useRef<HTMLIFrameElement>(null);
  const liveEditsRef = useRef(new WeakSet<StudioFiles>());
  const liveDraftRef = useRef<LiveDraft|null>(null);
  const objectClipboardRef = useRef<ObjectClipboard|null>(null);
  const clipboardActionRef = useRef<(action:ClipboardAction)=>void>(()=>{});
  const executeClipboardRef = useRef<(action:ClipboardAction,snapshots:ObjectComputedSnapshot[],paths:number[][])=>void>(()=>{});
  const clipboardRequestRef = useRef<PendingClipboardSnapshot|null>(null);
  const clipboardRequestSequenceRef = useRef(0);
  const [clipboardCount,setClipboardCount] = useState(0);
  const previewSourceRef = useRef<{files:StudioFiles|null;page:string|null;mode:string;ready:boolean;html:string}>({
    files:null,page:null,mode:'edit',ready:false,html:'',
  });
  // What the shown preview computed for the element new objects are inserted into.
  const containerPositionRef = useRef<{page:string|null;position:string}|null>(null);
  const presentMessageRef = useRef<(data:{type:string;key?:unknown;href?:unknown;index?:unknown;step?:unknown;count?:unknown})=>void>(()=>{});
  const navigationRef = useRef({version:-1,count:0});
  // The files as last imported or exported: anything else with history behind it is unsaved work.
  const savedFilesRef = useRef<StudioFiles|null>(null);
  const {current} = history;
  const activePage = current.page;
  const pages = useMemo(()=>orderedPages(current),[current]);
  const pageTitle=(page:string)=>{
    const {path,index}=pageParts(page);
    return (index!==null?readEmbeddedSlides(current.files[path]?.text||'')?.slides[index]?.title:null)
      || path.split('/').pop()?.replace(/\.html?$/i,'') || path;
  };

  const commit = useCallback((change:(project:Project)=>Project) => {
    setHistory(previous => {
      const next=change(previous.current);
      if (next===previous.current) return previous;
      // Large single-file decks contain image data; cap full-document undo snapshots.
      const limit=Object.values(previous.current.files).some(file=>(file.text?.length||0)>10*1024*1024)?9:49;
      return {current:next,past:[...previous.past.slice(-limit),previous.current],future:[]};
    });
  },[]);
  const applyLiveDraft=useCallback((project:Project,draft:LiveDraft)=>{
    const {path,index}=pageParts(draft.page);
    if(!project.files[path])return project;
    let changed=false;
    const files=editFile(project.files,path,doc=>{
      const element=getAtPath(doc,draft.path) as HTMLElement|null;
      if(!element)return;
      const beforeStyle=element.style.cssText, beforeText=element.textContent;
      if(draft.text!==undefined&&canEditText(element))element.textContent=draft.text;
      for(const [index,text] of Object.entries(draft.segments||{}))replaceTextSegment(element,Number(index),text);
      applyStylePatch(element,draft.styles);
      changed=beforeStyle!==element.style.cssText||beforeText!==element.textContent;
    },index);
    if(!changed)return project;
    const displayed=previewSourceRef.current;
    if(displayed.ready && displayed.page===draft.page && displayed.mode==='edit'
      && (displayed.files===project.files || liveEditsRef.current.has(project.files)))liveEditsRef.current.add(files);
    return {...project,files};
  },[]);
  const flushLiveDraft=useCallback(()=>{
    const draft=liveDraftRef.current;
    liveDraftRef.current=null;
    if(draft)commit(project=>applyLiveDraft(project,draft));
  },[applyLiveDraft,commit]);
  const commitLivePreviewEdit=useCallback((edit:(doc:Document)=>boolean)=>{
    if(!activePage)return;
    const {path,index}=pageParts(activePage);
    commit(project=>{
      let accepted=false;
      const files=editFile(project.files,path,doc=>{accepted=edit(doc)},index);
      if(!accepted)return project;
      const displayed=previewSourceRef.current;
      if(displayed.ready&&displayed.page===activePage&&displayed.mode==='edit'
        &&(displayed.files===project.files||liveEditsRef.current.has(project.files)))liveEditsRef.current.add(files);
      return {...project,files};
    });
  },[activePage,commit]);
  const changeHistory=useCallback((action:'undo'|'redo')=>{
    flushLiveDraft();
    setHistory(previous=>{
      if(action==='undo'){
        if(!previous.past.length)return previous;
        const past=[...previous.past],current=past.pop()!;
        return {past,current,future:[previous.current,...previous.future]};
      }
      if(!previous.future.length)return previous;
      const [current,...future]=previous.future;
      return {current,future,past:[...previous.past,previous.current]};
    });
    setSelected(null);
    setSelectedGroup([]);
    setColumnContext(null);
    setContextMenu(null);
    // Live patches can change the DOM without changing srcdoc. Even an undo
    // back to the identical source must recreate the frame from saved content.
    liveEditsRef.current=new WeakSet<StudioFiles>();
    setPreviewRefresh(value=>value+1);
  },[flushLiveDraft]);
  const exportSnapshot=()=>{
    const project=historyRef.current.current;
    const draft=liveDraftRef.current;
    liveDraftRef.current=null;
    if(!draft)return project;
    const snapshot=applyLiveDraft(project,draft);
    commit(latest=>latest===project?snapshot:applyLiveDraft(latest,draft));
    return snapshot;
  };
  const flushCanvas=async()=>{
    if(mode==='edit'&&activePage&&previewSourceRef.current.ready)await flushDesignBridge(previewRef.current);
  };
  const setMode=(next:'edit'|'present')=>{
    if(next===mode)return;
    if(next==='edit'){setModeState(next);return}
    void flushCanvas().then(()=>{flushLiveDraft();setModeState(next)})
      .catch(error=>setStatus(error instanceof Error?error.message:String(error)));
  };
  const clearObjectClipboard=()=>{
    objectClipboardRef.current=null;
    clipboardRequestRef.current=null;
    setClipboardCount(0);
  };
  useEffect(()=>{if(mode==='present')flushLiveDraft()},[mode,flushLiveDraft]);
  useEffect(()=>{
    clipboardRequestRef.current=null;
    setSelectedGroup([]);setSelectionToolState('move');setColumnContext(null);setContextMenu(null);
  },[activePage,mode]);
  useEffect(()=>{
    let cancelled=false;
    if (!activePage) { setPreviewLoading(false);setPreview(previous=>({...previous,html:''})); return; }
    const displayed=previewSourceRef.current;
    if(mode==='edit' && displayed.ready && displayed.page===activePage && displayed.mode===mode && liveEditsRef.current.has(current.files)){
      liveEditsRef.current.delete(current.files);
      displayed.files=current.files;
      setPreviewLoading(false);
      return;
    }
    displayed.ready=false;
    setPreviewLoading(true);
    buildPreview(current.files,activePage,mode,selected?.path || null).then(html=>{
      if(!cancelled){
        previewSourceRef.current={files:current.files,page:activePage,mode,ready:false,html};
        setPreview(previous=>({html,version:previous.version+1}));
        setPreviewLoading(false);
      }
    }).catch(error=>{ if(!cancelled){setPreviewLoading(false);setStatus(`Preview error: ${String(error)}`);} });
    return ()=>{cancelled=true};
  },[current.files,activePage,mode,previewRefresh]); // Selection alone does not need a full reload.
  const onPreviewLoad=(version:number)=>{
    if(version!==preview.version||previewLoading)return;
    previewSourceRef.current.ready=true;
    previewRef.current?.contentWindow?.postMessage({__studioTool:true,tool:selectionTool},'*');
    previewRef.current?.contentWindow?.postMessage({__studioClipboardState:true,canPaste:mode==='edit'&&clipboardCount>0},'*');
    if(selectedGroup.length>1)previewRef.current?.contentWindow?.postMessage({__studioGroup:true,paths:selectedGroup},'*');
    let snapping=true;
    try{snapping=localStorage.getItem('studio-design-smart-snap')!=='false'}catch{/* Storage can be unavailable. */}
    previewRef.current?.contentWindow?.postMessage({__studioDesignCommand:{command:'snap',enabled:snapping}},'*');
  };
  useEffect(()=>{
    previewRef.current?.contentWindow?.postMessage({__studioClipboardState:true,canPaste:mode==='edit'&&clipboardCount>0},'*');
  },[clipboardCount,mode,preview.version]);
  const setSelectionTool=(tool:'move'|'marquee')=>{
    flushLiveDraft();
    setSelectionToolState(tool);
    previewRef.current?.contentWindow?.postMessage({__studioTool:true,tool},'*');
  };
  const clearSelection=()=>{
    if(mode!=='edit')return;
    flushLiveDraft();
    setSelected(null);
    setSelectedGroup([]);
    setColumnContext(null);
    setContextMenu(null);
    previewRef.current?.contentWindow?.postMessage({__studioClear:true},'*');
  };
  const closeContextMenu=()=>setContextMenu(null);
  const selectFromContext=(action:'selectSlide'|'selectParent')=>{
    flushLiveDraft();
    setContextMenu(null);
    previewRef.current?.contentWindow?.postMessage({__studioContextAction:true,action},'*');
  };
  const reorderFromContext=(target:ReorderTarget,direction:-1|1)=>{
    if(mode!=='edit'||!activePage||!contextMenu?.orderTargets.includes(target))return;
    // Save drafts before changing child-index paths; otherwise a later blur
    // could apply the old element's draft to its new sibling.
    const snapshot=exportSnapshot();
    const {path,index}=pageParts(activePage);
    let result:{changed:boolean;error?:string}={changed:false};
    const files=editFile(snapshot.files,path,doc=>{
      result=reorderLayout(doc,target.path,target.kind,direction);
    },index);
    if(!result.changed){setContextMenu(null);setStatus(result.error||'This item is already at the edge of its layout.');return}
    commit(project=>{
      if(project.files===snapshot.files)return {...project,files};
      let changed=false;
      const latestFiles=editFile(project.files,path,doc=>{
        changed=reorderLayout(doc,target.path,target.kind,direction).changed;
      },index);
      return changed?{...project,files:latestFiles}:project;
    });
    setSelected(null);setSelectedGroup([]);setColumnContext(null);setContextMenu(null);
    const label=target.kind==='row'?(direction<0?'up':'down'):target.kind==='column'?(direction<0?'left':'right'):(direction<0?'earlier':'later');
    setStatus(`Moved ${target.label.toLowerCase()} ${label}. Undo restores its previous order.`);
  };

  async function readEntries(entries: {path:string;blob:Blob}[]) {
    if (!entries.length) throw new Error('No files were selected.');
    const files:StudioFiles={};
    const budget=createImportBudget();
    const notes:string[]=[];
    let embeddedSlideCount=0, unpackedImages=0;
    for (const entry of entries) {
      if (isUnsafeEntryPath(entry.path)) throw new Error(`Unsafe file path: ${entry.path}`);
      const path=normalizePath(entry.path);
      if (!path || path.startsWith('__MACOSX/') || path==='.DS_Store' || path.endsWith('/.DS_Store')) continue;
      if(ownsFile(files,path)) throw new Error(`Two selected files have the same path: ${path}`);
      budget.add(entry.blob.size);
      // Text is decoded from the file's own charset. The bytes are kept, and exported unchanged unless the file is edited.
      const text=isText(path)?decodeText(new Uint8Array(await entry.blob.arrayBuffer()),path):undefined;
      if(text && /\.html?$/i.test(path)){
        const deck=readEmbeddedSlides(text);
        embeddedSlideCount+=deck?.slides.length||0;
        if(!deck){
          try{parseEmbeddedSlides(text)}
          catch{notes.push(`${path} keeps its slides in a script in a form that cannot be edited slide by slide, so it was opened as one page.`)}
        }
      }
      // A file without a type (every ZIP entry, some folder files) would not render as an image or play as media.
      const blob=entry.blob.type||!mimeForPath(path)?entry.blob:new Blob([entry.blob],{type:mimeForPath(path)});
      files[path]={path,blob,text};
      if(text && /\.(?:html?|css)$/i.test(path) && text.includes('data:image/')){
        const assets=collectEmbeddedImages(text,path);
        for(const [assetPath,file] of Object.entries(assets)){
          if(ownsFile(files,assetPath))throw new Error(`File already exists in this import: ${assetPath}`);
          files[assetPath]=file;
        }
        unpackedImages+=Object.keys(assets).length;
      }
    }
    const collisions=caseCollisions(Object.keys(files));
    if(collisions.length)notes.push(`${collisions.length} file name${collisions.length===1?' differs':'s differ'} from another only by letter case (${collisions[0]}); they collide when the export is extracted on Windows or macOS.`);
    return {files,embeddedSlideCount,unpackedImages,notes};
  }
  async function importEntries(entries: {path:string;blob:Blob}[]) {
    const {files,embeddedSlideCount,unpackedImages,notes}=await readEntries(entries);
    const pages=getPages(files);
    if(!pages.length) throw new Error('No HTML file was found. Choose an HTML file or a folder/ZIP containing one.');
    let order=pages;
    try {
      // An extracted export opened as a folder has the manifest (and every page) inside that folder.
      const manifest=Object.keys(files).filter(path=>/(?:^|\/)presentation-order\.json$/.test(path))
        .sort((a,b)=>a.split('/').length-b.split('/').length)[0];
      const base=manifest?manifest.slice(0,-'presentation-order.json'.length):'';
      const saved=JSON.parse((manifest?files[manifest].text:'') || '{}') as {slides?:unknown};
      if(Array.isArray(saved.slides)) {
        const preferred=saved.slides.filter((item):item is string=>typeof item==='string').map(item=>base+item).filter(item=>pages.includes(item));
        order=[...new Set([...preferred,...pages])];
      }
    } catch { /* Invalid optional ordering metadata never blocks a deck import. */ }
    liveDraftRef.current=null;
    clearObjectClipboard();
    // Opening a project discards the previous one; keeping it for Undo would hold all of its files in memory.
    savedFilesRef.current=files;
    setHistory({current:{files,page:order[0],order},past:[],future:[]});
    setSelected(null);
    setSelectedGroup([]);
    setModeState('edit');
    setStatus((embeddedSlideCount
      ? `${embeddedSlideCount} embedded slides ready to edit inside the original HTML. ${unpackedImages} unique images copied to Project Files; the original remains a single file.`
      : `${pages.length} slide${pages.length===1?'':'s'} imported${unpackedImages?` with ${unpackedImages} embedded images copied as assets`:''}. Changes stay in this browser until you export.`)
      +(notes.length?` ${notes.join(' ')}`:''));
  }
  async function appendEntries(entries: {path:string;blob:Blob}[]) {
    const {files:additions,embeddedSlideCount,unpackedImages,notes}=await readEntries(entries);
    const paths=Object.keys(additions);
    if(!paths.length) throw new Error('No usable files were selected.');
    const collisions=paths.filter(path=>ownsFile(current.files,path));
    if(collisions.length) throw new Error(`File already exists: ${collisions.slice(0,3).join(', ')}${collisions.length>3?'…':''}. Rename incoming files or open them as a new project; nothing was replaced.`);
    const files={...current.files,...additions};
    const addedPages=getPages(files).filter(page=>!getPages(current.files).includes(page));
    flushLiveDraft();
    commit(project=>({
      ...project,files:{...project.files,...additions},
      page:project.page || addedPages[0] || null,
      order:[...project.order,...addedPages],
    }));
    setStatus(`${paths.length} file${paths.length===1?'':'s'} added to this project${addedPages.length?` (${addedPages.length} new slide${addedPages.length===1?'':'s'})`:''}${embeddedSlideCount?`; ${embeddedSlideCount} slides are inside the original HTML`:''}${unpackedImages?`; ${unpackedImages} image copies added`:''}. Existing files were kept.${notes.length?` ${notes.join(' ')}`:''}`);
  }
  const entriesFromFiles=(input:FileList|File[],append=false) => Array.from(input).map(file=>{
    const parent=pageParts(current.page||'').path.split('/').slice(0,-1).join('/');
    const isMedia=/^(image|video|audio)\//.test(file.type);
    const path=file.webkitRelativePath || (append && isMedia ? `${parent?parent+'/':''}assets/${file.name}` : file.name);
    return {path,blob:file};
  });
  const importFiles = async (input:FileList|File[]) => {
    try {
      const entries=entriesFromFiles(input);
      if(entries.length===1 && /\.zip$/i.test(entries[0].path)) return await importZip(entries[0].blob as File);
      await importEntries(entries);
    } catch(error) {setStatus(`Import failed: ${String(error instanceof Error?error.message:error)}`)}
  };
  const appendFiles = async (input:FileList|File[]) => {
    try {
      const entries=entriesFromFiles(input,true);
      if(entries.length===1 && /\.zip$/i.test(entries[0].path)) return await appendZip(entries[0].blob as File);
      await appendEntries(entries);
    } catch(error) {setStatus(`Add failed: ${String(error instanceof Error?error.message:error)}`)}
  };
  const unzip = async (file:File) => {
    const zip=await JSZip.loadAsync(file);
    const entries=Object.values(zip.files).filter(entry=>!entry.dir);
    // A small archive can expand to gigabytes. The sizes it declares are checked before anything is inflated, and
    // the real sizes again while its files are inflated one at a time.
    const declared=createImportBudget();
    for(const entry of entries)declared.add((entry as unknown as {_data?:{uncompressedSize?:number}})._data?.uncompressedSize||0);
    const inflated=createImportBudget();
    const result:{path:string;blob:Blob}[]=[];
    for(const entry of entries){
      const bytes=await entry.async('uint8array');
      inflated.add(bytes.byteLength);
      result.push({path:entry.name,blob:new Blob([bytes as BlobPart],{type:mimeForPath(entry.name)})});
    }
    return result;
  };
  const importZip = async (file:File) => {
    try {await importEntries(await unzip(file))}
    catch(error) {setStatus(`Import failed: ${String(error instanceof Error?error.message:error)}`)}
  };
  const appendZip = async (file:File) => {
    try {await appendEntries(await unzip(file))}
    catch(error) {setStatus(`Add failed: ${String(error instanceof Error?error.message:error)}`)}
  };
  const newProject = () => {
    liveDraftRef.current=null;
    clearObjectClipboard();
    savedFilesRef.current=null;
    setHistory({current:initial,past:[],future:[]});
    setSelected(null);
    setSelectedGroup([]);
    setModeState('edit');
    setStatus('New empty project. Add a blank slide or import files.');
  };
  const openPage = async (page:string) => {
    if(!pages.includes(page)) return;
    try{await flushCanvas()}catch(error){setStatus(error instanceof Error?error.message:String(error));return}
    flushLiveDraft();
    setHistory(previous=>({...previous,current:{...previous.current,page}}));
    setSelected(null);
    setSelectedGroup([]);
  };

  const mutateSelected = (change:(element:HTMLElement,doc:Document)=>void, live=false) => {
    if(!selected || !activePage) return;
    if(sourceObjectsLocked(current.files,activePage,[selected.path])){
      setStatus('This object is locked. Unlock it in Design → Arrange & layers first.');return;
    }
    const {path,index}=pageParts(activePage);
    commit(project=>{
      if(!project.files[path]) return project;
      const files=editFile(project.files,path,doc=>{
        const element=getAtPath(doc,selected.path) as HTMLElement|null;
        if(!element) return;
        change(element,doc);
      },index);
      const displayed=previewSourceRef.current;
      if(live && displayed.ready && (displayed.files===project.files || liveEditsRef.current.has(project.files)) && displayed.page===activePage && mode==='edit')
        liveEditsRef.current.add(files);
      return {...project,files};
    });
  };
  const previewSelectedText = (text:string) => {
    if(!selected?.textEditable || !activePage || mode!=='edit')return;
    if(sourceObjectsLocked(current.files,activePage,[selected.path])){
      setStatus('This object is locked. Unlock it in Design → Arrange & layers first.');return;
    }
    if(liveDraftRef.current&&(liveDraftRef.current.page!==activePage||liveDraftRef.current.path.join('.')!==selected.path.join('.')))flushLiveDraft();
    const previous=liveDraftRef.current;
    liveDraftRef.current={page:activePage,path:selected.path,styles:previous?.styles||{},text,segments:previous?.segments};
    previewRef.current?.contentWindow?.postMessage({__studioPatch:true,path:selected.path,text},'*');
  };
  const previewStyle = (property:string,value:string) => {
    previewStyles(legacyStylePatch(property,value));
  };
  const legacyStylePatch = (property:string,value:string):Record<string,string> => {
    const patch:Record<string,string>={[property]:value};
    if((property==='left'||property==='top')&&value&&selected?.styles.position==='static')patch.position='relative';
    // A border the stylesheet already draws (dashed, double) keeps its style; only a missing one becomes solid.
    if(property==='borderWidth'&&value&&!selected?.inlineStyles?.['border-style']
      &&(!selected?.styles.borderLeftStyle||selected.styles.borderLeftStyle==='none'))patch.borderStyle='solid';
    return patch;
  };
  const previewStyles = (patch:Record<string,string>) => {
    if(!selected || !activePage || mode!=='edit')return;
    if(sourceObjectsLocked(current.files,activePage,[selected.path])){
      setStatus('This object is locked. Unlock it in Design → Arrange & layers first.');return;
    }
    // A size typed or dragged by the user must not be clamped by a max-width / max-height that is in force.
    const safe=Object.fromEntries(Object.entries({...patch,...sizeCapReleases(patch,selected.styles)}).filter(([property,value])=>
      /^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/i.test(cssPropertyName(property))&&typeof value==='string'));
    if(!Object.keys(safe).length)return;
    if(liveDraftRef.current&&(liveDraftRef.current.page!==activePage||liveDraftRef.current.path.join('.')!==selected.path.join('.')))flushLiveDraft();
    const previous=liveDraftRef.current;
    const styles={...previous?.styles};
    // Move overwritten properties to the end, preserving the live patch order.
    for(const [property,value] of Object.entries(safe)){
      const name=cssPropertyName(property);
      delete styles[name];
      // Older callers may have used camel-case keys for the same property.
      for(const key of Object.keys(styles))if(cssPropertyName(key)===name)delete styles[key];
      styles[name]=value;
    }
    liveDraftRef.current={page:activePage,path:selected.path,text:previous?.text,segments:previous?.segments,styles};
    previewRef.current?.contentWindow?.postMessage({__studioPatch:true,path:selected.path,styles:safe},'*');
  };
  const updateSelectedText = (text:string) => {
    if(!selected?.textEditable)return;
    previewSelectedText(text);
    mutateSelected(element=>{if(canEditText(element))element.textContent=text},true);
    if(liveDraftRef.current){
      delete liveDraftRef.current.text;
      if(!Object.keys(liveDraftRef.current.styles).length&&!Object.keys(liveDraftRef.current.segments||{}).length)liveDraftRef.current=null;
    }
    setSelected(previous=>previous?{...previous,text}:null);
  };
  const updateStyle = (property:string,value:string) => {
    updateStyles(legacyStylePatch(property,value));
  };
  const updateStyles = (patch:Record<string,string>) => {
    if(!selected || !activePage || mode!=='edit')return;
    previewStyles(patch);
    flushLiveDraft();
    previewRef.current?.contentWindow?.postMessage({__studioPatch:true,path:selected.path,refreshSelection:true},'*');
  };
  const resetStyle = (property:string) => updateStyles({[property]:''});
  const previewTextSegment = (index:number,text:string) => {
    if(!selected||selected.isSlide||!activePage||mode!=='edit'||!selected.textSegments?.some(segment=>segment.index===index))return;
    if(sourceObjectsLocked(current.files,activePage,[selected.path])){
      setStatus('This object is locked. Unlock it in Design → Arrange & layers first.');return;
    }
    if(liveDraftRef.current&&(liveDraftRef.current.page!==activePage||liveDraftRef.current.path.join('.')!==selected.path.join('.')))flushLiveDraft();
    const previous=liveDraftRef.current;
    const segments={...previous?.segments,[index]:text};
    liveDraftRef.current={page:activePage,path:selected.path,text:previous?.text,styles:previous?.styles||{},segments};
    previewRef.current?.contentWindow?.postMessage({__studioPatch:true,path:selected.path,textSegments:{[index]:text}},'*');
  };
  const updateTextSegment = (index:number,text:string) => {
    if(!selected||selected.isSlide||!selected.textSegments?.some(segment=>segment.index===index))return;
    previewTextSegment(index,text);
    flushLiveDraft();
    setSelected(previous=>previous&&previous.path.join('.')===selected.path.join('.')
      ? {...previous,textSegments:previous.textSegments?.map(segment=>segment.index===index?{...segment,text}:segment)}:previous);
  };
  const selectedPathKey=selected?.path.join('.');
  useEffect(()=>{
    if(!activePage||selectedPathKey===undefined)return;
    const elementPath=selectedPathKey?selectedPathKey.split('.').map(Number):[];
    const inlineStyles=sourceInlineStyles(current.files,activePage,elementPath);
    setSelected(previous=>previous&&previous.path.join('.')===selectedPathKey
      ? {...previous,inlineStyles}:previous);
  },[current.files,activePage,selectedPathKey]);
  const onPreviewMessage = useCallback((event:MessageEvent) => {
    if(event.source!==previewRef.current?.contentWindow || !event.data?.__studio) return;
    // While presenting, the deck's own scripts share the frame: only navigation requests are heard, never edits.
    if(mode==='present'){presentMessageRef.current(event.data);return}
    if(mode!=='edit') return;
    const data=event.data as {position:string;type:string;path:number[];paths:number[][];tag:string;text:string;index:number;textEditable:boolean;textSegments:DirectTextSegment[];isSlide:boolean;x:number;y:number;viewportWidth:number;viewportHeight:number;canParent:boolean;hasSelection:boolean;groupCount:number;orderTargets:ReorderTarget[];styles:Record<string,string>;inlineStyles:Record<string,string>;html:string;action:string;tool:string;columns:ColumnContext;changes:{path:number[];styles:Record<string,string>}[];requestId:string;snapshots:unknown};
    if(data.type==='clipboardSnapshot'){
      const pending=clipboardRequestRef.current;
      if(!pending||data.requestId!==pending.requestId)return;
      clipboardRequestRef.current=null;
      if(mode!=='edit'||activePage!==pending.page){setStatus('Clipboard action canceled because the active slide changed.');return}
      const snapshots=readObjectComputedSnapshots(data.snapshots,pending.paths);
      if(!snapshots){setStatus('Clipboard action canceled because the canvas selection changed.');return}
      executeClipboardRef.current(pending.action,snapshots,pending.paths);
      return;
    }
    if(data.type==='clipboard'&&['cut','copy','paste'].includes(data.action)){
      clipboardActionRef.current(data.action as ClipboardAction);return;
    }
    if(data.type==='closeContext'){setContextMenu(null);return}
    if(data.type==='container'){
      containerPositionRef.current={page:previewSourceRef.current.page,position:typeof data.position==='string'?data.position:''};
      return;
    }
    if(data.type==='context'){
      if(![data.x,data.y,data.viewportWidth,data.viewportHeight].every(Number.isFinite)||data.viewportWidth<=0||data.viewportHeight<=0)return;
      const rect=previewRef.current!.getBoundingClientRect();
      setContextMenu({
        x:rect.left+data.x*rect.width/data.viewportWidth,
        y:rect.top+data.y*rect.height/data.viewportHeight,
        canParent:data.canParent===true,hasSelection:data.hasSelection===true,
        isSlide:data.isSlide===true,groupCount:Number.isInteger(data.groupCount)?data.groupCount:0,
        orderTargets:Array.isArray(data.orderTargets)?data.orderTargets.slice(0,8).filter(target=>
          ['item','row','column'].includes(target.kind)&&typeof target.label==='string'
          &&Array.isArray(target.path)&&target.path.length>0&&target.path.every(n=>Number.isInteger(n)&&n>=0)
          &&typeof target.before==='boolean'&&typeof target.after==='boolean'
          &&(target.reason===undefined||typeof target.reason==='string')):[],
      });
      return;
    }
    const validPath=(path:unknown):path is number[]=>Array.isArray(path)&&path.length>0&&path.every(n=>Number.isInteger(n)&&n>=0);
    if(data.type==='richHtml'&&activePage&&validPath(data.path)&&typeof data.html==='string'&&data.html.length<=2_000_000){
      flushLiveDraft();
      const {path,index}=pageParts(activePage);
      let accepted:{tag:string;html:string}|null=null;
      let rejection='The selected text no longer matches the preview. Select it again before editing.';
      commit(project=>{
        let changed=false,rootChanged=false;
        const files=editFile(project.files,path,doc=>{
          let element=getAtPath(doc,data.path);
          if(!element)return;
          if(element.closest('[data-studio-locked="true"]')){
            rejection='This text is locked. Unlock it in Design → Arrange & layers before editing.';
            return;
          }
          if(!isRichTextElement(element,true)){
            rejection=`Cannot save rich text to ${element.tagName.toLowerCase()} at ${data.path.join('.')}. Select a text container again.`;
            return;
          }
          const tag=typeof data.tag==='string'&&['div','p','h1','h2','h3','h4','h5','h6','blockquote','pre','ul','ol'].includes(data.tag)
            ?data.tag:element.tagName.toLowerCase();
          const safe=normalizeRichHtml(doc,data.html,tag);
          accepted={tag,html:safe};
          if(element.innerHTML===safe&&element.tagName.toLowerCase()===tag)return;
          if(element.tagName.toLowerCase()!==tag){
            const replacement=doc.createElement(tag);
            for(const attribute of Array.from(element.attributes))replacement.setAttribute(attribute.name,attribute.value);
            element.replaceWith(replacement);
            element=replacement;
            rootChanged=true;
          }
          element.innerHTML=safe;
          changed=true;
        },index);
        if(!changed)return project;
        const displayed=previewSourceRef.current;
        // A structural replacement must be reconciled from accepted source.
        // Only ordinary same-root typing can safely retain the live frame.
        if(!rootChanged&&displayed.ready&&displayed.page===activePage
          &&(displayed.files===project.files||liveEditsRef.current.has(project.files)))liveEditsRef.current.add(files);
        return {...project,files};
      });
      const saved=accepted as {tag:string;html:string}|null;
      if(!saved){setStatus(rejection);return}
      const model=parseHtml('<div></div>');
      const content=model.body.firstElementChild!;
      content.innerHTML=saved.html;
      setSelected(previous=>previous&&previous.path.join('.')===data.path.join('.')
        ?{...previous,tag:saved.tag,textEditable:canEditText(content),text:content.textContent||'',textSegments:directTextSegments(content)}
        :previous);
      return;
    }
    const columns=data.columns;
    if(columns?.layout&&Array.isArray(columns.layout.path)&&columns.layout.path.every(n=>Number.isInteger(n)&&n>=0)
      &&typeof columns.layout.label==='string'&&typeof columns.layout.tag==='string'
      &&Number.isInteger(columns.layout.count)&&columns.layout.count>=1&&columns.layout.count<=6
      &&Number.isFinite(columns.layout.gap)&&columns.layout.gap>=0
      &&Array.isArray(columns.layout.columnPaths)&&columns.layout.columnPaths.every(validPath)
      &&Array.isArray(columns.targets)&&columns.targets.length<=500
      &&columns.targets.every(target=>validPath(target.path)&&typeof target.label==='string')
      &&(columns.currentColumnPath===null||validPath(columns.currentColumnPath)))setColumnContext(columns);
    if(data.type==='columns')return;
    if(data.type==='history'&&(data.action==='undo'||data.action==='redo')){changeHistory(data.action);return}
    if(data.type==='tool'){setSelectionToolState(data.tool==='marquee'?'marquee':'move');return}
    if(data.type==='clear'){flushLiveDraft();setSelected(null);setSelectedGroup([]);return}
    if(data.type==='group'&&Array.isArray(data.paths)&&data.paths.length<=500&&data.paths.every(validPath)){
      flushLiveDraft();setSelected(null);setSelectedGroup(data.paths);return;
    }
    if(data.type==='stylesBatch'&&activePage&&Array.isArray(data.changes)&&data.changes.length<=500&&data.changes.every(change=>
      change.styles&&typeof change.styles==='object'&&(
        (Array.isArray(change.path)&&change.path.length===0&&Object.keys(change.styles).every(key=>key==='isolation'))
        ||validPath(change.path)))){
      flushLiveDraft();
      commitLivePreviewEdit(doc=>{
        let accepted=false;
        for(const change of data.changes){
          const element=getAtPath(doc,change.path) as HTMLElement|null;
          if(!element||element.closest('[data-studio-locked="true"]'))continue;
          for(const [key,value] of Object.entries(change.styles))
            if(/^[a-zA-Z-]+$/.test(key)&&typeof value==='string'){
              element.style.setProperty(key,value.replace(/\s*!important\s*$/i,''),/\s*!important\s*$/i.test(value)?'important':'');
              accepted=true;
            }
        }
        return accepted;
      });
      return;
    }
    if(!Array.isArray(data.path) || !data.path.every(n=>Number.isInteger(n)&&n>=0)) return;
    if(data.type==='styleSnapshot'){
      const styles=readStyleRecord(data.styles);
      setSelected(previous=>previous&&previous.path.join('.')===data.path.join('.')
        ? {...previous,styles}:previous);
      return;
    }
    if(data.type==='select') {
      flushLiveDraft();
      setSelectedGroup([]);
      // Inline styles come from the saved source as it is now, not as it was when this handler was created.
      setSelected({path:data.path,tag:typeof data.tag==='string'?data.tag.slice(0,40):'div',
        text:data.textEditable===true&&typeof data.text==='string'?data.text:'',textEditable:data.textEditable===true,
        textSegments:readTextSegments(data.textSegments),isSlide:data.isSlide===true,styles:readStyleRecord(data.styles),
        inlineStyles:activePage?sourceInlineStyles(historyRef.current.current.files,activePage,data.path):{}});
      return;
    }
    if(!activePage) return;
    if(data.type==='textSegment'&&Number.isInteger(data.index)&&data.index>=0&&typeof data.text==='string'){
      commitLivePreviewEdit(doc=>{
        const element=getAtPath(doc,data.path);
        if(!element||element.closest('[data-studio-locked="true"]'))return false;
        return replaceTextSegment(element,data.index,data.text);
      });
      return;
    }
    if(data.type==='style' && data.styles && typeof data.styles==='object') {
      commitLivePreviewEdit(doc=>{
        const element=getAtPath(doc,data.path) as HTMLElement|null;
        if(!element||element.closest('[data-studio-locked="true"]')) return false;
        let accepted=false;
        for(const [key,value] of Object.entries(data.styles)){
          if(/^[a-zA-Z-]+$/.test(key)&&typeof value==='string'){
            element.style.setProperty(key,value.replace(/\s*!important\s*$/i,''),/\s*!important\s*$/i.test(value)?'important':'');
            accepted=true;
          }
        }
        return accepted;
      });
      previewRef.current?.contentWindow?.postMessage({__studioPatch:true,path:data.path,refreshSelection:true},'*');
    }
    if(data.type==='html' && typeof data.text==='string') {
      commitLivePreviewEdit(doc=>{
        const element=getAtPath(doc,data.path);
        if(!canEditText(element)||element?.closest('[data-studio-locked="true"]'))return false;
        element!.textContent=data.text;
        return true;
      });
      setSelected(previous=>previous?{...previous,text:data.text}:null);
    }
  },[activePage,commit,mode,flushLiveDraft,changeHistory,commitLivePreviewEdit]);

  // New objects are absolutely positioned inside the slide, so the slide must position its children. Whether it
  // already does is decided by its stylesheet, which only the rendered preview knows; writing position:relative onto
  // a slide the deck lays out with position:absolute or fixed would break it. The inline style is the fallback
  // until a preview has reported.
  const anchorContainer=(container:HTMLElement)=>{
    const known=containerPositionRef.current;
    const position=known&&known.page===activePage&&known.position?known.position:container.style.position||'static';
    if(position==='static')container.style.position='relative';
  };
  const addElement = (make:(doc:Document)=>HTMLElement) => {
    if(!activePage)return;
    flushLiveDraft();
    setSelectedGroup([]);
    const {path,index}=pageParts(activePage);
    let nextPath:number[]|null=null;
    commit(project=>({...project,files:editFile(project.files,path,doc=>{
      const container=activeContainer(doc,index);
      anchorContainer(container);
      if (index===null && !container.style.minHeight && !container.style.height) container.style.minHeight='100vh';
      const element=make(doc);
      element.style.position='absolute';
      element.style.left='10%';
      element.style.top='15%';
      element.style.zIndex='10';
      container.append(element);
      nextPath=pathOf(element,doc.body);
    },index)}));
    if(nextPath) setSelected({path:nextPath,tag:'div',text:'',textEditable:true,styles:{}});
  };
  const addText = () => addElement(doc=>{
    const element=doc.createElement('div');
    element.textContent='Double-click to edit text';
    element.style.cssText='font-size:40px;font-weight:700;color:inherit;width:32%;padding:8px';
    return element;
  });
  const addShape = (kind:'rectangle'|'ellipse'|'line') => addElement(doc=>{
    const element=doc.createElement('div');
    element.setAttribute('aria-label',kind);
    element.style.cssText=`width:${kind==='line'?'24%':'20%'};height:${kind==='line'?'4px':'16%'};background:#e87d59;${kind==='ellipse'?'border-radius:50%;':''}`;
    return element;
  });
  const addMedia = async (file:File,kind:'image'|'video'|'audio') => {
    if(!activePage) return;
    flushLiveDraft();
    setSelectedGroup([]);
    const {path,index}=pageParts(activePage);
    const dir=path.split('/').slice(0,-1).join('/');
    const ext=extensions[file.type] || file.name.split('.').pop()?.replace(/[^a-z0-9]/gi,'') || (kind==='image'?'png':kind==='video'?'mp4':'mp3');
    const assetPath=uniqueName(current.files,`${dir?dir+'/':''}assets/${file.name.replace(/\.[^.]+$/,'').replace(/[^a-z0-9-]/gi,'-').toLowerCase()||kind}`,ext);
    const embedded=!!readEmbeddedSlides(current.files[path]?.text||'');
    const mediaSrc=embedded && kind==='image'?await dataURL(file):relativePath(path,assetPath);
    let nextPath:number[]|null=null;
    commit(project=>{
      const files={...project.files,[assetPath]:{path:assetPath,blob:file}};
      const next=editFile(files,path,doc=>{
        const container=activeContainer(doc,index);
        anchorContainer(container);
        if(index===null && !container.style.minHeight && !container.style.height) container.style.minHeight='100vh';
        const element=doc.createElement(kind);
        element.setAttribute('src',mediaSrc);
        if(kind==='image') element.setAttribute('alt',file.name);
        else {element.setAttribute('controls','');element.setAttribute('playsinline','')}
        element.style.cssText=`position:absolute;left:10%;top:15%;width:${kind==='audio'?'35%':'40%'};max-height:70%;object-fit:contain;z-index:10`;
        container.append(element);
        nextPath=pathOf(element,doc.body);
      },index);
      return {...project,files:next};
    });
    if(nextPath) setSelected({path:nextPath,tag:kind,text:'',textEditable:false,styles:{}});
  };
  const insertAsset = async (assetPath:string) => {
    if(!activePage){setStatus('Add a slide before placing media from your project files.');return}
    flushLiveDraft();
    setSelectedGroup([]);
    const asset=current.files[assetPath];
    const kind=/\.(?:png|jpe?g|gif|webp|svg|avif)$/i.test(assetPath)?'image'
      :/\.(?:mp4|webm|ogv|mov)$/i.test(assetPath)?'video'
      :/\.(?:mp3|wav|m4a|oga|aac|flac)$/i.test(assetPath)?'audio':null;
    if(!asset || !kind){setStatus('Select an image, video, or audio file to place on the slide.');return}
    const {path,index}=pageParts(activePage);
    const embedded=!!readEmbeddedSlides(current.files[path]?.text||'');
    const mediaSrc=embedded && kind==='image'?await dataURL(asset.blob):relativePath(path,assetPath);
    let nextPath:number[]|null=null;
    commit(project=>({...project,files:editFile(project.files,path,doc=>{
      const container=activeContainer(doc,index);
      anchorContainer(container);
      if(index===null && !container.style.minHeight && !container.style.height)container.style.minHeight='100vh';
      const element=doc.createElement(kind);
      element.setAttribute('src',mediaSrc);
      if(kind==='image')element.setAttribute('alt',assetPath.split('/').pop()||'Image');
      else {element.setAttribute('controls','');element.setAttribute('playsinline','')}
      element.style.cssText=`position:absolute;left:10%;top:15%;width:${kind==='audio'?'35%':'40%'};max-height:70%;object-fit:contain;z-index:10`;
      container.append(element);
      nextPath=pathOf(element,doc.body);
    },index)}));
    if(nextPath)setSelected({path:nextPath,tag:kind,text:'',textEditable:false,styles:{}});
    setStatus(`${assetPath.split('/').pop()} placed on the current slide.`);
  };
  const replaceSelectedImage = async (file:File) => {
    if(!selected || selected.tag!=='img' || !activePage) return;
    if(!/^image\/(?:png|jpeg|webp|gif|svg\+xml|avif)$/.test(file.type)) {
      setStatus('Replace failed: Choose a PNG, JPEG, WebP, GIF, SVG, or AVIF image.');
      return;
    }
    if(file.size>60*1024*1024){setStatus('Replace failed: Images must be under 60 MB.');return}
    const {path,index}=pageParts(activePage);
    const dir=path.split('/').slice(0,-1).join('/');
    const ext=extensions[file.type] || file.name.split('.').pop() || 'png';
    const prefix=`${dir?dir+'/':''}assets/${file.name.replace(/\.[^.]+$/,'').replace(/[^a-z0-9-]/gi,'-').toLowerCase()||'replacement'}`;
    const assetPath=uniqueName(current.files,prefix,ext);
    const embedded=!!readEmbeddedSlides(current.files[path]?.text||'');
    const imageSrc=embedded?await dataURL(file):relativePath(path,assetPath);
    commit(project=>{
      const files={...project.files,[assetPath]:{path:assetPath,blob:file}};
      return {...project,files:editFile(files,path,doc=>{
        const element=getAtPath(doc,selected.path);
        if(element?.tagName!=='IMG')return;
        element.setAttribute('src',imageSrc);
        // Responsive candidates would keep showing the old picture.
        element.removeAttribute('srcset');
        element.removeAttribute('sizes');
        if(element.parentElement?.tagName==='PICTURE')for(const source of Array.from(element.parentElement.querySelectorAll('source'))){
          source.setAttribute('srcset',imageSrc);
          source.removeAttribute('sizes');
          source.removeAttribute('type');
        }
      },index)};
    });
    setStatus(`Image replaced with ${file.name}. Other uses of the original asset were kept.`);
  };
  const addImage = (file:File) => addMedia(file,'image');
  const addVideo = (file:File) => addMedia(file,'video');
  const addAudio = (file:File) => addMedia(file,'audio');
  const changeImageFiles = (
    change:(files:StudioFiles)=>StudioFiles,
    message:string,
    repair?:{missingPath:string;targetPath:string},
  ) => {
    const snapshot=exportSnapshot();
    // Validate before entering React's state updater so dialogs can show errors
    // without losing the previous files or crashing the render.
    const files=change(snapshot.files);
    if(files===snapshot.files)return;
    commit(project=>{
      const nextFiles=project.files===snapshot.files?files:change(project.files);
      if(!repair)return {...project,files:nextFiles};
      const missingPath=normalizePath(decodeURIComponent(repair.missingPath.trim()));
      const targetPath=normalizePath(decodeURIComponent(repair.targetPath.trim()));
      const target=nextFiles[targetPath];
      return target
        ? {...project,files:nextFiles,imageRepairs:{...project.imageRepairs,[missingPath]:target.blob}}
        : {...project,files:nextFiles};
    });
    setSelected(null);setSelectedGroup([]);setColumnContext(null);setContextMenu(null);
    setExportWarning([]);
    setStatus(`${message} Undo restores the previous filenames and references.`);
  };
  const renameProjectImage = (oldPath:string,newPath:string) =>
    changeImageFiles(files=>renameImageAsset(files,oldPath,newPath),`Image renamed to ${newPath.trim()}.`);
  const repairProjectImage = (missingPath:string,targetPath:string) =>
    changeImageFiles(
      files=>repairImageReferences(files,missingPath,targetPath),
      `Image references reconnected to ${targetPath.trim()}.`,
      {missingPath,targetPath},
    );
  const uploadMissingImage = (missingPath:string,file:File) => {
    if(file.size>60*1024*1024)throw new Error('Images must be under 60 MB.');
    changeImageFiles(files=>{
      if(Object.values(files).reduce((total,item)=>total+item.blob.size,0)+file.size>250*1024*1024)
        throw new Error('This upload would exceed the 250 MB project limit.');
      return addMissingImage(files,missingPath,file);
    },`Image uploaded to ${missingPath}.`);
  };
  const deleteSelected = () => {
    if(selected?.isSlide){setStatus('Use the slide list to delete an entire slide.');return}
    if(activePage&&sourceObjectsLocked(current.files,activePage,selectedGroup.length?selectedGroup:selected?[selected.path]:[])){
      setStatus('Locked objects cannot be deleted. Unlock them in Design → Arrange & layers first.');return;
    }
    flushLiveDraft();
    if(selectedGroup.length>1&&activePage){
      flushLiveDraft();
      const {path,index}=pageParts(activePage);
      commit(project=>({...project,files:editFile(project.files,path,doc=>{
        const elements=selectedGroup.map(p=>getAtPath(doc,p)).filter((el):el is Element=>!!el);
        elements.forEach(element=>element.remove());
      },index)}));
      setSelectedGroup([]);setSelected(null);return;
    }
    mutateSelected(element=>element.remove());
    setSelected(null);
  };
  const duplicateSelected = () => {
    if(selected?.isSlide){setStatus('Use the slide list to duplicate an entire slide.');return}
    flushLiveDraft();
    if(selectedGroup.length>1&&activePage){
      flushLiveDraft();
      const {path,index}=pageParts(activePage);
      commit(project=>({...project,files:editFile(project.files,path,doc=>{
        const elements=selectedGroup.map(p=>getAtPath(doc,p)).filter((el):el is Element=>!!el);
        const clones=elements.map(element=>element.cloneNode(true) as Element);
        remapClonedIds(doc,clones);
        elements.forEach((element,index)=>element.after(clones[index]));
      },index)}));
      setSelectedGroup([]);setSelected(null);return;
    }
    mutateSelected((element,doc)=>{
      const clone=element.cloneNode(true) as HTMLElement;
      remapClonedIds(doc,[clone]);
      element.after(clone);
    });
    setSelected(null);
  };
  const canCopy=mode==='edit'&&!!activePage&&((!!selected&&!selected.isSlide)||selectedGroup.length>0);
  const canCut=useMemo(()=>canCopy&&!sourceObjectsLocked(current.files,activePage!,selectedGroup.length?selectedGroup:selected?[selected.path]:[]),
    [canCopy,current.files,activePage,selectedGroup,selected]);
  const canPaste=mode==='edit'&&!!activePage&&clipboardCount>0;
  const selectedObjectPaths=()=>selectedGroup.length
    ? selectedGroup
    : selected&&!selected.isSlide ? [selected.path] : [];
  const captureObjects=(snapshot:Project,paths:number[][],snapshots:ObjectComputedSnapshot[]):ObjectClipboardItem[]=>{
    if(!activePage||!paths.length||paths.some(elementPath=>!isCapturePath(elementPath)))return [];
    const normalized=normalizeSelectionPaths(paths);
    const {path,index}=pageParts(activePage);
    const source=snapshot.files[path]?.text||'';
    const embedded=index!==null?readEmbeddedSlides(source):null;
    const doc=parseHtml(embedded?embedded.slides[index!]?.html||'':source);
    const root=activeContainer(doc,index);
    const snapshotByPath=new Map(snapshots.map(item=>[item.path.join('.'),item]));
    const items:ObjectClipboardItem[]=[];
    for(const elementPath of normalized){
      const element=getAtPath(doc,elementPath);
      if(!element||element===doc.body||element===root||!within(root,element)||isBridgeOverlay(element))return [];
      const clone=element.cloneNode(true) as Element;
      const computed=snapshotByPath.get(elementPath.join('.'));
      const snapshotApplied=!!computed&&applyComputedSnapshot(clone,computed.declarations);
      const resourcePaths=collectMissingImages({[path]:htmlFile(path,element.outerHTML)}).map(reference=>reference.expectedPath);
      items.push({
        html:element.outerHTML,portableHtml:snapshotApplied?clone.outerHTML:null,
        snapshotComplete:snapshotApplied&&!!computed?.complete,sourcePage:activePage,sourcePath:[...elementPath],
        resources:bindClipboardResources(resourcePaths,snapshot.files),
      });
    }
    return items;
  };
  const executeCopy=(paths:number[][],snapshots:ObjectComputedSnapshot[])=>{
    if(mode!=='edit'||!activePage)return;
    const snapshot=exportSnapshot();
    const items=captureObjects(snapshot,paths,snapshots);
    if(!items.length){setStatus('Copy failed: Select one or more slide objects first. Slide and document roots cannot be copied.');return}
    objectClipboardRef.current={items,count:items.length,pasteCount:0,cut:false};
    setClipboardCount(items.length);
    setStatus(`Copied ${items.length} object${items.length===1?'':'s'} to the object clipboard.`);
  };
  const removeObjectsFrom=(files:StudioFiles,sourcePage:string,paths:number[][]):StudioFiles=>{
    const {path,index}=pageParts(sourcePage);
    const normalized=normalizeSelectionPaths(paths);
    return editFile(files,path,doc=>{
      const root=activeContainer(doc,index);
      const elements=normalized.map(elementPath=>getAtPath(doc,elementPath));
      if(!elements.length||elements.some(element=>!element||element===root||element===doc.body||!within(root,element!)||isBridgeOverlay(element!)))
        throw new Error('One or more selected objects are no longer available.');
      elements.forEach(element=>element!.remove());
    },index);
  };
  const executeCut=(paths:number[][],snapshots:ObjectComputedSnapshot[])=>{
    if(mode!=='edit'||!activePage)return;
    if(sourceObjectsLocked(current.files,activePage,paths)){
      setStatus('Locked objects cannot be cut. Unlock them in Design → Arrange & layers first.');return;
    }
    const snapshot=exportSnapshot();
    const items=captureObjects(snapshot,paths,snapshots);
    if(!items.length){setStatus('Cut failed: Select one or more slide objects first. Slide and document roots cannot be cut.');return}
    let removed:StudioFiles;
    try {removed=removeObjectsFrom(snapshot.files,activePage,items.map(item=>item.sourcePath))}
    catch(error){setStatus(`Cut failed: ${error instanceof Error?error.message:String(error)}`);return}
    objectClipboardRef.current={items,count:items.length,pasteCount:0,cut:true};
    setClipboardCount(items.length);
    commit(project=>({...project,files:project.files===snapshot.files?removed
      :removeObjectsFrom(project.files,activePage,items.map(item=>item.sourcePath))}));
    setSelected(null);setSelectedGroup([]);setColumnContext(null);
    previewRef.current?.contentWindow?.postMessage({__studioClear:true},'*');
    setStatus(`Cut ${items.length} object${items.length===1?'':'s'} to the object clipboard. Undo restores the original objects.`);
  };
  const pasteObjects=()=>{
    if(mode!=='edit'||!activePage)return;
    const clipboard=objectClipboardRef.current;
    if(!clipboard?.items.length){setStatus('Paste failed: The object clipboard is empty.');return}
    let preparedMarkup:{html:string;missing:string[]}[];
    try {preparedMarkup=clipboard.items.map(item=>prepareClipboardMarkup(item,current))}
    catch(error){
      setStatus(`Paste failed: ${error instanceof Error?error.message:String(error)} The clipboard and project were left unchanged.`);
      return;
    }
    const snapshot=exportSnapshot();
    const {path,index}=pageParts(activePage);
    const samePage=!clipboard.cut&&clipboard.items.every(item=>item.sourcePage===activePage);
    const offset=14*(clipboard.pasteCount+1);
    let insertedPaths:number[][]=[];
    let pastedAdjacent=false;
    const pasteInto=(files:StudioFiles)=>{
      insertedPaths=[];
      pastedAdjacent=false;
      return editFile(files,path,doc=>{
        const root=activeContainer(doc,index);
        const fragments=clipboard.items.map((item,itemIndex)=>{
          const clone=elementForMarkup(doc,preparedMarkup[itemIndex].html);
          if(!clone)throw new Error('A copied object could not be parsed.');
          rebaseElementReferences(clone,pageParts(item.sourcePage).path,path);
          return {item,clone};
        });
        const originals=samePage?fragments.map(({item})=>getAtPath(doc,item.sourcePath)):null;
        const canPasteAdjacent=!!originals&&originals.length===fragments.length
          &&originals.every((element,itemIndex)=>!!element&&element!==root&&within(root,element!)
            &&element.outerHTML===clipboard.items[itemIndex].html);
        pastedAdjacent=canPasteAdjacent;
        if(!canPasteAdjacent){
          const selectedElements=selectedObjectPaths().map(elementPath=>getAtPath(doc,elementPath)).filter((element):element is Element=>!!element);
          const commonParent=selectedElements.length>1&&selectedElements.every(element=>element.parentElement===selectedElements[0].parentElement)
            ? selectedElements[0].parentElement : null;
          // Pasted objects belong in the slide, beside a footer, never inside it.
          const placement=placementOutsideFooter(root,selected?.isSlide?root:commonParent||selectedElements[0]||root);
          const preferred=placement.anchor;
          const candidates:Element[]=[];
          let candidate:Element|null=preferred;
          while(candidate&&within(root,candidate)){
            if(!candidates.includes(candidate))candidates.push(candidate);
            if(candidate===root)break;
            candidate=candidate.parentElement;
          }
          if(!candidates.includes(root))candidates.push(root);
          const host=candidates.find(parent=>fragments.every(({clone})=>
            canContainObject(parent.tagName,clone.tagName,parent.namespaceURI||undefined,clone.namespaceURI||undefined)));
          if(!host)throw new Error('No valid container on the current slide can accept every copied object. Select a compatible parent or return to the source slide.');
          remapClonedIds(doc,fragments.map(({clone})=>clone));
          const beside=placement.before&&placement.before.parentElement===host?placement.before:null;
          for(const {clone} of fragments)host.insertBefore(clone,beside);
        }else{
          remapClonedIds(doc,fragments.map(({clone})=>clone));
          fragments.forEach(({clone},itemIndex)=>{
            const original=originals![itemIndex]!;
            const style=(clone as HTMLElement).style;
            const prior=style.getPropertyValue('translate').trim();
            const x=prior&&prior!=='none'?prior.split(/\s+/)[0]:'0px';
            const y=prior&&prior!=='none'?prior.split(/\s+/)[1]||'0px':'0px';
            style.setProperty('translate',`calc(${x} + ${offset}px) calc(${y} + ${offset}px)`);
            original.parentElement!.insertBefore(clone,original.nextSibling);
          });
        }
        insertedPaths=fragments.map(({clone})=>pathOf(clone,doc.body)).filter((elementPath):elementPath is number[]=>!!elementPath);
      },index);
    };
    let pastedFiles:StudioFiles;
    try {pastedFiles=pasteInto(snapshot.files)}
    catch(error){setStatus(`Paste failed: ${error instanceof Error?error.message:String(error)}`);return}
    commit(project=>({...project,files:project.files===snapshot.files?pastedFiles:pasteInto(project.files)}));
    clipboard.pasteCount++;
    if(insertedPaths.length===1){
      const {path:tagPath,index:tagIndex}=pageParts(activePage);
      const source=pastedFiles[tagPath]?.text||'';
      const embedded=tagIndex!==null?readEmbeddedSlides(source):null;
      const doc=parseHtml(embedded?embedded.slides[tagIndex!]?.html||'':source);
      const element=getAtPath(doc,insertedPaths[0]);
      setSelected({path:insertedPaths[0],tag:element?.tagName.toLowerCase()||'div',text:'',textEditable:false,styles:{}});
      setSelectedGroup([]);
    }else{
      setSelected(null);
      setSelectedGroup(insertedPaths);
    }
    setColumnContext(null);
    const styleNote=!samePage
      ? clipboard.items.some(item=>!item.portableHtml)
        ?' Inline styles were retained, but a source computed-style snapshot was unavailable; stylesheet-dependent appearance may differ.'
        :clipboard.items.some(item=>!item.snapshotComplete)
          ?' A partial computed-style snapshot was applied; large objects may omit some descendant styles.'
          :' Appearance was snapshotted inline; responsive, pseudo-element, and external-font rules may differ.'
      : '';
    const missingResources=[...new Set(preparedMarkup.flatMap(item=>item.missing))];
    const missingNote=missingResources.length
      ?` Some originally missing image resources remain unresolved (${missingResources.slice(0,3).join(', ')}${missingResources.length>3?'…':''}) and their broken URLs were retained.`
      :'';
    setStatus(`Pasted ${insertedPaths.length} object${insertedPaths.length===1?'':'s'}${pastedAdjacent?' next to the original selection':' onto the current slide'}. Undo restores the previous canvas.${styleNote}${missingNote}`);
  };
  const requestClipboardSnapshot=(action:ClipboardAction)=>{
    if(action==='paste'){pasteObjects();return}
    if(mode!=='edit'||!activePage)return;
    const paths=normalizeSelectionPaths(selectedObjectPaths());
    if(!paths.length){executeClipboardRef.current(action,[],paths);return}
    const requestId=`studio-clipboard-${++clipboardRequestSequenceRef.current}`;
    clipboardRequestRef.current={requestId,action,page:activePage,paths};
    const frame=previewRef.current?.contentWindow;
    if(!frame){
      clipboardRequestRef.current=null;
      executeClipboardRef.current(action,[],paths);
      return;
    }
    frame.postMessage({__studioClipboardSnapshotRequest:true,requestId},'*');
  };
  const copySelected=()=>requestClipboardSnapshot('copy');
  const cutSelected=()=>requestClipboardSnapshot('cut');
  const runClipboardAction=(action:ClipboardAction)=>{
    requestClipboardSnapshot(action);
  };
  executeClipboardRef.current=(action,snapshots,paths)=>{
    if(action==='copy')executeCopy(paths,snapshots);
    else if(action==='cut')executeCut(paths,snapshots);
  };
  clipboardActionRef.current=runClipboardAction;
  presentMessageRef.current=data=>{
    if(!activePage)return;
    const at=pages.indexOf(activePage);
    // Showing the slide again restores it when a request leads nowhere (a deck script may already have hidden it).
    const show=(page:string|undefined)=>{
      if(page&&page!==activePage)void openPage(page);
      else setPreviewRefresh(value=>value+1);
    };
    if(data.type==='presentKey'){
      if(data.key==='Escape')setModeState('edit');
      else if((data.key==='ArrowRight'||data.key==='PageDown')&&at<pages.length-1)show(pages[at+1]);
      else if((data.key==='ArrowLeft'||data.key==='PageUp')&&at>0)show(pages[at-1]);
      return;
    }
    if(data.type==='presentSlide'){
      // The deck's own script moved on. Its first slide is the one shown here, so one step forward is the next
      // page and a wrap to its last slide is the previous one; anything else names the slide it jumped to.
      const {path}=pageParts(activePage);
      const step=Number(data.step),count=Number(data.count),named=`${path}::${Number(data.index)}`;
      show(step===1?pages[at+1]:count>2&&step===count-1?pages[at-1]:pages.includes(named)?named:undefined);
      return;
    }
    if(data.type==='presentLink'&&typeof data.href==='string'){
      const href=data.href.trim();
      if(/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)){
        setStatus('Links to other sites are not opened while presenting here. They work in the exported presentation.');
        return;
      }
      const {path}=pageParts(activePage);
      const target=urlPathCandidates(href).map(candidate=>resolvePath(path,candidate))
        .map(file=>pages.find(page=>pageParts(page).path===file)).find(Boolean);
      if(target)void openPage(target);
      else setStatus(`${href.slice(0,80)} is not a slide in this project.`);
    }
  };
  // The frame showed something other than the slide it was given: a script or link inside it navigated. The slide is
  // rebuilt; a deck that keeps navigating is taken out of Present mode instead of being reloaded forever.
  const onPreviewNavigated=()=>{
    const seen=navigationRef.current;
    navigationRef.current=seen.version===preview.version-1||seen.version===preview.version?{version:preview.version,count:seen.count+1}:{version:preview.version,count:1};
    if(navigationRef.current.count>2){
      navigationRef.current={version:-1,count:0};
      setModeState('edit');
      setStatus('This presentation keeps trying to leave the slide, so Present mode was closed. Its scripts run normally in the exported file.');
      return;
    }
    setStatus('The slide tried to open another page, which is not allowed here. It was reloaded.');
    setPreviewRefresh(value=>value+1);
  };
  const hasUnsavedChanges=Object.keys(current.files).length>0&&history.past.length>0&&current.files!==savedFilesRef.current;
  const arrangeSelection = (order:'front'|'back'|'forward'|'backward') => {
    if(mode!=='edit'||!activePage||selected?.isSlide)return;
    flushLiveDraft();
    previewRef.current?.contentWindow?.postMessage({__studioDesignCommand:{command:'stack',order,paths:selectedObjectPaths()}},'*');
  };
  const bringForward = () => arrangeSelection('forward');
  const sendBackward = () => arrangeSelection('backward');
  const transition=useMemo(()=>getTransitionFrom(current),[current.files,current.page]);
  const setTransition = (value:string) => {
    if(!activePage || !transitionNames.includes(value))return;
    flushLiveDraft();
    const {path,index}=pageParts(activePage);
    commit(project=>({...project,files:editFile(project.files,path,doc=>{
      const element=activeContainer(doc,index);
      ensureMotion(doc);
      element.setAttribute('data-studio-transition',value);
      element.style.animation=value==='none'?'':`studio-${value} 650ms ease both`;
    },index)}));
  };
  const animation=selected?.styles.animationName?.replace(/^studio-/,'') || 'none';
  const setAnimation = (value:string) => {
    if(!selected || !activePage || (value!=='none'&&!animationNames.includes(value)))return;
    const {path}=pageParts(activePage);
    mutateSelected((element,doc)=>{
      ensureMotion(doc);
      element.style.animationName=value==='none'?'none':`studio-${value}`;
      element.style.animationDuration=value==='none'?'':'700ms';
      element.style.animationTimingFunction='ease';
      element.style.animationFillMode='both';
    });
    setSelected(previous=>previous?{...previous,styles:{...previous.styles,animationName:value==='none'?'none':`studio-${value}`}}:null);
  };

  const addPage = () => {
    // A typed-but-unsaved change is addressed by slide and element position; it must be saved before those shift.
    flushLiveDraft();
    const currentPage=activePage ? pageParts(activePage) : null;
    // The new slide takes the template its deck already uses, within the same undo step as its creation.
    let templateName=null as string|null;
    const withDeckTemplate=(project:Project):Project=>{
      const result=project.page?applyDeckTemplateToNewSlide(project.files,orderedPages(project),project.page):null;
      if(!result)return project;
      templateName=result.template.name||'Untitled';
      const files={...project.files};
      for(const [path,text] of Object.entries(result.changes))files[path]=htmlFile(path,text);
      return {...project,files};
    };
    if(currentPage && currentPage.index!==null && readEmbeddedSlides(current.files[currentPage.path]?.text||'')){
      const {path}=currentPage;
      commit(project=>{
        const original=project.files[path].text||'';
        const count=readEmbeddedSlides(original)!.slides.length;
        const blank='<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>New slide</title><style>html,body{margin:0;min-height:100%}body{min-height:100vh;background:#fffdfa;color:#282334;font-family:Arial,sans-serif}</style></head><body></body></html>';
        const text=editEmbeddedSlides(original,slides=>slides.push({title:'New slide',html:blank}));
        const files={...project.files,[path]:htmlFile(path,text)};
        return withDeckTemplate({...project,files,page:`${path}::${count}`,order:embeddedOrder(project,files,path)});
      });
    }else if(currentPage && currentPage.index!==null){
      const {path}=currentPage;
      let nextId='';
      commit(project=>{
        const files=editFile(project.files,path,doc=>{
          const slides=slideElements(doc);
          const newSlide=doc.createElement('section');
          newSlide.className=(slides[0]?.className && typeof slides[0].className==='string')?slides[0].className:'slide';
          newSlide.style.minHeight='100vh';
          slides[slides.length-1]?.after(newSlide);
          nextId=`${path}::${slides.length}`;
        });
        return withDeckTemplate({...project,files,page:nextId,order:[...project.order,nextId]});
      });
    } else {
      const path=uniqueName(current.files,'slide','html');
      const text='<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Untitled slide</title><style>html,body{margin:0;min-height:100%;}body{min-height:100vh;background:#fffdfa;color:#282334;font-family:Arial,sans-serif;position:relative;}</style></head><body></body></html>';
      commit(project=>withDeckTemplate({...project,files:{...project.files,[path]:htmlFile(path,text)},page:path,order:[...project.order,path]}));
    }
    setSelected(null);
    setStatus(`Blank slide added${templateName?` with the “${templateName}” template`:''}. Use Insert to add text, shapes, or media.`);
  };
  const duplicatePage = () => {
    if(!activePage)return;
    flushLiveDraft();
    const {path,index}=pageParts(activePage);
    if(index!==null && readEmbeddedSlides(current.files[path]?.text||'')){
      commit(project=>{
        const text=editEmbeddedSlides(project.files[path].text||'',slides=>slides.splice(index+1,0,{...slides[index],title:`${slides[index].title} (copy)`}));
        const files={...project.files,[path]:htmlFile(path,text)};
        return {...project,files,page:`${path}::${index+1}`,order:embeddedOrder(project,files,path)};
      });
    }else if(index!==null){
      let nextId='';
      commit(project=>{
        const files=editFile(project.files,path,doc=>{
          const slide=slideElements(doc)[index];
          if(!slide)return;
          // The copy gets its own ids and group names, or moving a group on one slide would move its twin as well.
          const copy=slide.cloneNode(true) as Element;
          remapClonedIds(doc,[copy]);
          slide.after(copy);
          nextId=`${path}::${index+1}`;
        });
        return {...project,files,page:nextId||project.page,order:nextId?sectionOrder(project,files,path,index,1):project.order};
      });
    }else{
      const next=uniqueName(current.files,path.replace(/\.html?$/i,'-copy'),'html');
      commit(project=>({...project,files:{...project.files,[next]:htmlFile(next,project.files[path].text||'')},page:next,order:[...project.order.slice(0,project.order.indexOf(path)+1),next,...project.order.slice(project.order.indexOf(path)+1)]}));
    }
    setSelected(null);
  };
  const deletePage = () => {
    if(!activePage || pages.length<=1){setStatus('Keep at least one slide in the presentation.');return}
    flushLiveDraft();
    const {path,index}=pageParts(activePage);
    const next=pages[Math.min(pages.indexOf(activePage)+1,pages.length-1)]===activePage?pages[pages.indexOf(activePage)-1]:pages[Math.min(pages.indexOf(activePage)+1,pages.length-1)];
    const embedded=index!==null?readEmbeddedSlides(current.files[path]?.text||''):null;
    if(embedded && embedded.slides.length<=1){setStatus('Keep at least one slide inside this single-file presentation.');return}
    if(embedded && index!==null){
      commit(project=>{
        const text=editEmbeddedSlides(project.files[path].text||'',slides=>slides.splice(index,1));
        const files={...project.files,[path]:htmlFile(path,text)};
        return {...project,files,page:`${path}::${Math.min(index,embedded.slides.length-2)}`,order:embeddedOrder(project,files,path)};
      });
    }else if(index!==null){
      commit(project=>{
        const files=editFile(project.files,path,doc=>slideElements(doc)[index]?.remove());
        const order=sectionOrder(project,files,path,index,-1);
        // Sections after the removed one moved up a position.
        const after=next?pageParts(next):null;
        const shown=after&&after.path===path&&after.index!==null&&after.index>index?`${path}::${after.index-1}`:next;
        return {...project,files,page:order.find(id=>id===shown)||order.find(id=>pageParts(id).path===path)||order[0]||null,order};
      });
    }else{
      commit(project=>{
        const files={...project.files};delete files[path];
        return {...project,files,page:next,order:project.order.filter(id=>id!==path)};
      });
    }
    setSelected(null);
  };
  const reorderPage = async (sourcePage:string, targetPage:string, placement:SlideDropPlacement) => {
    if(!canReorderSlides(sourcePage,targetPage)){
      setStatus('Slides inside a single-file deck can only be reordered within that deck.');return;
    }
    try {
      await flushCanvas();
      flushLiveDraft();
      commit(project=>{
        const actual=getPages(project.files);
        const ordered=[...project.order.filter(page=>actual.includes(page)),...actual.filter(page=>!project.order.includes(page))];
        const nextOrder=moveSlideInOrder(ordered,sourcePage,targetPage,placement);
        if(nextOrder===ordered)return project;
        const {path,index}=pageParts(sourcePage);
        if(index===null)return {...project,order:nextOrder};
        const permutation=nextOrder.filter(page=>pageParts(page).path===path);
        const embedded=readEmbeddedSlides(project.files[path].text||'');
        let text:string;
        if(embedded){
          text=editEmbeddedSlides(project.files[path].text||'',slides=>{
            const originals=[...slides];
            slides.splice(0,slides.length,...permutation.map(page=>originals[pageParts(page).index!]));
          });
        }else{
          const doc=parseHtml(project.files[path].text||''),slides=slideElements(doc);
          const targetIndex=pageParts(targetPage).index!;
          if(placement==='before')slides[targetIndex].before(slides[index]);
          else slides[targetIndex].after(slides[index]);
          text=serializeHtml(doc);
        }
        const remapped=new Map(permutation.map((page,i)=>[page,`${path}::${i}`]));
        return {...project,files:{...project.files,[path]:htmlFile(path,text)},
          page:project.page ? remapped.get(project.page)||project.page : null,
          order:nextOrder.map(page=>remapped.get(page)||page)};
      });
      setSelected(null);setSelectedGroup([]);setColumnContext(null);setContextMenu(null);
      setStatus('Slide order updated.');
    }catch(error){setStatus(`Reorder failed: ${error instanceof Error ? error.message : String(error)}`);}
  };
  const movePage = (direction:-1|1) => {
    if(!activePage)return;
    flushLiveDraft();
    const {path,index}=pageParts(activePage);
    if(index!==null && readEmbeddedSlides(current.files[path]?.text||'')){
      const target=index+direction;
      commit(project=>{
        const count=readEmbeddedSlides(project.files[path].text||'')!.slides.length;
        if(target<0||target>=count)return project;
        const text=editEmbeddedSlides(project.files[path].text||'',slides=>{[slides[index],slides[target]]=[slides[target],slides[index]]});
        const files={...project.files,[path]:htmlFile(path,text)};
        return {...project,files,page:`${path}::${target}`,order:embeddedOrder(project,files,path)};
      });
    }else if(index!==null){
      const target=index+direction;
      commit(project=>{
        const doc=parseHtml(project.files[path].text||'');
        const slides=slideElements(doc);
        if(target<0||target>=slides.length)return project;
        const slide=slides[index];
        if(direction<0) slides[target].before(slide);
        else slides[target].after(slide);
        declareUtf8(doc);
        const files={...project.files,[path]:htmlFile(path,serializeHtml(doc))};
        // The two sections traded places inside the file, so the saved order itself stays: each position now
        // shows the other slide, and pages of other files keep their place.
        const actual=getPages(files);
        return {...project,files,page:`${path}::${target}`,
          order:[...project.order.filter(page=>actual.includes(page)),...actual.filter(page=>!project.order.includes(page))]};
      });
    }else{
      commit(project=>{
        const order=[...project.order],i=order.indexOf(activePage),j=i+direction;
        if(j<0||j>=order.length)return project;
        [order[i],order[j]]=[order[j],order[i]];
        return {...project,order};
      });
      setStatus('Slide order updated. A presentation-order.json manifest will be included in the export for separate-page decks.');
    }
  };
  const undo = () => changeHistory('undo');
  const redo = () => changeHistory('redo');
  const exportZip = async () => {
    try {
      await flushCanvas();
      const snapshot=exportSnapshot();
      const zip=new JSZip();
      for(const [path,file] of Object.entries(snapshot.files)){
        const text=file.text!==undefined&&/\.html?$/i.test(path)?injectEffectsIntoSource(file.text):file.text;
        // A file that was not changed is written byte for byte, in whatever encoding it came in. Edited text is UTF-8.
        zip.file(path,text===undefined||text===file.text?file.blob:text,{compression:isCompressedMedia(path)?'STORE':'DEFLATE'});
      }
      const separatePages=current.order.some(page=>pageParts(page).index===null) && pages.length>1;
      // Never the name of one of the user's own files: a slide called presentation.html must survive the export.
      const launcher=launcherPath(snapshot.files);
      if(separatePages) {
        zip.file(orderManifestPath(snapshot.files),JSON.stringify({slides:pages},null,2));
        // One entry per file; a file with several sections plays them itself.
        const options=[...new Set(pages.map(page=>pageParts(page).path))].map(path=>
          `<option value="${encodeUrlPath(path).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;')}">${path.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</option>`).join('');
        zip.file(launcher,`<!DOCTYPE html><html data-studio-launcher lang="en"><head><meta charset="utf-8"><title>Presentation</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>
          html,body{margin:0;height:100%;background:#101a35;color:white;font:14px Arial,sans-serif}
          main{height:calc(100% - 52px)}iframe{width:100%;height:100%;border:0;background:white}
          nav{height:52px;display:flex;align-items:center;justify-content:center;gap:16px}
          button,select{background:#293451;color:white;border:1px solid #65718d;border-radius:6px;padding:8px 12px;cursor:pointer}
        </style></head><body><main><iframe id="slide" title="Slide"></iframe></main><nav>
          <button id="prev" aria-label="Previous slide">← Previous</button><select id="pages" aria-label="Select slide">${options}</select>
          <button id="next" aria-label="Next slide">Next →</button></nav>
          <script>const p=document.getElementById('pages'),f=document.getElementById('slide');
          function show(i){p.selectedIndex=Math.max(0,Math.min(p.options.length-1,i));f.src=p.value}
          document.getElementById('prev').onclick=()=>show(p.selectedIndex-1);
          document.getElementById('next').onclick=()=>show(p.selectedIndex+1);
          p.onchange=()=>show(p.selectedIndex);
          const keys=e=>{if(e.key==='ArrowRight')show(p.selectedIndex+1);if(e.key==='ArrowLeft')show(p.selectedIndex-1)};
          document.onkeydown=keys;
          // After a click on the slide the keys go to its frame; listen there too where the browser allows it.
          f.onload=()=>{try{f.contentWindow.addEventListener('keydown',keys)}catch(e){}};
          show(0);<\/script></body></html>`);
      }
      const blob=await zip.generateAsync({type:'blob',compression:'DEFLATE'});
      const url=URL.createObjectURL(blob);
      const link=document.createElement('a');
      link.href=url;link.download='html-presentation.zip';document.body.append(link);link.click();link.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
      savedFilesRef.current=historyRef.current.current.files;
      setStatus(separatePages
        ? `Presentation exported. Open ${launcher} from the ZIP to play your chosen slide order.`
        : 'Presentation exported. Open the HTML file from the ZIP to play it.');
    } catch(error) {setStatus(`Export failed: ${String(error)}`)}
  };
  const downloadHtml = async (force:boolean) => {
    await flushCanvas();
    const {html,filename,missingMedia,externalResources}=await buildStandaloneHtml(exportSnapshot().files,pages);
    if(missingMedia.length && !force){
      setExportWarning(missingMedia);
      setStatus(`Warning: ${missingMedia.length} missing media file${missingMedia.length===1?'':'s'}. HTML export paused.`);
      return;
    }
    setExportWarning([]);
    const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;
    link.download=filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
    savedFilesRef.current=historyRef.current.current.files;
    const online=externalResources.length
      ? ` ${externalResources.length} resource${externalResources.length===1?' is':'s are'} still loaded from the web (${externalResources.slice(0,2).join(', ')}${externalResources.length>2?'…':''}), so ${externalResources.length===1?'it needs':'they need'} a connection.`
      : '';
    setStatus((missingMedia.length
      ? `Single HTML exported as ${filename} with ${missingMedia.length} missing media file${missingMedia.length===1?'':'s'} replaced by empty media.`
      : `Single HTML exported as ${filename}. All referenced project assets are embedded in the file.`)+online);
  };
  const exportHtml=()=>downloadHtml(false);
  const forceExportHtml=()=>downloadHtml(true);
  const columnControls=getColumnControls({
    context:columnContext,activePage,selected:selected?.isSlide?null:selected,selectedGroup,flushDraft:flushLiveDraft,setStatus,
    mutate:edit=>{
      if(!activePage)return;
      const {path,index}=pageParts(activePage);
      commit(project=>{
        let changed=false;
        const files=editFile(project.files,path,doc=>{changed=edit(doc,activeContainer(doc,index))},index);
        return changed?{...project,files}:project;
      });
    },
    finish:layout=>{
      setColumnContext(null);
      setSelectedGroup([]);
      // Structural layout changes must not implicitly select the slide root.
      setSelected(null);
    },
  });
  const previewColumnGap=(gap:number)=>{
    if(!columnContext||!activePage||mode!=='edit'||!Number.isFinite(gap)||gap<0||gap>120)return;
    const path=columnContext.layout.path;
    if(liveDraftRef.current&&(liveDraftRef.current.page!==activePage||liveDraftRef.current.path.join('.')!==path.join('.')))flushLiveDraft();
    const previous=liveDraftRef.current;
    liveDraftRef.current={page:activePage,path,text:previous?.text,segments:previous?.segments,styles:{...previous?.styles,gap:`${gap}px`}};
    previewRef.current?.contentWindow?.postMessage({__studioPatch:true,path,styles:{gap:`${gap}px`}},'*');
  };
  const editDesignPages=(requested:string[],edit:Parameters<DesignToolsApi['editPages']>[1],label:string,preserveReplacement=false)=>{
    if(mode!=='edit')return;
    const snapshot=exportSnapshot();
    const targets=[...new Set(requested)].filter(page=>pages.includes(page));
    if(!targets.length){setStatus('Choose a slide before using design tools.');return}
    let files=snapshot.files;
    let nextSelected:Selected|null=selected;
    let nextGroup=selectedGroup;
    try{
      for(const page of targets){
        const {path,index}=pageParts(page);
        const embedded=index!==null&&!!readEmbeddedSlides(files[path]?.text||'');
        files=editFile(files,path,doc=>{
          const root=pageRootElement(doc,embedded,index);
          const previousSelected=page===activePage&&selected?getAtPath(doc,selected.path):null;
          const previousGroup=page===activePage?selectedGroup.map(path=>getAtPath(doc,path)):null;
          edit(doc,root,page);
          if(page===activePage){
            const retained=previousSelected&&doc.body.contains(previousSelected)?previousSelected
              :preserveReplacement&&selected?getAtPath(doc,selected.path):null;
            nextSelected=retained&&selected
              ?{...selected,path:pathOf(retained,doc.body)!,tag:retained.tagName.toLowerCase(),
                text:retained.textContent||'',textEditable:canEditText(retained),textSegments:directTextSegments(retained)}
              :null;
            nextGroup=previousGroup?.filter((element):element is Element=>!!element&&doc.body.contains(element))
              .map(element=>pathOf(element,doc.body)!).filter(Boolean)||[];
          }
        },index);
      }
      const changed=Object.keys(files).some(path=>files[path].text!==snapshot.files[path]?.text);
      if(!changed){setStatus('No changes were needed.');return}
      commit(project=>({...project,files:mergeChangedFiles(project.files,snapshot.files,files)}));
      setSelected(nextSelected);setSelectedGroup(nextGroup);setColumnContext(null);setContextMenu(null);
      liveEditsRef.current=new WeakSet<StudioFiles>();
      setStatus(`${label} Undo restores the previous design.`);
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      setStatus(`Design update failed: ${message}`);
      throw error;
    }
  };
  const designApi:DesignToolsApi={
    files:current.files,pages,activePage,selected,
    selectedPaths:selectedGroup.length?selectedGroup:selected&&!selected.isSlide?[selected.path]:[],
    editPages:editDesignPages,
    editActive:(edit,label,options)=>editDesignPages(activePage?[activePage]:[],edit,label,options?.preserveSelection===true),
    flush:flushCanvas,
    editFiles:(edit,label)=>{
      if(mode!=='edit')return;
      const snapshot=exportSnapshot();
      try{
        const files=edit(snapshot.files);
        if(files===snapshot.files)return;
        commit(project=>({...project,files:mergeChangedFiles(project.files,snapshot.files,files)}));
        setStatus(label);
      }catch(error){
        setStatus(`Design update failed: ${error instanceof Error?error.message:String(error)}`);
        throw error;
      }
    },
    send:command=>{
      if(mode==='edit'&&activePage)previewRef.current?.contentWindow?.postMessage({__studioDesignCommand:true,...command},'*');
    },
    updateStyles,
    status:setStatus,
  };
  return {
    designApi,
    ...columnControls,
    contextMenu,closeContextMenu,selectFromContext,reorderFromContext,
    clearSelection,
    previewColumnGap,
    files:current.files,pages,pageTitle,activePage,selected,selectedGroup,selectionTool,setSelectionTool,previewHtml,previewVersion:preview.version,previewLoading,status,previewRef,onPreviewLoad,mode,setMode,
    importFiles,importZip,appendFiles,appendZip,newProject,openPage,addPage,duplicatePage,deletePage,movePage,reorderPage,addText,addShape,
    addImage,addVideo,addAudio,insertAsset,replaceSelectedImage,previewSelectedText,previewTextSegment,previewStyle,previewStyles,updateSelectedText,updateTextSegment,updateStyle,updateStyles,resetStyle,deleteSelected,duplicateSelected,
    renameProjectImage,repairProjectImage,uploadMissingImage,
    copySelected,cutSelected,pasteObjects,canCopy,canCut,canPaste,
    arrangeSelection,bringForward,sendBackward,undo,redo,canUndo:history.past.length>0,canRedo:history.future.length>0,
    exportZip,exportHtml,forceExportHtml,exportWarning,clearExportWarning:()=>setExportWarning([]),
    onPreviewMessage,onPreviewNavigated,hasUnsavedChanges,transition,setTransition,animation,setAnimation,
  };
}