import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Copy, FileArchive, FileText, FolderOpen, GripVertical, Image as ImageIcon, LockKeyhole, Maximize2, Music2, Plus, Trash2, Video } from 'lucide-react';
import type { usePresentationStudio } from './usePresentationStudio';
import type { StudioFile } from './preview';
import { SlideThumbnail } from './SlideThumbnail';
import { AssetPreviewModal, kindOf, sizeLabel, useBlobUrl } from './AssetPreview';
import { canReorderSlides, type SlideDropPlacement } from './slideReorder';
import './ProjectSidebar.css';

type Studio = ReturnType<typeof usePresentationStudio>;
type Props = { studio: Studio; pageIndex: number; viewport: { width: number; height: number }; onAddFiles: () => void; onAddFolder: () => void; onAddZip: () => void; onRepairImages: () => void; onDeletePage: () => void };
const TABS = ['slides', 'media'] as const;
type Tab = typeof TABS[number];

function IconBtn({ title, onClick, disabled, children, id }: { title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode; id: string }) {
  return <button className="ps-icon" title={title} aria-label={title} onClick={onClick} disabled={disabled} data-testid={id}>{children}</button>;
}

function AssetCard({ file, canInsert, onInsert, onExpand }: { file: StudioFile; canInsert: boolean; onInsert: () => void; onExpand: () => void }) {
  const kind = kindOf(file.path);
  const url = useBlobUrl(kind === 'image' || kind === 'video' || kind === 'audio' ? file.blob : undefined);
  const insertable = kind === 'image' || kind === 'video' || kind === 'audio';
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const Icon = kind === 'image' ? ImageIcon : kind === 'video' ? Video : kind === 'audio' ? Music2 : kind === 'text' || kind === 'pdf' ? FileText : FileArchive;
  return <li className="ps-asset" data-testid={`file-${file.path}`}>
    <div className="ps-asset-preview">
      {failed ? <span className="ps-preview-error">Preview unavailable in this browser.</span> : <>
      {kind === 'image' && url && <img src={url} alt={file.path} loading="lazy" onError={() => setFailed(true)} />}
      {kind === 'video' && url && <video src={url} controls preload="metadata" onError={() => setFailed(true)} />}
      {kind === 'audio' && url && <audio src={url} controls preload="none" onError={() => setFailed(true)} />}
      {!insertable && <span className="ps-asset-icon"><Icon size={22} /></span>}
      </>}
    </div>
    <div className="ps-asset-meta"><Icon size={12} /><span title={file.path}>{file.path}</span><em>{sizeLabel(file.blob.size)}</em></div>
    <div className="ps-asset-actions">
      <button onClick={onExpand} data-testid={`button-preview-${file.path}`}><Maximize2 size={12} /> Preview</button>
      {insertable && <button className="primary" onClick={onInsert} disabled={!canInsert} title={canInsert ? `Place ${file.path} on slide` : 'Create a slide to place this media'} data-testid={`button-insert-${file.path}`}><Plus size={12} /> Insert</button>}
    </div>
  </li>;
}

