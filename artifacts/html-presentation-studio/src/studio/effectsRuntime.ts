import { parseEmbeddedSlides, replaceEmbeddedHtml } from './embeddedSlides';

// The runtime that performs effects. It is never stored in the editable source: the
// editor adds it to Present and to exported files, so it always matches this version
// and Edit mode keeps selecting elements instead of triggering them.

export const EFFECTS_RUNTIME_CSS = [
  '[data-studio-effect="lightbox"]{cursor:zoom-in}',
  '@keyframes studio-fx-fade{from{opacity:0}to{opacity:1}}',
  '@keyframes studio-fx-pop{from{opacity:0;transform:scale(.965)}to{opacity:1;transform:none}}',
  // A styled copy already carries rebuilt ::before/::after spans, so the ones its classes still match are switched off.
  '[data-studio-fx-styled] *::before,[data-studio-fx-styled] *::after{content:none!important}',
  '[data-studio-fx-close]:hover{filter:brightness(1.3)!important}',
  '[data-studio-fx-close]:focus-visible{outline:2px solid currentColor!important;outline-offset:2px!important}',
  '@media (prefers-reduced-motion:reduce){[data-studio-effects-overlay],[data-studio-effects-overlay] *{animation:none!important}}',
].join('');

// Plain ES5-style JavaScript so it also runs in the oldest browsers a deck might be shown on.
// No "</script" and no template placeholders may appear here (checked by tests).
const RUNTIME_SOURCE = String.raw`(function () {
  'use strict';
  if (window.__studioEffects) return;
  var ATTR = 'data-studio-effect';
  var THEMES = {
    dark: { bg: 'rgba(12,13,20,.88)', fg: '#f4f1ec', btn: 'rgba(255,255,255,.16)', btnFg: '#ffffff' },
    black: { bg: '#000000', fg: '#f4f1ec', btn: 'rgba(255,255,255,.18)', btnFg: '#ffffff' },
    light: { bg: 'rgba(248,246,242,.95)', fg: '#2a2530', btn: 'rgba(0,0,0,.09)', btnFg: '#2a2530' },
    blur: { bg: 'rgba(12,13,20,.45)', fg: '#f4f1ec', btn: 'rgba(255,255,255,.2)', btnFg: '#ffffff', blur: true }
  };
  var NAV_KEYS = [' ', 'Spacebar', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];
  var SKIP_TAGS = { script: 1, style: 1, noscript: 1, template: 1, link: 1, meta: 1, iframe: 1, object: 1, embed: 1, video: 1, audio: 1, source: 1, track: 1 };
  var ROOT_RESET = 'position:relative !important;top:0 !important;left:0 !important;right:auto !important;bottom:auto !important;margin:0 !important;transform:none !important;translate:none !important;rotate:none !important;scale:none !important;float:none !important;opacity:1 !important;visibility:visible !important;max-width:none !important;max-height:none !important;min-width:0 !important;min-height:0 !important;z-index:auto !important;clip-path:none !important;';
  var current = null;

  function make(tag, rules) {
    var node = document.createElement(tag);
    node.style.cssText = 'all:initial;' + rules;
    return node;
  }

  function imageOf(source) {
    var tag = source.localName;
    if (tag === 'img') return source;
    if (tag === 'picture') return source.querySelector('img');
    return null;
  }

  function opaque(color) {
    var match = /^rgba?\(([^)]*)\)$/.exec(color || '');
    if (!match) return false;
    var alpha = match[1].split(/[\s,\/]+/).filter(Boolean)[3];
    if (alpha === undefined) return true;
    return (/%$/.test(alpha) ? parseFloat(alpha) / 100 : parseFloat(alpha)) >= 0.999;
  }

  // Copies that do not paint a solid background of their own need the one they sat on, or light
  // text on a dark slide would land on the overlay's backdrop (or a plain white box) and vanish.
  function backgroundBehind(source) {
    if (opaque(getComputedStyle(source).backgroundColor)) return '';
    for (var node = source.parentElement; node && node.nodeType === 1; node = node.parentElement) {
      var style = getComputedStyle(node), color = style.backgroundColor;
      var solid = color && color !== 'transparent' && !/,\s*0\)$/.test(color);
      if (solid || style.backgroundImage !== 'none') {
        return 'background-color:' + color + ';background-image:' + style.backgroundImage + ';background-size:' + style.backgroundSize + ';background-position:' + style.backgroundPosition + ';background-repeat:' + style.backgroundRepeat + ';';
      }
    }
    return 'background:#ffffff;';
  }

  // The expanded copy is clipped to the same rounded shape as the original.
  var CORNERS = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius'];
  function applyRadius(node, style, scale) {
    for (var i = 0; i < CORNERS.length; i++) {
      node.style[CORNERS[i]] = String(style[CORNERS[i]] || '0px').replace(/(-?[\d.]+)px/g, function (all, number) { return (parseFloat(number) * scale) + 'px'; });
    }
  }

  function measure(source) {
    var width = source.offsetWidth, height = source.offsetHeight;
    if (!width || !height) {
      var style = getComputedStyle(source);
      width = parseFloat(style.width) || 0;
      height = parseFloat(style.height) || 0;
    }
    if (!width || !height) {
      var rect = source.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
    }
    return { w: Math.max(1, Math.ceil(width)), h: Math.max(1, Math.ceil(height)) };
  }

  // A static, visually identical copy of an element. Every computed property is written
  // inline (and marked important) so selectors that depended on the original's ancestors,
  // or important rules in the deck's own CSS, cannot change how the copy looks.
  function computedCss(source, isRoot, pseudo) {
    var style = getComputedStyle(source, pseudo || null), out = '';
    for (var i = 0; i < style.length; i++) {
      var name = style[i];
      if (name.indexOf('animation') === 0 || name.indexOf('transition') === 0 || name === 'cursor' || name === 'will-change') continue;
      out += name + ':' + style.getPropertyValue(name) + ' !important;';
    }
    return isRoot ? out + ROOT_RESET : out;
  }

  // ::before and ::after cannot be cloned, so the ones that hold plain text (or just a shape)
  // are rebuilt as real spans. Anything fancier (counters, attr(), images) is left out.
  var NO_PSEUDO = { img: 1, canvas: 1, br: 1, hr: 1, input: 1, textarea: 1, select: 1, tr: 1, tbody: 1, thead: 1, tfoot: 1, colgroup: 1, col: 1 };
  function pseudoCopy(source, which) {
    var style = getComputedStyle(source, which);
    if (!style || style.display === 'none') return null;
    var text = /^"((?:[^"\\]|\\.)*)"$/.exec(style.content || '');
    if (!text) return null;
    var span = document.createElement('span');
    span.textContent = text[1].replace(/\\(["\\])/g, '$1');
    span.style.cssText = computedCss(source, false, which);
    return span;
  }

  function clean(copy) {
    var attrs = copy.attributes;
    for (var i = attrs.length - 1; i >= 0; i--) {
      var name = attrs[i].name;
      if (name === 'id' || name === 'tabindex' || name === 'contenteditable' || name === 'autofocus' || name === 'srcset' || name === 'sizes' || name === 'loading'
        || (name === 'href' && copy.localName === 'a') || name === 'target' || name.indexOf('on') === 0 || name.indexOf(ATTR) === 0) copy.removeAttribute(name);
    }
  }

  function snapshot(source, styled, isRoot) {
    if (source.nodeType === 3) return source.cloneNode(false);
    if (source.nodeType !== 1 || SKIP_TAGS[source.localName]) return null;
    var copy;
    if (source.localName === 'canvas') {
      copy = document.createElement('img');
      try { copy.src = source.toDataURL(); } catch (error) { return null; }
    } else {
      copy = source.cloneNode(false);
      if (source.localName === 'img') copy.setAttribute('src', source.currentSrc || source.src);
    }
    clean(copy);
    if (styled) copy.style.cssText = computedCss(source, isRoot);
    var pseudo = styled && source.namespaceURI === 'http://www.w3.org/1999/xhtml' && !NO_PSEUDO[source.localName];
    var before = pseudo ? pseudoCopy(source, '::before') : null;
    if (before) copy.appendChild(before);
    for (var child = source.firstChild; child; child = child.nextSibling) {
      var piece = snapshot(child, styled, false);
      if (piece) copy.appendChild(piece);
    }
    var after = pseudo ? pseudoCopy(source, '::after') : null;
    if (after) copy.appendChild(after);
    return copy;
  }

  function closeLightbox() {
    if (current) current.close();
  }

  function openLightbox(source) {
    closeLightbox();
    var theme = THEMES[source.getAttribute(ATTR + '-backdrop')] || THEMES.dark;
    var caption = (source.getAttribute(ATTR + '-caption') || '').replace(/^\s+|\s+$/g, '');
    var image = imageOf(source);
    var url = image ? (image.currentSrc || image.src) : '';
    if (image && !url) return;
    var content, refit = null;

    if (image) {
      content = make('img', 'display:block;max-width:92vw;max-height:' + (caption ? 78 : 88) + 'vh;width:auto;height:auto;object-fit:contain;border-radius:6px;box-shadow:0 24px 64px rgba(0,0,0,.45)');
      content.alt = image.alt || '';
      content.src = url;
    } else {
      var size = measure(source);
      var styled = source.getElementsByTagName('*').length <= 2500;
      var copy = snapshot(source, styled, true);
      if (!copy) return;
      var inner = make('div', 'display:block;position:absolute;left:0;top:0;transform-origin:0 0;width:' + size.w + 'px;height:' + size.h + 'px');
      inner.appendChild(copy);
      // Not clipped: badges and decorations that overhang the element stay visible, as on the slide.
      content = make('div', 'display:block;position:relative;box-shadow:0 24px 64px rgba(0,0,0,.45);' + backgroundBehind(source));
      if (styled) content.setAttribute('data-studio-fx-styled', '');
      content.appendChild(inner);
      var look = getComputedStyle(source);
      refit = function () {
        var scale = Math.max(0.05, Math.min(window.innerWidth * 0.9 / size.w, window.innerHeight * (caption ? 0.74 : 0.84) / size.h, 3));
        content.style.width = Math.round(size.w * scale) + 'px';
        content.style.height = Math.round(size.h * scale) + 'px';
        applyRadius(content, look, scale);
        inner.style.transform = 'scale(' + scale + ')';
      };
    }

    var root = make('div', 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;display:flex;flex-direction:column;align-items:center;justify-content:center;box-sizing:border-box;padding:3vmin;overflow:hidden;cursor:zoom-out;background:' + theme.bg + ';' + (theme.blur ? 'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);' : '') + 'animation:studio-fx-fade 160ms ease-out both');
    root.setAttribute('data-studio-effects-overlay', '');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', caption || 'Expanded view');
    var stage = make('div', 'display:flex;flex-direction:column;align-items:center;justify-content:center;max-width:100%;max-height:100%;cursor:default;animation:studio-fx-pop 200ms cubic-bezier(.2,.8,.2,1) both');
    stage.appendChild(content);
    var label = null;
    if (caption) {
      label = make('div', 'display:block;max-width:min(80ch,90vw);margin-top:14px;color:' + theme.fg + ';font:400 16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center');
      label.textContent = caption;
      stage.appendChild(label);
    }
    var button = make('button', 'position:absolute;top:14px;right:14px;width:42px;height:42px;display:flex;align-items:center;justify-content:center;box-sizing:border-box;border-radius:50%;background:' + theme.btn + ';color:' + theme.btnFg + ';font:400 28px/1 system-ui,sans-serif;cursor:pointer');
    button.type = 'button';
    button.setAttribute('aria-label', 'Close expanded view');
    button.setAttribute('data-studio-fx-close', '');
    button.textContent = '\u00d7';
    root.appendChild(stage);
    root.appendChild(button);

    var previousFocus = document.activeElement;
    var record = { root: root, close: shut };
    function shut() {
      if (current !== record) return;
      current = null;
      window.removeEventListener('keydown', onKey, true);
      if (refit) window.removeEventListener('resize', refit);
      if (root.parentNode) root.parentNode.removeChild(root);
      if (previousFocus && previousFocus.focus && document.contains(previousFocus)) {
        try { previousFocus.focus({ preventScroll: true }); } catch (error) {}
      }
    }
    function onKey(event) {
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault();
        event.stopImmediatePropagation();
        shut();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        event.stopImmediatePropagation();
        button.focus();
      } else if (NAV_KEYS.indexOf(event.key) !== -1) {
        // Keep arrow keys and Space from moving the deck that is hidden behind the overlay.
        event.stopImmediatePropagation();
      }
    }
    root.addEventListener('click', function (event) {
      event.stopPropagation();
      var target = event.target;
      if (button.contains(target) || (!content.contains(target) && !(label && label.contains(target)))) shut();
    });
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick'].forEach(function (type) {
      root.addEventListener(type, function (event) { event.stopPropagation(); });
    });
    ['wheel', 'touchmove'].forEach(function (type) {
      root.addEventListener(type, function (event) { event.preventDefault(); event.stopPropagation(); }, { passive: false });
    });
    window.addEventListener('keydown', onKey, true);
    if (refit) { refit(); window.addEventListener('resize', refit); }
    current = record;
    (document.body || document.documentElement).appendChild(root);
    try { button.focus({ preventScroll: true }); } catch (error) {}
  }

  var EFFECTS = { lightbox: openLightbox };

  // Capture phase on the window: the element's own effect wins over any click handler the deck has.
  window.addEventListener('click', function (event) {
    if (event.button) return;
    var node = event.target;
    while (node && node.nodeType !== 1) node = node.parentNode;
    if (!node || (current && current.root.contains(node))) return;
    var host = node.closest('[' + ATTR + ']');
    var run = host && EFFECTS[host.getAttribute(ATTR)];
    if (!run) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    run(host);
  }, true);

  window.__studioEffects = { open: function (element) { var run = EFFECTS[element.getAttribute(ATTR)]; if (run) run(element); }, close: closeLightbox };
})();`;

