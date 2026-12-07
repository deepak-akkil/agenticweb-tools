import { useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import {
  TEMPLATE_ITEM_SIZE_LIMITS, templateItemEnabled, templateItemLayout, type DeckTemplate, type TemplateItemKind, type TemplateItemLayout,
} from './deckTemplates';
import { BackgroundImageFields, ControlField, LogoFields, NumberField, type TemplateChange } from './templateFields';
import { TemplateSlideStage } from './TemplateSlideStage';

type Props = {
  open:boolean;
  onOpenChange:(open:boolean)=>void;
  draft:DeckTemplate;
  onChange:TemplateChange;
  onItem:(kind:TemplateItemKind,patch:Partial<TemplateItemLayout>)=>void;
  onResetLayout:()=>void;
  onError:(message:string)=>void;
  forceUniform:boolean;
  onForceUniformChange:(value:boolean)=>void;
  /** Applies the template to every slide and reports whether it succeeded. */
  onApplyAll:()=>boolean;
  slideCount:number;
  message:string;
  error:string;
};

type CardProps = {
  kind:TemplateItemKind;
  title:string;
  template:DeckTemplate;
  selected:TemplateItemKind|null;
  onSelect:(kind:TemplateItemKind)=>void;
  onItem:Props['onItem'];
  sizeLabel:string;
  children:ReactNode;
};

function ItemCard({kind,title,template,selected,onSelect,onItem,sizeLabel,children}:CardProps) {
  const layout=templateItemLayout(template,kind);
  const limits=TEMPLATE_ITEM_SIZE_LIMITS[kind];
  const enabled=templateItemEnabled(template,kind);
  return <section className="tsd-card" data-selected={selected===kind} data-testid={`card-template-${kind}`} aria-label={title}
    onFocusCapture={()=>onSelect(kind)} onPointerDownCapture={()=>onSelect(kind)}>
    <h3>{title}{!enabled&&<span className="tsd-off">Not shown</span>}</h3>
    {children}
    <div className="tsd-position-grid">
      <NumberField label="Left (%)" value={layout.x} min={0} max={100} step={0.5} disabled={!enabled} testId={`input-template-${kind}-x`} onCommit={x=>onItem(kind,{x})} />
      <NumberField label="Top (%)" value={layout.y} min={0} max={100} step={0.5} disabled={!enabled} testId={`input-template-${kind}-y`} onCommit={y=>onItem(kind,{y})} />
      <NumberField label={sizeLabel} value={layout.size} min={limits.min} max={limits.max} disabled={!enabled} testId={`input-template-${kind}-size`} onCommit={size=>onItem(kind,{size})} />
    </div>
  </section>;
}

/**
 * The template slide: one stage where the background, logo, footer text and slide number are laid out
 * once, then applied to every slide. Each item is separate and can be placed anywhere on the slide.
 */
export function TemplateSlideDesigner({
  open,onOpenChange,draft,onChange,onItem,onResetLayout,onError,forceUniform,onForceUniformChange,onApplyAll,slideCount,message,error,
}:Props) {
  const [selected,setSelected]=useState<TemplateItemKind|null>(null);
  const applyAll=()=>{if(onApplyAll())onOpenChange(false)};
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="tsd-overlay" />
      {/* The studio's window shortcuts (undo, delete, copy, paste) must not act on the slides behind the dialog. */}
      <Dialog.Content className="tsd-dialog" data-testid="dialog-template-designer" onKeyDown={event=>event.stopPropagation()}>
        <header className="tsd-head">
          <div>
            <Dialog.Title className="tsd-title">Template slide</Dialog.Title>
            <Dialog.Description className="tsd-description">
              Place the logo, footer text, and slide number once. Applying the template adds them to every slide as separate items.
            </Dialog.Description>
          </div>
          <Dialog.Close className="tsd-close" aria-label="Close template slide" data-testid="button-close-template-designer"><X size={18} aria-hidden="true" /></Dialog.Close>
        </header>

        <div className="tsd-body">
          <div className="tsd-stage-column">
            <TemplateSlideStage template={draft} interactive selected={selected} onSelect={setSelected}
              onMove={(kind,x,y)=>onItem(kind,{x,y})} label="Template slide" testId="stage-template-designer" />
            <p className="tsd-hint">Drag an item to move it, or select it and use the arrow keys (Shift for larger steps). The sample title and text only preview typography; they are not added to slides.</p>
          </div>

          <div className="tsd-side">
            <section className="tsd-card" aria-label="Background">
              <h3>Background</h3>
              <BackgroundImageFields draft={draft} onChange={onChange} onError={onError} />
            </section>
            <ItemCard kind="logo" title="Logo" template={draft} selected={selected} onSelect={setSelected} onItem={onItem} sizeLabel="Width (px)">
              <LogoFields draft={draft} onChange={onChange} onError={onError} />
            </ItemCard>
            <ItemCard kind="footer" title="Footer text" template={draft} selected={selected} onSelect={setSelected} onItem={onItem} sizeLabel="Font size (px)">
              <ControlField label="Text">
                <input className="deck-template-input" value={draft.footerText} maxLength={240} onChange={event=>onChange('footerText',event.target.value)} data-testid="input-template-footer" />
              </ControlField>
            </ItemCard>
            <ItemCard kind="number" title="Slide number" template={draft} selected={selected} onSelect={setSelected} onItem={onItem} sizeLabel="Font size (px)">
              <label className="deck-template-check">
                <input type="checkbox" checked={draft.slideNumbers} onChange={event=>onChange('slideNumbers',event.target.checked)} data-testid="checkbox-template-slide-numbers" /> Show slide numbers
              </label>
            </ItemCard>
            <button type="button" className="tsd-reset" onClick={onResetLayout} data-testid="button-template-reset-layout">Reset item positions</button>
          </div>
        </div>

        <footer className="tsd-foot">
          <div className="tsd-messages">
            {error&&<p className="deck-template-error" role="alert" data-testid="text-designer-error">{error}</p>}
            {!error&&message&&<p className="deck-template-message" role="status" data-testid="text-designer-status">{message}</p>}
          </div>
          <label className="deck-template-check">
            <input type="checkbox" checked={forceUniform} onChange={event=>onForceUniformChange(event.target.checked)} data-testid="checkbox-designer-force-uniform" />
            Force uniform styles
          </label>
          <div className="tsd-actions">
            <button type="button" onClick={()=>onOpenChange(false)} data-testid="button-template-designer-done">Done</button>
            <button type="button" className="tsd-primary" onClick={applyAll} disabled={!slideCount} data-testid="button-template-designer-apply">
              Apply to all {slideCount} slide{slideCount===1?'':'s'}
            </button>
          </div>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
