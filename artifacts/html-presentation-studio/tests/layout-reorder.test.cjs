const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/studio/layoutReorder.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', compiled)(require, loaded, loaded.exports);
const { getReorderTargets, reorderLayout } = loaded.exports;

class MockElement {
  constructor(tagName, ownerDocument, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
    this._children = [];
    this.attributes = new Map(Object.entries(attrs).map(([key, value]) => [key, String(value)]));
    this.style = { display: '', visibility: '', position: '', order: '', flexDirection: '' };
    this.id = attrs.id || '';
  }
  get children() {
    const children = this._children.slice();
    children.item = index => children[index] || null;
    return children;
  }
  get nextSibling() {
    if (!this.parentElement) return null;
    const siblings = this.parentElement._children;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      this._children.push(node);
      node.parentElement = this;
    }
  }
  insertBefore(node, reference) {
    node.remove();
    const index = reference ? this._children.indexOf(reference) : this._children.length;
    if (index < 0) throw new Error('Reference node is not a child');
    this._children.splice(index, 0, node);
    node.parentElement = this;
    return node;
  }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement._children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  hasAttribute(name) { return this.attributes.has(name); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }
  contains(other) {
    for (let current = other; current; current = current.parentElement) if (current === this) return true;
    return false;
  }
}

function makeDocument() {
  const doc = {
    createElement(tagName, attrs) { return new MockElement(tagName, doc, attrs); },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.append(doc.body);
  return doc;
}

function withComputedStyle(callback) {
  const previous = global.getComputedStyle;
  global.getComputedStyle = element => ({
    display: element.style.display || 'block',
    visibility: element.style.visibility || 'visible',
    position: element.style.position || 'static',
    order: element.style.order || '0',
    flexDirection: element.style.flexDirection || 'row',
    gridColumnStart: element.style.gridColumnStart || 'auto',
    gridColumnEnd: element.style.gridColumnEnd || 'auto',
    gridRowStart: element.style.gridRowStart || 'auto',
    gridRowEnd: element.style.gridRowEnd || 'auto',
  });
  try { return callback(); } finally {
    if (previous === undefined) delete global.getComputedStyle;
    else global.getComputedStyle = previous;
  }
}

function children(parent) { return parent._children; }

test('nested text discovers its nearest meaningful grid item, not the leaf element', () => {
  const doc = makeDocument();
  const root = doc.createElement('section');
  const grid = doc.createElement('div');
  grid.style.display = 'grid';
  const firstCard = doc.createElement('article');
  const text = doc.createElement('span');
  const helper = doc.createElement('div', { 'data-studio-outline': '' });
  const script = doc.createElement('script');
  const secondCard = doc.createElement('article');
  doc.body.append(root);
  root.append(grid);
  grid.append(firstCard, helper, script, secondCard);
  firstCard.append(text);

  const [target] = withComputedStyle(() => getReorderTargets(text, root));
  assert.equal(target.kind, 'item');
  assert.equal(target.label, 'Grid item');
  assert.deepEqual(target.path, [0, 0, 0]);
  assert.equal(target.before, false);
  assert.equal(target.after, true);
});

test('section ordering targets the section itself and excludes hidden inactive siblings', () => {
  const doc = makeDocument();
  const root = doc.createElement('main');
  const group = doc.createElement('div');
  const first = doc.createElement('section');
  const inactive = doc.createElement('section');
  const last = doc.createElement('section');
  const text = doc.createElement('p');
  doc.body.append(root);
  root.append(group);
  group.append(first, inactive, last);
  inactive.style.display = 'none';
  first.append(text);

  const [target] = withComputedStyle(() => getReorderTargets(text, root));
  assert.equal(target.label, 'Section');
  assert.deepEqual(target.path, [0, 0, 0]);
  assert.equal(target.before, false);
  assert.equal(target.after, true);
});

test('table rows move both directions within their row group and respect boundaries', () => {
  const doc = makeDocument();
  const root = doc.createElement('section');
  const table = doc.createElement('table');
  const body = doc.createElement('tbody');
  const rows = [0, 1, 2].map(() => doc.createElement('tr'));
  const cells = rows.map(() => doc.createElement('td'));
  doc.body.append(root);
  root.append(table);
  table.append(body);
  body.append(...rows);
  rows.forEach((row, index) => row.append(cells[index]));

  const targets = getReorderTargets(cells[1], root);
  const rowTarget = targets.find(target => target.kind === 'row');
  assert.deepEqual(rowTarget.path, [0, 0, 0, 1]);
  assert.equal(rowTarget.before, true);
  assert.equal(rowTarget.after, true);
  assert.deepEqual(reorderLayout(doc, rowTarget.path, 'row', -1), { changed: true });
  assert.deepEqual(children(body), [rows[1], rows[0], rows[2]]);
  const movedRowTarget = getReorderTargets(cells[1], root).find(target => target.kind === 'row');
  assert.deepEqual(reorderLayout(doc, movedRowTarget.path, 'row', 1), { changed: true });
  assert.deepEqual(children(body), [rows[0], rows[1], rows[2]]);
  const centeredRowTarget = getReorderTargets(cells[1], root).find(target => target.kind === 'row');
  assert.deepEqual(reorderLayout(doc, centeredRowTarget.path, 'row', -1), { changed: true });
  const boundaryRowTarget = getReorderTargets(cells[1], root).find(target => target.kind === 'row');
  assert.deepEqual(reorderLayout(doc, boundaryRowTarget.path, 'row', -1), { changed: false });
  assert.deepEqual(children(body), [rows[1], rows[0], rows[2]]);
});

test('column reordering moves matching headers, body cells, and simple colgroup columns', () => {
  const doc = makeDocument();
  const root = doc.createElement('section');
  const table = doc.createElement('table');
  const colgroup = doc.createElement('colgroup');
  const cols = [doc.createElement('col'), doc.createElement('col')];
  const head = doc.createElement('thead');
  const headerRow = doc.createElement('tr');
  const headers = [doc.createElement('th'), doc.createElement('th')];
  const body = doc.createElement('tbody');
  const row = doc.createElement('tr');
  const cells = [doc.createElement('td'), doc.createElement('td')];
  doc.body.append(root);
  root.append(table);
  table.append(colgroup, head, body);
  colgroup.append(...cols);
  head.append(headerRow);
  headerRow.append(...headers);
  body.append(row);
  row.append(...cells);

  const columnTarget = getReorderTargets(cells[0], root).find(target => target.kind === 'column');
  assert.equal(columnTarget.label, 'Column');
  assert.equal(columnTarget.before, false);
  assert.equal(columnTarget.after, true);
  const lastColumnTarget = getReorderTargets(cells[1], root).find(target => target.kind === 'column');
  assert.equal(lastColumnTarget.after, false);
  assert.deepEqual(reorderLayout(doc, lastColumnTarget.path, 'column', 1), { changed: false });
  assert.deepEqual(reorderLayout(doc, columnTarget.path, 'column', 1), { changed: true });
  assert.deepEqual(children(headerRow), [headers[1], headers[0]]);
  assert.deepEqual(children(row), [cells[1], cells[0]]);
  assert.deepEqual(children(colgroup), [cols[1], cols[0]]);
  const movedColumnTarget = getReorderTargets(cells[0], root).find(target => target.kind === 'column');
  assert.deepEqual(reorderLayout(doc, movedColumnTarget.path, 'column', -1), { changed: true });
  assert.deepEqual(children(headerRow), headers);
  assert.deepEqual(children(row), cells);
  assert.deepEqual(children(colgroup), cols);
  assert.deepEqual(reorderLayout(doc, columnTarget.path, 'column', -1), { changed: false });
});

test('rowspan row moves are explicitly rejected without changing the table', () => {
  const doc = makeDocument();
  const root = doc.createElement('section');
  const table = doc.createElement('table');
  const body = doc.createElement('tbody');
  const first = doc.createElement('tr');
  const merged = doc.createElement('td', { rowspan: '2' });
  const second = doc.createElement('tr');
  const third = doc.createElement('tr');
  const cell = doc.createElement('td');
  doc.body.append(root);
  root.append(table);
  table.append(body);
  body.append(first, second, third);
  first.append(merged);
  second.append(cell);

  const before = children(body).slice();
  const rowTarget = getReorderTargets(cell, root).find(target => target.kind === 'row');
  assert.equal(rowTarget.before, false);
  assert.equal(rowTarget.after, false);
  assert.match(rowTarget.reason, /rowspan/i);
  const result = reorderLayout(doc, rowTarget.path, 'row', 1);
  assert.equal(result.changed, false);
  assert.match(result.error, /rowspan/i);
  assert.deepEqual(children(body), before);
});

test('merged and unequal tables reject column moves without partial mutation', () => {
  for (const unequal of [false, true]) {
    const doc = makeDocument();
    const root = doc.createElement('section');
    const table = doc.createElement('table');
    const body = doc.createElement('tbody');
    const first = doc.createElement('tr');
    const second = doc.createElement('tr');
    const firstCell = doc.createElement('td', unequal ? {} : { colspan: '2' });
    const firstNeighbor = doc.createElement('td');
    const secondCell = doc.createElement('td');
    const secondNeighbor = doc.createElement('td');
    doc.body.append(root);
    root.append(table);
    table.append(body);
    body.append(first, second);
    first.append(firstCell, firstNeighbor);
    second.append(secondCell);
    if (!unequal) second.append(secondNeighbor);
    const before = [children(first).slice(), children(second).slice()];

    const columnTarget = getReorderTargets(firstCell, root).find(target => target.kind === 'column');
    assert.equal(columnTarget.before, false);
    assert.equal(columnTarget.after, false);
    assert.match(columnTarget.reason, unequal ? /unequal/i : /colspan/i);
    const result = reorderLayout(doc, columnTarget.path, 'column', 1);
    assert.equal(result.changed, false);
    assert.match(result.error, unequal ? /unequal/i : /colspan/i);
    assert.deepEqual(children(first), before[0]);
    assert.deepEqual(children(second), before[1]);
  }
});

test('unsupported CSS order constraints are reported rather than exposed as a false reorder', () => {
  const doc = makeDocument();
  const root = doc.createElement('section');
  const flex = doc.createElement('div');
  flex.style.display = 'flex';
  const item = doc.createElement('div');
  const neighbor = doc.createElement('div');
  item.style.order = '2';
  doc.body.append(root);
  root.append(flex);
  flex.append(item, neighbor);

  const [target] = withComputedStyle(() => getReorderTargets(item, root));
  assert.equal(target.before, false);
  assert.equal(target.after, false);
  assert.match(target.reason, /CSS positioning or ordering/i);
});