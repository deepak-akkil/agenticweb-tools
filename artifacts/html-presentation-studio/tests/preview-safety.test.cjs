const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const base = path.join(__dirname, '../src/studio');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const module = { exports: {} };
  cache.set(file, module.exports);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', code)(
    name => name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name),
    module, module.exports,
  );
  return module.exports;
}
const { serializeHtml, declareUtf8, neutralizePreview, removeMetaRefresh, isScriptUrl, findProjectPath, mentionsFile } = load(path.join(base, 'preview.ts'));
const { mapSrcset } = load(path.join(base, 'objectClipboard.ts'));
const { presentBridge, PRESENT_SLIDE_ATTRIBUTE } = load(path.join(base, 'presentBridge.ts'));

/** The few DOM members the helpers under test use. */
function element(localName, attrs = {}) {
  const attributes = Object.entries(attrs).map(([name, value]) => ({ name, value }));
  return {
    localName, tagName: localName.toUpperCase(), attributes, removed: false,
    getAttribute: name => attributes.find(attr => attr.name === name)?.value ?? null,
    hasAttribute: name => attributes.some(attr => attr.name === name),
    setAttribute(name, value) {
      const found = attributes.find(attr => attr.name === name);
      if (found) found.value = value; else attributes.push({ name, value });
    },
    removeAttribute(name) {
      const index = attributes.findIndex(attr => attr.name === name);
      if (index >= 0) attributes.splice(index, 1);
    },
    remove() { this.removed = true; },
    names: () => attributes.map(attr => attr.name),
  };
}

test('a document keeps the doctype it was written with, including none', () => {
  const html = { nodeType: 1, outerHTML: '<html><head></head><body><p>x</p></body></html>' };
  assert.equal(serializeHtml({ childNodes: [{ nodeType: 10, name: 'html', publicId: '', systemId: '' }, html] }),
    '<!DOCTYPE html>\n<html><head></head><body><p>x</p></body></html>');
  // No doctype is quirks mode; adding one would change how the deck lays out.
  assert.equal(serializeHtml({ childNodes: [html] }), html.outerHTML);
  assert.equal(serializeHtml({ childNodes: [
    { nodeType: 10, name: 'html', publicId: '-//W3C//DTD XHTML 1.0 Transitional//EN', systemId: 'http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd' }, html,
  ] }), '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">\n' + html.outerHTML);
  assert.equal(serializeHtml({ childNodes: [{ nodeType: 10, name: 'html', publicId: '', systemId: 'about:legacy-compat' }, html] }),
    '<!DOCTYPE html SYSTEM "about:legacy-compat">\n' + html.outerHTML);
});

test('comments outside the html element survive an edit', () => {
  const html = { nodeType: 1, outerHTML: '<html><head></head><body></body></html>' };
  assert.equal(serializeHtml({ childNodes: [
    { nodeType: 8, data: ' saved from a template ' }, { nodeType: 10, name: 'html', publicId: '', systemId: '' },
    { nodeType: 8, data: ' licence ' }, html, { nodeType: 8, data: ' end ' },
  ] }), '<!-- saved from a template -->\n<!DOCTYPE html>\n<!-- licence -->\n' + html.outerHTML + '<!-- end -->\n');
});

test('edited HTML declares the UTF-8 it is saved in', () => {
  const document = metas => {
    const prepended = [];
    return {
      prepended,
      querySelectorAll: () => metas,
      createElement: name => element(name),
      head: { prepend: node => prepended.push(node) },
    };
  };
  const none = document([]);
  declareUtf8(none);
  assert.equal(none.prepended.length, 1);
  assert.equal(none.prepended[0].getAttribute('charset'), 'utf-8');

  const legacy = element('meta', { charset: 'windows-1252' });
  const equiv = element('meta', { 'http-equiv': 'Content-Type', content: 'text/html; charset=ISO-8859-1' });
  const refresh = element('meta', { 'http-equiv': 'refresh', content: '5' });
  const mixed = document([legacy, equiv, refresh]);
  declareUtf8(mixed);
  assert.equal(mixed.prepended.length, 0);
  assert.equal(legacy.getAttribute('charset'), 'utf-8');
  assert.equal(equiv.getAttribute('content'), 'text/html; charset=utf-8');
  assert.equal(refresh.getAttribute('content'), '5');

  const fine = element('meta', { charset: 'UTF-8' });
  declareUtf8(document([fine]));
  assert.equal(fine.getAttribute('charset'), 'UTF-8');
});

test('script URLs are recognised however they are disguised', () => {
  for (const url of ['javascript:alert(1)', ' JavaScript:void(0)', 'java\tscript:alert(1)', 'java\nscript:x', '\u0001javascript:x', 'vbscript:msgbox(1)'])
    assert.equal(isScriptUrl(url), true, JSON.stringify(url));
  for (const url of ['slide2.html', '#top', 'https://example.com/javascript:x', 'data:image/png;base64,AAAA', 'mailto:a@b.c', 'javascript.html'])
    assert.equal(isScriptUrl(url), false, url);
});

