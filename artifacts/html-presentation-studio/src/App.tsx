import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { usePresentationStudio } from './studio/usePresentationStudio';
import { usePreviewAspectRatio, type PreviewAspectRatio } from './studio/usePreviewAspectRatio';
import { SlidePreview } from './studio/SlidePreview';
import { installFramePolicy } from './studio/framePolicy';
import { readStageSize, type StageSize } from './studio/stageFit';
import { CanvasContextMenu } from './studio/CanvasContextMenu';
import { NON_TEXT_TAGS } from './studio/textEditing';
import { clipboardShortcutAction, isNativeClipboardTarget } from './studio/objectClipboard';
import { DesignToolsPanel } from './studio/DesignToolsPanel';
import { ProjectSidebar } from './studio/ProjectSidebar';
import { PaneResizeHandle } from './studio/PaneResizeHandle';
import { carriesFiles } from './studio/fileDrag';
import { usePaneResize } from './studio/usePaneResize';
import './studio/paneResize.css';
import { MixedTextControls } from './studio/MixedTextControls';
import { MediaRepairControls } from './studio/MediaRepairControls';
import { QuoteControls, ShadowControls, AdvancedStyleControls } from './studio/StyleControls';
import { SupportLink } from './site/SupportLink';
import { LogoMark } from './site/LogoMark';
import { useDocumentMeta } from './site/useDocumentMeta';
import { useLocation } from 'wouter';
import {
  AlignLeft, ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, Bold, Bot, BoxSelect,
  ChevronDown, ChevronLeft, Columns, ChevronRight, Circle, Copy, Download,
  FileArchive, FileText, FolderOpen, Grip, Image, Italic, Music2,
  Layers, LockKeyhole, Maximize2, Minus, MousePointer2, Move,
  Play, Plus, Presentation, RectangleHorizontal, Redo2, Shapes, Sparkles, Trash2,
  Type, Undo2, Upload, Video, X, Wand2
} from 'lucide-react';

type Studio = ReturnType<typeof usePresentationStudio>;
type ConfirmKind = 'page' | 'element' | 'new' | 'replace' | 'leave' | null;

const basename = (path: string) => path.split('::')[0].split('/').pop()?.replace(/\.html?$/i, '') || path;
const iconSize = 15;

