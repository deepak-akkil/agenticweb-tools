import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import type { DesignToolsApi } from './designToolsApi';
import {
  applyTemplateToRoot, DEFAULT_DECK_TEMPLATE, DEFAULT_TEMPLATE_LAYOUT, DECK_TEMPLATES_FILE, DECK_TEMPLATES_STORAGE_KEY,
  mergeDeckTemplates, normalizeDeckTemplate, parseDeckTemplateBundle, projectTemplateFile, removeTemplateFromRoot,
  TEMPLATE_ITEM_KINDS, templateItemEnabled, templateItemLayout, exportDeckTemplateBundle,
  type DeckTemplate, type TemplateItemKind, type TemplateItemLayout,
} from './deckTemplates';
import { BackgroundImageFields, ControlField } from './templateFields';
import { TemplateSlideDesigner } from './TemplateSlideDesigner';
import { TemplateSlideStage } from './TemplateSlideStage';
import './deckTemplates.css';

type Props={api:DesignToolsApi};
type Scope='current'|'all'|'chosen';

function newTemplateId() {
  const token=typeof crypto!=='undefined'&&'randomUUID' in crypto
    ?crypto.randomUUID():`${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;
  return `deck-${token.toLowerCase().replace(/[^a-z0-9-]/g,'')}`;
}

function readLocalTemplates():DeckTemplate[] {
  try {
    const stored=localStorage.getItem(DECK_TEMPLATES_STORAGE_KEY);
    return stored?parseDeckTemplateBundle(stored):[];
  } catch { return [] }
}

const ITEM_NAMES:Record<TemplateItemKind,string> = {logo:'logo',footer:'footer text',number:'slide number'};

export function DeckTemplateControls({api}:Props) {
  const [templates,setTemplates]=useState<DeckTemplate[]>(readLocalTemplates);
  const [draft,setDraft]=useState<DeckTemplate>({...DEFAULT_DECK_TEMPLATE});
  const [selectedId,setSelectedId]=useState('');
  const [scope,setScope]=useState<Scope>('current');
  const [chosenPages,setChosenPages]=useState<string[]>(api.activePage?[api.activePage]:[]);
  const [forceUniform,setForceUniform]=useState(false);
  const [designerOpen,setDesignerOpen]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');

  useEffect(()=>{
    const file=api.files[DECK_TEMPLATES_FILE];
    if(!file?.text)return;
    try {
      const imported=parseDeckTemplateBundle(file.text);
      setTemplates(current=>mergeDeckTemplates(current,imported));
      try {localStorage.setItem(DECK_TEMPLATES_STORAGE_KEY,exportDeckTemplateBundle(mergeDeckTemplates(readLocalTemplates(),imported)))}
      catch {setError('Project templates were loaded, but browser storage is full or unavailable.')}
    } catch {
      setError('Project template metadata could not be read. Existing templates were kept.');
    }
  },[api.files]);

  const targetPages=useMemo(()=>{
    if(scope==='all')return [...api.pages];
    if(scope==='chosen')return chosenPages.filter(page=>api.pages.includes(page));
    return api.activePage?[api.activePage]:[];
  },[scope,chosenPages,api.pages,api.activePage]);

  const change=<K extends keyof DeckTemplate>(key:K,value:DeckTemplate[K])=>
    setDraft(current=>({...current,[key]:value}));

  const changeItem=(kind:TemplateItemKind,patch:Partial<TemplateItemLayout>)=>
    setDraft(current=>({...current,layout:{...current.layout,[kind]:{...templateItemLayout(current,kind),...patch}}}));

  const resetLayout=()=>setDraft(current=>({
    ...current,
    layout:{logo:{...DEFAULT_TEMPLATE_LAYOUT.logo},footer:{...DEFAULT_TEMPLATE_LAYOUT.footer},number:{...DEFAULT_TEMPLATE_LAYOUT.number}},
  }));

  const storeTemplates=(next:DeckTemplate[],label:string)=>{
    setTemplates(next);
    setError('');
    try {localStorage.setItem(DECK_TEMPLATES_STORAGE_KEY,exportDeckTemplateBundle(next))}
    catch {setError('Browser storage is full or unavailable. The project copy is still saved.')}
    api.editFiles(files=>({...files,[DECK_TEMPLATES_FILE]:projectTemplateFile(next)}),label);
    api.status(label);
  };

  const save=()=>{
    const normalized=normalizeDeckTemplate({...draft,id:draft.id||selectedId||newTemplateId()});
    if(!normalized?.name){setError('Enter a name before saving this template.');return}
    const next=mergeDeckTemplates(templates.filter(item=>item.id!==normalized.id),[normalized]);
    storeTemplates(next,`Saved deck template “${normalized.name}”.`);
    setDraft(normalized);
    setSelectedId(normalized.id);
    setMessage('Saved for reuse in this browser and added to project files.');
  };

  const chooseTemplate=(id:string)=>{
    setSelectedId(id);
    const found=templates.find(item=>item.id===id);
    setDraft(found?{...found}:{...DEFAULT_DECK_TEMPLATE,id:''});
    setError('');
    setMessage(found?`Editing “${found.name}”.`:'Editing a new template.');
  };

  const removeSaved=()=>{
    const found=templates.find(item=>item.id===selectedId);
    if(!found)return;
    const next=templates.filter(item=>item.id!==selectedId);
    storeTemplates(next,`Deleted saved template “${found.name}”. Applied slides are unchanged.`);
    setSelectedId('');
    setDraft({...found});
    setMessage('Saved template deleted. Use Remove applied template to clear it from slides.');
  };

  /** Applies the draft to the chosen slides (the scope selector, unless `pages` is given). Returns whether it was applied. */
  const apply=(pages?:string[]):boolean=>{
    const slides=pages||targetPages;
    if(!slides.length){setError(scope==='chosen'&&!pages?'Choose at least one slide.':'There is no slide in this scope.');return false}
    const template=normalizeDeckTemplate({...draft,id:draft.id||selectedId||newTemplateId()});
    if(!template){setError('This template configuration is invalid.');return false}
    api.editPages(slides,(doc,root,page)=>{
      applyTemplateToRoot(doc,root,template,api.pages.indexOf(page),api.pages.length,forceUniform,page);
    },`Apply deck template “${template.name||'Untitled'}”`);
    setDraft(template);
    setMessage(`Applied to ${slides.length} slide${slides.length===1?'':'s'}${forceUniform?' with local styles reset':''}.`);
    setError('');
    api.status(`Deck template applied to ${slides.length} slide${slides.length===1?'':'s'}. One undo restores the previous slide styling.`);
    return true;
  };

  const clearApplied=()=>{
    if(!targetPages.length){setError(scope==='chosen'?'Choose at least one slide.':'There is no slide in this scope.');return}
    const id=draft.id||selectedId;
    if(!id){setError('Choose or save a template before removing it from slides.');return}
    api.editPages(targetPages,(doc,root)=>{
      removeTemplateFromRoot(doc,root,id);
    },`Remove deck template “${draft.name||'Untitled'}”`);
    setMessage(`Removed template-owned styles, background image, logo, footer text, and slide number from ${targetPages.length} slide${targetPages.length===1?'':'s'}.`);
    setError('');
  };

  const toggleChosen=(page:string,checked:boolean)=>{
    setChosenPages(current=>checked?[...new Set([...current,page])]:current.filter(item=>item!==page));
  };

  const importTemplates=async(event:ChangeEvent<HTMLInputElement>)=>{
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file)return;
    try {
      const incoming=parseDeckTemplateBundle(await file.text());
      const next=mergeDeckTemplates(templates,incoming);
      storeTemplates(next,`Imported ${incoming.length} deck template${incoming.length===1?'':'s'}.`);
      setMessage(`Imported ${incoming.length} template${incoming.length===1?'':'s'}.`);
    } catch (reason) {
      setError(`Template import failed: ${reason instanceof Error?reason.message:String(reason)}`);
    }
  };

  const exportTemplates=()=>{
    if(!templates.length){setError('Save a template before exporting.');return}
    const url=URL.createObjectURL(new Blob([exportDeckTemplateBundle(templates)],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;link.download='deck-templates.json';link.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
    setMessage(`Exported ${templates.length} saved template${templates.length===1?'':'s'}.`);
    setError('');
  };

  const shownItems=TEMPLATE_ITEM_KINDS.filter(kind=>templateItemEnabled(draft,kind)).map(kind=>ITEM_NAMES[kind]);

  return <section className="deck-template-controls" data-testid="section-deck-template-controls" aria-label="Deck templates">
    <header className="deck-template-heading">
      <div><span className="deck-template-kicker">MASTER DESIGN</span><h2>Deck templates</h2></div>
      <span className="deck-template-count" aria-label={`${templates.length} saved templates`}>{templates.length}</span>
    </header>
    <p className="deck-template-intro">Set shared typography and color, a background image, and a template slide for the logo, footer text, and slide number. Existing local styles stay in place unless force uniform is enabled.</p>

    <ControlField label="Saved templates">
      <select className="deck-template-select" value={selectedId} onChange={event=>chooseTemplate(event.target.value)} data-testid="select-deck-template">
        <option value="">New template</option>
        {templates.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </ControlField>
    <ControlField label="Template name">
      <input className="deck-template-input" value={draft.name} maxLength={80} onChange={event=>change('name',event.target.value)} data-testid="input-deck-template-name" />
    </ControlField>

    <div className="deck-template-group">
      <h3>Typography</h3>
      <ControlField label="Heading font"><input className="deck-template-input" value={draft.headingFont} onChange={event=>change('headingFont',event.target.value)} data-testid="input-template-heading-font" /></ControlField>
      <ControlField label="Body font"><input className="deck-template-input" value={draft.bodyFont} onChange={event=>change('bodyFont',event.target.value)} data-testid="input-template-body-font" /></ControlField>
      <div className="deck-template-grid">
        <ControlField label="Title size (px)"><input className="deck-template-input" type="number" min="12" max="160" value={draft.titleSize} onChange={event=>change('titleSize',Number(event.target.value))} data-testid="input-template-title-size" /></ControlField>
        <ControlField label="Body size (px)"><input className="deck-template-input" type="number" min="8" max="96" value={draft.bodySize} onChange={event=>change('bodySize',Number(event.target.value))} data-testid="input-template-body-size" /></ControlField>
      </div>
    </div>

    <div className="deck-template-group">
      <h3>Palette</h3>
      <div className="deck-template-grid">
        {([
          ['background','Background'],['text','Body text'],['title','Title'],['accent','Accent'],['muted','Muted'],
        ] as const).map(([key,label])=><ControlField key={key} label={label}>
          <input className="deck-template-color" type="color" value={draft[key]} onChange={event=>change(key,event.target.value)} data-testid={`input-template-${key}`} />
        </ControlField>)}
      </div>
    </div>

    <div className="deck-template-group">
      <h3>Background image</h3>
      <BackgroundImageFields draft={draft} onChange={change} onError={setError} />
    </div>

    <div className="deck-template-group deck-template-slide-group">
      <h3>Template slide</h3>
      <TemplateSlideStage template={draft} label="Template slide preview" testId="preview-deck-template" />
      <p className="deck-template-note" data-testid="text-template-items">{shownItems.length
        ?`Added to every slide as separate items: ${shownItems.join(', ')}.`
        :'Add a logo, footer text, or slide numbers in the designer.'}</p>
      <button type="button" className="deck-template-design-button" onClick={()=>setDesignerOpen(true)} data-testid="button-open-template-designer">Design template slide</button>
    </div>

    <div className="deck-template-group">
      <h3>Apply to slides</h3>
      <ControlField label="Slide scope">
        <select className="deck-template-select" value={scope} onChange={event=>setScope(event.target.value as Scope)} data-testid="select-template-scope">
          <option value="current">Current slide</option><option value="all">All slides</option><option value="chosen">Choose slides</option>
        </select>
      </ControlField>
      {scope==='chosen'&&<fieldset className="deck-template-page-list" data-testid="list-template-pages">
        <legend>Choose slides</legend>
        {api.pages.map((page,index)=><label key={`${page}-${index}`}><input type="checkbox" checked={chosenPages.includes(page)} onChange={event=>toggleChosen(page,event.target.checked)} data-testid={`checkbox-template-page-${index}`} /><span>{index+1}. {page}</span></label>)}
        {!api.pages.length&&<span>No slides are available.</span>}
      </fieldset>}
      <label className="deck-template-check deck-template-force">
        <input type="checkbox" checked={forceUniform} onChange={event=>setForceUniform(event.target.checked)} data-testid="checkbox-template-force-uniform" />
        Force uniform styles
      </label>
      {forceUniform&&<p className="deck-template-warning" role="alert" data-testid="warning-template-force">This resets local inline font, text-color, and background styles on the selected slide roots and descendants before applying shared defaults.</p>}
      <div className="deck-template-actions">
        <button type="button" className="deck-template-primary" onClick={()=>apply()} disabled={!targetPages.length} data-testid="button-template-apply">Apply template</button>
        <button type="button" onClick={clearApplied} disabled={!targetPages.length} data-testid="button-template-clear">Remove applied template</button>
      </div>
    </div>

    <div className="deck-template-actions deck-template-manage">
      <button type="button" onClick={save} data-testid="button-template-save">Save template</button>
      <button type="button" onClick={removeSaved} disabled={!selectedId} data-testid="button-template-delete">Delete saved</button>
      <button type="button" onClick={exportTemplates} data-testid="button-template-export">Export JSON</button>
      <label className="deck-template-import">Import JSON<input type="file" accept="application/json,.json" onChange={importTemplates} data-testid="input-template-import" /></label>
    </div>
    {error&&<p className="deck-template-error" role="alert" data-testid="text-template-error">{error}</p>}
    {message&&<p className="deck-template-message" role="status" data-testid="text-template-status">{message}</p>}
    <TemplateSlideDesigner open={designerOpen} onOpenChange={setDesignerOpen} draft={draft} onChange={change} onItem={changeItem}
      onResetLayout={resetLayout} onError={setError} forceUniform={forceUniform} onForceUniformChange={setForceUniform}
      onApplyAll={()=>apply([...api.pages])} slideCount={api.pages.length} message={message} error={error} />
  </section>;
}