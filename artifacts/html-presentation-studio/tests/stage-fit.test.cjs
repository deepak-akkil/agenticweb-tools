const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file) {
  const module = { exports: {} };
  const compiled = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/studio', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', compiled)(require, module, module.exports);
  return module.exports;
}
const { stageFitSource, readStageSize } = load('stageFit.ts');

/** A tiny page: body > #viewport (fixed bar-less) > #stage > slide, with the layout numbers the shim reads. */
function page({ viewport, stage, innerWidth = 1280, innerHeight = 720, stageStyle = {}, slideStyle = {} }) {
  const body = { tagName: 'BODY', children: [], parentElement: null };
  const html = { tagName: 'HTML' };
  const make = (name, parentElement, props) => {
    const el = {
      tagName: name, children: [], parentElement, style: { applied: {}, setProperty(key, value, priority) { this.applied[key] = `${value}${priority ? ` !${priority}` : ''}`; } },
      ...props,
    };
    parentElement.children.push(el);
    return el;
  };
  const box = make('DIV', body, { id: 'viewport', offsetParent: body, rect: viewport, position: 'fixed', offsetWidth: viewport.width, offsetHeight: viewport.height });
  const canvas = make('DIV', box, { id: 'stage', offsetParent: box, rect: stage, position: 'absolute', offsetWidth: 1920, offsetHeight: 1080, ...stageStyle });
  const slide = make('SECTION', canvas, { offsetParent: canvas, rect: { left: stage.left, top: stage.top, width: 1920, height: 1080 }, position: 'absolute', ...slideStyle });
  const computed = el => ({ position: el.position || 'static', transform: el.transform || 'none', translate: 'none', scale: 'none', rotate: 'none' });
  const document = { body, documentElement: html };
  const run = scaleToFit => {
    const window = {};
    const source = stageFitSource([0, 0, 0], scaleToFit);
    new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'window', 'devicePixelRatio', source)(document, computed, innerWidth, innerHeight, window, 1);
    return window.__studioStage;
  };
  [box, canvas, slide].forEach(el => { el.getBoundingClientRect = () => ({ ...el.rect, right: el.rect.left + el.rect.width, bottom: el.rect.top + el.rect.height }); });
  return { run, canvas, slide, box };
}

const view = { left: 0, top: 0, width: 1280, height: 676 };
const centred = { left: 640, top: 338, width: 1920, height: 1080 };

test('a canvas whose corner sits on the container centre is centred at real size', () => {
  const p = page({ viewport: view, stage: centred });
  assert.deepEqual(p.run(false), { width: 1920, height: 1124 });
  assert.equal(p.canvas.style.applied.transform, 'translate(-50%,-50%) !important');
});

test('thumbnails scale the canvas into its container the way the deck script would', () => {
  const p = page({ viewport: view, stage: centred });
  p.run(true);
  const scale = Math.min(1280 / 1920, 676 / 1080);
  assert.equal(p.canvas.style.applied.transform, `translate(-50%,-50%) scale(${scale}) !important`);
});

test('a canvas that is not on the centre is left alone', () => {
  const p = page({ viewport: view, stage: { left: 0, top: 0, width: 1920, height: 1080 } });
  assert.equal(p.run(false), null);
  assert.deepEqual(p.canvas.style.applied, {});
});

test('a canvas that already has a transform is left alone', () => {
  const p = page({ viewport: view, stage: centred, stageStyle: { transform: 'matrix(1,0,0,1,-960,-540)' } });
  assert.equal(p.run(false), null);
  assert.deepEqual(p.canvas.style.applied, {});
});

test('no slide path means nothing is touched', () => {
  const window = {};
  new Function('document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'window', 'devicePixelRatio', stageFitSource(null, false))({ body: {} }, () => ({}), 1, 1, window, 1);
  assert.equal(window.__studioStage, null);
});

test('only sizes that can be a window are accepted', () => {
  assert.deepEqual(readStageSize({ width: 1920, height: 1124 }), { width: 1920, height: 1124 });
  for (const bad of [null, undefined, 'x', {}, { width: 1920 }, { width: 10, height: 1124 }, { width: 1920, height: 9000 }, { width: NaN, height: 700 }, { width: '1920', height: 1080 }]) {
    assert.equal(readStageSize(bad), null);
  }
});
