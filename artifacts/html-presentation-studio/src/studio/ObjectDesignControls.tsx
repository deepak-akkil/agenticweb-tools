import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent } from 'react';
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, ArrowDownToLine, ArrowUpToLine, Eye, EyeOff, Layers3, Link2, Lock, LockOpen, Plus, Ungroup } from 'lucide-react';
import type { DesignToolsApi } from './designToolsApi';
import {
  clearDesignGroup, createDesignConnector, createDesignShape, DESIGN_CONNECTOR, DESIGN_CONNECTOR_END,
  DESIGN_CONNECTOR_LINE, DESIGN_CONNECTOR_START, DESIGN_GROUP, flattenDesignLayers,
  getDesignLayers, setDesignGroup, setDesignHidden, setDesignLocked, stableDesignId, type DesignLayer,
  type DesignShape,
} from './designCanvas';
import { getAtPath, parseHtml } from './preview';
import { readEmbeddedSlides } from './embeddedSlides';
import './designCanvas.css';

type Props = { api: DesignToolsApi };
let generatedId = 0;
const createId = () => `studio-design-${Date.now().toString(36)}-${(++generatedId).toString(36)}`;

function pageDocument(api: DesignToolsApi, page: string) {
  const [sourcePath, rawIndex] = page.split('::');
  const source = api.files[sourcePath]?.text || '';
  const index = rawIndex === undefined ? null : Number(rawIndex);
  const embedded = index !== null ? readEmbeddedSlides(source) : null;
  return parseHtml(embedded?.slides[index!]?.html || source);
}
function normalizePaths(paths: number[][]) {
  const unique = new Map<string, number[]>();
  paths.filter(path => Array.isArray(path) && path.length > 0 && path.every(index => Number.isInteger(index) && index >= 0))
    .forEach(path => unique.set(path.join('.'), path));
  return [...unique.values()];
}
function safeEdit(api: DesignToolsApi, label: string, edit: (doc: Document, root: HTMLElement) => void) {
  if (!api.activePage) return;
  try {
    api.editActive(edit, label);
  } catch (error) {
    api.status(`Design action failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function LayerRow({ layer, selected, multiSelected, onSelect, onToggleLock, onToggleHidden }: {
  layer: DesignLayer; selected: boolean; multiSelected: boolean;
  onSelect: (layer: DesignLayer, event: MouseEvent<HTMLButtonElement>) => void;
  onToggleLock: (layer: DesignLayer) => void; onToggleHidden: (layer: DesignLayer) => void;
}) {
  return <div role="listitem" className={`dc-layer ${selected ? 'is-selected' : ''}`} style={{ '--layer-depth': `${layer.depth * 11}px` } as CSSProperties} data-testid={`layer-row-${layer.path.join('-')}`}>
    <button type="button" className="dc-layer-select" onClick={event => onSelect(layer, event)} title={`${layer.tag} ${layer.label}`} aria-label={`${layer.tag} ${layer.label}, nesting level ${layer.depth + 1}${layer.group ? ', group' : ''}`} aria-pressed={selected}>
      <span className="dc-layer-check" aria-hidden>{multiSelected ? '✓' : ''}</span>
      <span className="dc-layer-tag">{layer.tag}</span>
      <span className="dc-layer-name">{layer.label}</span>
      {layer.group && <span className="dc-group-chip">group</span>}
    </button>
    <button type="button" className="dc-layer-action" title={layer.hidden ? 'Show layer' : 'Hide layer'} aria-label={layer.hidden ? `Show ${layer.label}` : `Hide ${layer.label}`} onClick={() => onToggleHidden(layer)}>
      {layer.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
    </button>
    <button type="button" className="dc-layer-action" title={layer.locked ? 'Unlock layer' : 'Lock layer'} aria-label={layer.locked ? `Unlock ${layer.label}` : `Lock ${layer.label}`} onClick={() => onToggleLock(layer)}>
      {layer.locked ? <Lock size={13} /> : <LockOpen size={13} />}
    </button>
  </div>;
}

export function ObjectDesignControls({ api }: Props) {
  const layers = useMemo(() => api.activePage ? flattenDesignLayers(getDesignLayers(api.files, api.activePage)) : [], [api.files, api.activePage]);
  const apiPaths = normalizePaths([...(api.selectedPaths || []), ...(api.selected?.path ? [api.selected.path] : [])]);
  const apiKey = apiPaths.map(path => path.join('.')).join('|');
  const [picked, setPicked] = useState<number[][]>(apiPaths);
  const [manualSelection, setManualSelection] = useState(false);
  const [search, setSearch] = useState('');
  const [alignTo, setAlignTo] = useState<'selection' | 'slide'>('selection');
  const [snap, setSnap] = useState(() => {
    try { return localStorage.getItem('studio-design-smart-snap') !== 'false'; } catch { return true; }
  });
  const [connectorColor, setConnectorColor] = useState('#35476a');
  const [connectorWidth, setConnectorWidth] = useState('3');
  const [connectorEnd, setConnectorEnd] = useState('arrow');
  const [connectorStart, setConnectorStart] = useState('none');
  useEffect(() => { setPicked(apiPaths); setManualSelection(false); }, [api.activePage, apiKey]);
  useEffect(() => {
    try { localStorage.setItem('studio-design-smart-snap', String(snap)); } catch { /* private browsing may disable storage */ }
    api.send({ __studioDesignCommand: { command: 'snap', enabled: snap } });
  }, [snap, api.activePage, api.send]);
  const selectedPaths = normalizePaths(manualSelection ? picked : apiPaths);
  const selectionKey = selectedPaths.map(path => path.join('.')).join('|');
  const selectedLayer = selectedPaths.length === 1 ? layers.find(layer => layer.path.join('.') === selectedPaths[0].join('.')) : undefined;
  const selectedElement = selectedLayer && api.activePage ? getAtPath(pageDocument(api, api.activePage), selectedLayer.path) : null;
  const isConnector = selectedElement?.hasAttribute(DESIGN_CONNECTOR) === true;
  const visibleLayers = layers.filter(layer => !search.trim() || `${layer.tag} ${layer.label} ${layer.group || ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  const selectedLocked = selectedPaths.some(path => layers.some(layer => {
    const lockedPath = layer.path;
    return layer.locked && lockedPath.length <= path.length && lockedPath.every((part, index) => path[index] === part);
  }));
  const selectionUsable = selectedPaths.length > 0 && !selectedLocked;
  useEffect(() => {
    if (!selectedElement || !isConnector) return;
    const line = selectedElement.querySelector(DESIGN_CONNECTOR_LINE);
    setConnectorColor(line?.getAttribute('stroke') || '#35476a');
    setConnectorWidth(line?.getAttribute('stroke-width') || '3');
    setConnectorEnd(selectedElement.getAttribute(DESIGN_CONNECTOR_END) || 'arrow');
    setConnectorStart(selectedElement.getAttribute(DESIGN_CONNECTOR_START) || 'none');
  }, [api.files, api.activePage, selectionKey, isConnector]);

  const dispatch = (command: Record<string, unknown>) => api.send({ __studioDesignCommand: command });
  const selectLayer = (layer: DesignLayer, event: MouseEvent<HTMLButtonElement>) => {
    const multi = event.shiftKey || event.metaKey || event.ctrlKey;
    const next = multi
      ? selectedPaths.some(path => path.join('.') === layer.path.join('.'))
        ? selectedPaths.filter(path => path.join('.') !== layer.path.join('.'))
        : [...selectedPaths, layer.path]
      : [layer.path];
    setPicked(next);
    setManualSelection(true);
    if (next.length > 1) api.send({ __studioGroup: true, paths: next });
    else if (next[0]) dispatch({ command: 'select', path: next[0] });
    else api.send({ __studioClear: true });
  };
  const toggleHidden = (layer: DesignLayer) => {
    safeEdit(api, layer.hidden ? 'Show design layer' : 'Hide design layer', doc => {
      const element = getAtPath(doc, layer.path) as HTMLElement | null;
      if (element) setDesignHidden(element, !layer.hidden);
    });
  };
  const toggleLocked = (layer: DesignLayer) => {
    safeEdit(api, layer.locked ? 'Unlock design layer' : 'Lock design layer', doc => {
      const element = getAtPath(doc, layer.path);
      if (element) setDesignLocked(element, !layer.locked);
    });
  };
  const changeSelection = (label: string, action: (elements: Element[], doc: Document) => void) => safeEdit(api, label, doc => {
    const elements = selectedPaths.map(path => getAtPath(doc, path)).filter((el): el is Element => !!el);
    if (elements.length) action(elements, doc);
  });
  const groupSelection = () => changeSelection('Group design objects', elements => {
    if (elements.length < 2) return;
    setDesignGroup(elements, null, createId);
    setPicked(selectedPaths);
    setManualSelection(true);
    api.send({ __studioGroup: true, paths: selectedPaths });
  });
  const ungroupSelection = () => changeSelection('Ungroup design objects', (elements, doc) => {
    const ids = new Set(elements.map(el => el.getAttribute(DESIGN_GROUP)).filter((id): id is string => !!id));
    if (!ids.size) return;
    for (const el of Array.from(doc.body.querySelectorAll(`[${DESIGN_GROUP}]`))) if (ids.has(el.getAttribute(DESIGN_GROUP) || '')) clearDesignGroup([el]);
    setPicked(selectedPaths);
    setManualSelection(true);
    api.send({ __studioGroup: true, paths: selectedPaths });
  });
  const moveLayer = (front: boolean) => dispatch({ command: 'stack', order: front ? 'front' : 'back', paths: selectedPaths });
  const addShape = (shape: DesignShape) => safeEdit(api, `Add ${shape}`, (_doc, root) => {
    const doc = root.ownerDocument;
    root.append(createDesignShape(doc, shape, createId()));
  });
  const addConnector = () => {
    const sourceDoc = api.activePage ? pageDocument(api, api.activePage) : null;
    const first = sourceDoc && selectedPaths.length === 2 ? getAtPath(sourceDoc, selectedPaths[0]) : null;
    const second = sourceDoc && selectedPaths.length === 2 ? getAtPath(sourceDoc, selectedPaths[1]) : null;
    if (!first || !second || first === second || first.contains(second) || second.contains(first) || selectedLocked) {
      api.status('Choose two separate, unlocked objects to connect.');
      return;
    }
    let added = false;
    safeEdit(api, 'Add attached connector', (doc, root) => {
      const from = getAtPath(doc, selectedPaths[0]), to = getAtPath(doc, selectedPaths[1]);
      if (!from || !to) return;
      const fromId = stableDesignId(from, createId), toId = stableDesignId(to, createId);
      const connector = createDesignConnector(doc, createId(), fromId, toId);
      root.append(connector);
      added = true;
    });
    if (added) {
      dispatch({ command: 'refreshConnectors' });
      api.status('Connector attached. It follows both objects on the canvas and in playback.');
    }
  };
  const updateConnector = (update: (line: Element, svg: Element) => void, label: string) => {
    safeEdit(api, label, doc => {
      const svg = selectedPaths.length === 1 ? getAtPath(doc, selectedPaths[0]) : null;
      const line = svg?.querySelector(DESIGN_CONNECTOR_LINE);
      if (svg && line) update(line, svg);
    });
    dispatch({ command: 'refreshConnectors' });
  };
  const align = (value: string) => dispatch({ command: 'align', align: value, target: alignTo });

  return <section className="dc-toolkit" data-testid="section-object-design">
    <header className="dc-heading"><Layers3 size={15} /><span>OBJECT DESIGN</span><span className="dc-count">{layers.length}</span></header>
    <div className="dc-target">
      <span>Align to</span>
      <select value={alignTo} onChange={event => setAlignTo(event.target.value as 'selection' | 'slide')} data-testid="select-design-align-target">
        <option value="selection">Selection</option><option value="slide">Slide</option>
      </select>
    </div>
    <div className="dc-actions-grid" aria-label="Align objects">
      <button type="button" title="Align left" disabled={!selectionUsable} onClick={() => align('left')}><AlignStartVertical size={14} /><span>Left</span></button>
      <button type="button" title="Align horizontal centers" disabled={!selectionUsable} onClick={() => align('center')}><AlignCenterVertical size={14} /><span>Center</span></button>
      <button type="button" title="Align right" disabled={!selectionUsable} onClick={() => align('right')}><AlignEndVertical size={14} /><span>Right</span></button>
      <button type="button" title="Align top" disabled={!selectionUsable} onClick={() => align('top')}><AlignStartHorizontal size={14} /><span>Top</span></button>
      <button type="button" title="Align vertical centers" disabled={!selectionUsable} onClick={() => align('middle')}><AlignCenterHorizontal size={14} /><span>Middle</span></button>
      <button type="button" title="Align bottom" disabled={!selectionUsable} onClick={() => align('bottom')}><AlignEndHorizontal size={14} /><span>Bottom</span></button>
    </div>
    <div className="dc-button-row">
      <button type="button" disabled={!selectionUsable || selectedPaths.length < 3} onClick={() => dispatch({ command: 'distribute', axis: 'horizontal' })}><AlignHorizontalDistributeCenter size={14} /> Distribute X</button>
      <button type="button" disabled={!selectionUsable || selectedPaths.length < 3} onClick={() => dispatch({ command: 'distribute', axis: 'vertical' })}><AlignHorizontalDistributeCenter size={14} className="dc-rotate" /> Distribute Y</button>
    </div>
    <div className="dc-button-row">
      <button type="button" disabled={!selectionUsable || selectedPaths.length < 2} onClick={() => dispatch({ command: 'match', dimension: 'width' })}>Match width</button>
      <button type="button" disabled={!selectionUsable || selectedPaths.length < 2} onClick={() => dispatch({ command: 'match', dimension: 'height' })}>Match height</button>
    </div>
    <label className="dc-snap"><input type="checkbox" checked={snap} onChange={event => setSnap(event.target.checked)} data-testid="checkbox-design-smart-snap" /><span>Smart guides while dragging</span></label>

    <div className="dc-subheading"><span>LAYERS</span><span className="dc-hint">Click · Shift/Ctrl-click for multi-select</span></div>
    <input className="dc-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search layers…" aria-label="Search layers" data-testid="input-design-layer-search" />
    {!visibleLayers.length && <p className="dc-empty">{layers.length ? 'No layers match your search.' : 'No objects on this slide yet.'}</p>}
    <div className="dc-layer-list" role="list" aria-label="Slide layers">
      {visibleLayers.map(layer => <LayerRow key={layer.path.join('.')} layer={layer}
        selected={selectedPaths.some(path => path.join('.') === layer.path.join('.'))}
        multiSelected={selectedPaths.some(path => path.join('.') === layer.path.join('.')) && selectedPaths.length > 1}
        onSelect={selectLayer} onToggleLock={toggleLocked} onToggleHidden={toggleHidden} />)}
    </div>
    <div className="dc-button-row dc-layer-actions">
      <button type="button" disabled={!selectionUsable} onClick={() => moveLayer(true)}><ArrowUpToLine size={14} /> Front</button>
      <button type="button" disabled={!selectionUsable} onClick={() => moveLayer(false)}><ArrowDownToLine size={14} /> Back</button>
    </div>
    <div className="dc-button-row dc-layer-actions">
      <button type="button" disabled={selectedPaths.length < 2} onClick={groupSelection}><Plus size={14} /> Group</button>
      <button type="button" disabled={!selectedPaths.some(path => layers.find(layer => layer.path.join('.') === path.join('.'))?.group)} onClick={ungroupSelection}><Ungroup size={14} /> Ungroup</button>
    </div>

    <div className="dc-subheading"><span>ADD OBJECT</span></div>
    <div className="dc-shape-grid">
      {(['rectangle', 'ellipse', 'triangle', 'diamond', 'arrow'] as DesignShape[]).map(shape =>
        <button type="button" key={shape} onClick={() => addShape(shape)} title={`Add ${shape}`} data-testid={`button-add-shape-${shape}`}>
          <span className={`dc-shape-icon dc-shape-${shape}`} />{shape}
        </button>)}
    </div>
    <button type="button" className="dc-connect" disabled={selectedPaths.length !== 2} onClick={addConnector} data-testid="button-add-connector">
      <Link2 size={14} /> Attach connector to selected objects
    </button>
    {isConnector && selectedLocked && <p className="dc-empty">Unlock this connector before styling it.</p>}
    {isConnector && !selectedLocked && <div className="dc-connector-options" key={selectionKey}>
      <label>Line <input type="color" value={connectorColor} onChange={event => setConnectorColor(event.target.value)} onBlur={() => {
        updateConnector(line => line.setAttribute('stroke', connectorColor), 'Change connector color');
      }} /></label>
      <label>Width <input type="number" min="1" max="24" value={connectorWidth} onChange={event => setConnectorWidth(event.target.value)} onBlur={() => {
        const value = String(Math.max(1, Math.min(24, Number(connectorWidth) || 3)));
        setConnectorWidth(value);
        updateConnector(line => line.setAttribute('stroke-width', value), 'Change connector width');
      }} /></label>
      <label>End
        <select value={connectorEnd} onChange={event => {
          const value = event.target.value; setConnectorEnd(value);
          updateConnector((_line, svg) => svg.setAttribute(DESIGN_CONNECTOR_END, value), 'Change connector arrowhead');
        }}>
          <option value="arrow">Arrow</option><option value="none">None</option>
        </select>
      </label>
      <label>Start
        <select value={connectorStart} onChange={event => {
          const value = event.target.value; setConnectorStart(value);
          updateConnector((_line, svg) => svg.setAttribute(DESIGN_CONNECTOR_START, value), 'Change connector start');
        }}>
          <option value="none">None</option><option value="arrow">Arrow</option>
        </select>
      </label>
    </div>}
  </section>;
}