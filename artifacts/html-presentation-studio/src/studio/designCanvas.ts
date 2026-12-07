import { parseHtml, pageParts, type StudioFiles } from './preview';
import { readEmbeddedSlides } from './embeddedSlides';

export const DESIGN_ID = 'data-studio-design-id';
export const DESIGN_GROUP = 'data-studio-group';
export const DESIGN_LOCKED = 'data-studio-locked';
export const DESIGN_HIDDEN = 'data-studio-hidden';
export const DESIGN_HIDDEN_STYLE = 'data-studio-hidden-style';
export const DESIGN_CONNECTOR = 'data-studio-connector';
export const DESIGN_CONNECTOR_LINE = '[data-studio-connector-line]';
export const DESIGN_CONNECTOR_FROM = 'data-studio-connector-from';
export const DESIGN_CONNECTOR_TO = 'data-studio-connector-to';
export const DESIGN_CONNECTOR_END = 'data-studio-connector-end';
export const DESIGN_CONNECTOR_START = 'data-studio-connector-start';
export const DESIGN_CONNECTOR_RUNTIME = 'data-studio-connector-runtime';

export type DesignLayer = {
  path: number[];
  tag: string;
  label: string;
  depth: number;
  locked: boolean;
  hidden: boolean;
  group: string | null;
  children: DesignLayer[];
};

function describeElement(el: Element) {
  const name = el.getAttribute('data-name') || el.getAttribute('aria-label') || el.getAttribute('alt');
  const id = el.getAttribute('id');
  const classes = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
  const text = (el.children.length ? '' : (el.textContent || '').trim()).replace(/\s+/g, ' ').slice(0, 48);
  return name || (id ? `#${id}` : '') || (text || classes.length ? [classes.map(value => `.${value}`).join(''), text].filter(Boolean).join(' · ') : '') || el.tagName.toLowerCase();
}

/** Build the source-HTML layer tree. Paths match the bridge's body-relative DOM paths. */
export function getDesignLayers(files: StudioFiles, page: string): DesignLayer[] {
  const { path, index } = pageParts(page);
  const source = files[path]?.text || '';
  const embedded = index !== null ? readEmbeddedSlides(source) : null;
  const html = embedded?.slides[index!]?.html || source;
  if (!html) return [];
  const doc = parseHtml(html);
  const visit = (el: Element, path: number[], depth: number): DesignLayer => ({
    path,
    tag: el.tagName.toLowerCase(),
    label: describeElement(el),
    depth,
    locked: el.hasAttribute(DESIGN_LOCKED),
    hidden: el.hasAttribute(DESIGN_HIDDEN),
    group: el.getAttribute(DESIGN_GROUP),
    children: Array.from(el.children).map((child, i) => visit(child, [...path, i], depth + 1)),
  });
  return Array.from(doc.body.children).map((el, i) => visit(el, [i], 0));
}

export function flattenDesignLayers(layers: DesignLayer[]): DesignLayer[] {
  return layers.flatMap(layer => [layer, ...flattenDesignLayers(layer.children)]);
}

export function stableDesignId(el: Element, create: () => string): string {
  const used = new Set(Array.from(el.ownerDocument.querySelectorAll('[id]'), node => node.id));
  if (el.id) {
    el.setAttribute(DESIGN_ID, el.id);
    return el.id;
  }
  let value = el.getAttribute(DESIGN_ID) || '';
  if (!value || used.has(value)) value = '';
  if (!value) {
    do { value = create(); } while (used.has(value));
  }
  el.id = value;
  el.setAttribute(DESIGN_ID, value);
  return value;
}

