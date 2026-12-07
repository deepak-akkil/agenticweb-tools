import { useEffect, useMemo, useState } from 'react';
import type { DesignToolsApi } from './designToolsApi';
import { formatPainterStyles, transformRichTextStructure, type RichTextStructureCommand } from './richTextDesign';
import { getAtPath } from './preview';
import './textDesign.css';

type RichTextStatus = {
  active?: boolean;
  wordCount?: number;
  selectedText?: string;
  message?: string;
};
type ReusableStyle = { name: string; styles: Record<string, string> };
type Props = { api: DesignToolsApi };

const STORAGE_KEY = 'html-presentation-studio:text-styles:v1';
const styleValue = (styles: Record<string, string> | undefined, kebab: string, camel: string) =>
  styles?.[kebab] || styles?.[camel] || '';

function loadStyles(): ReusableStyle[] {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => item && typeof item.name === 'string' && item.name.trim()
      && item.styles && typeof item.styles === 'object'
      ? [{ name: item.name.slice(0, 80), styles: formatPainterStyles(item.styles) }] : []);
  } catch { return []; }
}

function pathElement(doc: Document, path: number[]): HTMLElement | null {
  if (!Array.isArray(path) || !path.length || path.some(index => !Number.isInteger(index) || index < 0)) return null;
  let node: Element | null = doc.body;
  for (const index of path) {
    node = node?.children.item(index) || null;
    if (!node) return null;
  }
  return node as HTMLElement;
}

function validCss(property: string, value: string) {
  return !!value.trim() && typeof CSS !== 'undefined' && CSS.supports(property, value.trim());
}

