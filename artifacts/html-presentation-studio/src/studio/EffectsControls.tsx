import { useMemo } from 'react';
import type { DesignToolsApi } from './designToolsApi';
import { readEmbeddedSlides } from './embeddedSlides';
import {
  BACKDROP_CHOICES, EFFECT_CHOICES, MAX_EFFECT_CAPTION, effectTarget, normalizeCaption, readEffectSettings, writeEffectSettings,
  type EffectSettings,
} from './effects';
import { assertDesignElementUnlocked, isDesignElementLocked } from './mediaTableDesign';
import { getAtPath, pageParts, parseHtml } from './preview';
import './mediaTableDesign.css';
import './effects.css';

function sourceDocument(files: DesignToolsApi['files'], page: string) {
  const { path, index } = pageParts(page);
  const source = files[path]?.text || '';
  const embedded = index === null ? null : readEmbeddedSlides(source);
  return parseHtml(embedded ? embedded.slides[index!]?.html || '' : source);
}

function selectedPaths(api: DesignToolsApi) {
  return api.selectedPaths.length ? api.selectedPaths : api.selected ? [api.selected.path] : [];
}

/** The elements an effect would be stored on, taken from the saved source rather than the preview. */
function effectTargets(doc: Document | null, api: DesignToolsApi) {
  const selection = api.selected;
  if (!doc || !selection || selection.isSlide) return [];
  const primary = getAtPath(doc, selection.path);
  // The selection comes from the preview; ignore it if the source no longer has the same element there.
  if (!primary || primary.tagName.toLowerCase() !== selection.tag.toLowerCase()) return [];
  const targets: Element[] = [];
  for (const path of selectedPaths(api)) {
    const target = effectTarget(getAtPath(doc, path));
    if (target && !targets.includes(target)) targets.push(target);
  }
  return targets;
}

function applyEffectSettings(api: DesignToolsApi, patch: Partial<EffectSettings>, label: string) {
  if (!api.activePage) return;
  const paths = selectedPaths(api);
  try {
    api.editActive(doc => {
      const targets: Element[] = [];
      for (const path of paths) {
        const target = effectTarget(getAtPath(doc, path));
        if (target && !targets.includes(target)) targets.push(target);
      }
      if (!targets.length) throw new Error('Select an image, table, or other object before choosing an effect.');
      for (const target of targets) assertDesignElementUnlocked(target, 'object');
      for (const target of targets) writeEffectSettings(target, patch);
    }, label, { preserveSelection: true });
  } catch (error) {
    api.status(error instanceof Error ? error.message : 'The effect could not be updated.');
  }
}

function sharedValue<T>(values: T[]): T | 'mixed' {
  return values.every(value => value === values[0]) ? values[0] : 'mixed';
}

export function EffectsControls({ api }: { api: DesignToolsApi }) {
  const doc = useMemo(
    () => api.activePage ? sourceDocument(api.files, api.activePage) : null,
    [api.files, api.activePage],
  );
  const selectionKey = `${api.activePage || ''}:${selectedPaths(api).map(path => path.join('.')).join('|')}`;
  const targets = effectTargets(doc, api);
  const settings = targets.map(readEffectSettings);
  const locked = targets.some(target => isDesignElementLocked(target));
  const effect = settings.length ? sharedValue(settings.map(item => item.effect)) : 'none';
  const backdrop = settings.length ? sharedValue(settings.map(item => item.backdrop)) : 'dark';
  const caption = settings.length ? sharedValue(settings.map(item => item.caption)) : '';
  const selection = api.selected;
  const label = targets.length > 1 ? `${targets.length} objects` : targets[0]?.tagName.toUpperCase() || '';

  const chooseEffect = (next: EffectSettings['effect']) => {
    if (next === effect) return;
    applyEffectSettings(api, { effect: next }, next === 'none' ? 'Click effect removed.' : 'Click-to-expand effect added.');
  };
  const chooseBackdrop = (next: EffectSettings['backdrop']) => {
    if (next !== backdrop) applyEffectSettings(api, { backdrop: next }, 'Expanded-view backdrop changed.');
  };
  const commitCaption = (value: string) => {
    const next = normalizeCaption(value);
    if (caption === 'mixed' ? !next : next === caption) return;
    applyEffectSettings(api, { caption: next }, next ? 'Expanded-view caption updated.' : 'Expanded-view caption removed.');
  };

  return <div className="media-table-design effects-controls" data-testid="effects-controls">
    <section className="mtd-panel" aria-label="Click effects">
      <div className="mtd-heading">
        <div><span className="mtd-kicker">EFFECTS</span><h3>Click effect</h3></div>
        {label && <span className="mtd-chip" data-testid="text-effect-target">{label}</span>}
      </div>
      {!targets.length && <p className="mtd-help" data-testid="text-effects-empty">
        {!selection || selection.isSlide
          ? 'Select an image, table, or other object on the slide, then choose what happens when it is clicked.'
          : 'This kind of element handles its own clicks, so it cannot take an effect. Select an image, table, shape, or text block instead.'}
      </p>}
      {targets.length > 0 && <>
        {locked && <p className="mtd-warning" role="status">This object is locked. Unlock it in Arrange &amp; layers to change its effect.</p>}
        <div className="mtd-control-group">
          <span className="mtd-label" id="effects-effect-label">When clicked</span>
          <div className="mtd-choice-row" role="group" aria-labelledby="effects-effect-label">
            {EFFECT_CHOICES.map(choice => <button
              key={choice.id} type="button" disabled={locked} aria-pressed={effect === choice.id}
              className={`mtd-choice${effect === choice.id ? ' is-active' : ''}`}
              onClick={() => chooseEffect(choice.id)} data-testid={`button-effect-${choice.id}`}
            >{choice.label}</button>)}
          </div>
          {effect === 'mixed' && <p className="mtd-note">The selected objects have different effects. Choose one to apply it to all of them.</p>}
        </div>
        {effect === 'lightbox' && <>
          <p className="mtd-note">Clicking shows {targets.length > 1 ? 'each object' : 'it'} large over the slide. Click outside, press Esc, or use the close button to return.</p>
          <div className="mtd-control-group">
            <span className="mtd-label" id="effects-backdrop-label">Backdrop</span>
            <div className="mtd-choice-row" role="group" aria-labelledby="effects-backdrop-label">
              {BACKDROP_CHOICES.map(choice => <button
                key={choice.id} type="button" disabled={locked} aria-pressed={backdrop === choice.id}
                className={`mtd-choice${backdrop === choice.id ? ' is-active' : ''}`}
                onClick={() => chooseBackdrop(choice.id)} data-testid={`button-effect-backdrop-${choice.id}`}
              >{choice.label}</button>)}
            </div>
          </div>
          <label className="mtd-control-group">
            <span className="mtd-label">Caption (optional)</span>
            <input
              key={`${selectionKey}|${caption}`} className="fx-caption" type="text" maxLength={MAX_EFFECT_CAPTION}
              defaultValue={caption === 'mixed' ? '' : caption} disabled={locked}
              placeholder={caption === 'mixed' ? 'Captions differ' : 'Shown under the expanded view'}
              onBlur={event => commitCaption(event.currentTarget.value)}
              onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
              data-testid="input-effect-caption"
            />
          </label>
        </>}
        <p className="mtd-note">Effects run in Present mode and in exported files. While editing, clicking still just selects the object.</p>
      </>}
    </section>
  </div>;
}
