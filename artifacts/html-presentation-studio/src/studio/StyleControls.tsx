import { useRef, useState, type ReactNode } from 'react';
import type { usePresentationStudio } from './usePresentationStudio';
import { parseCssDeclarations } from './styling';

type Studio = ReturnType<typeof usePresentationStudio>;
type Props = { studio: Studio };

const effective = (studio: Studio, kebab: string, camel: string) =>
  studio.selected?.inlineStyles?.[kebab] ?? studio.selected?.styles?.[camel] ?? '';
const stripImportant = (v: string) => v.replace(/\s*!\s*important\s*$/i, '');

/** Resolve the original inline value (incl. values implied by shorthands) via a temp style declaration. */
function readInlineValue(inline: Record<string, string> | undefined, key: string): string {
  const decl = document.createElement('div').style;
  for (const [k, raw] of Object.entries(inline || {})) {
    const important = /!\s*important\s*$/i.test(raw);
    decl.setProperty(k, stripImportant(raw), important ? 'important' : '');
  }
  const value = decl.getPropertyValue(key);
  return value ? `${value}${decl.getPropertyPriority(key) ? ' !important' : ''}` : '';
}

/** Live preview that remembers originals so invalid/cleared drafts can be reverted. */
function useLiveDraft(studio: Studio) {
  const originals = useRef<Record<string, string>>({});
  return {
    preview(patch: Record<string, string>) {
      for (const k of Object.keys(patch)) if (!(k in originals.current)) originals.current[k] = readInlineValue(studio.selected?.inlineStyles, k);
      studio.previewStyles(patch);
    },
    restore(keep: string[] = []) {
      const back: Record<string, string> = {};
      for (const k of Object.keys(originals.current)) if (!keep.includes(k)) { back[k] = originals.current[k]; delete originals.current[k]; }
      if (Object.keys(back).length) studio.previewStyles(back);
    },
    forget(key?: string) { if (key) delete originals.current[key]; else originals.current = {}; },
  };
}
const num = (v: string, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };

function Section({ title, testid, children, collapsible = false }: { title: string; testid: string; children: ReactNode; collapsible?: boolean }) {
  if (collapsible) return <details className="inspector-section sc-section" data-testid={testid} open><summary className="section-title">{title}</summary>{children}</details>;
  return <div className="inspector-section sc-section" data-testid={testid}><div className="section-title">{title}</div>{children}</div>;
}

/** Text/number/color input: change previews (when valid), blur commits, Enter blurs. */
function StyleInput({ label, prop, value, studio, testid, type = 'text', unit = '', min, step, disabled, placeholder }: {
  label: string; prop: string; value: string; studio: Studio; testid: string; type?: 'text' | 'number'; unit?: string; min?: number; step?: number; disabled?: boolean; placeholder?: string;
}) {
  const build = (raw: string) => {
    const t = raw.trim();
    if (t === '') return null;
    if (type === 'number') { const n = Number(t); if (!Number.isFinite(n)) return null; return `${min !== undefined ? Math.max(min, n) : n}${unit}`; }
    return typeof CSS !== 'undefined' && CSS.supports(prop, t) ? t : null;
  };
  const draft = useLiveDraft(studio);
  const initial = type === 'number' ? (value ? String(num(value)) : '') : stripImportant(value);
  return <label className="field sc-field"><span className="field-label">{label}</span>
    <div className={type === 'number' ? 'number-wrap' : ''}>
      <input key={`${prop}-${value}`} className="field-input" type={type} defaultValue={initial} min={min} step={step} disabled={disabled} placeholder={placeholder ?? 'Auto'}
        onChange={e => { const v = build(e.target.value); if (v) draft.preview({ [prop]: v }); else draft.restore(); }}
        onBlur={e => { const v = build(e.target.value); if (v && v !== value) { draft.forget(); studio.updateStyles({ [prop]: v }); } else { draft.restore(); e.target.value = initial; } }}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} data-testid={testid} />
      {type === 'number' && unit && <span>{unit}</span>}
    </div></label>;
}

