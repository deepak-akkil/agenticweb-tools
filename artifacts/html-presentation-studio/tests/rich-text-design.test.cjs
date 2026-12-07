const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

function loadTS(relativePath) {
  const source = fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
  const moduleOutput = { exports: {} };
  new Function('module', 'exports', ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(moduleOutput, moduleOutput.exports);
  return moduleOutput.exports;
}

const design = loadTS('../src/studio/richTextDesign.ts');
const { richTextBridgeSource } = loadTS('../src/studio/richTextBridge.ts');

class TestText {
  constructor(value) { this.nodeType = 3; this.nodeValue = value; this.parentNode = null; }
  get parentElement() { return this.parentNode; }
  get nextSibling() { const siblings = this.parentNode?.childNodes || []; return siblings[siblings.indexOf(this) + 1] || null; }
  get textContent() { return this.nodeValue; }
  set textContent(value) { this.nodeValue = String(value); }
  get isConnected() { return !!this.parentNode?.isConnected; }
}

class TestElement {
  constructor(tagName, attrs = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this._attrs = new Map(Object.entries(attrs));
    this.childNodes = [];
    this.parentNode = null;
    this.contentEditable = 'false';
    this.isConnected = true;
    this.classList = { contains: name => (this.getAttribute('class') || '').split(/\s+/).includes(name) };
  }
  get parentElement() { return this.parentNode; }
  get nextSibling() { const siblings = this.parentNode?.childNodes || []; return siblings[siblings.indexOf(this) + 1] || null; }
  get children() { return this.childNodes.filter(child => child.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get attributes() { return Array.from(this._attrs, ([name, value]) => ({ name, value })); }
  get textContent() { return this.childNodes.map(child => child.textContent || '').join(''); }
  set textContent(value) { this.childNodes = []; if (value) this.appendChild(new TestText(String(value))); }
  get innerText() { return this.textContent; }
  get innerHTML() { return this.childNodes.map(child => child.nodeType === 3 ? child.nodeValue : child.outerHTML).join(''); }
  get outerHTML() {
    const attrs = this.attributes.map(attr => ` ${attr.name}="${attr.value}"`).join('');
    const tag = this.tagName.toLowerCase();
    return tag === 'br' ? `<br${attrs}>` : `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { return this._attrs.has(name); }
  setAttribute(name, value) { this._attrs.set(name, String(value)); }
  contains(node) { return this === node || this.childNodes.some(child => child === node || child.nodeType === 1 && child.contains(node)); }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    this.childNodes.push(node); node.parentNode = this; return node;
  }
  insertBefore(node, before) {
    if (node.parentNode) node.parentNode.removeChild(node);
    const index = this.childNodes.indexOf(before);
    this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, node);
    node.parentNode = this; return node;
  }
  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    if (index >= 0) this.childNodes.splice(index, 1);
    node.parentNode = null; return node;
  }
  replaceChild(next, previous) {
    const index = this.childNodes.indexOf(previous);
    if (next.parentNode) next.parentNode.removeChild(next);
    if (index >= 0) { this.childNodes[index] = next; next.parentNode = this; previous.parentNode = null; }
    return previous;
  }
  focus() {}
  querySelector(selector) {
    if (selector === 'li') {
      for (const child of this.children) {
        if (child.tagName.toLowerCase() === 'li') return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
    }
    return null;
  }
  closest(selector) {
    if (selector === '[data-studio-locked="true"]') {
      let node = this;
      while (node) {
        if (node.getAttribute?.('data-studio-locked') === 'true') return node;
        node = node.parentElement;
      }
    }
    if (selector === 'li') {
      let node = this;
      while (node) { if (node.tagName?.toLowerCase() === 'li') return node; node = node.parentElement; }
    }
    return null;
  }
}

class TestRange {
  constructor(start, startOffset, end = start, endOffset = startOffset) {
    this.setStart(start, startOffset); this.setEnd(end, endOffset);
  }
  setStart(node, offset) { this.startContainer = node; this.startOffset = offset; }
  setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; }
  selectNodeContents(node) { this.setStart(node, 0); this.setEnd(node, node.childNodes.length); }
  get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
  cloneRange() { return new TestRange(this.startContainer, this.startOffset, this.endContainer, this.endOffset); }
  deleteContents() {
    if (this.collapsed) return;
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
      const node = this.startContainer;
      node.nodeValue = node.nodeValue.slice(0, this.startOffset) + node.nodeValue.slice(this.endOffset);
      this.setEnd(node, this.startOffset);
    }
  }
  insertNode(node) {
    const container = this.startContainer;
    if (container.nodeType === 1) container.insertBefore(node, container.childNodes[this.startOffset] || null);
    else if (container.parentNode) container.parentNode.insertBefore(node, container.parentNode.childNodes.indexOf(container) + 1);
  }
  setStartAfter(node) { this.setStart(node.parentNode, node.parentNode.childNodes.indexOf(node) + 1); }
  collapse(toStart = true) {
    if (toStart) this.setEnd(this.startContainer, this.startOffset);
    else this.setStart(this.endContainer, this.endOffset);
  }
  toString() {
    if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3)
      return this.startContainer.nodeValue.slice(this.startOffset, this.endOffset);
    return this.startContainer.parentElement?.textContent || this.startContainer.textContent || '';
  }
}

function createBridgeHarness(root) {
  const body = new TestElement('body');
  body.appendChild(root);
  const text = (function findText(node) {
    if (node.nodeType === 3) return node;
    for (const child of node.childNodes) { const found = findText(child); if (found) return found; }
    return null;
  })(root);
  const selection = {
    range: new TestRange(text, 0, text, text.nodeValue.length),
    get rangeCount() { return this.range ? 1 : 0; },
    getRangeAt() { return this.range; },
    removeAllRanges() { this.range = null; },
    addRange(range) { this.range = range; },
  };
  const messages = [], windowListeners = {}, documentListeners = {};
  const parent = { postMessage: message => messages.push(message) };
  const window = {
    parent, __studioRichTextTestHooks: {},
    getSelection: () => selection,
    addEventListener: (name, listener) => { windowListeners[name] = listener; },
  };
  const document = {
    body,
    addEventListener: (name, listener) => { documentListeners[name] = listener; },
    createElement: tag => new TestElement(tag),
    createRange: () => new TestRange(text, 0, text, 0),
    createTextNode: value => new TestText(value),
  };
  const context = vm.createContext({
    window, document, MODE: 'edit', target: root, path: [0], getPath: () => [0], paint: () => {},
    CSS: { supports: () => true },
  });
  vm.runInContext(richTextBridgeSource(), context);
  return { root, body, text, selection, parent, messages, document, windowListeners, documentListeners, hooks: window.__studioRichTextTestHooks };
}

test('Unicode word ranges point to meaningful words in source text', () => {
  const text = 'A café-ready deck, 2025!';
  assert.deepEqual(design.meaningfulWordRanges(text), [
    { start: 0, end: 1, word: 'A' },
    { start: 2, end: 12, word: 'café-ready' },
    { start: 13, end: 17, word: 'deck' },
    { start: 19, end: 23, word: '2025' },
  ]);
});

test('safe rich HTML preserves mixed formatting while removing active markup', () => {
  const imported = '<h2 class="hero">Before <span class="brand" style="color:#123456;font-weight:700">Fab <em>Lab</em></span> after</h2>';
  const safe = design.sanitizeRichHtml({}, `${imported}<script>alert(1)</script><img src=x onerror=alert(1)><video>media fallback</video>`);
  assert.match(safe, /<h2 class="hero">Before <span class="brand" style="color:#123456;font-weight:700">Fab <em>Lab<\/em><\/span> after<\/h2>/);
  assert.doesNotMatch(safe, /script|img|onerror|media fallback/i);
  assert.equal((safe.match(/<span/g) || []).length, 1, 'the existing mixed-text span is retained');
});

test('paragraph rich HTML canonicalization is stable across input commits and preserves final text', () => {
  let html = '<div><span class="brand">Final phrase</span></div>';
  const typedEndings = ['f', 'fi', 'fin', 'final'];
  for (const ending of typedEndings) {
    html = design.normalizeRichHtml({}, html, 'p');
    assert.doesNotMatch(html, /<\/?(?:div|p|h[1-6]|blockquote|pre|ul|ol|li)\b/i);
    html = `<div><span class="brand">Final phrase ${ending}</span></div>`;
    html = design.normalizeRichHtml({}, html, 'p');
    assert.equal((html.match(/Final phrase/g) || []).length, 1, 'each reparse/commit keeps one complete phrase');
    assert.ok(html.endsWith(`${ending}</span>`), 'the latest typed suffix survives the commit');
  }
  assert.equal(html, '<span class="brand">Final phrase final</span>');
  assert.equal(design.normalizeRichHtml({}, html, 'p'), html, 'reparsing and recommitting canonical HTML is idempotent');

  const lines = design.normalizeRichHtml({}, '<div><strong>Formatted line</strong></div><div>Last characters</div>', 'p');
  assert.equal(lines, '<strong>Formatted line</strong><br>Last characters');
});

test('paragraph Enter inserts BR in the live root and commits without invalid block children', () => {
  const paragraph = new TestElement('p');
  paragraph.appendChild(new TestText('First line'));
  const bridge = createBridgeHarness(paragraph);
  bridge.hooks.beginEdit(paragraph, false);
  bridge.selection.range = new TestRange(paragraph, paragraph.childNodes.length);
  let prevented = false, stopped = false;
  bridge.documentListeners.beforeinput({
    target: paragraph, inputType: 'insertParagraph',
    preventDefault: () => { prevented = true; },
    stopImmediatePropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.deepEqual(paragraph.children.map(child => child.tagName), ['BR', 'BR'], 'the second BR is the trailing caret placeholder');
  assert.equal(bridge.selection.range.startContainer, paragraph, 'the caret remains in the paragraph root');
  assert.equal(bridge.selection.range.startOffset, 2, 'the caret is between the inserted break and its placeholder');
  const finalText = new TestText('Final typed words');
  bridge.selection.range.insertNode(finalText);
  bridge.selection.range.setStartAfter(finalText);
  bridge.selection.range.collapse(true);
  bridge.documentListeners.selectionchange();
  bridge.documentListeners.input({ target: paragraph });
  const commit = bridge.messages.filter(message => message.type === 'richHtml').at(-1);
  assert.match(commit.html, /First line<br>Final typed words<br>/);
  assert.ok(bridge.messages.some(message => message.type === 'richHtml' && !/<div|<p\b/i.test(message.html)));
});

test('paragraph commits normalize browser DIV blocks in the live DOM', () => {
  const paragraph = new TestElement('p');
  const firstLine = new TestElement('div');
  firstLine.appendChild(new TestText('First line'));
  const secondLine = new TestElement('div');
  secondLine.appendChild(new TestText('last typed word'));
  paragraph.appendChild(firstLine);paragraph.appendChild(secondLine);
  const bridge = createBridgeHarness(paragraph);
  bridge.hooks.beginEdit(paragraph, false);
  bridge.messages.length = 0;
  bridge.windowListeners.message({ source: bridge.parent, data: { __studioFlush: true, requestId: 'normalize-flush' } });
  assert.deepEqual(paragraph.children.map(child => child.tagName), ['BR']);
  const flushCommit = bridge.messages.findIndex(message => message.type === 'richHtml');
  const flushAck = bridge.messages.findIndex(message => message.type === 'flushAck');
  assert.ok(flushAck > flushCommit);
  assert.equal(bridge.hooks.state().editing, paragraph, 'flush keeps the normalized root active');
  const commit = bridge.messages.filter(message => message.type === 'richHtml').at(-1);
  assert.match(commit.html, /First line<br>last typed word/);
  assert.doesNotMatch(commit.html, /<\/?(?:div|p)\b/i);

  const lateBlock = new TestElement('div');
  lateBlock.appendChild(new TestText('exit fallback'));
  paragraph.appendChild(lateBlock);
  bridge.hooks.run('exit');
  assert.ok(paragraph.children.every(child => child.tagName === 'BR'));
  assert.match(bridge.messages.filter(message => message.type === 'richHtml').at(-1).html, /exit fallback/);
});

test('sanitizer rejects unsafe URLs, event handlers, and resource-loading styles', () => {
  const unsafeCss = String.raw`<a href="jav&#x61;script:alert(1)" onclick="x()">link</a><span style="color:red;background-image:u\72l(https://bad.test/x);font-weight:700;cursor:e\78pression(alert(1))">text</span>`;
  const safe = design.sanitizeRichHtml({}, unsafeCss);
  assert.doesNotMatch(safe, /javascript|onclick|url\s*\(|expression\s*\(/i);
  assert.match(safe, /<a>link<\/a>/);
  assert.match(safe, /font-weight:700/);
});

test('sanitizer preserves existing IDs and safe layout/appearance styles', () => {
  const safe = design.sanitizeRichHtml({}, '<span id="brand-copy" class="brand" style="padding:8px;border:1px solid #123456;color:#123456;opacity:.8;background-image:url(https://unsafe.test/a)">Text</span>');
  assert.match(safe, /id="brand-copy"/);
  assert.match(safe, /class="brand"/);
  assert.match(safe, /padding:8px/);
  assert.match(safe, /border:1px solid #123456/);
  assert.match(safe, /opacity:\.8/);
  assert.doesNotMatch(safe, /background-image|unsafe\.test/);
});

test('format painter retains appearance and omits geometry, animation, and asset URLs', () => {
  assert.deepEqual(design.formatPainterStyles({
    color: '#123456', fontFamily: 'Inter', fontSize: '22px', fontWeight: '700',
    width: '700px', left: '12px', position: 'absolute', gap: '20px',
    animationName: 'fade', backgroundImage: 'url(assets/bg.png)', 'box-shadow': '0 2px #000',
  }), {
    color: '#123456', 'font-family': 'Inter', 'font-size': '22px', 'font-weight': '700',
    'box-shadow': '0 2px #000',
  });
});

test('rich text element guard allows mixed inline content and refuses embedded media', () => {
  const element = (tagName, children = [], attrs = {}, className = '') => ({
    tagName: tagName.toUpperCase(),
    textContent: 'Visible text',
    children,
    attributes: attrs,
    classList: { contains: name => className.split(/\s+/).includes(name) },
    hasAttribute: name => Object.hasOwn(attrs, name),
    getAttribute: name => attrs[name] || null,
    parentElement: null,
  });
  const span = element('span');
  assert.equal(design.isRichTextElement(element('H2', [span])), true);
  assert.equal(design.isRichTextElement(element('DIV', [element('DIV')])), true, 'text-only browser-generated block divs remain editable');
  assert.equal(design.isRichTextElement(element('DIV', [element('DIV')], { class: 'grid' }, 'grid')), false, 'actual layout roots are excluded');
  assert.equal(design.isRichTextElement(element('DIV', [element('table')])), false);
  assert.equal(design.isRichTextElement(element('section')), false);
  assert.equal(design.isRichTextElement(element('div', [], { 'data-slide': '' })), false);
  assert.equal(design.isRichTextElement(element('div', [], {}, 'slide')), false);
  const li = element('li');
  const list = element('ul', [li]);
  li.parentElement = list;
  assert.equal(design.isRichTextElement(list), true, 'real list structures remain editable');
  assert.equal(design.isRichTextElement(element('div', [list])), true, 'validated nested lists remain inside editable text blocks');
  assert.equal(design.isRichTextElement(element('IMG')), false);
  assert.equal(design.isRichTextElement(null), false);
});

test('semantic text containers use identical source and live editing guards',()=>{
  for(const tag of ['td','th','button','label','figcaption','dt','dd','summary','small','strong','code']){
    const root=new TestElement(tag);
    const span=new TestElement('span');span.appendChild(new TestText('Editable copy'));
    root.appendChild(span);
    const bridge=createBridgeHarness(root);
    assert.equal(design.isRichTextElement(root),true,tag);
    assert.equal(bridge.hooks.isRich(root),true,`${tag} live`);
  }
});
test('double-click edits the clicked formatted run without flattening its paragraph',()=>{
  const root=new TestElement('section');
  const paragraph=new TestElement('p'),strong=new TestElement('strong');
  strong.appendChild(new TestText('Nested copy'));paragraph.appendChild(strong);root.appendChild(paragraph);
  const bridge=createBridgeHarness(root);
  bridge.documentListeners.dblclick({target:strong,preventDefault(){},stopImmediatePropagation(){}});
  assert.equal(bridge.hooks.state().editing,strong);
  assert.equal(bridge.hooks.state().target,strong);
  assert.equal(strong.contentEditable,'true');
  assert.equal(paragraph.childNodes[0],strong);
});
test('inline-flex text is editable but explicit grid roots and media remain protected',()=>{
  const root=new TestElement('div',{class:'row',style:'display:flex'});
  const span=new TestElement('span',{style:'display:inline-flex'});span.appendChild(new TestText('Flex copy'));root.appendChild(span);
  const bridge=createBridgeHarness(root);
  assert.equal(design.isRichTextElement(root),true);
  assert.equal(bridge.hooks.isRich(root),true);
  root.setAttribute('data-grid','true');
  assert.equal(design.isRichTextElement(root),false);
  assert.equal(bridge.hooks.isRich(root),false);
  root._attrs.delete('data-grid');
  root.appendChild(new TestElement('img'));
  assert.equal(design.isRichTextElement(root),false);
  assert.equal(bridge.hooks.isRich(root),false);
});
test('table cells edit their text without replacing the cell structure',()=>{
  const cell=new TestElement('td',{class:'price'});cell.appendChild(new TestText('100'));
  const bridge=createBridgeHarness(cell);
  bridge.documentListeners.dblclick({target:cell,preventDefault(){},stopImmediatePropagation(){}});
  assert.equal(bridge.hooks.state().editing,cell);
  assert.throws(()=>design.transformRichTextStructure({createElement:tag=>new TestElement(tag)},cell,{type:'block',tag:'p'}),/structure/);
  assert.equal(cell.tagName,'TD');
});
test('double-click refuses text locked by the author',()=>{
  const root=new TestElement('p',{'data-studio-locked':'true'});root.appendChild(new TestText('Protected'));
  const bridge=createBridgeHarness(root);
  bridge.documentListeners.dblclick({target:root,preventDefault(){},stopImmediatePropagation(){}});
  assert.equal(bridge.hooks.state().editing,null);
});
test('clearing a table-cell editor does not make subsequent typing unsavable',()=>{
  const cell=new TestElement('td');const text=new TestText('Clear this');cell.appendChild(text);
  const bridge=createBridgeHarness(cell);
  bridge.hooks.beginEdit(cell,true);
  text.nodeValue='';
  assert.equal(bridge.hooks.isRich(cell),true);
  assert.equal(design.isRichTextElement(cell),false);
  assert.equal(design.isRichTextElement(cell,true),true);
  cell.appendChild(new TestElement('svg'));
  assert.equal(design.isRichTextElement(cell,true),false,'empty mode cannot bypass media protection');
});
test('spaces in button text bypass native button activation',()=>{
  const root=new TestElement('button');root.appendChild(new TestText('Button'));
  const closest=root.closest.bind(root);
  root.closest=selector=>selector==='button,summary'?root:closest(selector);
  const bridge=createBridgeHarness(root),calls=[];
  bridge.document.execCommand=(...args)=>{calls.push(args);return true;};
  bridge.hooks.beginEdit(root,true);
  let prevented=false,stopped=false;
  bridge.documentListeners.keydown({target:root,key:' ',preventDefault(){prevented=true;},stopImmediatePropagation(){stopped=true;}});
  assert.equal(prevented,true);
  assert.equal(stopped,true);
  assert.deepEqual(calls,[['insertText',false,' ']]);
});
test('semantic inline markup survives rich-text sanitization',()=>{
  assert.match(design.sanitizeRichHtml({},'<kbd class="key">Ctrl</kbd> <abbr title="Title">ABC</abbr>'),/<kbd/);
  assert.match(design.sanitizeRichHtml({},'<kbd>Ctrl</kbd> <abbr>ABC</abbr>'),/<abbr/);
});
function segmentHarness(){
  const {textSegmentBridge}=loadTS('../src/studio/textSegmentBridge.ts');
  const root=new TestElement('p'),icon=new TestElement('svg'),text=new TestText(' Caption ');
  root.appendChild(icon);root.appendChild(text);
  const replace=function(next){this.parentNode.replaceChild(next,this);};
  text.replaceWith=replace;
  const listeners={},messages=[];
  const doc={
    addEventListener:(name,fn)=>{listeners[name]=fn;},
    caretRangeFromPoint:()=>({startContainer:text}),
    createElement:tag=>{
      const el=new TestElement(tag);el.style={};el.replaceWith=replace;
      Object.defineProperty(el,'textContent',{get:()=>el.childNodes.map(node=>node.textContent).join(''),
        set:value=>{el.childNodes=[];el.appendChild(new TestText(value));}});
      return el;
    },
    createRange:()=>({selectNodeContents(){}}),
  };
  const context=vm.createContext({document:doc,window:{getSelection:()=>({removeAllRanges(){},addRange(){}})},
    isSlide:()=>false,designIsLocked:()=>false,contentElement:()=>true,NON_TEXT_TAGS:[],
    getPath:()=>[0],select:()=>{},post:(type,data)=>messages.push({type,...data})});
  vm.runInContext(textSegmentBridge(),context);
  listeners.dblclick({target:root,clientX:10,clientY:10,preventDefault(){},stopImmediatePropagation(){}});
  return {root,icon,text,span:root.childNodes[1],listeners,messages,flush:()=>vm.runInContext('flushTextSegment()',context)};
}
test('direct text beside an icon commits only the text node and removes the temporary editor',()=>{
  const h=segmentHarness();
  h.span.textContent='Revised caption';h.listeners.input({target:h.span});
  assert.equal(h.messages[0].type,'textSegment');
  assert.equal(h.messages[0].index,1);
  assert.equal(h.messages[0].text,'Revised caption');
  h.flush();
  assert.equal(h.root.childNodes[0],h.icon);
  assert.equal(h.root.childNodes[1],h.text);
  assert.equal(h.text.textContent,' Revised caption ');
  assert.equal(h.root.childNodes.length,2);
});
test('flush saves the final direct-text value even without an input event',()=>{
  const h=segmentHarness();
  h.span.textContent='Export pending caption';
  h.flush();
  assert.equal(h.messages.at(-1).text,'Export pending caption');
  assert.equal(h.root.childNodes[1],h.text);
  assert.equal(h.root.childNodes[0],h.icon);
});
test('source structure helpers round-trip roots and reject locked source elements', () => {
  const doc = { createElement: tag => new TestElement(tag) };
  const parent = new TestElement('div');
  const paragraph = new TestElement('p', { id: 'copy', class: 'headline', 'data-source': 'keep' });
  paragraph.appendChild(new TestText('Source headline'));
  parent.appendChild(paragraph);

  let result = design.transformRichTextStructure(doc, paragraph, { type: 'list', tag: 'ul' });
  assert.equal(result.tagName, 'UL');
  assert.equal(result.getAttribute('id'), 'copy');
  assert.equal(result.children[0].tagName, 'LI');
  assert.equal(result.children[0].textContent, 'Source headline');

  result = design.transformRichTextStructure(doc, result, { type: 'unlist' });
  assert.equal(result.tagName, 'P');
  assert.equal(result.getAttribute('data-source'), 'keep');
  assert.equal(result.textContent, 'Source headline');

  result = design.transformRichTextStructure(doc, result, { type: 'block', tag: 'h2' });
  assert.equal(result.tagName, 'H2');
  assert.equal(result.getAttribute('id'), 'copy');

  const multiList = new TestElement('ol', { id: 'items' });
  for (const text of ['First item', 'Second item']) {
    const item = new TestElement('li');
    item.appendChild(new TestText(text));
    multiList.appendChild(item);
  }
  parent.appendChild(multiList);
  const container = design.transformRichTextStructure(doc, multiList, { type: 'unlist' });
  assert.equal(container.tagName, 'DIV');
  assert.equal(container.children.length, 2);
  assert.deepEqual(container.children.map(child => child.tagName), ['P', 'P']);
  assert.deepEqual(container.children.map(child => child.textContent), ['First item', 'Second item']);
  assert.throws(() => design.transformRichTextStructure(doc, container, { type: 'block', tag: 'p' }), /valid inline content/);

  const lockedParent = new TestElement('div', { 'data-studio-locked': 'true' });
  const locked = new TestElement('p');
  locked.appendChild(new TestText('Locked text'));
  lockedParent.appendChild(locked);
  assert.throws(() => design.transformRichTextStructure(doc, locked, { type: 'list', tag: 'ul' }), /locked/);
});

test('bridge edits multiline text blocks and root headings while preserving target, attrs, and range', () => {
  const root = new TestElement('div', { id: 'copy-root', class: 'copy-root', 'data-copy': 'preserve' });
  const generatedLine = new TestElement('div');
  generatedLine.appendChild(new TestText('first line'));
  root.appendChild(generatedLine);
  const bridge = createBridgeHarness(root);
  assert.equal(bridge.hooks.isRich(root), true, 'browser Enter DIVs remain recursively text-editable');
  bridge.hooks.beginEdit(root, false);
  bridge.hooks.run('block:h2');
  assert.equal(root.children[0].tagName, 'H2');
  assert.equal(bridge.hooks.isRich(root), true);

  const heading = new TestElement('p', { id: 'source-id', class: 'source-copy', 'data-kind': 'headline', style: 'padding:6px' });
  heading.appendChild(new TestText('Root title'));
  const rootBridge = createBridgeHarness(heading);
  rootBridge.hooks.beginEdit(heading, false);
  rootBridge.hooks.run('block:h1');
  const state = rootBridge.hooks.state();
  assert.equal(state.editing.tagName, 'H1');
  assert.equal(state.target, state.editing);
  assert.equal(state.editing.getAttribute('id'), 'source-id');
  assert.equal(state.editing.getAttribute('data-kind'), 'headline');
  assert.equal(state.savedRange.startContainer, rootBridge.text);
  assert.equal(rootBridge.messages.find(message => message.type === 'richHtml').tag, 'h1');
});

test('bridge transforms an editing root paragraph into a list and flushes before ack without exiting', () => {
  const paragraph = new TestElement('p', { id: 'list-root', class: 'copy', 'data-note': 'keep', style: 'padding:4px' });
  paragraph.appendChild(new TestText('List item'));
  const bridge = createBridgeHarness(paragraph);
  bridge.hooks.beginEdit(paragraph, false);
  bridge.hooks.run('list:ul');
  const state = bridge.hooks.state();
  assert.equal(state.editing.tagName, 'UL');
  assert.equal(state.target, state.editing);
  assert.equal(state.editing.children[0].tagName, 'LI');
  assert.equal(state.editing.children[0].textContent, 'List item');
  assert.equal(state.editing.getAttribute('id'), 'list-root');
  assert.equal(state.editing.getAttribute('data-note'), 'keep');
  assert.equal(state.savedRange.startContainer, bridge.text);
  assert.equal(bridge.messages.find(message => message.type === 'richHtml').tag, 'ul');

  bridge.messages.length = 0;
  bridge.windowListeners.message({ source: bridge.parent, data: { __studioFlush: true, requestId: 'export-1' } });
  const sourceCommit = bridge.messages.findIndex(message => message.type === 'richHtml');
  const ack = bridge.messages.findIndex(message => message.type === 'flushAck');
  assert.ok(sourceCommit >= 0 && ack > sourceCommit, 'flush acknowledgement follows the source commit');
  assert.equal(bridge.messages[ack].requestId, 'export-1');
  assert.equal(bridge.hooks.state().editing, state.editing, 'flushing leaves rich-text edit mode active');
});

test('root paragraph list/unlist replaces the edit target and commits both source tags', () => {
  const paragraph = new TestElement('p', { id: 'roundtrip', class: 'copy', 'data-note': 'preserve' });
  paragraph.appendChild(new TestText('Round trip'));
  const bridge = createBridgeHarness(paragraph);
  bridge.selection.range = new TestRange(paragraph, 0, paragraph, paragraph.childNodes.length);
  bridge.hooks.beginEdit(paragraph, false);
  bridge.hooks.run('list:ul');
  const list = bridge.hooks.state().editing;
  assert.equal(list.tagName, 'UL');
  assert.equal(bridge.hooks.state().savedRange.startContainer, list.children[0]);
  bridge.hooks.run('list:none');
  const state = bridge.hooks.state();
  assert.equal(state.editing.tagName, 'P');
  assert.equal(state.target, state.editing);
  assert.equal(state.editing.getAttribute('id'), 'roundtrip');
  assert.equal(state.editing.getAttribute('data-note'), 'preserve');
  assert.equal(state.editing.textContent, 'Round trip');
  assert.equal(state.savedRange.startContainer, state.editing);
  assert.deepEqual(bridge.messages.filter(message => message.type === 'richHtml').map(message => message.tag), ['ul', 'p']);
});

test('block, list, and unlist commands select the root automatically when no range exists', () => {
  const headingSource = new TestElement('p');
  headingSource.appendChild(new TestText('Root heading'));
  const headingBridge = createBridgeHarness(headingSource);
  headingBridge.selection.range = null;
  headingBridge.hooks.run('block:h2');
  assert.equal(headingBridge.hooks.state().editing.tagName, 'H2');
  assert.equal(headingBridge.messages.filter(message => message.type === 'richHtml').at(-1).tag, 'h2');

  const paragraph = new TestElement('p');
  paragraph.appendChild(new TestText('Automatic list'));
  const bridge = createBridgeHarness(paragraph);
  bridge.selection.range = null;
  bridge.hooks.run('list:ul');
  assert.equal(bridge.hooks.state().editing.tagName, 'UL');
  assert.ok(bridge.messages.some(message => message.type === 'richHtml' && message.tag === 'ul'));

  bridge.selection.range = null;
  bridge.hooks.run('exit');
  bridge.hooks.run('list:none');
  assert.equal(bridge.hooks.state().editing.tagName, 'P');
  assert.equal(bridge.hooks.state().target, bridge.hooks.state().editing);
  assert.equal(bridge.messages.filter(message => message.type === 'richHtml').at(-1).tag, 'p');
});

test('plain-text paste maps newlines to BRs within an editing paragraph', () => {
  const paragraph = new TestElement('p');
  paragraph.appendChild(new TestText('existing'));
  const bridge = createBridgeHarness(paragraph);
  bridge.hooks.beginEdit(paragraph, false);
  bridge.selection.range = new TestRange(paragraph, paragraph.childNodes.length);
  bridge.documentListeners.paste({
    target: paragraph,
    clipboardData: { getData: type => type === 'text/plain' ? 'line one\nline two' : '' },
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  assert.deepEqual(paragraph.children.map(child => child.tagName), ['BR']);
  const commit = bridge.messages.filter(message => message.type === 'richHtml').at(-1);
  assert.match(commit.html, /line one<br>line two/);
});

test('nested paragraph list remains text-editable through typing, input commit, and flush', () => {
  const root = new TestElement('div');
  const paragraph = new TestElement('p');
  paragraph.appendChild(new TestText('Nested line'));
  root.appendChild(paragraph);
  const bridge = createBridgeHarness(root);
  bridge.hooks.beginEdit(root, false);
  bridge.hooks.run('list:ol');
  assert.equal(bridge.hooks.isRich(root), true, 'validated nested list structures remain editable');
  const listItem = root.children[0].children[0];
  listItem.appendChild(new TestText(' typed'));
  bridge.documentListeners.input({ target: root });
  const commit = bridge.messages.filter(message => message.type === 'richHtml').at(-1);
  assert.match(commit.html, /Nested line typed/);
  bridge.messages.length = 0;
  bridge.windowListeners.message({ source: bridge.parent, data: { __studioFlush: true, requestId: 'nested-export' } });
  assert.ok(bridge.messages.findIndex(message => message.type === 'richHtml') < bridge.messages.findIndex(message => message.type === 'flushAck'));
});

test('rich text bridge is valid standalone JavaScript and includes range-safe editing hooks', () => {
  const source = richTextBridgeSource();
  assert.doesNotThrow(() => new vm.Script(source));
  assert.match(source, /__studioDesignCommand/);
  assert.match(source, /stopImmediatePropagation/);
  assert.match(source, /text\/plain/);
  assert.match(source, /richHtml/);
  assert.match(source, /contentEditable='true'/);
  assert.match(source, /'bold'|'italic'|'underline'/);
  assert.match(source, /beforeinput[\s\S]*?insertParagraph/);
  assert.match(source, /lineBreak=document\.createElement\('br'\)/);
  assert.match(source, /document\.addEventListener\('input'[\s\S]*?commit\(\)/);
  assert.doesNotMatch(source, /setTimeout|commitTimer/, 'source commits must not wait for a typing debounce');
});