export function effectsRuntimeScript() {
  return RUNTIME_SOURCE;
}

const RUNTIME_BLOCK = /<style data-studio-effects(?:="")?>[\s\S]*?<\/style>\s*<script data-studio-effects(?:="")?>[\s\S]*?<\/script>/gi;
const EFFECT_ATTRIBUTE_USE = /\bdata-studio-effect\s*=/;

export function effectsRuntimeBlock() {
  return `<style data-studio-effects>${EFFECTS_RUNTIME_CSS}</style><script data-studio-effects>${RUNTIME_SOURCE}</script>`;
}

/** Removes a runtime saved into the file by an earlier export. Returns whether anything changed. */
export function stripEffectsRuntime(doc: Document) {
  const stale = doc.querySelectorAll('style[data-studio-effects],script[data-studio-effects]');
  stale.forEach(node => node.remove());
  return stale.length > 0;
}

function usesEffects(doc: Document) {
  return !!doc.body && !!doc.querySelector('[data-studio-effect]');
}

function appendRuntime(doc: Document) {
  const style = doc.createElement('style');
  style.setAttribute('data-studio-effects', '');
  style.textContent = EFFECTS_RUNTIME_CSS;
  const script = doc.createElement('script');
  script.setAttribute('data-studio-effects', '');
  script.textContent = RUNTIME_SOURCE;
  doc.body.append(style, script);
}