/* ---------------- Quote ---------------- */
export function QuoteControls({ studio }: Props) {
  const sel = studio.selected;
  const off = !sel || !!sel.isSlide;
  const s = sel?.styles || {};
  const preset = () => studio.updateStyles({
    'border-left-width': '4px', 'border-left-style': 'solid', 'border-left-color': '#e6603e',
    'padding-left': '20px', 'margin-left': '0px',
  });
  return <Section title="QUOTE STYLE" testid="section-quote-controls" >
    <button type="button" className="column-create sc-preset" disabled={off} onClick={preset} data-testid="button-quote-preset">Apply quote preset</button>
    <p className="field-hint">{off ? 'Quote styling is not available for the slide itself. Select an element.' : 'Adds a left rule, inner padding and no left margin in one undo step. Valid drafts auto-save when you change selection or export; invalid text reverts.'}</p>
    <div className="field-grid">
      <StyleInput label="Rule width" prop="border-left-width" value={s.borderLeftWidth || ''} studio={studio} testid="input-quote-border-width" type="number" unit="px" min={0} disabled={off} />
      <Field2 label="Rule style"><select className="field-select" disabled={off} value={['solid', 'dashed', 'dotted', 'double', 'none'].includes(s.borderLeftStyle) ? s.borderLeftStyle : 'none'}
        onChange={e => studio.updateStyles({ 'border-left-style': e.target.value })} data-testid="select-quote-border-style">
        {['solid', 'dashed', 'dotted', 'double', 'none'].map(o => <option key={o} value={o}>{o}</option>)}</select></Field2>
      <StyleInput label="Rule color" prop="border-left-color" value={s.borderLeftColor || ''} studio={studio} testid="input-quote-border-color" disabled={off} placeholder="#e6603e" />
      <StyleInput label="Left padding" prop="padding-left" value={s.paddingLeft || ''} studio={studio} testid="input-quote-padding-left" type="number" unit="px" min={0} disabled={off} />
      <StyleInput label="Left margin" prop="margin-left" value={s.marginLeft || ''} studio={studio} testid="input-quote-margin-left" type="number" unit="px" disabled={off} />
      <StyleInput label="Background" prop="background-color" value={s.backgroundColor || ''} studio={studio} testid="input-quote-background" disabled={off} placeholder="transparent" />
    </div>
    <label className="sc-check"><input type="checkbox" disabled={off} checked={s.fontStyle === 'italic'} onChange={e => studio.updateStyles({ 'font-style': e.target.checked ? 'italic' : 'normal' })} data-testid="checkbox-quote-italic" /> Italic text</label>
  </Section>;
}