function IconButton({ icon, title, onClick, disabled, className = '' }: {
  icon: ReactNode; title: string; onClick: () => void; disabled?: boolean; className?: string;
}) {
  return <button type="button" className={`icon-button ${className}`} onClick={onClick} disabled={disabled} title={title} aria-label={title} data-testid={`button-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>{icon}</button>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span className="field-label">{label}</span>{children}</label>;
}

function NumberField({ label, value, property, unit = 'px', min, studio }: { label: string; value?: string; property: string; unit?: string; min?: number; studio: Studio }) {
  // The field shows the computed value. Saving it on blur alone would turn a stylesheet value such as clamp(...)
  // into a fixed inline one just because the field was tabbed through, so only a typed change is saved.
  const edited = useRef(false);
  return <Field label={label}><div className="number-wrap"><input key={`${studio.selected?.path.join('-')}-${property}-${value}`} type="number" className="field-input" defaultValue={value ? parseFloat(value) || 0 : ''} placeholder="Auto" min={min ?? (property === 'opacity' ? 0 : undefined)} max={property === 'opacity' ? 1 : undefined} step={property === 'opacity' ? 0.05 : 1} onChange={e => { edited.current = true; if (e.target.value !== '') studio.previewStyle(property, `${min === undefined ? e.target.value : Math.max(min, Number(e.target.value))}${unit}`); }} onBlur={e => { if (!edited.current) return; edited.current = false; if (e.target.value !== '') { const normalized = min === undefined ? e.target.value : String(Math.max(min, Number(e.target.value))); if (normalized !== e.target.value) e.target.value = normalized; studio.updateStyle(property, `${normalized}${unit}`); } }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} data-testid={`input-${property}`} /><span>{unit || '×'}</span></div></Field>;
}

function DimensionField({ label, value, property, studio }: { label: string; value?: string; property: 'left' | 'top' | 'width' | 'height'; studio: Studio }) {
  const match = value?.trim().match(/^(-?\d+(?:\.\d+)?)(%|[a-z]+)$/i);
  const detectedUnit = match?.[2] || 'px';
  const [unit, setUnit] = useState(detectedUnit);
  const elementPath = studio.selected?.path.join('.');
  useEffect(() => { setUnit(detectedUnit); }, [elementPath, property, detectedUnit]);
  const number = match ? Number(match[1]) : undefined;
  const base = Number(studio.selected?.styles[property === 'top' || property === 'height' ? '__baseHeight' : '__baseWidth']);
  const computedPixels = parseFloat(studio.selected?.styles[`__computed${property[0].toUpperCase()}${property.slice(1)}`] || '');
  const switchUnit = (next: string) => {
    if (next === unit) return;
    setUnit(next);
    if (number === undefined || (next === '%' && (!Number.isFinite(base) || base <= 0))) return;
    const pixels = unit === '%' ? number * base / 100 : unit === 'px' ? number : computedPixels;
    if (!Number.isFinite(pixels)) return;
    const converted = next === '%' ? pixels / base * 100 : pixels;
    studio.updateStyle(property, `${Number(converted.toFixed(2))}${next}`);
  };
  return <Field label={label}><div className="number-wrap dimension-wrap">
    <input key={`${elementPath}-${property}-${value}-${unit}`} type="number" className="field-input"
      defaultValue={number ?? ''} placeholder="Auto" step="0.1"
      onChange={e => { if (e.target.value !== '') studio.previewStyle(property, `${e.target.value}${unit}`); }}
      onBlur={e => { if (e.target.value !== '' && Number(e.target.value) !== number) studio.updateStyle(property, `${e.target.value}${unit}`); }}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      data-testid={`input-${property}`} />
    <select className="dimension-unit" aria-label={`${label} unit`} value={unit}
      onChange={e => switchUnit(e.target.value)} data-testid={`select-${property}-unit`}>
      {unit !== '%' && unit !== 'px' && <option value={unit}>{unit}</option>}
      <option value="%">%</option><option value="px">px</option>
    </select>
  </div>{value && !match && <span className="field-hint">Current: {value}</span>}</Field>;
}

function ColorField({ label, property, value, studio }: { label: string; property: string; value?: string; studio: Studio }) {
  const rgb = value?.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  const color = value && /^#[0-9a-f]{6}$/i.test(value) ? value : rgb
    ? `#${rgb.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('')}`
    : property === 'color' ? '#292431' : '#f8f5ee';
  const [colorDraft,setColorDraft]=useState(color);
  const typed=useRef(false);
  useEffect(()=>setColorDraft(color),[studio.selected?.path.join('.'),color]);
  const cssName=property.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase());
  return <Field label={label}><div className="color-control"><input type="color" value={colorDraft} onChange={e => {setColorDraft(e.target.value);studio.previewStyle(property,e.target.value)}} onBlur={() => {if(colorDraft!==color)studio.updateStyle(property,colorDraft)}} aria-label={`${label} picker`} data-testid={`input-${property}-picker`} /><input type="text" key={`${studio.selected?.path.join('-')}-${property}-${value}`} defaultValue={value || ''} placeholder={color.toUpperCase()} onChange={e => { typed.current=true; if(CSS.supports(cssName,e.target.value.trim()))studio.previewStyle(property,e.target.value.trim()); }} onBlur={e => { if(!typed.current)return; typed.current=false; if (CSS.supports(cssName,e.target.value.trim())) studio.updateStyle(property, e.target.value.trim()); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} aria-label={`${label} value`} data-testid={`input-${property}-value`} /></div></Field>;
}

function ImageCropControls({ studio, value }: { studio:Studio; value?:string }) {
  const parseCrop=(clip?:string) => {
    const match=clip?.match(/^inset\(\s*([\d.]+)%\s+([\d.]+)%\s+([\d.]+)%\s+([\d.]+)%\s*\)$/i);
    return match ? match.slice(1).map(Number) : [0,0,0,0];
  };
  const [crop,setCrop]=useState(()=>parseCrop(value));
  useEffect(()=>setCrop(parseCrop(value)),[studio.selected?.path.join('.'),value]);
  const apply=()=>{
    if(crop.every((n,i)=>n===parseCrop(value)[i]))return;
    studio.updateStyle('clipPath',crop.some(Boolean)?`inset(${crop.map(n=>`${n}%`).join(' ')})`:'none');
  };
  return <div className="crop-controls">
    <div className="field-label">Trim edges</div>
    {(['Top','Right','Bottom','Left'] as const).map((edge,index)=><label className="crop-row" key={edge}>
      <span>{edge}</span><input type="range" min="0" max="45" step="1" value={crop[index]}
        onChange={e=>{
          const next=crop.map((n,i)=>i===index?Number(e.target.value):n);
          setCrop(next);
          studio.previewStyle('clipPath',next.some(Boolean)?`inset(${next.map(n=>`${n}%`).join(' ')})`:'none');
        }}
        onPointerUp={apply} onKeyUp={apply} onBlur={apply}
        aria-label={`Trim ${edge.toLowerCase()}`} data-testid={`crop-${edge.toLowerCase()}`} />
      <output>{crop[index]}%</output>
    </label>)}
    <button className="crop-reset" onClick={()=>{setCrop([0,0,0,0]);studio.updateStyle('clipPath','none')}} data-testid="button-reset-crop">Reset trim</button>
    <p className="field-hint">Non-destructive: the original image remains in Project Files.</p>
  </div>;
}

function OpacityControl({studio,value}:{studio:Studio;value?:string}){
  const [draft,setDraft]=useState(Number(value??1));
  useEffect(()=>setDraft(Number(value??1)),[studio.selected?.path.join('.'),value]);
  const apply=()=>{if(draft!==Number(value??1))studio.updateStyle('opacity',String(draft))};
  return <Field label="Opacity"><div className="opacity-row"><input type="range" min="0" max="1" step=".01" value={draft}
    onChange={e=>{setDraft(Number(e.target.value));studio.previewStyle('opacity',e.target.value)}} onPointerUp={apply} onKeyUp={apply} onBlur={apply}
    data-testid="input-opacity" /><span>{Math.round(draft*100)}%</span></div></Field>;
}

function Inspector({ studio, requestDelete }: { studio: Studio; requestDelete: () => void }) {
  const selected = studio.selected;
  const [textDraft, setTextDraft] = useState('');
  const replaceInput = useRef<HTMLInputElement>(null);
  useEffect(() => { setTextDraft(selected?.text || ''); }, [selected?.path.join('.'), selected?.text]);
  const styles = selected?.styles || {};
  const tag = selected?.tag.toLowerCase() || '';
  const isText = !!selected && !NON_TEXT_TAGS.includes(tag);
  const isSlide = !!selected?.isSlide;
  return <aside className="inspector" aria-label="Properties inspector">
    <div className="inspector-heading"><div><span className="overline">THE DETAILS</span><h2>Inspector</h2></div><SlidersGlyph /></div>
    <div className="inspector-scroll" data-testid="inspector-scroll">
      {studio.selectedGroup.length>1 ? <div className="inspector-section"><div className="section-title">GROUP SELECTION <BoxSelect size={14} /></div><strong data-testid="text-group-selection-count">{studio.selectedGroup.length} elements selected</strong><p className="field-hint">Drag any selected item to move all of them together. Each item keeps its own content and styling.</p><div className="group-actions"><button onClick={studio.duplicateSelected} data-testid="button-duplicate-group"><Copy size={14} /> Duplicate group</button><button onClick={requestDelete} data-testid="button-delete-group"><Trash2 size={14} /> Delete group</button></div></div> : selected ? <>
        <div className="inspect-selection">
           <div className="selection-kicker">{isSlide ? 'ACTIVE SLIDE' : 'ACTIVE ELEMENT'}</div>
            <div className="selection-name"><span className="element-icon">{isSlide ? <RectangleHorizontal size={17} /> : isText ? <Type size={17} /> : tag === 'img' ? <Image size={17} /> : <Shapes size={17} />}</span><div><strong>{isSlide ? 'Slide' : tag === 'img' ? 'Image' : tag === 'video' ? 'Video' : tag === 'audio' ? 'Audio' : /^h[1-6]$/.test(tag) ? 'Heading' : tag === 'p' ? 'Paragraph' : tag === 'div' ? 'Container' : tag || 'Element'}</strong><small>{isSlide ? 'Right-click to select slide' : 'Click and drag on canvas'}</small></div><span className="tag">{isSlide ? 'SLIDE' : tag}</span></div>
        </div>
         {!isSlide && isText && <div className="inspector-section"><div className="section-title">CONTENT <AlignLeft size={14} /></div>{selected.textEditable ? <><Field label="Text"><textarea key={selected.path.join('.')} className="field-textarea" value={textDraft} onChange={e => {setTextDraft(e.target.value);studio.previewSelectedText(e.target.value)}} onBlur={() => { if (textDraft !== selected.text) studio.updateSelectedText(textDraft); }} onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') e.currentTarget.blur(); }} placeholder="Write your text..." data-testid="input-selected-text" /></Field><p className="field-hint">Changes appear on the slide as you type.</p></> : selected.textSegments?.length ? <MixedTextControls key={`${studio.activePage}-${selected.path.join('.')}`} studio={studio} /> : <p className="field-hint" data-testid="text-container-editing-hint">This element contains child elements. Select a text element inside it to edit its text. Styling and animations still apply to this entire element.</p>}</div>}
         {!isSlide && <div className="inspector-section"><div className="section-title">POSITION & SIZE <Move size={14} /></div><div className="field-grid"><DimensionField label="X position" value={styles.left} property="left" studio={studio} /><DimensionField label="Y position" value={styles.top} property="top" studio={studio} /><DimensionField label="Width" value={styles.width} property="width" studio={studio} /><DimensionField label="Height" value={styles.height} property="height" studio={studio} /><NumberField label="Rotation" value={styles.rotate} property="rotate" unit="deg" studio={studio} /></div></div>}
         <div className="inspector-section"><div className="section-title">SPACING <Move size={14} /></div><div className="field-grid"><NumberField label="Margin top" value={styles.marginTop} property="marginTop" studio={studio} /><NumberField label="Margin right" value={styles.marginRight} property="marginRight" studio={studio} /><NumberField label="Margin bottom" value={styles.marginBottom} property="marginBottom" studio={studio} /><NumberField label="Margin left" value={styles.marginLeft} property="marginLeft" studio={studio} /><NumberField label="Padding top" value={styles.paddingTop} property="paddingTop" min={0} studio={studio} /><NumberField label="Padding right" value={styles.paddingRight} property="paddingRight" min={0} studio={studio} /><NumberField label="Padding bottom" value={styles.paddingBottom} property="paddingBottom" min={0} studio={studio} /><NumberField label="Padding left" value={styles.paddingLeft} property="paddingLeft" min={0} studio={studio} /></div><p className="field-hint">Padding is space inside the element; margin is space outside it.</p></div>
         {!isSlide && isText && <div className="inspector-section"><div className="section-title">TYPOGRAPHY <Type size={14} /></div>
          <Field label="Typeface"><select className="field-select" value={styles.fontFamily?.replace(/["']/g, '') || ''} onChange={e => studio.updateStyle('fontFamily', e.target.value)} data-testid="select-font-family"><option value="">Inherit from slide</option><option value="Georgia, serif">Georgia</option><option value="Arial, sans-serif">Arial</option><option value="Verdana, sans-serif">Verdana</option><option value="'Times New Roman', serif">Times New Roman</option><option value="'Courier New', monospace">Courier New</option><option value="Impact, sans-serif">Impact</option></select></Field>
          <div className="type-row"><NumberField label="Font size" value={styles.fontSize} property="fontSize" studio={studio} /><div className="type-toggles"><span className="field-label">Style</span><div className="style-buttons"><IconButton title="Bold" className={styles.fontWeight === 'bold' || Number(styles.fontWeight) >= 600 ? 'active' : ''} icon={<Bold size={15} />} onClick={() => studio.updateStyle('fontWeight', styles.fontWeight === 'bold' || Number(styles.fontWeight) >= 600 ? 'normal' : 'bold')} /><IconButton title="Italic" className={styles.fontStyle === 'italic' ? 'active' : ''} icon={<Italic size={15} />} onClick={() => studio.updateStyle('fontStyle', styles.fontStyle === 'italic' ? 'normal' : 'italic')} /></div></div></div>
          <ColorField label="Text color" property="color" value={styles.color} studio={studio} />
           <Field label="Text alignment"><select className="field-select" value={['left','center','right','justify'].includes(styles.textAlign) ? styles.textAlign : 'left'} onChange={e => studio.updateStyle('textAlign',e.target.value)}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option><option value="justify">Justified</option></select></Field>
        </div>}
         {!isSlide && tag==='img' && <div className="inspector-section"><div className="section-title">IMAGE <Image size={14} /></div>
          <input ref={replaceInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/avif" className="hidden-input"
            onChange={e=>{const file=e.target.files?.[0];if(file)void studio.replaceSelectedImage(file);e.target.value=''}} data-testid="input-replace-image" />
          <button className="image-replace" onClick={()=>replaceInput.current?.click()} data-testid="button-replace-image"><Image size={14} /> Replace this image</button>
          <Field label="Fit within frame"><select className="field-select" value={styles.objectFit||'fill'} onChange={e=>studio.updateStyle('objectFit',e.target.value)} data-testid="select-image-fit">
            <option value="fill">Original layout</option><option value="contain">Contain entire image</option><option value="cover">Cover frame</option><option value="none">Natural size</option>
          </select></Field>
          <ImageCropControls studio={studio} value={styles.clipPath} />
        </div>}
        <div className="inspector-section"><div className="section-title">APPEARANCE <Circle size={14} /></div><ColorField label="Background" property="backgroundColor" value={styles.backgroundColor} studio={studio} /><OpacityControl studio={studio} value={styles.opacity} /><div className="field-grid"><NumberField label="Corner radius" value={styles.borderRadius} property="borderRadius" studio={studio} /><NumberField label="Border width" value={styles.borderWidth} property="borderWidth" studio={studio} /></div><ColorField label="Border color" property="borderColor" value={styles.borderColor} studio={studio} /></div>
        {(()=>{const k=`${studio.activePage}:${selected.path.join('.')}`;return <><QuoteControls key={`q-${k}`} studio={studio} /><ShadowControls key={`s-${k}`} studio={studio} /><AdvancedStyleControls key={`a-${k}`} studio={studio} /></>})()}
         {!isSlide && <div className="inspector-section"><div className="section-title">ARRANGE <Layers size={14} /></div><div className="arrange-grid"><button onClick={studio.bringForward} data-testid="button-bring-forward"><ArrowUp size={15} /> Bring forward</button><button onClick={studio.sendBackward} data-testid="button-send-backward"><ArrowDown size={15} /> Send backward</button><button onClick={studio.duplicateSelected} data-testid="button-duplicate-element"><Copy size={15} /> Duplicate</button><button className="danger-action" onClick={requestDelete} data-testid="button-delete-element"><Trash2 size={15} /> Delete</button></div></div>}
      </> : <div className="empty-inspector"><span className="empty-glyph"><MousePointer2 size={20} /></span><strong>Nothing selected</strong><p>Click an element on the slide to adjust its typography, color, size, and position.</p><div className="empty-inspector-line" /><span className="selection-kicker">SLIDE SETTINGS</span><p>Settings below apply to the current slide.</p></div>}
        <ColumnLayoutSection studio={studio} hasSelection={(!!selected && !selected.isSlide) || studio.selectedGroup.length>1} />
       <div className="inspector-section"><div className="section-title">SLIDE MOTION <Sparkles size={14} /></div><Field label="Transition"><select className="field-select" value={studio.transition} onChange={e => studio.setTransition(e.target.value)} data-testid="select-transition"><option value="none">None</option><option value="fade">Fade</option><option value="slide">Slide</option><option value="zoom">Zoom</option></select></Field>{selected && !isSlide && <><Field label="Element animation"><select className="field-select" value={['none','fade','slide','zoom','pop','pulse','spin'].includes(studio.animation) ? studio.animation : 'none'} onChange={e => studio.setAnimation(e.target.value)} data-testid="select-animation"><option value="none">None</option><option value="fade">Fade in</option><option value="slide">Rise in</option><option value="zoom">Zoom in</option><option value="pop">Pop</option><option value="pulse">Pulse</option><option value="spin">Spin</option></select></Field><div className="field-grid"><NumberField label="Duration" value={styles.animationDuration} property="animationDuration" unit="s" studio={studio} /><NumberField label="Delay" value={styles.animationDelay} property="animationDelay" unit="s" studio={studio} /></div></>}</div>
    </div>
    <div className="inspector-foot"><LockKeyhole size={14} /><span>Private by design. Your files stay in this browser.</span></div>
  </aside>;
}

function ColumnLayoutSection({ studio, hasSelection }: { studio: Studio; hasSelection: boolean }) {
  const layout = studio.columnLayout;
  const targets = studio.columnTargets;
  const current = studio.currentColumnPath;
  const key = (p: number[]) => p.join('.');
  const [target, setTarget] = useState('');
  const [gapDraft, setGapDraft] = useState(String(layout?.gap ?? 0));
  useEffect(() => { setGapDraft(String(layout?.gap ?? 0)); }, [layout?.path.join('.'), layout?.gap]);
  useEffect(() => {
    if (!targets.some(t => key(t.path) === target)) setTarget(targets.find(t => !current || key(t.path) !== key(current))?.path.join('.') ?? targets[0]?.path.join('.') ?? '');
  }, [targets, current, target]);
  const currentLabel = current ? targets.find(t => key(t.path) === key(current))?.label : undefined;
  // Leaving the field without typing must not rewrite the layout's gap.
  const gapTyped = useRef(false);
  const commitGap = () => {
    if (!gapTyped.current) return;
    gapTyped.current = false;
    const n = Math.min(120, Math.max(0, Math.round(Number(gapDraft) || 0)));
    setGapDraft(String(n));
    studio.setColumnGap(n);
  };
  const chosen = targets.find(t => key(t.path) === target);
  return <div className="inspector-section" data-testid="section-column-layout">
    <div className="section-title">COLUMN LAYOUT <Columns size={14} /></div>
    <p className="column-target" data-testid="text-column-layout-target">{layout ? <>Applies to <strong>{layout.label}</strong></> : hasSelection ? 'No layout around this element yet. Choose columns to create one.' : 'Applies to the current slide. Choose columns to create a layout.'}</p>
    <div className="field-grid">
      <Field label="Columns"><select className="field-select" value={layout ? String(layout.count) : ''} onChange={e => studio.setColumnCount(Number(e.target.value))} data-testid="select-column-count">
        {!layout && <option value="" disabled>None</option>}
        <option value="1">1 column</option><option value="2">2 columns</option><option value="3">3 columns</option><option value="4">4 columns</option>
      </select></Field>
      <Field label="Gap"><div className="number-wrap"><input type="number" className="field-input" min={0} max={120} step={1} value={gapDraft} disabled={!layout}
        onChange={e => {gapTyped.current=true;setGapDraft(e.target.value);if(e.target.value!=='')studio.previewColumnGap(Number(e.target.value))}} onBlur={commitGap} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} data-testid="input-column-gap" /><span>px</span></div></Field>
    </div>
    {!layout && <button type="button" className="column-create" onClick={() => studio.setColumnCount(2)} data-testid="button-create-two-columns"><Columns size={14} /> Create two columns</button>}
    {hasSelection && targets.length > 0 && <div className="column-move">
      <Field label="Move selection to"><select className="field-select" value={target} onChange={e => setTarget(e.target.value)} data-testid="select-move-column">
        {targets.map(t => <option key={key(t.path)} value={key(t.path)}>{t.label}{current && key(t.path) === key(current) ? ' (current)' : ''}</option>)}
      </select></Field>
      <p className="field-hint">{currentLabel ? `Currently in ${currentLabel}.` : 'Not inside a column yet.'}</p>
      <button type="button" className="column-create" disabled={!chosen || (!!current && key(chosen.path) === key(current))} onClick={() => chosen && studio.moveSelectedToColumn(chosen.path)} data-testid="button-move-to-column"><ArrowRight size={14} /> Move to {chosen?.label ?? 'column'}</button>
    </div>}
  </div>;
}

/** Controls where typing, Backspace and Ctrl+Z belong to the text being entered. A slider or a dropdown is not one. */
function isTextEntry(target: HTMLElement | null) {
  if (!target) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true;
  return target.tagName === 'INPUT' && !/^(?:range|checkbox|radio|color|button|submit|reset|file|image)$/i.test((target as HTMLInputElement).type);
}

function SlidersGlyph() { return <span className="inspector-mark"><span /><span /><span /></span>; }

function AspectRatioControl({ choice, onChange }: { choice: PreviewAspectRatio; onChange: (choice: PreviewAspectRatio) => void }) {
  return <label className="aspect-ratio-control">Aspect ratio
    <select value={choice} onChange={event => onChange(event.target.value as PreviewAspectRatio)} data-testid="select-preview-aspect-ratio">
      <option value="screen">Screen</option>
      <option value="16:9">16:9</option>
      <option value="4:3">4:3</option>
    </select>
  </label>;
}

// Mirrors the route-head block in seo/studio.html for client-side navigation.
const STUDIO_META = {
  title: 'Free HTML Presentation Editor: Visual Slides · AgenticWeb.Tools',
  description: 'Free visual editor for HTML slide decks: import HTML, a folder or ZIP, click to edit text and styling, animate, present and export. No upload, no account.',
  canonicalPath: '/studio',
  image: '/og-studio.png',
  imageAlt: 'AgenticWeb.Tools HTML Presentation Studio: edit HTML slide decks visually, in your browser. A slide canvas with a selected text box and a slide strip.',
  shareTitle: 'Edit an HTML slide deck by clicking on it, free',
  shareDescription: 'A free visual editor for HTML presentations: import a deck, click to change text and styling, reorder slides, present, export. It all stays in your browser.',
};

function App() {
  const studio = usePresentationStudio();
  const aspect = usePreviewAspectRatio();
  const [, navigate] = useLocation();
  // A deck that scales a fixed canvas with its own script reports the window size that canvas needs. The editor
  // shows such a deck at that size (not the screen's shape) so the canvas fits at full scale and editing stays 1:1.
  const [stage, setStage] = useState<StageSize | null>(null);
  const stageViewport = studio.mode === 'edit' ? stage : null;
  const previewViewport = stageViewport || aspect.slideViewport;
  const previewStyle = {
    '--preview-aspect-ratio': String(stageViewport ? stageViewport.width / stageViewport.height : aspect.ratio),
    '--preview-present-width': `${aspect.slideViewport.width}px`,
  } as CSSProperties;
  const htmlInput = useRef<HTMLInputElement>(null);
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const appendHtmlInput = useRef<HTMLInputElement>(null);
  const appendZipInput = useRef<HTMLInputElement>(null);
  const appendFolderInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmKind>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [imageRepairOpen,setImageRepairOpen]=useState(false);
  const imageRepairDialog=useRef<HTMLDivElement>(null);
  const imageRepairOpener=useRef<HTMLElement|null>(null);
  const [pendingOpen, setPendingOpen] = useState<File[]|null>(null);
  const [dragging, setDragging] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [designOpen, setDesignOpen] = useState(false);
  const panes = usePaneResize(designOpen && studio.mode === 'edit');
  const pages = studio.pages;
  const pageIndex = pages.indexOf(studio.activePage || '');
  const hasPage = !!studio.activePage;
  const openImageRepair=()=>{
    imageRepairOpener.current=document.activeElement as HTMLElement|null;
    studio.clearSelection();
    setImageRepairOpen(true);
  };
  useEffect(()=>{
    if(!imageRepairOpen)return;
    imageRepairDialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setImageRepairOpen(false);return}
      if(event.key!=='Tab')return;
      const controls=Array.from(imageRepairDialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')||[]);
      const first=controls[0],last=controls[controls.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
    };
    document.addEventListener('keydown',onKey,true);
    return ()=>{document.removeEventListener('keydown',onKey,true);imageRepairOpener.current?.focus()};
  },[imageRepairOpen]);

  useEffect(() => {
    for (const folder of [folderInput.current,appendFolderInput.current]) {
      if (folder) { folder.setAttribute('webkitdirectory', ''); folder.setAttribute('directory', ''); }
    }
  }, []);
  useEffect(() => {
    window.addEventListener('message', studio.onPreviewMessage);
    return () => window.removeEventListener('message', studio.onPreviewMessage);
  }, [studio.onPreviewMessage]);
  useEffect(() => { installFramePolicy(); }, []);
  // Delete pressed while the slide itself has focus arrives as a message from the preview.
  const canDeleteSelection = studio.mode === 'edit' && ((!!studio.selected && !studio.selected.isSlide) || studio.selectedGroup.length > 1);
  useEffect(() => {
    const onDeleteKey = (event: MessageEvent) => {
      if (event.source !== studio.previewRef.current?.contentWindow || event.data?.__studio !== true || event.data.type !== 'deleteKey') return;
      if (canDeleteSelection) setConfirm('element');
    };
    window.addEventListener('message', onDeleteKey);
    return () => window.removeEventListener('message', onDeleteKey);
  }, [studio.previewRef, canDeleteSelection]);
  // Everything lives in this tab's memory; closing or reloading it would silently lose edits not yet exported.
  useEffect(() => {
    if (!studio.hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [studio.hasUnsavedChanges]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 10_000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if(imageRepairOpen)return;
      const target = event.target as HTMLElement;
      // A confirmation is open: its buttons own Enter and Tab, and no shortcut may act on the canvas behind it.
      if (confirm) {
        if (event.key === 'Escape') { event.preventDefault(); setConfirm(null); setPendingOpen(null); }
        return;
      }
      if (isTextEntry(target)) return;
      // A slider or dropdown keeps the focus after use; undo, redo and Escape must still work from there.
      if (isNativeClipboardTarget(target) && clipboardShortcutAction(event)) return;
      if (target.closest?.('input,textarea,select,[contenteditable="true"]') && (event.key === 'Delete' || event.key === 'Backspace')) return;
      const clipboardAction=clipboardShortcutAction(event);
      const selection=window.getSelection();
      if(studio.mode==='edit'&&clipboardAction&&selection?.isCollapsed!==false){
        const enabled=clipboardAction==='paste'?studio.canPaste:clipboardAction==='cut'?studio.canCut:studio.canCopy;
        if(enabled){
          event.preventDefault();
          if(clipboardAction==='copy')studio.copySelected();
          else if(clipboardAction==='cut')studio.cutSelected();
          else studio.pasteObjects();
          return;
        }
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) studio.redo(); else studio.undo(); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); studio.redo(); }
      if (studio.mode === 'edit' && ((studio.selected && !studio.selected.isSlide) || studio.selectedGroup.length>1) && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); setConfirm('element'); }
      if (event.key === 'Escape') { studio.setMode('edit'); setImportOpen(false); setInsertOpen(false); setConfirm(null); setPendingOpen(null); }
      if (studio.mode === 'present' && event.key === 'ArrowRight' && pageIndex < pages.length - 1) studio.openPage(pages[pageIndex + 1]);
      if (studio.mode === 'present' && event.key === 'ArrowLeft' && pageIndex > 0) studio.openPage(pages[pageIndex - 1]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [studio, pageIndex, pages,imageRepairOpen,confirm]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setNotice('');
    try { await action(); } catch (error) { setNotice(error instanceof Error ? error.message : 'Something went wrong. Please try again.'); }
    finally { setBusy(false); }
  };
  const chooseFiles = (input: React.RefObject<HTMLInputElement|null>, action:'open'|'append') => {
    const target=action==='append' ? input===htmlInput?appendHtmlInput:input===folderInput?appendFolderInput:appendZipInput : input;
    target.current?.click();
    setImportOpen(false);
  };
  const performFiles = (files:File[],action:'open'|'append') => {
    if (files.length === 1 && /\.zip$/i.test(files[0].name)) run(() => action==='open'?studio.importZip(files[0]):studio.appendZip(files[0]));
    else run(() => action==='open'?studio.importFiles(files):studio.appendFiles(files));
  };
  const handleFiles = (list: FileList | File[],action:'open'|'append') => {
    const files = Array.from(list);
    if (!files.length) return;
    setImportOpen(false);
    if(action==='open' && Object.keys(studio.files).length){setPendingOpen(files);setConfirm('replace');return}
    performFiles(files,action);
  };
  const onFileInput = (event: ChangeEvent<HTMLInputElement>,action:'open'|'append') => { if (event.target.files?.length) handleFiles(event.target.files,action); event.target.value = ''; };
  const onMedia = (event: ChangeEvent<HTMLInputElement>, kind: 'image' | 'video'|'audio') => {
    const file = event.target.files?.[0];
    if (file) run(() => kind === 'image' ? studio.addImage(file) : kind==='video'?studio.addVideo(file):studio.addAudio(file));
    event.target.value = '';
    setInsertOpen(false);
  };
  const onDrop = (event: DragEvent) => { event.preventDefault(); setDragging(false); if (event.dataTransfer.files.length) handleFiles(event.dataTransfer.files,Object.keys(studio.files).length?'append':'open'); };
  const confirmAction = () => {
    if (confirm === 'page') studio.deletePage();
    if (confirm === 'element') studio.deleteSelected();
    if (confirm === 'new') studio.newProject();
    if (confirm === 'replace' && pendingOpen) performFiles(pendingOpen,'open');
    if (confirm === 'leave') navigate('/');
    setPendingOpen(null);setConfirm(null);
  };
  const doInsert = (action: () => void) => { action(); setInsertOpen(false); };
  const importMenu = <div className="dropdown-menu" role="group" aria-label="Import options">
    <div className="menu-heading">OPEN AS NEW PROJECT</div>
    <button onClick={() => chooseFiles(htmlInput,'open')} data-testid="button-import-html"><FileText size={16} /><span><strong>Files</strong><small>HTML and supporting assets</small></span></button>
    <button onClick={() => chooseFiles(folderInput,'open')} data-testid="button-import-folder"><FolderOpen size={16} /><span><strong>Project folder</strong><small>Keep relative paths together</small></span></button>
    <button onClick={() => chooseFiles(zipInput,'open')} data-testid="button-import-zip"><FileArchive size={16} /><span><strong>ZIP archive</strong><small>Open an exported presentation</small></span></button>
    <div className="dropdown-rule" /><div className="menu-heading">ADD TO CURRENT PROJECT</div>
    <button onClick={() => chooseFiles(htmlInput,'append')} data-testid="button-append-files"><Plus size={16} /><span><strong>Add files or media</strong><small>Keep existing slides and assets</small></span></button>
    <button onClick={() => chooseFiles(folderInput,'append')} data-testid="button-append-folder"><FolderOpen size={16} /><span><strong>Add folder</strong><small>Append slides and supporting files</small></span></button>
    <button onClick={() => chooseFiles(zipInput,'append')} data-testid="button-append-zip"><FileArchive size={16} /><span><strong>Add ZIP</strong><small>Reject conflicting file paths</small></span></button>
  </div>;
  const insertMenu = <div className="dropdown-menu insert-menu" role="group" aria-label="Insert options">
    <button onClick={() => doInsert(studio.addText)} data-testid="button-add-text"><Type size={16} /><span><strong>Text box</strong><small>Write something new</small></span></button>
    <button onClick={() => doInsert(() => studio.addShape('rectangle'))} data-testid="button-add-rectangle"><RectangleHorizontal size={16} /><span><strong>Rectangle</strong></span></button>
    <button onClick={() => doInsert(() => studio.addShape('ellipse'))} data-testid="button-add-ellipse"><Circle size={16} /><span><strong>Ellipse</strong></span></button>
    <button onClick={() => doInsert(() => studio.addShape('line'))} data-testid="button-add-line"><Minus size={16} /><span><strong>Line</strong></span></button>
    <div className="dropdown-rule" />
    <button onClick={() => imageInput.current?.click()} data-testid="button-add-image"><Image size={16} /><span><strong>Image</strong><small>PNG, JPG, SVG, or WebP</small></span></button>
    <button onClick={() => videoInput.current?.click()} data-testid="button-add-video"><Video size={16} /><span><strong>Video</strong><small>Add a local video file</small></span></button>
    <button onClick={() => audioInput.current?.click()} data-testid="button-add-audio"><Music2 size={16} /><span><strong>Audio</strong><small>Add a local audio file</small></span></button>
  </div>;

  useDocumentMeta(STUDIO_META);

  return <div className={`studio ${studio.mode === 'present' ? 'is-presenting' : ''}`} style={previewStyle} onDragOver={e => { e.preventDefault(); setDragging(carriesFiles(e.dataTransfer)); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }} onDrop={onDrop}>
    <input ref={htmlInput} type="file" className="hidden-input" multiple onChange={e => onFileInput(e,'open')} data-testid="input-html-files" />
    <input ref={folderInput} type="file" className="hidden-input" multiple onChange={e => onFileInput(e,'open')} data-testid="input-project-folder" />
    <input ref={zipInput} type="file" className="hidden-input" accept=".zip,application/zip" onChange={e => onFileInput(e,'open')} data-testid="input-zip-file" />
    <input ref={appendHtmlInput} type="file" className="hidden-input" multiple onChange={e => onFileInput(e,'append')} data-testid="input-append-files" />
    <input ref={appendFolderInput} type="file" className="hidden-input" multiple onChange={e => onFileInput(e,'append')} data-testid="input-append-folder" />
    <input ref={appendZipInput} type="file" className="hidden-input" accept=".zip,application/zip" onChange={e => onFileInput(e,'append')} data-testid="input-append-zip" />
    <input ref={imageInput} type="file" className="hidden-input" accept="image/*" onChange={e => onMedia(e, 'image')} data-testid="input-image-file" />
    <input ref={videoInput} type="file" className="hidden-input" accept="video/*" onChange={e => onMedia(e, 'video')} data-testid="input-video-file" />
    <input ref={audioInput} type="file" className="hidden-input" accept="audio/*" onChange={e => onMedia(e, 'audio')} data-testid="input-audio-file" />
    <header className="topbar">
      <button className="brand brand-home" type="button" onClick={() => Object.keys(studio.files).length ? setConfirm('leave') : navigate('/')} aria-label="Back to Tools Studio" title="Back to Tools Studio"><LogoMark size={34} className="brand-logo-mark" /><div className="brand-name">Tools<span> / Studio</span></div></button>
      <div className="top-project"><span className="top-divider" /><span className="project-badge">PROJECT</span><strong data-testid="text-project-name">{hasPage ? basename(studio.activePage!) : 'Untitled presentation'}</strong><span className="top-local"><span /> Local workspace</span></div>
      <div className="top-actions">
        <SupportLink variant="dark" />
        <button className="top-pill" aria-label="New project" title="New project" onClick={() => Object.keys(studio.files).length?setConfirm('new'):studio.newProject()} data-testid="button-new-project"><Plus size={14} /><span className="new-label">New project</span></button>
        <div className="menu-anchor"><button className="top-pill" onClick={() => { setImportOpen(!importOpen); setInsertOpen(false); }} aria-expanded={importOpen} data-testid="button-open-import"><Upload size={14} /> Import <ChevronDown size={13} /></button>{importOpen && importMenu}</div>
         <button className="export-zip-button" disabled={!pages.length || busy} onClick={() => run(studio.exportZip)} data-testid="button-export-zip"><Download size={15} /><span>Export ZIP</span></button>
         <button className="export-button" disabled={!pages.length || busy} onClick={() => run(studio.exportHtml)} title="Download one self-contained HTML file" data-testid="button-export-html"><Download size={15} /><span>Export HTML</span></button>
      </div>
    </header>
    <div ref={panes.workspaceRef} style={panes.style} className={`workspace resizable-workspace ${panes.dragging ? 'resizing-panes' : ''} ${designOpen && studio.mode === 'edit' ? 'with-design' : ''}`}>
      <ProjectSidebar studio={studio} pageIndex={pageIndex} viewport={aspect.slideViewport}
        onAddFiles={() => chooseFiles(htmlInput,'append')} onAddFolder={() => chooseFiles(folderInput,'append')}
        onAddZip={() => chooseFiles(zipInput,'append')} onRepairImages={openImageRepair} onDeletePage={() => setConfirm('page')} />
      <PaneResizeHandle side="left" panes={panes} />
      <main className="main">
        <div className="toolbar"><div className="toolbar-left">
           <span className="toolbar-context"><span className="toolbar-context-label">NOW EDITING</span><strong>{hasPage ? studio.pageTitle(studio.activePage!) : 'Workspace'}</strong></span>
          <span className="tool-separator" />
          <IconButton icon={<Undo2 size={16} />} title="Undo" onClick={studio.undo} disabled={!studio.canUndo} /><IconButton icon={<Redo2 size={16} />} title="Redo" onClick={studio.redo} disabled={!studio.canRedo} />
          <span className="tool-separator" />
          <button className={`icon-button ${studio.selectionTool==='move'?'active':''}`} title="Select and move" aria-label="Select and move" aria-pressed={studio.selectionTool==='move'} disabled={!hasPage} onClick={()=>studio.setSelectionTool('move')} data-testid="button-select-move"><MousePointer2 size={16} /></button>
          <button className={`icon-button ${studio.selectionTool==='marquee'?'active':''}`} title="Rectangle selection (or Shift-drag)" aria-label="Rectangle selection" aria-pressed={studio.selectionTool==='marquee'} disabled={!hasPage} onClick={()=>studio.setSelectionTool('marquee')} data-testid="button-rectangle-selection"><BoxSelect size={16} /></button>
          <span className="tool-separator" />
          <button type="button" className={`insert-trigger design-toggle ${designOpen&&studio.mode==='edit'?'active':''}`} aria-pressed={designOpen} disabled={studio.mode!=='edit'} onClick={()=>setDesignOpen(v=>!v)} data-testid="button-design-tools"><Wand2 size={15} /> Design</button>
          <div className="menu-anchor"><button className="insert-trigger" disabled={!hasPage} onClick={() => { setInsertOpen(!insertOpen); setImportOpen(false); }} aria-expanded={insertOpen} data-testid="button-open-insert"><Plus size={16} /> Insert <ChevronDown size={13} /></button>{insertOpen && insertMenu}</div>
          <div className="quick-insert"><IconButton icon={<Type size={17} />} title="Add text" disabled={!hasPage} onClick={studio.addText} /><IconButton icon={<Shapes size={17} />} title="Add shape" disabled={!hasPage} onClick={() => studio.addShape('rectangle')} /><IconButton icon={<Image size={17} />} title="Add image" disabled={!hasPage} onClick={() => imageInput.current?.click()} /></div>
        </div><div className="toolbar-right"><div className="segmented"><button className={studio.mode === 'edit' ? 'active' : ''} onClick={() => studio.setMode('edit')} data-testid="button-mode-edit"><MousePointer2 size={14} /> Edit</button><button className={studio.mode === 'present' ? 'active' : ''} onClick={() => studio.setMode('present')} disabled={!hasPage} data-testid="button-mode-present"><Play size={13} fill="currentColor" /> Present</button></div></div></div>
        {hasPage ? <div className="canvas-scroll" onPointerDown={event => {if(event.button===0&&!(event.target as Element).closest('button,input,select,textarea,a,iframe'))studio.clearSelection()}}><div className="canvas-intro"><span><span className="live-dot" /> LIVE CANVAS <span className="canvas-intro-divider">/</span> {String(pageIndex + 1).padStart(2, '0')} OF {String(pages.length).padStart(2, '0')}</span><span><Grip size={12} /> SHIFT-DRAG TO SELECT · CTRL+Z TO UNDO</span></div>
          <SlidePreview html={studio.previewHtml} version={studio.previewVersion} previewRef={studio.previewRef} onLoad={studio.onPreviewLoad} refreshing={studio.previewLoading} viewport={previewViewport} zoom={zoom} presenting={studio.mode === 'present'} onNavigated={studio.onPreviewNavigated}
            onStage={value => setStage(current => { const next = readStageSize(value); return current?.width === next?.width && current?.height === next?.height ? current : next; })} />
          <div className="canvas-caption"><span><BoxSelect size={13} /> {studio.selectedGroup.length>1 ? `${studio.selectedGroup.length} ELEMENTS SELECTED` : studio.selected ? `${studio.selected.tag.toUpperCase()} SELECTED` : 'SELECT AN ELEMENT TO EDIT'}</span><div className="preview-controls"><AspectRatioControl choice={aspect.choice} onChange={aspect.setChoice} /><div className="zoom-tools"><IconButton icon={<Minus size={14} />} title="Zoom out" disabled={zoom <= 50} onClick={() => setZoom(z => Math.max(50, z - 10))} /><span data-testid="text-zoom">{zoom}%</span><IconButton icon={<Plus size={14} />} title="Zoom in" disabled={zoom >= 150} onClick={() => setZoom(z => Math.min(150, z + 10))} /><button title="Reset zoom" onClick={() => setZoom(100)} data-testid="button-reset-zoom"><Maximize2 size={13} /></button></div></div></div>
         </div> : <div className="empty-workspace"><div className="welcome"><div className="welcome-copy"><span className="welcome-index">HTML PRESENTATION STUDIO <span>—</span> V 1.0</span><div className="welcome-rule" /><h1>Your slides,<br /><em>your canvas.</em></h1><p>Start with a blank slide, or open an existing HTML presentation. Add more files, media, folders, or slides whenever you need them.</p><div className="import-actions"><button className="import-primary" onClick={studio.addPage} data-testid="button-welcome-new-project"><Plus size={16} /> Create blank slide <ArrowRight size={15} /></button><button className="import-secondary" onClick={() => chooseFiles(folderInput,'open')} data-testid="button-welcome-import-folder"><FolderOpen size={16} /> Open folder</button><button className="import-secondary" onClick={() => chooseFiles(zipInput,'open')} data-testid="button-welcome-import-zip"><FileArchive size={16} /> Open ZIP</button></div><button className="welcome-link" onClick={() => chooseFiles(htmlInput,'open')} data-testid="button-welcome-import-html">Or choose individual HTML files <ArrowRight size={13} /></button><div className="welcome-note"><LockKeyhole size={13} /> No account. No upload. Just your files.</div></div><div className="welcome-art" aria-hidden="true"><div className="art-back"><span>PAGE 03</span><i /></div><div className="art-middle"><span>Composition<br />is everything.</span><i /></div><div className="art-front"><span className="art-top">THE GOOD KIND OF DIFFERENT <span>01 — 03</span></span><span className="art-title">Ideas deserve<br /><i>room to move.</i></span><div className="art-shape" /><span className="art-bottom">A SPACE FOR WHAT'S NEXT <ArrowRight size={20} /></span></div><div className="art-corner">F / 001</div></div></div></div>}
      </main>
      <PaneResizeHandle side="right" panes={panes} />
      {!(designOpen && studio.mode === 'edit') && <Inspector studio={studio} requestDelete={() => setConfirm('element')} />}
      {designOpen && studio.mode === 'edit' && <DesignToolsPanel api={studio.designApi} onClose={() => setDesignOpen(false)} />}
      <CanvasContextMenu studio={studio} requestDelete={() => setConfirm('element')} />
      {panes.dragging && <div className="pane-drag-shield" aria-hidden="true" />}
    </div>
     <footer className="statusbar"><span className={notice || /^(Add|Import|Export|Preview) failed:/.test(studio.status) ? 'error' : ''}><span className="status-indicator" /><span data-testid="status-studio">{notice || (busy ? 'Working on your files…' : studio.status || 'Ready to create')}</span></span><span>{pages.length} {pages.length === 1 ? 'slide' : 'slides'} <span className="status-divider">·</span> {Object.keys(studio.files).length} files <span className="status-divider">·</span> LOCAL SESSION</span></footer>
     {notice && <div className="error-toast" role="alert" data-testid="toast-error"><span>{notice}</span><button type="button" onClick={() => setNotice('')} aria-label="Dismiss error"><X size={16} /></button></div>}
     {studio.exportWarning.length>0 && <div className="warning-toast" role="alert" data-testid="toast-missing-media"><div><strong>Missing media</strong><p>{studio.exportWarning.join(', ')}</p><span>Add the missing files to Project Files, or repair image filenames. Force export uses empty media in their place.</span><div className="warning-actions"><button type="button" onClick={studio.clearExportWarning}>Cancel</button><button type="button" onClick={openImageRepair} data-testid="button-warning-repair-images">Repair images</button><button type="button" disabled={busy} onClick={() => run(studio.forceExportHtml)} data-testid="button-force-export-html">Force export</button></div></div><button type="button" className="warning-dismiss" onClick={studio.clearExportWarning} aria-label="Dismiss warning"><X size={16} /></button></div>}
    {/* The overlay takes the drop itself: over the slide frame the page would never see it. A click clears a stale one. */}
    {dragging && <div className="drop-overlay" onClick={() => setDragging(false)}><Upload size={38} /><strong>Drop files to {Object.keys(studio.files).length?'add to this project':'open a project'}</strong><span>HTML, media, folder files, or a ZIP archive</span></div>}
    {studio.mode === 'present' && hasPage && <div className="present-controls"><button onClick={() => studio.setMode('edit')} data-testid="button-exit-present"><X size={17} /> Exit presentation <span>ESC</span></button><div><AspectRatioControl choice={aspect.choice} onChange={aspect.setChoice} /><button disabled={pageIndex <= 0} onClick={() => studio.openPage(pages[pageIndex - 1])} aria-label="Previous slide" data-testid="button-previous-slide"><ChevronLeft size={20} /></button><span>{pageIndex + 1} / {pages.length}</span><button disabled={pageIndex >= pages.length - 1} onClick={() => studio.openPage(pages[pageIndex + 1])} aria-label="Next slide" data-testid="button-next-slide"><ChevronRight size={20} /></button></div></div>}
    {confirm && <div className="modal-overlay" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) {setConfirm(null);setPendingOpen(null)} }}><div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title"><div className="dialog-icon"><Trash2 size={19} /></div><h2 id="confirm-title">{confirm==='leave'?'Leave the studio?':confirm==='new'?'Start a new empty project?':confirm==='replace'?'Open a different project?':`Delete ${confirm === 'page' ? 'this slide' : studio.selectedGroup.length>1 ? `${studio.selectedGroup.length} selected elements` : 'this element'}?`}</h2><p>{confirm==='leave'?'This closes the current project and its unexported changes. Export HTML for a playable single file, or ZIP to keep separate project assets.':confirm==='new'||confirm==='replace'?'This discards the current project and its unexported changes. Export HTML for a playable single file, or ZIP to keep separate project assets. To keep working here, use “Add to current project” instead.':confirm === 'page' ? 'This slide will be removed from your presentation. You can undo this action.' : studio.selectedGroup.length>1 ? 'All selected elements will be removed from the slide. You can undo the entire group deletion in one step.' : 'This element will be removed from the slide. You can undo this action.'}</p><div className="dialog-actions"><button autoFocus onClick={() => {setConfirm(null);setPendingOpen(null)}} data-testid="button-cancel-delete">Keep current project</button><button className="danger-confirm" onClick={confirmAction} data-testid="button-confirm-delete">{confirm==='leave'?'Discard & leave':confirm==='new'?'Discard & start new':confirm==='replace'?'Discard & open':`Delete ${confirm === 'page' ? 'slide' : studio.selectedGroup.length>1 ? 'group' : 'element'}`}</button></div></div></div>}
    {imageRepairOpen && <div className="modal-overlay" onMouseDown={event=>{if(event.target===event.currentTarget)setImageRepairOpen(false)}}>
      <div ref={imageRepairDialog} className="dialog image-repair-dialog" role="dialog" aria-modal="true" aria-label="Repair and rename images" data-testid="dialog-image-repair">
        <div className="dialog-head"><strong>Repair and rename images</strong><button type="button" onClick={()=>setImageRepairOpen(false)} aria-label="Close image repair" data-testid="button-close-image-repair"><X size={18} /></button></div>
        <MediaRepairControls files={studio.files} onRenameAsset={studio.renameProjectImage} onRepairReference={studio.repairProjectImage} onUploadMissing={studio.uploadMissingImage} />
      </div>
    </div>}
  </div>;
}

export default App;