/** For a finished output document: replaces any saved runtime with the current one. Returns whether it changed. */
export function installEffectsRuntime(doc: Document) {
  const removed = stripEffectsRuntime(doc);
  if (!usesEffects(doc)) return removed;
  appendRuntime(doc);
  return true;
}

/**
 * For the Present preview. A runtime saved by an earlier export is switched off in place
 * rather than removed, so element paths in the preview stay aligned with the saved source.
 */
export function installPresentEffects(doc: Document) {
  doc.querySelectorAll('script[data-studio-effects]').forEach(script => {
    script.setAttribute('type', 'application/x-studio-disabled');
    script.textContent = '';
  });
  if (usesEffects(doc)) appendRuntime(doc);
}

/**
 * Text-level equivalent for files that must keep their exact source (project ZIP): the
 * runtime goes just before the closing body tag, once, and an outdated copy is replaced.
 * Embedded decks play each slide in its own frame, so the runtime is added to every slide
 * that uses an effect rather than to the wrapper.
 */
export function injectEffectsRuntime(html: string) {
  const base = html.includes('data-studio-effects') ? html.replace(RUNTIME_BLOCK, '') : html;
  if (!EFFECT_ATTRIBUTE_USE.test(base)) return base;
  const end = Math.max(base.lastIndexOf('</body>'), base.lastIndexOf('</BODY>'));
  const at = end >= 0 ? end : base.length;
  return base.slice(0, at) + effectsRuntimeBlock() + base.slice(at);
}

export function injectEffectsIntoSource(source: string) {
  if (!source.includes('data-studio-effect')) return source;
  let deck: ReturnType<typeof parseEmbeddedSlides> = null;
  try {
    // A slides array that cannot be read literally is left exactly as written.
    deck = parseEmbeddedSlides(source);
  } catch {
    return source;
  }
  if (!deck) return injectEffectsRuntime(source);
  let result = source;
  // Replace from the end so the offsets of earlier slides stay valid.
  for (let index = deck.slides.length - 1; index >= 0; index--) {
    const html = deck.slides[index].html;
    const next = injectEffectsRuntime(html);
    if (next !== html) result = replaceEmbeddedHtml(result, index, next);
  }
  return result;
}