/** Hide is reversible, including an authored display declaration and its priority. */
export function setDesignHidden(el: HTMLElement, hidden: boolean) {
  if (hidden) {
    if (!el.hasAttribute(DESIGN_HIDDEN)) {
      el.setAttribute(DESIGN_HIDDEN_STYLE, JSON.stringify({
        value: el.style.getPropertyValue('display'),
        priority: el.style.getPropertyPriority('display'),
      }));
      el.setAttribute(DESIGN_HIDDEN, 'true');
      el.style.setProperty('display', 'none', 'important');
    }
    return;
  }
  if (!el.hasAttribute(DESIGN_HIDDEN)) return;
  let original: { value?: string; priority?: string } = {};
  try { original = JSON.parse(el.getAttribute(DESIGN_HIDDEN_STYLE) || '{}'); } catch { /* invalid legacy metadata is safely discarded */ }
  if (original.value) el.style.setProperty('display', original.value, original.priority || '');
  else el.style.removeProperty('display');
  el.removeAttribute(DESIGN_HIDDEN);
  el.removeAttribute(DESIGN_HIDDEN_STYLE);
}

export function setDesignLocked(el: Element, locked: boolean) {
  if (locked) el.setAttribute(DESIGN_LOCKED, 'true');
  else el.removeAttribute(DESIGN_LOCKED);
}

export function isElementLocked(element: Element | null): boolean {
  for (let node = element; node; node = node.parentElement) {
    if (node.getAttribute(DESIGN_LOCKED) === 'true') return true;
  }
  return false;
}

/** Groups are metadata only: source nodes keep their original parents and order. */
export function setDesignGroup(elements: Element[], groupId: string | null, createId: () => string) {
  const unique = [...new Set(elements)].filter(el => !elements.some(parent => parent !== el && parent.contains(el)));
  const id = groupId || (unique[0] ? stableDesignId(unique[0], createId) : createId());
  const reference = id.startsWith('#') ? id : `#${id}`;
  unique.forEach(el => {
    stableDesignId(el, createId);
    el.setAttribute(DESIGN_GROUP, reference);
  });
  return reference;
}

export function clearDesignGroup(elements: Element[]) {
  elements.forEach(el => el.removeAttribute(DESIGN_GROUP));
}

/** Remap a group's ID-backed identity alongside copied element IDs, or clear it when its anchor wasn't copied. */
export function remapDesignGroupIdentity(groupIdentity: string | null, remappedIds: ReadonlyMap<string, string>): string | null {
  if (!groupIdentity) return null;
  const fragment = groupIdentity.startsWith('#');
  const sourceId = fragment ? groupIdentity.slice(1) : groupIdentity;
  const cloneId = remappedIds.get(sourceId);
  return cloneId ? (fragment ? `#${cloneId}` : cloneId) : null;
}

