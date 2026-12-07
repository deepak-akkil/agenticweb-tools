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

const {
  canEditText,
  directTextSegments,
  replaceTextSegment,
  NON_TEXT_TAGS,
  TEXT_SEGMENT_RUNTIME,
} = loadTS('../src/studio/textEditing.ts');

const bridgeRuntime = vm.runInNewContext(
  `${TEXT_SEGMENT_RUNTIME}; ({ directTextSegments, replaceTextSegment });`,
  { NON_TEXT_TAGS },
);

function textNode(text) {
  return { nodeType: 3, textContent: text };
}

function fakeElement(tagName, childNodes = [], attributes = {}) {
  const attributeMap = new Map(Object.entries(attributes));
  return {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    childNodes,
    attributes: attributeMap,
    style: { cssText: attributes.style || '' },
    get childElementCount() {
      return this.childNodes.filter((node) => node.nodeType === 1).length;
    },
    getAttribute(name) {
      return attributeMap.has(name) ? attributeMap.get(name) : null;
    },
  };
}

function mixedTextFixture() {
  const fabText = textNode('Fab');
  const span = fakeElement('span', [fabText], {
    class: 'fab-label',
    style: 'font-weight: 700; color: #123456',
  });
  const semiconductor = textNode('Semiconductor ');
  const simulator = textNode(' Simulator');
  const heading = fakeElement('h1', [semiconductor, span, simulator]);
  return { heading, semiconductor, span, fabText, simulator };
}

function normalizedSegments(element, getSegments) {
  return Array.from(getSegments(element), ({ index, text }) => ({ index, text }));
}