function Field2({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field sc-field"><span className="field-label">{label}</span>{children}</label>;
}

/* ---------------- Shadow ---------------- */
type Layer = { x: string; y: string; blur: string; spread: string; color: string; inset: boolean };
const DEFAULT_LAYER: Layer = { x: '0', y: '4', blur: '12', spread: '0', color: 'rgba(0, 0, 0, 0.2)', inset: false };

function splitTop(v: string) {
  const out: string[] = []; let depth = 0, cur = '';
  for (const ch of v) {
    if (ch === '(') depth++; if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function parseLayer(v: string): Layer | null {
  const parts = splitTop(v.trim());
  if (parts.length !== 1) return null;
  let rest = parts[0];
  const color = rest.match(/(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]{3,8}\b/i)?.[0];
  if (color) rest = rest.replace(color, ' ');
  const inset = /\binset\b/i.test(rest);
  rest = rest.replace(/\binset\b/i, ' ');
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  const lengths = tokens.filter(t => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[a-z%]+)?$/i.test(t));
  const words = tokens.filter(t => !lengths.includes(t));
  if (lengths.length < 2 || lengths.length > 4 || words.length > 1) return null;
  if (!lengths.every(t => /^[-+]?(?:\d+\.?\d*|\.\d+)px$/i.test(t) || parseFloat(t) === 0 && /^[-+]?[\d.]+$/.test(t))) return null;
  if (words[0] && !(typeof CSS !== 'undefined' && CSS.supports('color', words[0]))) return null;
  if (color && words.length) return null;
  const n = lengths.map(x => String(parseFloat(x)));
  return { x: n[0], y: n[1], blur: n[2] ?? '0', spread: n[3] ?? '0', color: color || words[0] || 'currentColor', inset };
}
const layerCss = (l: Layer) => `${l.inset ? 'inset ' : ''}${num(l.x)}px ${num(l.y)}px ${Math.max(0, num(l.blur))}px ${num(l.spread)}px ${l.color.trim() || 'currentColor'}`;

export function ShadowControls({ studio }: Props) {
  const current = String(effective(studio, 'box-shadow', 'boxShadow') || 'none');
  const none = /^none$/i.test(current.trim());
  const parsed = none ? null : parseLayer(current);
  const complex = !none && !parsed;
  const hasInline = !!studio.selected?.inlineStyles?.['box-shadow'];
  const [layer, setLayer] = useState<Layer>(parsed ?? DEFAULT_LAYER);
  const [raw, setRaw] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);
  const lastKey = useRef(current);
  const dirty = useRef(false);
  const draft = useLiveDraft(studio);
  if (lastKey.current !== current) { lastKey.current = current; if (parsed) setLayer(parsed); }

  const colorOk = (c: string) => typeof CSS !== 'undefined' && CSS.supports('color', c.trim());
  const edit = (patch: Partial<Layer>) => {
    const next = { ...layer, ...patch };
    dirty.current = true;
    setLayer(next);
    if (colorOk(next.color)) draft.preview({ 'box-shadow': layerCss(next) }); else draft.restore();
  };
  const commit = () => {
    if (!dirty.current) return;
    dirty.current = false;
    if (!colorOk(layer.color)) { draft.restore(); setLayer(parsed ?? DEFAULT_LAYER); return; }
    const fixed = { ...layer, blur: String(Math.max(0, num(layer.blur))) };
    setLayer(fixed); draft.forget(); studio.updateStyles({ 'box-shadow': layerCss(fixed) });
  };
  const presets: Record<string, string> = { none: 'none', subtle: '0px 2px 8px 0px rgba(41, 36, 49, 0.14)', raised: '0px 12px 28px -4px rgba(41, 36, 49, 0.32)' };
  const applyPreset = (k: string) => { draft.forget(); dirty.current = false; studio.updateStyles({ 'box-shadow': presets[k] }); const p = parseLayer(presets[k]); if (p) setLayer(p); };
  const rawValid = (v: string) => typeof CSS !== 'undefined' && CSS.supports('box-shadow', v.trim());
  const field = (key: 'x' | 'y' | 'blur' | 'spread', label: string) => <label className="field sc-field" key={key}><span className="field-label">{label}</span>
    <div className="number-wrap"><input className="field-input" type="number" step={1} min={key === 'blur' ? 0 : undefined} disabled={complex} value={layer[key]}
      onChange={e => edit({ [key]: key === 'blur' && Number(e.target.value) < 0 ? '0' : e.target.value } as Partial<Layer>)}
      onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} data-testid={`input-shadow-${key}`} /><span>px</span></div></label>;

  return <Section title="SHADOW" testid="section-shadow-controls">
    <div className="sc-effective" data-testid="text-shadow-current"><span className="field-label">Current shadow</span><code>{current}</code></div>
    <div className="sc-presets">
      {(['none', 'subtle', 'raised'] as const).map(k => <button key={k} type="button" className="column-create sc-preset" onClick={() => applyPreset(k)} data-testid={`button-shadow-${k}`}>{k[0].toUpperCase() + k.slice(1)}</button>)}
    </div>
    <p className="field-hint">Valid shadow drafts auto-save when you change selection or export.</p>
    {complex && <p className="field-hint" data-testid="text-shadow-complex">This is a multi-layer or complex shadow. It is left untouched until you choose a preset, edit the raw value, or reset.</p>}
    <div className="field-grid">{field('x', 'X offset')}{field('y', 'Y offset')}{field('blur', 'Blur')}{field('spread', 'Spread')}</div>
    <label className="field sc-field"><span className="field-label">Color (rgba allowed)</span>
      <input className="field-input" type="text" disabled={complex} value={layer.color} onChange={e => edit({ color: e.target.value })} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} data-testid="input-shadow-color" /></label>
    {!complex && !colorOk(layer.color) && <p className="sc-error" role="alert" data-testid="text-shadow-color-error">Not a valid CSS color.</p>}
    <label className="sc-check"><input type="checkbox" disabled={complex} checked={layer.inset} onChange={e => { dirty.current = false; const next = { ...layer, inset: e.target.checked }; setLayer(next); draft.forget(); studio.updateStyles({ 'box-shadow': layerCss(next) }); }} data-testid="checkbox-shadow-inset" /> Inset</label>
    <label className="field sc-field"><span className="field-label">Raw box-shadow</span>
      <input className="field-input sc-mono" type="text" value={raw} placeholder={complex ? current : '0 2px 4px rgba(0,0,0,.2), 0 8px 16px #0003'}
        onChange={e => { const v = e.target.value; setRaw(v); if (!v.trim()) { setRawError(null); draft.restore(); return; } if (rawValid(v)) { setRawError(null); draft.preview({ 'box-shadow': v.trim() }); } else { setRawError('Not a valid box-shadow value. The previous shadow was kept.'); draft.restore(); } }}
        onBlur={() => { const v = raw.trim(); if (v && rawValid(v)) { draft.forget(); studio.updateStyles({ 'box-shadow': v }); setRaw(''); } else draft.restore(); }}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} data-testid="input-shadow-raw" /></label>
    {rawError && <p className="sc-error" role="alert" data-testid="text-shadow-raw-error">{rawError}</p>}
    {hasInline && <button type="button" className="crop-reset" onClick={() => { draft.forget(); studio.resetStyle('box-shadow'); setRaw(''); setRawError(null); }} data-testid="button-shadow-reset">Remove shadow override</button>}
  </Section>;
}

