const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const modules = new Map();
function load(file) {
  file = path.resolve(__dirname, '../src/studio', file);
  if (modules.has(file)) return modules.get(file);
  const module = { exports: {} };
  modules.set(file, module.exports);
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(
    name => name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name),
    module, module.exports,
  );
  return module.exports;
}

const {
  DECK_TEMPLATES_FILE, DEFAULT_DECK_TEMPLATE, DEFAULT_TEMPLATE_LAYOUT, MAX_BACKGROUND_DATA_URL_LENGTH, applyTemplateToRoot,
  deckTemplateCss, exportDeckTemplateBundle, mergeDeckTemplates, normalizeDeckTemplate, parseDeckTemplateBundle,
  projectTemplateFile, readAppliedTemplate, refreshTemplateNumber, removeTemplateFromRoot, slideNumber,
  templateBackgroundDeclarations, templateImageCss, templateImageKey, templateItemDeclarations, templateItemEnabled,
  templateItemLayout,
} = load('deckTemplates.ts');
const { footerRegion, insertionPointAfter, placementOutsideFooter } = load('insertionPoint.ts');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const OTHER_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const toAttribute = key => `data-${String(key).replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;

class FakeStyle {
  constructor() { this.values = new Map(); }
  getPropertyValue(name) { return this.values.get(name)?.value ?? ''; }
  getPropertyPriority(name) { return this.values.get(name)?.priority ?? ''; }
  setProperty(name, value, priority = '') { this.values.set(name, { value, priority }); }
  removeProperty(name) { this.values.delete(name); }
}

/** Just enough of the DOM for the template code: attributes, tree edits and the attribute selectors it uses. */
class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this.textContent = '';
    this.style = new FakeStyle();
    this.dataset = new Proxy({}, {
      get: (_target, key) => this.attrs.get(toAttribute(key)),
      set: (_target, key, value) => { this.attrs.set(toAttribute(key), String(value)); return true; },
    });
  }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  hasAttribute(name) { return this.attrs.has(name); }
  removeAttribute(name) { this.attrs.delete(name); }
  append(child) { child.remove(); child.parentElement = this; this.children.push(child); return child; }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = null;
  }
  get nextSibling() {
    const siblings = this.parentElement?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  contains(node) { for (let current = node; current; current = current.parentElement) if (current === this) return true; return false; }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
  querySelectorAll(selector) { return this.descendants().filter(element => matches(element, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function matches(element, selector) {
  if (selector === '*') return true;
  const tag = selector.match(/^[a-z][a-z0-9]*/i)?.[0];
  if (tag && element.tagName !== tag.toUpperCase()) return false;
  let rest = selector.slice(tag ? tag.length : 0);
  while (rest) {
    const part = /^(?::not\(\[([^\]=]+)\]\)|\[([^\]=]+)(?:="([^"]*)")?\])/.exec(rest);
    if (!part) throw new Error(`Unsupported selector: ${selector}`);
    const [whole, negated, name, value] = part;
    if (negated) { if (element.attrs.has(negated)) return false; }
    else if (value !== undefined) { if (element.attrs.get(name) !== value) return false; }
    else if (!element.attrs.has(name)) return false;
    rest = rest.slice(whole.length);
  }
  return true;
}

function fakeDocument() {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const html = new FakeElement('html');
  html.append(head); html.append(body);
  return {
    head, body,
    createElement: tag => new FakeElement(tag),
    querySelector: selector => html.querySelector(selector),
    querySelectorAll: selector => html.querySelectorAll(selector),
    slide() { const root = new FakeElement('section'); body.append(root); return root; },
  };
}

const ownedItems = root => root.children.filter(child => child.hasAttribute('data-studio-template-owned'));
const itemKinds = root => ownedItems(root).map(child => child.getAttribute('data-studio-template-item'));
const sharedImageStyles = doc => doc.head.querySelectorAll('style[data-studio-template-image]');

test('normalizes saved configs and bounds editable values without accepting unsafe font declarations', () => {
  const template = normalizeDeckTemplate({
    name: 'Editorial', titleSize: 999, bodySize: 0, logoSize: 2,
    headingFont: 'Inter; color: red', background: 'red', accent: '#345678',
    footerPosition: 'elsewhere', footerText: 'A'.repeat(300),
  });
  assert.equal(template.name, 'Editorial');
  assert.match(template.id, /^deck-editorial$/);
  assert.equal(template.titleSize, 160);
  assert.equal(template.bodySize, 8);
  assert.equal(template.layout.logo.size, 16);
  assert.equal('logoSize' in template, false);
  assert.equal('footerPosition' in template, false);
  assert.equal(template.headingFont, 'Inter color: red');
  assert.equal(template.background, DEFAULT_DECK_TEMPLATE.background);
  assert.equal(template.accent, '#345678');
  assert.equal(template.footerText.length, 240);
  assert.deepEqual(template.layout.footer, DEFAULT_TEMPLATE_LAYOUT.footer);
  assert.deepEqual(template.layout.number, DEFAULT_TEMPLATE_LAYOUT.number);
});

test('templates saved before items were separate keep their logo width', () => {
  assert.equal(normalizeDeckTemplate({ name: 'Old', logoSize: 96, footerPosition: 'left' }).layout.logo.size, 96);
  assert.equal(normalizeDeckTemplate({ name: 'Newer', logoSize: 96, layout: { logo: { size: 120 } } }).layout.logo.size, 120);
});

test('each template item has its own bounded position and size', () => {
  const template = normalizeDeckTemplate({
    name: 'Placed',
    layout: { footer: { x: -20, y: 500, size: 2 }, number: { x: 'abc', y: '40', size: 999 }, logo: { x: 12.345, y: 7, size: 300 } },
  });
  assert.deepEqual(template.layout.footer, { x: 0, y: 100, size: 8 });
  assert.deepEqual(template.layout.number, { x: DEFAULT_TEMPLATE_LAYOUT.number.x, y: 40, size: 48 });
  assert.deepEqual(template.layout.logo, { x: 12.35, y: 7, size: 300 });
  assert.deepEqual(templateItemLayout({}, 'footer'), DEFAULT_TEMPLATE_LAYOUT.footer);
  assert.deepEqual(normalizeDeckTemplate(template), template);
});

test('only items with content are shown', () => {
  const none = normalizeDeckTemplate({ name: 'Empty' });
  assert.deepEqual(['logo', 'footer', 'number'].map(kind => templateItemEnabled(none, kind)), [false, false, false]);
  const all = normalizeDeckTemplate({ name: 'Full', logo: PNG, footerText: 'Studio', slideNumbers: true });
  assert.deepEqual(['logo', 'footer', 'number'].map(kind => templateItemEnabled(all, kind)), [true, true, true]);
});

test('background images must be bounded image data and fall back to a known fit', () => {
  const valid = normalizeDeckTemplate({ name: 'Image', backgroundImage: PNG, backgroundFit: 'tile' });
  assert.equal(valid.backgroundImage, PNG);
  assert.equal(valid.backgroundFit, 'tile');
  assert.equal(normalizeDeckTemplate({ name: 'Web', backgroundImage: 'https://example.com/a.png' }).backgroundImage, '');
  assert.equal(normalizeDeckTemplate({ name: 'Script', backgroundImage: 'data:text/html;base64,PGI+' }).backgroundImage, '');
  assert.equal(normalizeDeckTemplate({ name: 'Injected', backgroundImage: 'data:image/png;base64,AAAA");color:red' }).backgroundImage, '');
  const tooLarge = `data:image/png;base64,${'A'.repeat(MAX_BACKGROUND_DATA_URL_LENGTH)}`;
  assert.equal(normalizeDeckTemplate({ name: 'Huge', backgroundImage: tooLarge }).backgroundImage, '');
  assert.equal(normalizeDeckTemplate({ name: 'Fit', backgroundImage: PNG, backgroundFit: 'sideways' }).backgroundFit, 'cover');
  assert.equal(normalizeDeckTemplate({ name: 'Default' }).backgroundImage, '');
});

test('background image CSS comes from one shared rule keyed by the image and fit', () => {
  const cover = normalizeDeckTemplate({ name: 'Cover', backgroundImage: PNG });
  const tile = normalizeDeckTemplate({ name: 'Tile', backgroundImage: PNG, backgroundFit: 'tile' });
  const other = normalizeDeckTemplate({ name: 'Other', backgroundImage: OTHER_PNG });
  const plain = normalizeDeckTemplate({ name: 'Plain' });
  assert.deepEqual(templateBackgroundDeclarations(plain), []);
  assert.equal(templateImageKey(plain), '');
  const declarations = Object.fromEntries(templateBackgroundDeclarations(cover));
  assert.equal(declarations['background-image'], `url("${PNG}")`);
  assert.equal(declarations['background-size'], 'cover');
  assert.equal(Object.fromEntries(templateBackgroundDeclarations(tile))['background-repeat'], 'repeat');
  const keys = new Set([templateImageKey(cover), templateImageKey(tile), templateImageKey(other), templateImageKey(cover, true)]);
  assert.equal(keys.size, 4);
  assert.equal(templateImageKey(cover), templateImageKey(normalizeDeckTemplate({ name: 'Copy', backgroundImage: PNG })));
  const key = templateImageKey(cover);
  assert.doesNotMatch(templateImageCss(cover, false, key), /!important/);
  assert.match(templateImageCss(cover, true, templateImageKey(cover, true)), /background-image: url\("data:image\/png;base64,[^"]+"\) !important/);
  assert.match(templateImageCss(cover, false, key), new RegExp(`data-studio-template-image-ref="${key}"`));
  assert.doesNotMatch(deckTemplateCss(cover, false, 'scope'), /base64/);
});

test('template CSS is scoped to a root and keeps defaults non-forcing unless requested', () => {
  const template = normalizeDeckTemplate({ ...DEFAULT_DECK_TEMPLATE, id: 'theme-one', name: 'Theme' });
  const css = deckTemplateCss(template, false, 'theme-one-slide-2');
  assert.match(css, /\[data-studio-template-root="theme-one-slide-2"\] h1/);
  assert.match(css, /\[data-studio-template-root="theme-one-slide-2"\] \{/);
  assert.doesNotMatch(css, /:where\(/);
  assert.match(css, /font-family: "Arial"/);
  assert.match(css, /font-size: 48px/);
  assert.match(css, /#e6603e/);
  assert.doesNotMatch(css, /!important/);
  const forced = deckTemplateCss(template, true, 'theme-one-slide-2');
  assert.match(forced, /background-color: #ffffff !important/);
  assert.match(forced, /font-size: 22px !important/);
  assert.match(forced, /data-studio-template-owned="theme-one-slide-2"/);
});

test('logo, footer text, and slide number are styled as separate positioned items', () => {
  const template = normalizeDeckTemplate({
    name: 'Split', logo: PNG, footerText: 'Studio', slideNumbers: true,
    layout: { logo: { x: 5, y: 10, size: 140 }, footer: { x: 20, y: 90, size: 14 }, number: { x: 80, y: 95, size: 16 } },
  });
  const css = deckTemplateCss(template, false, 'split-a');
  const rule = kind => css.match(new RegExp(`\\[data-studio-template-owned="split-a"\\]\\[data-studio-template-item="${kind}"\\] \\{([^}]*)\\}`))?.[1] || '';
  assert.match(rule('logo'), /left: 5%;/);
  assert.match(rule('logo'), /top: 10%;/);
  assert.match(rule('logo'), /width: 140px;/);
  assert.match(rule('footer'), /left: 20%;/);
  assert.match(rule('footer'), /top: 90%;/);
  assert.match(rule('footer'), /font: 14px\/1\.35 "Arial"/);
  assert.match(rule('number'), /left: 80%;/);
  assert.match(rule('number'), /top: 95%;/);
  assert.match(rule('number'), /font: 700 16px\/1\.35 "Arial"/);
  for (const kind of ['logo', 'footer', 'number']) assert.match(rule(kind), /position: absolute;/);
  assert.doesNotMatch(css, /justify-content|display: flex/);
  const declarations = templateItemDeclarations(template, 'footer');
  assert.deepEqual(declarations.find(([property]) => property === 'left'), ['left', '20%']);
});

test('owned template styles are appended after existing source styles', () => {
  const template = normalizeDeckTemplate({ id: 'theme-order', name: 'Order', background: '#e8f2ff' });
  const sourceStyle = { textContent: '.slide{background:#faf6ef}' };
  const head = {
    children: [sourceStyle],
    querySelector(selector) {
      const id = selector.match(/="([^"]+)"/)?.[1];
      return this.children.find(style => style.dataset?.studioTemplateStyle === id) || null;
    },
    append(style) { this.children.push(style); },
  };
  const attributes = {};
  const root = {
    getAttribute(name) { return attributes[name] ?? null; },
    setAttribute(name, value) { attributes[name] = value; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    append() {},
  };
  const doc = {
    head,
    createElement() { return { dataset: {}, textContent: '' }; },
  };

  applyTemplateToRoot(doc, root, template, 0, 1, false, 'fixture.html');

  assert.equal(head.children[0], sourceStyle);
  assert.match(head.children[1].textContent, /\[data-studio-template-root="theme-order-/);
  assert.match(head.children[1].textContent, /background-color: #e8f2ff/);
});

test('template JSON imports and exports round-trip configs and merge by stable id', () => {
  const first = normalizeDeckTemplate({ id: 'brand-a', name: 'Brand A', footerText: 'Studio' });
  const second = normalizeDeckTemplate({ name: 'Brand B', accent: '#123456' });
  const json = exportDeckTemplateBundle([first, second]);
  const imported = parseDeckTemplateBundle(json);
  assert.deepEqual(imported, [first, second]);
  assert.deepEqual(mergeDeckTemplates([first], imported), [first, second]);
  assert.deepEqual(parseDeckTemplateBundle('[]'), []);
  assert.throws(() => parseDeckTemplateBundle('{"templates":"invalid"}'), /templates array/);
});

test('project metadata is written as an exportable project JSON file', async () => {
  const template = normalizeDeckTemplate({ id: 'persistent', name: 'Persistent' });
  const file = projectTemplateFile([template]);
  assert.equal(file.path, DECK_TEMPLATES_FILE);
  assert.equal(file.text, await file.blob.text());
  assert.deepEqual(parseDeckTemplateBundle(file.text), [template]);
  assert.match(DECK_TEMPLATES_FILE, /\.json$/);
});

test('slide numbers remain readable for both short and large decks', () => {
  assert.equal(slideNumber(0, 3), '01 / 03');
  assert.equal(slideNumber(11, 120), '12 / 120');
});

const fullTemplate = (overrides = {}) => normalizeDeckTemplate({
  id: 'brand', name: 'Brand', logo: PNG, footerText: 'Studio', slideNumbers: true, ...overrides,
});

test('applying a template adds three independent items directly on the slide', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  applyTemplateToRoot(doc, root, fullTemplate(), 2, 12, false, 'two.html');
  assert.deepEqual(itemKinds(root), ['logo', 'footer', 'number']);
  const [logo, footer, number] = ownedItems(root);
  assert.equal(logo.tagName, 'IMG');
  assert.equal(logo.getAttribute('src'), PNG);
  assert.equal(footer.textContent, 'Studio');
  assert.equal(number.textContent, '03 / 12');
  for (const item of [logo, footer, number]) {
    assert.equal(item.parentElement, root);
    assert.equal(item.children.length, 0);
  }
  assert.equal(footer.contains(logo) || footer.contains(number) || logo.contains(footer), false);
  const style = doc.head.querySelector('style[data-studio-template-style]');
  assert.doesNotMatch(style.textContent, /base64/);
  assert.doesNotMatch(style.dataset.studioTemplateConfig, /base64/);
});

test('reapplying updates each item in place, removes cleared ones, and never duplicates', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  applyTemplateToRoot(doc, root, fullTemplate(), 0, 3, false, 'one.html');
  const [logo, footer] = ownedItems(root);
  const duplicate = doc.createElement('div');
  duplicate.dataset.studioTemplateOwned = root.getAttribute('data-studio-template-root');
  duplicate.dataset.studioTemplateItem = 'footer';
  root.append(duplicate);
  applyTemplateToRoot(doc, root, fullTemplate({ footerText: 'Updated', slideNumbers: false }), 0, 3, false, 'one.html');
  assert.deepEqual(itemKinds(root), ['logo', 'footer']);
  assert.equal(ownedItems(root)[0], logo);
  assert.equal(ownedItems(root)[1], footer);
  assert.equal(footer.textContent, 'Updated');
  applyTemplateToRoot(doc, root, fullTemplate({ logo: '', footerText: '', slideNumbers: false }), 0, 3, false, 'one.html');
  assert.deepEqual(itemKinds(root), []);
});

test('the combined footer container from earlier versions is replaced by separate items', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  const legacy = doc.createElement('div');
  legacy.dataset.studioTemplateOwned = 'brand-old';
  legacy.dataset.studioTemplateId = 'brand';
  const legacyLogo = doc.createElement('img');
  const legacyText = doc.createElement('span');
  legacy.append(legacyLogo); legacy.append(legacyText);
  root.append(legacy);
  root.append(doc.createElement('p'));
  applyTemplateToRoot(doc, root, fullTemplate(), 0, 1, false, 'old.html');
  assert.equal(root.children.includes(legacy), false);
  assert.equal(root.descendants().includes(legacyLogo), false);
  assert.deepEqual(itemKinds(root), ['logo', 'footer', 'number']);
  assert.equal(root.children.filter(child => !child.hasAttribute('data-studio-template-owned')).length, 1);
});

test('the background image is stored once per document and shared by every slide', () => {
  const doc = fakeDocument();
  const first = doc.slide();
  const second = doc.slide();
  const template = fullTemplate({ backgroundImage: PNG });
  applyTemplateToRoot(doc, first, template, 0, 2, false, 'a.html');
  applyTemplateToRoot(doc, second, template, 1, 2, false, 'b.html');
  const styles = sharedImageStyles(doc);
  assert.equal(styles.length, 1);
  const key = templateImageKey(template);
  assert.equal(styles[0].getAttribute('data-studio-template-image'), key);
  assert.equal(first.getAttribute('data-studio-template-image-ref'), key);
  assert.equal(second.getAttribute('data-studio-template-image-ref'), key);
  assert.match(styles[0].textContent, /background-image: url\("data:image\/png/);
  assert.doesNotMatch(styles[0].textContent, /!important/);
  const owned = doc.head.querySelectorAll('style[data-studio-template-style]');
  assert.equal(owned.length, 2);
  for (const style of owned) assert.doesNotMatch(style.textContent, /base64/);
});

test('changing or clearing the background drops shared rules that nothing references', () => {
  const doc = fakeDocument();
  const first = doc.slide();
  const second = doc.slide();
  applyTemplateToRoot(doc, first, fullTemplate({ backgroundImage: PNG }), 0, 2, false, 'a.html');
  applyTemplateToRoot(doc, second, fullTemplate({ backgroundImage: PNG }), 1, 2, false, 'b.html');
  applyTemplateToRoot(doc, first, fullTemplate({ backgroundImage: OTHER_PNG }), 0, 2, false, 'a.html');
  assert.equal(sharedImageStyles(doc).length, 2);
  applyTemplateToRoot(doc, second, fullTemplate({ backgroundImage: OTHER_PNG }), 1, 2, false, 'b.html');
  assert.equal(sharedImageStyles(doc).length, 1);
  assert.equal(sharedImageStyles(doc)[0].getAttribute('data-studio-template-image'), templateImageKey(fullTemplate({ backgroundImage: OTHER_PNG })));
  applyTemplateToRoot(doc, first, fullTemplate(), 0, 2, false, 'a.html');
  assert.equal(first.hasAttribute('data-studio-template-image-ref'), false);
  assert.equal(sharedImageStyles(doc).length, 1);
  applyTemplateToRoot(doc, second, fullTemplate(), 1, 2, false, 'b.html');
  assert.equal(sharedImageStyles(doc).length, 0);
});

test('forced uniform styles use a separate important rule and keep inline backgrounds recoverable', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  root.style.setProperty('color', 'red');
  root.style.setProperty('background-image', 'url(old.png)');
  const template = fullTemplate({ backgroundImage: PNG });
  applyTemplateToRoot(doc, root, template, 0, 1, false, 'a.html');
  const plainKey = root.getAttribute('data-studio-template-image-ref');
  applyTemplateToRoot(doc, root, template, 0, 1, true, 'a.html');
  const forcedKey = root.getAttribute('data-studio-template-image-ref');
  assert.notEqual(forcedKey, plainKey);
  assert.equal(sharedImageStyles(doc).length, 1);
  assert.match(sharedImageStyles(doc)[0].textContent, /background-image: url\("data:image\/png;base64,[^"]+"\) !important/);
  assert.equal(root.style.getPropertyValue('color'), '');
  assert.equal(root.style.getPropertyValue('background-image'), 'url(old.png)');
});

test('removing a template clears its items, scope, and shared background', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  applyTemplateToRoot(doc, root, fullTemplate({ backgroundImage: PNG }), 0, 1, false, 'a.html');
  removeTemplateFromRoot(doc, root, 'brand');
  assert.deepEqual(itemKinds(root), []);
  assert.equal(root.hasAttribute('data-studio-template-root'), false);
  assert.equal(root.hasAttribute('data-studio-template-image-ref'), false);
  assert.equal(sharedImageStyles(doc).length, 0);
  assert.equal(doc.head.querySelectorAll('style[data-studio-template-style]').length, 0);
});

test('new objects are placed beside a footer, never inside it', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  const title = root.append(doc.createElement('h1'));
  const column = root.append(doc.createElement('div'));
  const paragraph = column.append(doc.createElement('p'));
  const after = column.append(doc.createElement('p'));
  const semantic = root.append(doc.createElement('footer'));
  const semanticChild = semantic.append(doc.createElement('span'));
  const trailing = root.append(doc.createElement('p'));
  applyTemplateToRoot(doc, root, fullTemplate(), 0, 1, false, 'a.html');
  const [logo, templateFooter] = ownedItems(root);

  assert.deepEqual(insertionPointAfter(root, null), { parent: root, before: null });
  assert.deepEqual(insertionPointAfter(root, root), { parent: root, before: null });
  assert.deepEqual(insertionPointAfter(root, title), { parent: root, before: column });
  assert.deepEqual(insertionPointAfter(root, paragraph), { parent: column, before: after });
  assert.deepEqual(insertionPointAfter(root, doc.createElement('p')), { parent: root, before: null });
  assert.deepEqual(insertionPointAfter(root, templateFooter), { parent: root, before: null });
  assert.deepEqual(insertionPointAfter(root, logo), { parent: root, before: null });
  assert.deepEqual(insertionPointAfter(root, semanticChild), { parent: root, before: semantic });
  assert.deepEqual(insertionPointAfter(root, semantic), { parent: root, before: semantic });
  assert.equal(footerRegion(root, templateFooter), templateFooter);
  assert.equal(footerRegion(root, semanticChild), semantic);
  assert.equal(footerRegion(root, trailing), null);
  assert.equal(footerRegion(root, root), null);

  assert.deepEqual(placementOutsideFooter(root, paragraph), { anchor: paragraph, before: null });
  assert.deepEqual(placementOutsideFooter(root, templateFooter), { anchor: root, before: null });
  assert.deepEqual(placementOutsideFooter(root, semanticChild), { anchor: root, before: semantic });
});

test('a footer nested inside a column keeps new objects in that column', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  const column = root.append(doc.createElement('div'));
  const footer = column.append(doc.createElement('div'));
  footer.setAttribute('role', 'contentinfo');
  const note = footer.append(doc.createElement('small'));
  assert.deepEqual(insertionPointAfter(root, note), { parent: column, before: footer });
  assert.deepEqual(placementOutsideFooter(root, note), { anchor: column, before: footer });
});

test('a slide gives back the template it was styled with, including its images and strength', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  const template = fullTemplate({
    backgroundImage: PNG, backgroundFit: 'tile', headingFont: 'Georgia', accent: '#123456', footerText: 'Studio 2026',
    layout: { logo: { x: 6, y: 8, size: 120 }, footer: { x: 20, y: 90, size: 15 }, number: { x: 85, y: 94, size: 18 } },
  });
  applyTemplateToRoot(doc, root, template, 0, 3, false, 'a.html');
  assert.deepEqual(readAppliedTemplate(doc, root), { template, forceUniform: false });
  applyTemplateToRoot(doc, root, template, 0, 3, true, 'a.html');
  assert.deepEqual(readAppliedTemplate(doc, root), { template, forceUniform: true });
  const plain = fakeDocument();
  const plainRoot = plain.slide();
  applyTemplateToRoot(plain, plainRoot, normalizeDeckTemplate({ name: 'Plain' }), 0, 1, false, 'p.html');
  assert.deepEqual(readAppliedTemplate(plain, plainRoot).template, normalizeDeckTemplate({ id: 'deck-plain', name: 'Plain' }));
});

test('a slide without a readable template gives nothing back and unsafe stored images are dropped', () => {
  const doc = fakeDocument();
  assert.equal(readAppliedTemplate(doc, doc.slide()), null);
  const root = doc.slide();
  applyTemplateToRoot(doc, root, fullTemplate({ backgroundImage: PNG }), 0, 1, false, 'a.html');
  const style = doc.head.querySelector('style[data-studio-template-style]');
  const config = style.getAttribute('data-studio-template-config');
  ownedItems(root)[0].setAttribute('src', 'https://example.com/logo.png');
  doc.head.querySelector('style[data-studio-template-image]').textContent = 'a { background-image: url("https://example.com/b.png") }';
  const sanitized = readAppliedTemplate(doc, root).template;
  assert.equal(sanitized.logo, '');
  assert.equal(sanitized.backgroundImage, '');
  assert.equal(sanitized.footerText, 'Studio');
  style.setAttribute('data-studio-template-config', '{not json');
  assert.equal(readAppliedTemplate(doc, root), null);
  style.setAttribute('data-studio-template-config', '[]');
  assert.equal(readAppliedTemplate(doc, root), null);
  style.removeAttribute('data-studio-template-config');
  assert.equal(readAppliedTemplate(doc, root), null);
  style.setAttribute('data-studio-template-config', config);
  root.setAttribute('data-studio-template-root', 'a"] .evil [x="');
  assert.equal(readAppliedTemplate(doc, root), null);
});

test('refreshing a template number only rewrites template numbers that are out of date', () => {
  const doc = fakeDocument();
  const root = doc.slide();
  const own = root.append(doc.createElement('div'));
  own.textContent = '01 / 03';
  applyTemplateToRoot(doc, root, fullTemplate(), 0, 3, false, 'a.html');
  assert.equal(refreshTemplateNumber(root, 0, 3), false);
  assert.equal(refreshTemplateNumber(root, 0, 4), true);
  assert.equal(ownedItems(root)[2].textContent, '01 / 04');
  assert.equal(own.textContent, '01 / 03');
  const unnumbered = doc.slide();
  applyTemplateToRoot(doc, unnumbered, fullTemplate({ slideNumbers: false }), 0, 3, false, 'b.html');
  assert.equal(refreshTemplateNumber(unnumbered, 0, 4), false);
});

// New slides take the template of the deck. The orchestration is checked on fake documents that
// serialize to JSON, because there is no HTML parser in this test environment.
const elementToJson = element => ({
  tag: element.tagName, attrs: [...element.attrs], text: element.textContent, children: element.children.map(elementToJson),
});
function elementFromJson(data) {
  const element = new FakeElement(data.tag);
  for (const [name, value] of data.attrs) element.setAttribute(name, value);
  element.textContent = data.text;
  for (const child of data.children) element.append(elementFromJson(child));
  return element;
}
const dumpDocument = doc => JSON.stringify({ head: doc.head.children.map(elementToJson), body: elementToJson(doc.body) });
function restoreDocument(text) {
  const data = JSON.parse(text);
  const doc = fakeDocument();
  for (const child of data.head) doc.head.append(elementFromJson(child));
  for (const [name, value] of data.body.attrs) doc.body.setAttribute(name, value);
  for (const child of data.body.children) doc.body.append(elementFromJson(child));
  return doc;
}
modules.set(path.resolve(__dirname, '../src/studio/preview.ts'), {
  parseHtml: restoreDocument,
  serializeHtml: dumpDocument,
  pageParts: page => { const match = page.match(/^(.*)::(\d+)$/); return match ? { path: match[1], index: Number(match[2]) } : { path: page, index: null }; },
  pageRootElement: (doc, embedded, index) => {
    const slides = doc.body.children.filter(child => child.getAttribute('class') === 'slide');
    if (embedded) return slides[0] || doc.body;
    if (index === null) return slides.length === 1 ? slides[0] : doc.body;
    return slides[index] || doc.body;
  },
});
const { applyDeckTemplateToNewSlide } = load('newSlideTemplate.ts');
const { readEmbeddedSlides } = load('embeddedSlides.ts');

/** One document holding a section per entry; a template is applied to the sections that have one. */
function sectionDeck(templates, file = 'deck.html') {
  const doc = fakeDocument();
  templates.forEach((template, index) => {
    const root = doc.slide();
    root.setAttribute('class', 'slide');
    if (template) applyTemplateToRoot(doc, root, template, index, templates.length, false, `${file}::${index}`);
  });
  return doc;
}
const addSection = doc => { const root = doc.slide(); root.setAttribute('class', 'slide'); return root; };
const sectionPages = (count, file = 'deck.html') => Array.from({ length: count }, (_, index) => `${file}::${index}`);
const numberOf = root => ownedItems(root).find(item => item.getAttribute('data-studio-template-item') === 'number')?.textContent;
const sourceFile = doc => ({ text: dumpDocument(doc) });

test('a new slide in a section deck gets the deck template and every number counts the new slide', () => {
  const template = fullTemplate({ backgroundImage: PNG });
  const deck = sectionDeck([template, template, template]);
  addSection(deck);
  const result = applyDeckTemplateToNewSlide({ 'deck.html': sourceFile(deck) }, sectionPages(4), 'deck.html::3');
  assert.equal(result.template.name, 'Brand');
  assert.deepEqual(Object.keys(result.changes), ['deck.html']);
  const doc = restoreDocument(result.changes['deck.html']);
  const roots = doc.body.children;
  assert.deepEqual(roots.map(root => root.getAttribute('data-studio-template-id')), ['brand', 'brand', 'brand', 'brand']);
  assert.deepEqual(roots.map(numberOf), ['01 / 04', '02 / 04', '03 / 04', '04 / 04']);
  assert.deepEqual(itemKinds(roots[3]), ['logo', 'footer', 'number']);
  assert.equal(ownedItems(roots[3])[0].getAttribute('src'), PNG);
  assert.equal(ownedItems(roots[3])[1].textContent, 'Studio');
  assert.equal(roots[3].getAttribute('data-studio-template-image-ref'), templateImageKey(template));
  assert.equal(sharedImageStyles(doc).length, 1);
  assert.equal(doc.head.querySelectorAll('style[data-studio-template-style]').length, 4);
});

test('nothing changes when no slide uses a template', () => {
  const deck = sectionDeck([null, null]);
  addSection(deck);
  assert.equal(applyDeckTemplateToNewSlide({ 'deck.html': sourceFile(deck) }, sectionPages(3), 'deck.html::2'), null);
  assert.equal(applyDeckTemplateToNewSlide({ 'deck.html': sourceFile(deck) }, sectionPages(3), 'deck.html::9'), null);
});

test('the template of the closest slide that has one is used', () => {
  const first = fullTemplate({ id: 'first', name: 'First' });
  const second = fullTemplate({ id: 'second', name: 'Second', logo: '' });
  const nameFor = templates => {
    const deck = sectionDeck(templates);
    addSection(deck);
    const result = applyDeckTemplateToNewSlide({ 'deck.html': sourceFile(deck) }, sectionPages(templates.length + 1), `deck.html::${templates.length}`);
    return result.template.name;
  };
  assert.equal(nameFor([first, second, null]), 'Second');
  assert.equal(nameFor([second, first, null, null]), 'First');
  assert.equal(nameFor([first, null]), 'First');
  const a = sourceFile(sectionDeck([null]));
  const b = sourceFile(sectionDeck([second]));
  assert.equal(applyDeckTemplateToNewSlide({ 'a.html': a, 'b.html': b }, ['a.html::0', 'b.html::0'], 'a.html::0').template.name, 'Second');
});

test('a new slide in a single-file deck gets the template without touching slides that need nothing', () => {
  const template = fullTemplate({ slideNumbers: false });
  const slides = [0, 1].map(index => {
    const doc = fakeDocument();
    if (index === 0) applyTemplateToRoot(doc, doc.body, template, 0, 2, false, `deck.html::0`);
    return dumpDocument(doc);
  });
  const blank = dumpDocument(fakeDocument());
  const embeddedSource = htmls => `<script>\nconst slides = [\n${htmls.map((html, index) =>
    `{ title: ${JSON.stringify(`Slide ${index + 1}`)}, html: ${JSON.stringify(html)} }`).join(',\n')}\n];\nframe.srcdoc = slides[0].html;\n</script>`;
  const result = applyDeckTemplateToNewSlide({ 'deck.html': { text: embeddedSource([...slides, blank]) } }, sectionPages(3), 'deck.html::2');
  const next = readEmbeddedSlides(result.changes['deck.html']).slides;
  assert.equal(next.length, 3);
  assert.equal(next[0].html, slides[0]);
  assert.equal(next[1].html, slides[1]);
  const added = restoreDocument(next[2].html);
  assert.equal(added.body.getAttribute('data-studio-template-id'), 'brand');
  assert.deepEqual(itemKinds(added.body), ['logo', 'footer']);
});

test('numbers in a single-file deck count the new slide', () => {
  const template = fullTemplate();
  const slides = [0, 1].map(index => {
    const doc = fakeDocument();
    applyTemplateToRoot(doc, doc.body, template, index, 2, false, `deck.html::${index}`);
    return dumpDocument(doc);
  });
  const source = `<script>\nconst slides = [\n${[...slides, dumpDocument(fakeDocument())].map((html, index) =>
    `{ title: "Slide ${index + 1}", html: ${JSON.stringify(html)} }`).join(',\n')}\n];\nframe.srcdoc = slides[0].html;\n</script>`;
  const result = applyDeckTemplateToNewSlide({ 'deck.html': { text: source } }, sectionPages(3), 'deck.html::2');
  const numbers = readEmbeddedSlides(result.changes['deck.html']).slides.map(slide => numberOf(restoreDocument(slide.html).body));
  assert.deepEqual(numbers, ['01 / 03', '02 / 03', '03 / 03']);
});

test('a new slide file inherits forced styles, and files without numbers or template are left alone', () => {
  const template = fullTemplate({ slideNumbers: false });
  const styled = force => {
    const doc = fakeDocument();
    applyTemplateToRoot(doc, doc.body, template, 0, 3, force, 'x.html');
    return sourceFile(doc);
  };
  const files = { 'a.html': styled(false), 'b.html': styled(true), 'notes.html': sourceFile(fakeDocument()), 'slide.html': sourceFile(fakeDocument()) };
  const result = applyDeckTemplateToNewSlide(files, ['a.html', 'b.html', 'notes.html', 'slide.html'], 'slide.html');
  assert.deepEqual(Object.keys(result.changes), ['slide.html']);
  const added = restoreDocument(result.changes['slide.html']);
  assert.match(added.head.querySelector('style[data-studio-template-style]').textContent, /background-color: #ffffff !important/);
  assert.equal(added.body.getAttribute('data-studio-template-id'), 'brand');
  const numbered = fullTemplate();
  const withNumbers = { ...files, 'a.html': (() => { const doc = fakeDocument(); applyTemplateToRoot(doc, doc.body, numbered, 0, 3, false, 'a.html'); return sourceFile(doc); })() };
  const renumbered = applyDeckTemplateToNewSlide(withNumbers, ['a.html', 'b.html', 'notes.html', 'slide.html'], 'slide.html');
  assert.deepEqual(Object.keys(renumbered.changes).sort(), ['a.html', 'slide.html']);
  assert.equal(numberOf(restoreDocument(renumbered.changes['a.html']).body), '01 / 04');
});