export function ProjectSidebar({ studio, pageIndex, viewport, onAddFiles, onAddFolder, onAddZip, onRepairImages, onDeletePage }: Props) {
  const [tab, setTab] = useState<Tab>('slides');
  const [open, setOpen] = useState<string | null>(null);
  const closePreview = useCallback(() => setOpen(null), []);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const draggedSlide = useRef<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{page:string;placement:SlideDropPlacement} | null>(null);
  const finishDrag = () => { draggedSlide.current=null;setDragged(null);setDropTarget(null); };
  const nearestRow = (event:DragEvent<HTMLDivElement>) => {
    const rows=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-slide-id]'));
    return rows.find(row=>event.clientY<=row.getBoundingClientRect().bottom)||rows[rows.length-1];
  };
  const dragOver = (event:DragEvent<HTMLDivElement>, page:string, rect=event.currentTarget.getBoundingClientRect()) => {
    const source=draggedSlide.current;
    if(!source)return;
    event.stopPropagation();
    if(!canReorderSlides(source,page)){event.dataTransfer.dropEffect='none';setDropTarget(null);return;}
    event.preventDefault();event.dataTransfer.dropEffect='move';
    const placement=event.clientY < rect.top + rect.height/2 ? 'before' : 'after';
    setDropTarget(source===page ? null : {page,placement});
    const body=event.currentTarget.closest<HTMLElement>('.ps-body');
    if(body){
      const bounds=body.getBoundingClientRect();
      if(event.clientY<bounds.top+32)body.scrollTop-=12;
      else if(event.clientY>bounds.bottom-32)body.scrollTop+=12;
    }
  };
  const dropSlide = (event:DragEvent<HTMLDivElement>, page:string, rect=event.currentTarget.getBoundingClientRect()) => {
    const source=draggedSlide.current;
    if(!source)return;
    event.preventDefault();event.stopPropagation();
    const placement=event.clientY<rect.top+rect.height/2?'before':'after';
    finishDrag();
    void studio.reorderPage(source,page,placement);
  };
  const pages = studio.pages;
  const deckKey = [...new Set(pages.map(page => page.split('::')[0]))].sort().join('\n');
  useEffect(() => { setTab('slides');setOpen(null); }, [deckKey]);
  const hasPage = !!studio.activePage;
  const assets = useMemo(() => {
    const decks = new Set(pages.map(p => p.split('::')[0]));
    return Object.values(studio.files).filter(f => !decks.has(f.path));
  }, [studio.files, pages]);
  const total = Object.keys(studio.files).length;
  const preview = open ? studio.files[open] : undefined;

  const onKey = (e: KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    let n = i;
    if (e.key === 'ArrowRight') n = (i + 1) % 2; else if (e.key === 'ArrowLeft') n = (i + 1) % 2;
    else if (e.key === 'Home') n = 0; else if (e.key === 'End') n = 1; else return;
    e.preventDefault(); setTab(TABS[n]); refs.current[TABS[n]]?.focus();
  };

  return <aside id="project-sidebar" className="sidebar project-sidebar ps" aria-label="Slides and project files">
    <div className="ps-tabs" role="tablist" aria-label="Sidebar sections" onKeyDown={onKey}>
      {TABS.map(t => <button key={t} ref={el => { refs.current[t] = el; }} role="tab" id={`ps-tab-${t}`} aria-selected={tab === t} aria-controls={`ps-panel-${t}`} tabIndex={tab === t ? 0 : -1} className={tab === t ? 'on' : ''} onClick={() => setTab(t)} data-testid={`tab-${t}`}>
        {t === 'slides' ? 'Slides' : 'Media & files'}<span className="count">{String(t === 'slides' ? pages.length : assets.length).padStart(2, '0')}</span></button>)}
    </div>
    <div className="ps-body" role="tabpanel" id={`ps-panel-${tab}`} aria-labelledby={`ps-tab-${tab}`}>
      {tab === 'slides' ? <>
        {pages.length ? <div className="page-list"
          onDragOver={event=>{const row=nearestRow(event);if(row)dragOver(event,row.dataset.slideId!,row.getBoundingClientRect());}}
          onDrop={event=>{const row=nearestRow(event);if(row)dropSlide(event,row.dataset.slideId!,row.getBoundingClientRect());}}
          onDragLeave={event=>{
            if(!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))setDropTarget(null);
          }}>
          <span id="slide-drag-help" className="sr-only">Drag slides to reorder them within their deck, or use the Move slide up and Move slide down buttons.</span>
          {pages.map((page,index)=><div key={page} draggable={studio.mode==='edit'}
            className={`page-row ps-slide-draggable ${page===studio.activePage?'active':''} ${dragged===page?'is-dragging':''} ${dropTarget?.page===page?`drop-${dropTarget.placement}`:''}`}
            title="Drag to reorder slides" data-slide-id={page} data-testid={`draggable-slide-${index}`}
            onDragStart={event=>{
              event.stopPropagation();draggedSlide.current=page;setDragged(page);
              event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('application/x-forma-slide',page);
            }}
            onDragOver={event=>dragOver(event,page)} onDrop={event=>dropSlide(event,page)} onDragEnd={finishDrag}>
            <span className="ps-slide-grip" aria-hidden="true"><GripVertical size={12}/></span>
            <button className="page-select" aria-describedby="slide-drag-help" onClick={()=>studio.openPage(page)}
              title={studio.pageTitle(page)} data-testid={`button-open-page-${index}`}>
              <span className="page-number">{String(index+1).padStart(2,'0')}</span>
              <span className="slide-thumb-slot" data-testid={`thumb-slide-${index}`}><SlideThumbnail files={studio.files} page={page} width={viewport.width} height={viewport.height}/></span>
              <span className="page-meta"><span className="page-title">{studio.pageTitle(page)}</span><span className="page-index">SLIDE {index+1}</span></span>
            </button>
          </div>)}
        </div> : <div className="sidebar-empty">Your slides will appear here.</div>}
        <button className="side-add" onClick={studio.addPage} data-testid="button-add-page"><Plus size={14} /> New slide</button>
        {hasPage && <div className="slide-actions">
          <IconBtn id="button-duplicate-slide" title="Duplicate slide" onClick={studio.duplicatePage}><Copy size={14} /></IconBtn>
          <IconBtn id="button-move-slide-up" title="Move slide up" disabled={pageIndex <= 0} onClick={() => studio.movePage(-1)}><ArrowUp size={14} /></IconBtn>
          <IconBtn id="button-move-slide-down" title="Move slide down" disabled={pageIndex >= pages.length - 1} onClick={() => studio.movePage(1)}><ArrowDown size={14} /></IconBtn>
          <IconBtn id="button-delete-slide" title="Delete slide" onClick={onDeletePage}><Trash2 size={14} /></IconBtn>
        </div>}
      </> : <>
        <div className="upload-inline"><button onClick={onAddFiles} data-testid="button-add-files"><Plus size={13} /> Add files</button><button onClick={onAddFolder} data-testid="button-add-folder"><FolderOpen size={13} /> Folder</button><button onClick={onAddZip} data-testid="button-add-archive"><FileArchive size={13} /> ZIP</button></div>
        <button className="side-add" disabled={!total} onClick={onRepairImages} data-testid="button-repair-images"><ImageIcon size={14} /> Repair / rename images</button>
        <div className="ps-note">{pages.length} slide{pages.length === 1 ? '' : 's'} · {assets.length} file{assets.length === 1 ? '' : 's'}</div>
        {assets.length ? <ul className="ps-assets">{assets.map(f => <AssetCard key={f.path} file={f} canInsert={hasPage} onInsert={() => studio.insertAsset(f.path)} onExpand={() => setOpen(f.path)} />)}</ul> : <div className="sidebar-empty">No media yet. Add images, video or audio.</div>}
      </>}
    </div>
    <div className="side-foot"><span className="side-foot-icon"><LockKeyhole size={13} /></span><span>YOUR WORKSPACE IS PRIVATE<br /><b>Nothing leaves this device.</b></span></div>
    {preview && <AssetPreviewModal file={preview} onClose={closePreview} />}
  </aside>;
}