/* ---------------- Advanced ---------------- */
export function AdvancedStyleControls({ studio }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const draft = useLiveDraft(studio);
  const inline = studio.selected?.inlineStyles || {};
  const parse = (value: string) => {
    const { styles, error: err } = parseCssDeclarations(value);
    return err || !Object.keys(styles).length ? { styles, error: err || 'Add at least one declaration, like color: #333;' } : { styles, error: null };
  };
  const onChange = (value: string) => {
    setText(value);
    if (!value.trim()) { setError(null); draft.restore(); return; }
    const r = parse(value);
    if (r.error) { setError(r.error); draft.restore(); return; }
    setError(null);
    draft.restore(Object.keys(r.styles));
    draft.preview(r.styles);
  };
  const apply = () => {
    if (!text.trim()) return;
    const r = parse(text);
    if (r.error) { setError(r.error); return; }
    draft.forget();
    studio.updateStyles(r.styles);
    setText(''); setError(null);
  };
  const keys = Object.keys(inline);
  return <Section title="ADVANCED CSS" testid="section-advanced-style" collapsible>
    <p className="field-hint">Add or override declarations on this element only. Write property: value; pairs, with no selectors or braces. Existing styles you do not list are kept. Use Reset on an override below to remove it.</p>
    <textarea className="field-textarea sc-mono" value={text} spellCheck={false} placeholder={'letter-spacing: 0.04em;\ntext-transform: uppercase;'}
      onChange={e => onChange(e.target.value)} onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') apply(); }} data-testid="input-css-editor" />
    <p className="field-hint">Valid drafts preview live and auto-save when you change selection or export. Invalid or cleared text reverts to the original values.</p>
    {error && <p className="sc-error" role="alert" data-testid="text-css-error">{error}</p>}
    <button type="button" className="column-create sc-preset" disabled={!text.trim() || !!error} onClick={apply} data-testid="button-css-apply">Apply declarations</button>
    <div className="sc-inline-list" data-testid="list-inline-overrides">
      <span className="field-label">Inline overrides</span>
      {keys.length === 0 ? <p className="field-hint" data-testid="text-no-overrides">No inline overrides on this element.</p> :
        keys.map(k => <div className="sc-inline-row" key={k} data-testid={`row-override-${k}`}>
          <code title={`${k}: ${inline[k]}`}><b>{k}</b>: {inline[k]}</code>
          <button type="button" onClick={() => { draft.forget(k); studio.resetStyle(k); }} data-testid={`button-reset-${k}`}>Reset</button>
        </div>)}
    </div>
  </Section>;
}