export function TextDesignControls({ api }: Props) {
  const selected = api.selected;
  const selectedStyles = selected?.styles || {};
  const selectionPath = selected?.path.join('.') || 'none';
  const [richStatus, setRichStatus] = useState<RichTextStatus>({});
  const [fontColor, setFontColor] = useState('#243248');
  const [highlightColor, setHighlightColor] = useState('#fff2a8');
  const [link, setLink] = useState('');
  const [copiedStyle, setCopiedStyle] = useState<Record<string, string>>({});
  const [styleName, setStyleName] = useState('');
  const [reusableStyles, setReusableStyles] = useState<ReusableStyle[]>([]);
  const [chosenStyle, setChosenStyle] = useState('');
  const [colorStatus, setColorStatus] = useState('');
  const editable = !!selected && !selected.isSlide;

  useEffect(() => {
    setReusableStyles(loadStyles());
    const onMessage = (event: MessageEvent) => {
      if (!Array.from(window.frames).includes(event.source as Window)) return;
      const data = event.data;
      if (data?.__studio === true && data.type === 'richTextStatus') {
        setRichStatus({
          active: data.active === true,
          wordCount: Number.isFinite(data.wordCount) ? data.wordCount : undefined,
          selectedText: typeof data.selectedText === 'string' ? data.selectedText : '',
          message: typeof data.message === 'string' ? data.message : '',
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const palette = useMemo(() => {
    const colors = new Set<string>();
    for (const [key, value] of Object.entries(selectedStyles)) {
      if (!/^(?:color|backgroundColor)$/i.test(key) || typeof value !== 'string') continue;
      if (typeof CSS !== 'undefined' && CSS.supports('color', value)) colors.add(value);
    }
    const activeFile = api.activePage?.split('#')[0];
    for (const [path, file] of Object.entries(api.files)) {
      if (!file.text || (path !== activeFile && !/(?:theme|palette|metadata|presentation\.json)/i.test(path))) continue;
      for (const color of file.text.match(/#[0-9a-f]{3,8}\b/gi) || []) {
        if (typeof CSS !== 'undefined' && CSS.supports('color', color)) colors.add(color);
        if (colors.size >= 16) break;
      }
      if (colors.size >= 16) break;
    }
    return Array.from(colors).slice(0, 16);
  }, [api.activePage, api.files, selectedStyles]);

  const command = (value: string) => api.send({ __studioDesignCommand: value });
  const transformSourceStructure = async (change: RichTextStructureCommand, label: string) => {
    const selectedSource = api.selected;
    if (!selectedSource || selectedSource.isSlide) {
      api.status('Select an unlocked text source element before changing its block or list structure.');
      return;
    }
    const path = [...selectedSource.path];
    try {
      await api.flush();
      api.editActive((doc, root) => {
        const source = getAtPath(doc, path);
        if (!source || (root !== source && !root.contains(source))) {
          throw new Error('The selected text source element is no longer available.');
        }
        if (source.closest('[data-studio-locked="true"]')) {
          throw new Error('Cannot change text structure on a source element locked by the presentation.');
        }
        transformRichTextStructure(doc, source, change);
      }, label, { preserveSelection: true });
      api.status(label);
    } catch (error) {
      api.status(error instanceof Error ? error.message : 'Unable to change the selected text structure.');
    }
  };
  const applySelectionStyles = (styles: Record<string, string>, label: string) => {
    if (!Object.keys(styles).length || !editable) return;
    const paths = api.selectedPaths.length ? api.selectedPaths : selected ? [selected.path] : [];
    try {
      api.editActive((doc, root) => {
        for (const path of paths) {
          const element = pathElement(doc, path);
          if (!element || (root !== element && !root.contains(element))) continue;
          if (element.closest('[data-studio-locked="true"]')) {
            throw new Error('Cannot apply text appearance to a source element locked by the presentation.');
          }
          for (const [property, value] of Object.entries(styles)) {
            if (!/^(?:--[\w-]+|-?[a-z][a-z0-9-]*)$/i.test(property) || /url\s*\(/i.test(value)) continue;
            element.style.setProperty(property, value);
          }
        }
      }, label);
    } catch (error) {
      api.status(error instanceof Error ? error.message : 'Unable to apply text appearance to the selected object.');
    }
  };
  const applyDirectStyle = (property: string, value: string, label: string) => {
    if (!validCss(property, value)) { api.status(`Enter a valid ${property} value.`); return; }
    api.updateStyles({ [property]: value.trim() });
    api.status(label);
  };
  const persist = (styles: ReusableStyle[]) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(styles));
      setReusableStyles(styles);
      return true;
    } catch {
      api.status('Reusable styles could not be saved in this browser. Check local storage permissions.');
      return false;
    }
  };
  const saveReusable = () => {
    const name = styleName.trim().slice(0, 80);
    const styles = formatPainterStyles(selectedStyles);
    if (!name || !Object.keys(styles).length) {
      api.status('Select an object with typography or color styling, then enter a style name.');
      return;
    }
    const existing = reusableStyles.findIndex(item => item.name.toLowerCase() === name.toLowerCase());
    const next = [...reusableStyles];
    if (existing < 0) next.push({ name, styles });
    else next[existing] = { name, styles };
    if (persist(next)) { setChosenStyle(name); api.status(`Reusable style “${name}” saved.`); }
  };
  const applyReusable = () => {
    const preset = reusableStyles.find(item => item.name === chosenStyle);
    if (preset) applySelectionStyles(formatPainterStyles(preset.styles), `Applied reusable style “${preset.name}”.`);
  };
  const deleteReusable = () => {
    const next = reusableStyles.filter(item => item.name !== chosenStyle);
    if (persist(next)) setChosenStyle('');
  };
  const pickScreenColor = async (target: 'text' | 'highlight') => {
    const EyeDropperConstructor = (window as Window & { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
    if (!EyeDropperConstructor) {
      setColorStatus('Screen color sampling is not supported here. Use the color picker instead.');
      api.status('Screen color sampling is not supported here. Use the color picker instead.');
      return;
    }
    try {
      const result = await new EyeDropperConstructor().open();
      if (target === 'text') setFontColor(result.sRGBHex);
      else setHighlightColor(result.sRGBHex);
      setColorStatus(`Picked ${result.sRGBHex}. Apply it to the selected words.`);
    } catch {
      setColorStatus('Color sampling was cancelled. The color picker remains available.');
    }
  };
  const colorButtons = (mode: 'color' | 'highlight') => palette.map(color =>
    <button key={`${mode}-${color}`} type="button" className="td-color-swatch" title={`${mode === 'color' ? 'Text' : 'Highlight'} ${color}`}
      aria-label={`Apply ${mode === 'color' ? 'text color' : 'highlight'} ${color}`}
      style={{ backgroundColor: color }} onMouseDown={event => event.preventDefault()}
      onClick={() => command(`${mode}:${color}`)} data-testid={`button-richtext-${mode}-${color.replace(/[^a-z0-9]/gi, '')}`} />);

  return <section className="text-design" data-testid="text-design-controls" aria-label="Text design">
    <header className="td-heading">
      <div><h3>Text design</h3><p>Format selected words without flattening imported rich text.</p></div>
      <button type="button" className="td-edit-toggle" disabled={!editable}
        onMouseDown={event => event.preventDefault()} onClick={() => command(richStatus.active ? 'exit' : 'edit')}
        data-testid="button-richtext-edit">{richStatus.active ? 'Finish editing' : 'Edit text'}</button>
    </header>

    <div className="td-section" aria-label="Inline formatting">
      <div className="td-section-title">Selected words</div>
      <div className="td-toolbar">
        {([
          ['bold', 'Bold', 'B'], ['italic', 'Italic', 'I'], ['underline', 'Underline', 'U'],
        ] as const).map(([key, label, glyph]) =>
          <button type="button" key={key} className={`td-format-button td-${key}`} aria-label={label} title={label}
            disabled={!editable} onMouseDown={event => event.preventDefault()} onClick={() => command(key)}
            data-testid={`button-richtext-${key}`}>{glyph}</button>)}
        <label className="td-font-size"><span>Selected font size</span><input key={`${selectionPath}-selected-font-size`}
          defaultValue={styleValue(selectedStyles, 'font-size', 'fontSize')} placeholder="18px" aria-label="Selected text font size"
          data-testid="input-richtext-font-size" /></label>
        <button type="button" className="td-small-button" disabled={!editable} onMouseDown={event => event.preventDefault()}
          onClick={event => {
            const input = event.currentTarget.parentElement?.querySelector('[data-testid="input-richtext-font-size"]') as HTMLInputElement | null;
            if (input?.value.trim()) command(`fontsize:${input.value.trim()}`);
            else api.status('Enter a selected-text font size from 1 to 240px, pt, em, rem, or %.');
          }} data-testid="button-richtext-apply-font-size">Apply size</button>
        <label className="td-color-control"><span>Text color</span><input aria-label="Text color picker" type="color" value={fontColor}
          disabled={!editable} onChange={event => setFontColor(event.target.value)} data-testid="input-richtext-color" /></label>
        <button type="button" className="td-small-button" disabled={!editable} onMouseDown={event => event.preventDefault()}
          onClick={() => command(`color:${fontColor}`)} data-testid="button-richtext-apply-color">Apply color</button>
        <button type="button" className="td-small-button td-eyedropper" disabled={!editable} onClick={() => void pickScreenColor('text')}
          data-testid="button-richtext-eyedropper">Pick screen color</button>
      </div>
      {palette.length > 0 && <div className="td-palette" aria-label="Used and deck colors">{colorButtons('color')}</div>}
      <div className="td-toolbar td-highlight-row">
        <label className="td-color-control"><span>Highlight</span><input aria-label="Highlight color picker" type="color" value={highlightColor}
          disabled={!editable} onChange={event => setHighlightColor(event.target.value)} data-testid="input-richtext-highlight" /></label>
        <button type="button" className="td-small-button" disabled={!editable} onMouseDown={event => event.preventDefault()}
          onClick={() => command(`highlight:${highlightColor}`)} data-testid="button-richtext-apply-highlight">Apply highlight</button>
        {palette.length > 0 && <div className="td-palette">{colorButtons('highlight')}</div>}
        <label className="td-link-input"><span>Link selected words</span><input value={link} onChange={event => setLink(event.target.value)}
          placeholder="https://example.com" aria-label="Hyperlink address" data-testid="input-richtext-link" /></label>
        <button type="button" className="td-small-button" disabled={!editable || !link.trim()} onMouseDown={event => event.preventDefault()}
          onClick={() => command(`link:${link.trim()}`)} data-testid="button-richtext-link">Link</button>
        <button type="button" className="td-small-button" disabled={!editable} onMouseDown={event => event.preventDefault()}
          onClick={() => command('unlink')} data-testid="button-richtext-unlink">Remove link</button>
        <button type="button" className="td-small-button td-clear" disabled={!editable} onMouseDown={event => event.preventDefault()}
          onClick={() => command('removeFormat')} data-testid="button-richtext-remove-format">Clear formatting</button>
      </div>
      {colorStatus && <p className="td-note" role="status" data-testid="text-richtext-color-status">{colorStatus}</p>}
      <div className="td-range-status" data-testid="text-richtext-range-status" aria-live="polite">
        {richStatus.selectedText ? <><strong>{richStatus.selectedText}</strong><span> selection</span></> :
          richStatus.active ? <span>{richStatus.wordCount ?? 0} words in editable text</span> :
            <span>Select text in the canvas, then choose a format.</span>}
      </div>
      {richStatus.message && <p className="td-note" role="status">{richStatus.message}</p>}
      <p className="td-note">Paste is text-only. Keyboard shortcuts: Ctrl/⌘+B, I, U, and Z to undo.</p>
    </div>

    <div className="td-section" aria-label="Paragraph typography">
      <div className="td-section-title">Paragraph and case</div>
      <div className="td-block-tools">
        <label><span>Block type</span><select disabled={!editable} defaultValue="" onChange={event => {
          if (event.target.value) void transformSourceStructure({ type: 'block', tag: event.target.value }, 'Updated the selected source text block.');
          event.target.value = '';
        }} data-testid="select-richtext-block">
          <option value="" disabled>Choose…</option><option value="p">Paragraph</option>
          <option value="h1">Heading 1</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option>
          <option value="blockquote">Quote</option><option value="pre">Preformatted</option>
        </select></label>
        <button type="button" disabled={!editable} onMouseDown={event => event.preventDefault()} onClick={() => void transformSourceStructure({ type: 'list', tag: 'ul' }, 'Converted the selected source text to bullets.')}
          data-testid="button-richtext-list-bullets">Bullets</button>
        <button type="button" disabled={!editable} onMouseDown={event => event.preventDefault()} onClick={() => void transformSourceStructure({ type: 'list', tag: 'ol' }, 'Converted the selected source text to a numbered list.')}
          data-testid="button-richtext-list-numbered">Numbered</button>
        <button type="button" disabled={!editable} onMouseDown={event => event.preventDefault()} onClick={() => void transformSourceStructure({ type: 'unlist' }, 'Removed the selected source list structure.')}
          data-testid="button-richtext-unlist">Unlist</button>
      </div>
      <div className="td-direct-grid">
        <label><span>Line height</span><input key={`${selectionPath}-line-height`} defaultValue={styleValue(selectedStyles, 'line-height', 'lineHeight')}
          placeholder="1.3 or 24px" data-testid="input-richtext-line-height" /></label>
        <button type="button" disabled={!editable} onClick={event => {
          const input = event.currentTarget.previousElementSibling?.querySelector('input') as HTMLInputElement | null;
          if (input) applyDirectStyle('line-height', input.value, 'Updated line height.');
        }} data-testid="button-richtext-line-height">Apply</button>
        <label><span>Letter spacing</span><input key={`${selectionPath}-letter-spacing`} defaultValue={styleValue(selectedStyles, 'letter-spacing', 'letterSpacing')}
          placeholder="0.02em" data-testid="input-richtext-letter-spacing" /></label>
        <button type="button" disabled={!editable} onClick={event => {
          const input = event.currentTarget.previousElementSibling?.querySelector('input') as HTMLInputElement | null;
          if (input) applyDirectStyle('letter-spacing', input.value, 'Updated letter spacing.');
        }} data-testid="button-richtext-letter-spacing">Apply</button>
        <label><span>Paragraph spacing</span><input key={`${selectionPath}-paragraph-spacing`} defaultValue={styleValue(selectedStyles, 'margin-bottom', 'marginBottom')}
          placeholder="12px" data-testid="input-richtext-paragraph-spacing" /></label>
        <button type="button" disabled={!editable} onClick={event => {
          const input = event.currentTarget.previousElementSibling?.querySelector('input') as HTMLInputElement | null;
          if (input) applyDirectStyle('margin-bottom', input.value, 'Updated paragraph spacing.');
        }} data-testid="button-richtext-paragraph-spacing">Apply</button>
        <label><span>Text case</span><select key={`${selectionPath}-case`} value={styleValue(selectedStyles, 'text-transform', 'textTransform') || 'none'}
          onChange={event => api.updateStyles({ 'text-transform': event.target.value })}
          disabled={!editable} data-testid="select-richtext-case">
          <option value="none">Original</option><option value="uppercase">Uppercase</option>
          <option value="lowercase">Lowercase</option><option value="capitalize">Capitalize</option>
        </select></label>
        <span />
      </div>
    </div>

    <div className="td-section" aria-label="Format painter">
      <div className="td-section-title">Format painter</div>
      <p className="td-note">Copies text appearance only—never size, position, layout, animation, or asset URLs.</p>
      <div className="td-inline-actions">
        <button type="button" disabled={!editable} onClick={() => {
          const styles = formatPainterStyles(selectedStyles);
          setCopiedStyle(styles);
          api.status(Object.keys(styles).length ? 'Text appearance copied. Select another object or group and apply it.' : 'No text appearance styles are available to copy.');
        }} data-testid="button-richtext-copy-format">Copy appearance</button>
        <button type="button" disabled={!Object.keys(copiedStyle).length || !editable}
          onClick={() => applySelectionStyles(copiedStyle, 'Applied copied text appearance.')}
          data-testid="button-richtext-paste-format">Apply appearance</button>
      </div>
      <div className="td-style-save">
        <label><span>Reusable style name</span><input value={styleName} onChange={event => setStyleName(event.target.value)}
          placeholder="e.g. Section heading" data-testid="input-richtext-style-name" /></label>
        <button type="button" disabled={!editable || !styleName.trim()} onClick={saveReusable}
          data-testid="button-richtext-save-style">{reusableStyles.some(item => item.name.toLowerCase() === styleName.trim().toLowerCase()) ? 'Update style' : 'Save style'}</button>
      </div>
      <div className="td-style-actions">
        <label><span>Saved styles on this browser</span><select value={chosenStyle} onChange={event => setChosenStyle(event.target.value)}
          data-testid="select-richtext-reusable-style">
          <option value="">Choose a saved style…</option>{reusableStyles.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select></label>
        <button type="button" disabled={!chosenStyle || !editable} onClick={applyReusable} data-testid="button-richtext-apply-style">Apply</button>
        <button type="button" disabled={!chosenStyle} onClick={deleteReusable} data-testid="button-richtext-delete-style">Delete</button>
      </div>
    </div>
  </section>;
}