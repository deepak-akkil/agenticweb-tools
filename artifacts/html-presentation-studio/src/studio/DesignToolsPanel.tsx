import { useState, type ComponentType, type KeyboardEvent } from 'react';
import { LayoutTemplate, Layers, Type, Image as ImageIcon, Sparkles, X, Wand2 } from 'lucide-react';
import type { DesignToolsApi } from './designToolsApi';
import { DeckTemplateControls } from './DeckTemplateControls';
import { ObjectDesignControls } from './ObjectDesignControls';
import { TextDesignControls } from './TextDesignControls';
import { MediaTableDesignControls } from './MediaTableDesignControls';
import { EffectsControls } from './EffectsControls';
import './designToolsPanel.css';

type Ctl = ComponentType<{ api: DesignToolsApi }>;

const TABS = [
  { id: 'templates', label: 'Templates', icon: LayoutTemplate, Comp: DeckTemplateControls },
  { id: 'arrange', label: 'Arrange & layers', icon: Layers, Comp: ObjectDesignControls },
  { id: 'text', label: 'Text & styles', icon: Type, Comp: TextDesignControls },
  { id: 'media', label: 'Images & tables', icon: ImageIcon, Comp: MediaTableDesignControls },
  { id: 'effects', label: 'Effects', icon: Sparkles, Comp: EffectsControls },
] as const;

export function DesignToolsPanel({ api, onClose }: { api: DesignToolsApi; onClose: () => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('templates');
  const active = TABS.find(t => t.id === tab)!;
  const Comp: Ctl = active.Comp;
  const onKeys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    const i = TABS.findIndex(t => t.id === tab);
    if (e.key === 'ArrowRight') setTab(TABS[(i + 1) % TABS.length].id);
    if (e.key === 'ArrowLeft') setTab(TABS[(i + TABS.length - 1) % TABS.length].id);
  };
  const sel = api.selected;
  return <aside className="design-panel" aria-label="Design tools" data-testid="panel-design-tools">
    <div className="design-panel-head">
      <div><span className="overline">DESIGN WORKSPACE</span><h2><Wand2 size={15} /> Design tools</h2></div>
      <button type="button" className="icon-button" onClick={onClose} aria-label="Close design tools" data-testid="button-close-design-tools"><X size={16} /></button>
    </div>
    <div className="design-context" data-testid="text-design-context">
      {!api.activePage ? 'No active slide' : sel ? `${sel.isSlide ? 'Slide' : sel.tag.toUpperCase()} selected` : 'Nothing selected on canvas'}
    </div>
    <div className="design-tabs" role="tablist" aria-label="Design tool groups" onKeyDown={onKeys}>
      {TABS.map(t => { const Icon = t.icon; return <button key={t.id} type="button" role="tab" id={`design-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="design-tabpanel" tabIndex={tab === t.id ? 0 : -1} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)} data-testid={`tab-design-${t.id}`}><Icon size={14} /><span>{t.label}</span></button>; })}
    </div>
    <div className="design-body" role="tabpanel" id="design-tabpanel" aria-labelledby={`design-tab-${tab}`} data-testid={`content-design-${tab}`}>
      {!api.activePage && tab !== 'templates' ? <div className="design-empty"><strong>Open a slide first</strong><p>Import a deck or add a slide to use these tools.</p></div>
        : <Comp api={api} />}
    </div>
  </aside>;
}