export type DesignShape = 'rectangle' | 'ellipse' | 'triangle' | 'diamond' | 'arrow';
const SHAPES: Record<DesignShape, { clip?: string; radius?: string; name: string }> = {
  rectangle: { name: 'Rectangle' },
  ellipse: { name: 'Ellipse', radius: '50%' },
  triangle: { name: 'Triangle', clip: 'polygon(50% 0, 100% 100%, 0 100%)' },
  diamond: { name: 'Diamond', clip: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' },
  arrow: { name: 'Arrow', clip: 'polygon(0 30%, 62% 30%, 62% 0, 100% 50%, 62% 100%, 62% 70%, 0 70%)' },
};

export function createDesignShape(doc: Document, shape: DesignShape, id: string): HTMLElement {
  const definition = SHAPES[shape];
  const element = doc.createElement('div');
  element.id = id;
  element.setAttribute(DESIGN_ID, id);
  element.setAttribute('data-name', definition.name);
  element.setAttribute('data-studio-shape', shape);
  Object.assign(element.style, {
    display: 'block',
    width: shape === 'arrow' ? '180px' : '140px',
    height: shape === 'arrow' ? '70px' : '100px',
    margin: '12px 0',
    backgroundColor: '#e97d56',
    borderRadius: definition.radius || '0',
    clipPath: definition.clip || 'none',
  });
  return element;
}

export function createDesignConnector(doc: Document, id: string, from: string, to: string) {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = id;
  svg.setAttribute(DESIGN_CONNECTOR, id);
  // Fragment references cooperate with the existing clipboard ID-reference remapper.
  svg.setAttribute(DESIGN_CONNECTOR_FROM, `#${from}`);
  svg.setAttribute(DESIGN_CONNECTOR_TO, `#${to}`);
  svg.setAttribute(DESIGN_CONNECTOR_END, 'arrow');
  svg.setAttribute(DESIGN_CONNECTOR_START, 'none');
  svg.setAttribute('data-name', 'Connector');
  svg.setAttribute('viewBox', '0 0 1 1');
  Object.assign((svg as unknown as HTMLElement).style, {
    position: 'fixed', inset: '0', width: '100vw', height: '100vh',
    overflow: 'visible', pointerEvents: 'none', zIndex: '2147483000',
  });
  const line = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('data-studio-connector-line', '');
  line.setAttribute('d', 'M 0 0 L 1 1');
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', '#35476a');
  line.setAttribute('stroke-width', '3');
  line.setAttribute('marker-end', 'url(#studio-arrowhead)');
  line.setAttribute('marker-start', 'none');
  const defs = doc.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const marker = doc.createElementNS('http://www.w3.org/2000/svg', 'marker');
  marker.setAttribute('id', `studio-arrowhead-${id}`);
  marker.setAttribute('viewBox', '0 0 10 10');
  marker.setAttribute('refX', '9');
  marker.setAttribute('refY', '5');
  marker.setAttribute('markerWidth', '7');
  marker.setAttribute('markerHeight', '7');
  marker.setAttribute('orient', 'auto-start-reverse');
  const head = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  head.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
  head.setAttribute('fill', 'context-stroke');
  marker.append(head);
  defs.append(marker);
  line.setAttribute('marker-end', `url(#${marker.id})`);
  defs.append(marker);
  svg.append(defs, line);
  installDesignConnectorRuntime(doc);
  return svg;
}

/** Serialized source runtime keeps endpoint geometry current in playback and exported HTML. */
export function installDesignConnectorRuntime(doc: Document) {
  if (doc.querySelector(`script[${DESIGN_CONNECTOR_RUNTIME}]`)) return;
  const script = doc.createElement('script');
  script.setAttribute(DESIGN_CONNECTOR_RUNTIME, 'true');
  script.textContent = `(function(){function update(){document.querySelectorAll('[${DESIGN_CONNECTOR}]').forEach(function(svg){var a=document.getElementById((svg.getAttribute('${DESIGN_CONNECTOR_FROM}')||'').replace(/^#/,'')),b=document.getElementById((svg.getAttribute('${DESIGN_CONNECTOR_TO}')||'').replace(/^#/,'')),line=svg.querySelector('[data-studio-connector-line]'),marker=svg.querySelector('marker');if(!a||!b||!line)return;var x=a.getBoundingClientRect(),y=b.getBoundingClientRect(),s=svg.getBoundingClientRect(),x1=(x.left+x.right)/2-s.left,y1=(x.top+x.bottom)/2-s.top,x2=(y.left+y.right)/2-s.left,y2=(y.top+y.bottom)/2-s.top;svg.setAttribute('viewBox','0 0 '+Math.max(1,s.width)+' '+Math.max(1,s.height));line.setAttribute('d','M '+x1+' '+y1+' L '+x2+' '+y2);line.setAttribute('marker-end',svg.getAttribute('${DESIGN_CONNECTOR_END}')==='none'?'none':marker?'url(#'+marker.id+')':'none');line.setAttribute('marker-start',svg.getAttribute('${DESIGN_CONNECTOR_START}')==='arrow'&&marker?'url(#'+marker.id+')':'none');});requestAnimationFrame(update);}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){requestAnimationFrame(update)},{once:true});else requestAnimationFrame(update);})();`;
  (doc.body || doc.documentElement).append(script);
}