test('an editing copy cannot run handlers, script URLs or scripts in nested frames', () => {
  const image = element('img', { src: 'a.png', onerror: 'this.remove()', OnLoad: 'x()', alt: 'kept' });
  const link = element('a', { href: 'javascript:steal()', class: 'cta' });
  const realLink = element('a', { href: 'slide2.html', onclick: 'go()' });
  const form = element('form', { action: ' javascript:x', formaction: 'java\tscript:y' });
  const svgLink = element('a', { 'xlink:href': 'JAVASCRIPT:z' });
  const frame = element('iframe', { srcdoc: '<script>parent.postMessage({__studio:true},"*")</script>', src: 'javascript:1' });
  const button = element('button', { one: 'not-a-handler-but-starts-with-on', 'data-on': 'kept' });
  neutralizePreview({ querySelectorAll: () => [image, link, realLink, form, svgLink, frame, button] });
  assert.deepEqual(image.names(), ['src', 'alt']);
  assert.equal(link.getAttribute('href'), '#');
  assert.equal(link.getAttribute('class'), 'cta');
  assert.deepEqual(realLink.names(), ['href']);
  assert.equal(realLink.getAttribute('href'), 'slide2.html');
  assert.deepEqual(form.names(), []);
  assert.equal(svgLink.getAttribute('xlink:href'), '#');
  assert.equal(frame.getAttribute('sandbox'), '');
  assert.equal(frame.hasAttribute('src'), false);
  assert.equal(frame.hasAttribute('srcdoc'), true);
  assert.deepEqual(button.names(), ['data-on']);
});

test('a timed refresh is removed from every preview, other meta tags stay', () => {
  const refresh = element('meta', { 'http-equiv': ' Refresh ', content: '3;url=https://example.com/' });
  const type = element('meta', { 'http-equiv': 'Content-Type', content: 'text/html' });
  removeMetaRefresh({ querySelectorAll: () => [refresh, type] });
  assert.equal(refresh.removed, true);
  assert.equal(type.removed, false);
});

test('local URLs find their project file whether or not they are percent-encoded', () => {
  const files = { 'deck/img/my photo.png': 1, 'deck/img/50%.png': 1, 'deck/assets/chart #2.png': 1, 'shared/logo.svg': 1, 'deck/a%20b.png': 1 };
  assert.equal(findProjectPath(files, 'deck/index.html', 'img/my%20photo.png'), 'deck/img/my photo.png');
  assert.equal(findProjectPath(files, 'deck/index.html', 'img/my photo.png?v=3#frag'), 'deck/img/my photo.png');
  // A stray % is not an encoding error that takes the whole slide down.
  assert.equal(findProjectPath(files, 'deck/css/site.css', '../img/50%.png'), 'deck/img/50%.png');
  assert.equal(findProjectPath(files, 'deck/index.html', 'assets/chart%20%232.png'), 'deck/assets/chart #2.png');
  assert.equal(findProjectPath(files, 'deck/index.html', 'assets/chart #2.png'), 'deck/assets/chart #2.png');
  assert.equal(findProjectPath(files, 'deck/index.html', '../shared/logo.svg#mark'), 'shared/logo.svg');
  assert.equal(findProjectPath(files, 'deck/index.html', '/shared/logo.svg'), 'shared/logo.svg');
  // A file literally named with %20 is found as written when no decoded name exists.
  assert.equal(findProjectPath(files, 'deck/index.html', 'a%20b.png'), 'deck/a%20b.png');
  assert.equal(findProjectPath(files, 'deck/index.html', 'missing.png'), null);
  assert.equal(findProjectPath(files, 'deck/index.html', 'constructor'), null);
  assert.equal(mentionsFile('<img src="img/my%20photo.png">', 'deck/img/my photo.png'), true);
  assert.equal(mentionsFile('<img src="other.png">', 'deck/img/my photo.png'), false);
});

test('srcset candidates are rewritten without splitting data URLs at their commas', () => {
  const data = 'data:image/png;base64,iVBORw0KGgo=';
  const seen = [];
  const mapped = mapSrcset(`${data} 1x, images/big.png 2x,images/huge.png 3x`, url => { seen.push(url); return url.startsWith('data:') ? url : `X(${url})`; });
  assert.deepEqual(seen, [data, 'images/big.png', 'images/huge.png']);
  assert.equal(mapped, `${data} 1x, X(images/big.png) 2x, X(images/huge.png) 3x`);
  assert.equal(mapSrcset('a.png', url => url.toUpperCase()), 'A.PNG');
  assert.equal(mapSrcset('a.png 480w, b.png 800w', url => `r/${url}`), 'r/a.png 480w, r/b.png 800w');
});