function runMixedTextContract({ getSegments, replaceSegment, checkCanEditText }) {
  const { heading, semiconductor, span, fabText, simulator } = mixedTextFixture();
  const originalNodes = [...heading.childNodes];
  const originalAttributes = [...span.attributes];
  const originalStyle = { ...span.style };
  const spanChildren = [...span.childNodes];

  assert.equal(heading.childElementCount, 1);
  if (checkCanEditText) {
    assert.equal(checkCanEditText(heading), false, 'a parent with an element child is not editable as a whole');
    assert.equal(checkCanEditText(span), true, 'a leaf span remains editable');
  }
  assert.deepEqual(normalizedSegments(heading, getSegments), [
    { index: 0, text: 'Semiconductor' },
    { index: 2, text: 'Simulator' },
  ]);

  assert.equal(replaceSegment(heading, 0, 'Chipmaker'), true);
  assert.equal(replaceSegment(heading, 2, 'Builder'), true);
  assert.equal(semiconductor.textContent, 'Chipmaker ');
  assert.equal(simulator.textContent, ' Builder');
  assert.equal(heading.childNodes.length, 3);
  assert.equal(heading.childNodes[1], span);
  assert.deepEqual([...span.attributes], originalAttributes);
  assert.deepEqual(span.style, originalStyle);
  assert.deepEqual(span.childNodes, spanChildren);
  assert.equal(fabText.textContent, 'Fab');

  // Repeated live updates keep the original single whitespace boundary.
  assert.equal(replaceSegment(heading, 0, 'Semiconductor Systems'), true);
  assert.equal(replaceSegment(heading, 0, 'Semiconductor Systems Intl'), true);
  assert.equal(replaceSegment(heading, 2, 'Simulator Platform'), true);
  assert.equal(replaceSegment(heading, 2, 'Simulator Platform Pro'), true);
  assert.equal(semiconductor.textContent, 'Semiconductor Systems Intl ');
  assert.equal(simulator.textContent, ' Simulator Platform Pro');
  assert.deepEqual(normalizedSegments(heading, getSegments), [
    { index: 0, text: 'Semiconductor Systems Intl' },
    { index: 2, text: 'Simulator Platform Pro' },
  ]);
  assert.deepEqual(heading.childNodes, originalNodes);
  assert.deepEqual([...span.attributes], originalAttributes);
  assert.deepEqual(span.style, originalStyle);
  assert.deepEqual(span.childNodes, spanChildren);

  assert.equal(replaceSegment(heading, -1, 'invalid'), false);
  assert.equal(replaceSegment(heading, 99, 'invalid'), false);
  assert.equal(replaceSegment(heading, 0.5, 'invalid'), false);
  assert.equal(replaceSegment(heading, 1, 'cannot replace an element'), false);
  const script = fakeElement('script', [textNode('const unsafe = true;')]);
  assert.equal(replaceSegment(script, 0, 'changed'), false);
  assert.deepEqual(normalizedSegments(script, getSegments), []);

  // Clearing keeps each text node (and its whitespace boundary) in place.
  assert.equal(replaceSegment(heading, 0, ''), true);
  assert.equal(semiconductor.textContent, ' ');
  assert.deepEqual(normalizedSegments(heading, getSegments), [
    { index: 2, text: 'Simulator Platform Pro' },
  ]);
  assert.equal(replaceSegment(heading, 2, ''), true);
  assert.equal(simulator.textContent, ' ');
  assert.deepEqual(normalizedSegments(heading, getSegments), []);
  assert.equal(heading.childNodes.length, 3);
  assert.equal(heading.childNodes[0], semiconductor);
  assert.equal(heading.childNodes[1], span);
  assert.equal(heading.childNodes[2], simulator);
  assert.equal(span.childNodes[0], fabText);

  // Existing imported elements, including nested descendants, are untouched.
  const left = textNode('Before ');
  const br = fakeElement('br');
  const emText = textNode('emphasis');
  const em = fakeElement('em', [emText], { class: 'imported-em' });
  const linkText = textNode('link');
  const link = fakeElement('a', [linkText], {
    class: 'imported-link',
    href: 'https://example.test/',
  });
  const right = textNode(' after');
  const imported = fakeElement('h1', [left, br, em, link, right]);
  const importedNodes = [...imported.childNodes];
  const importedChildren = [[], [...em.childNodes], [...link.childNodes]];
  const importedAttributes = [[], [...em.attributes], [...link.attributes]];
  assert.equal(replaceSegment(imported, 0, 'Revised'), true);
  assert.equal(replaceSegment(imported, 4, 'content'), true);
  assert.equal(left.textContent, 'Revised ');
  assert.equal(right.textContent, ' content');
  assert.deepEqual(imported.childNodes, importedNodes);
  assert.deepEqual(br.childNodes, importedChildren[0]);
  assert.deepEqual(em.childNodes, importedChildren[1]);
  assert.deepEqual(link.childNodes, importedChildren[2]);
  assert.deepEqual([...em.attributes], importedAttributes[1]);
  assert.deepEqual([...link.attributes], importedAttributes[2]);
  assert.equal(em.childNodes[0], emText);
  assert.equal(link.childNodes[0], linkText);
  assert.equal(emText.textContent, 'emphasis');
  assert.equal(linkText.textContent, 'link');

  // Text-node assignment must keep HTML-looking input as literal text.
  const htmlLooking = '<img src=x onerror=alert(1)>';
  const htmlFixture = mixedTextFixture();
  assert.equal(replaceSegment(htmlFixture.heading, 0, htmlLooking), true);
  assert.equal(htmlFixture.semiconductor.textContent, `${htmlLooking} `);
  assert.equal(htmlFixture.heading.childNodes.length, 3);
  assert.equal(htmlFixture.heading.childNodes[0], htmlFixture.semiconductor);
  assert.equal(htmlFixture.heading.childElementCount, 1);
  assert.equal(htmlFixture.heading.childNodes[1], htmlFixture.span);
}

test('mixed text segments work through the shared TypeScript helpers', () => {
  runMixedTextContract({
    getSegments: directTextSegments,
    replaceSegment: replaceTextSegment,
    checkCanEditText: canEditText,
  });
});

test('mixed text segments work through the bridge VM runtime', () => {
  runMixedTextContract({
    getSegments: bridgeRuntime.directTextSegments,
    replaceSegment: bridgeRuntime.replaceTextSegment,
  });
});