/** Runs the present-mode bridge against a fake page and collects what it tells the editor. */
function presenting(current, { slides = [] } = {}) {
  const sent = [], listeners = { window: {}, document: {} }, timers = [];
  let observer;
  const add = scope => (type, fn) => { (listeners[scope][type] ||= []).push(fn); };
  const context = {
    parent: { postMessage: message => sent.push(message) },
    window: { addEventListener: add('window') },
    document: { addEventListener: add('document'), querySelectorAll: () => slides },
    getComputedStyle: slide => ({ display: slide.display }),
    setTimeout: fn => { timers.push(fn); },
    MutationObserver: class { constructor(fn) { observer = this; this.fn = fn; this.observed = []; } observe(node) { this.observed.push(node); } disconnect() { this.disconnected = true; } },
  };
  new Function(...Object.keys(context), presentBridge(current))(...Object.values(context));
  const flush = () => { while (timers.length) timers.shift()(); };
  return {
    sent, flush,
    key(key, extra = {}) {
      const event = { key, target: { tagName: 'BODY' }, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
      for (const fn of listeners.window.keydown) fn(event);
      return event;
    },
    click(target) {
      const event = { target, prevented: false, preventDefault() { this.prevented = true; } };
      for (const fn of listeners.document.click) fn(event);
      return event;
    },
    load() { for (const fn of listeners.window.load || []) fn(); flush(); },
    mutate() { observer.fn(); flush(); },
    get observer() { return observer; },
  };
}
const linkTarget = href => ({ closest: () => ({ getAttribute: name => name === 'href' ? href : null }) });
function slide(index, classes, display = 'block') {
  const names = new Set(classes);
  return {
    display, getAttribute: name => name === PRESENT_SLIDE_ATTRIBUTE ? String(index) : null,
    classList: Object.assign(names, { contains: name => names.has(name) }),
  };
}

test('while presenting, keys pressed inside the slide reach the editor', () => {
  const page = presenting(null);
  assert.equal(page.key('Escape').prevented, false);
  const right = page.key('ArrowRight');
  assert.equal(right.stopped, false, 'a page that is a whole file keeps its own key handling');
  page.key('ArrowLeft'); page.key('PageDown'); page.key('a');
  page.key('ArrowRight', { target: { tagName: 'INPUT' } });
  page.key('ArrowRight', { ctrlKey: true });
  assert.deepEqual(page.sent.map(message => [message.__studio, message.type, message.key]),
    [[true, 'presentKey', 'Escape'], [true, 'presentKey', 'ArrowRight'], [true, 'presentKey', 'ArrowLeft'], [true, 'presentKey', 'PageDown']]);
});

test('in a scripted multi-slide file the editor, not the deck, answers the arrow keys', () => {
  const page = presenting(4);
  const event = page.key('ArrowRight');
  assert.equal(event.prevented, true);
  assert.equal(event.stopped, true);
  assert.deepEqual(page.sent.map(message => message.key), ['ArrowRight']);
});

test('links are reported instead of navigating the slide frame away', () => {
  const page = presenting(null);
  const local = page.click(linkTarget('slide2.html'));
  const external = page.click(linkTarget('https://example.com/?d=secret'));
  const anchor = page.click(linkTarget('#notes'));
  const scripted = page.click(linkTarget(' javascript:next()'));
  const plain = page.click({ closest: () => null });
  assert.deepEqual([local.prevented, external.prevented, anchor.prevented, scripted.prevented, plain.prevented], [true, true, false, false, false]);
  assert.deepEqual(page.sent.map(message => [message.type, message.href]), [['presentLink', 'slide2.html'], ['presentLink', 'https://example.com/?d=secret']]);
});

test('a deck script that moves to another slide is followed instead of leaving a blank screen', () => {
  // Shown slide 2 was moved first; the deck marks its current slide with a class of its own.
  const slides = [slide(2, ['slide', 'active']), slide(0, ['slide'], 'none'), slide(1, ['slide'], 'none'), slide(3, ['slide'], 'none')];
  const page = presenting(2, { slides });
  page.load();
  assert.equal(page.observer.observed.length, 4);
  page.mutate();
  assert.deepEqual(page.sent, [], 'nothing changed yet');
  slides[0].classList.delete('active');
  slides[1].classList.add('active');
  page.mutate();
  assert.deepEqual(page.sent.map(({ type, index, step, count }) => ({ type, index, step, count })), [{ type: 'presentSlide', index: 0, step: 1, count: 4 }]);
  assert.equal(page.observer.disconnected, true);
  page.mutate();
  assert.equal(page.sent.length, 1, 'reported once; the editor rebuilds the frame');
});

test('a deck that shows and hides slides directly is followed too', () => {
  const slides = [slide(0, ['slide']), slide(1, ['slide'], 'none'), slide(2, ['slide'], 'none')];
  const page = presenting(0, { slides });
  page.load();
  slides[0].display = 'none';
  slides[2].display = 'flex';
  page.mutate();
  assert.deepEqual(page.sent.map(({ type, index, step }) => ({ type, index, step })), [{ type: 'presentSlide', index: 2, step: 2 }]);
});

test('unrelated class changes on the shown slide are not mistaken for navigation', () => {
  const slides = [slide(0, ['slide', 'active', 'animate']), slide(1, ['slide', 'animate'], 'none')];
  const page = presenting(0, { slides });
  page.load();
  slides[0].classList.delete('animate');
  slides[0].classList.add('visible');
  page.mutate();
  assert.deepEqual(page.sent, []);
});
