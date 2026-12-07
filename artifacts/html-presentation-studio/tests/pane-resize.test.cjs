const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const moduleResult={exports:{}};
const source=fs.readFileSync('artifacts/html-presentation-studio/src/studio/usePaneResize.ts','utf8');
new Function('require','exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(
  ()=>({}),moduleResult.exports);
const {fitPaneWidths,readPaneSizes}=moduleResult.exports;
test('pane preferences validate and clamp stored values',()=>{
  assert.deepEqual(readPaneSizes(null),{left:242,right:280,design:360});
  assert.deepEqual(readPaneSizes('invalid'),{left:242,right:280,design:360});
  assert.deepEqual(readPaneSizes('null'),{left:242,right:280,design:360});
  assert.deepEqual(readPaneSizes('{"left":999,"right":-50,"design":"large"}'),{left:460,right:240,design:360});
});
test('both panes retain their requested size when canvas has room',()=>{
  assert.deepEqual(fitPaneWidths(350,400,1400),{left:350,right:400});
});
test('narrow desktop bounds both panes while preserving the canvas',()=>{
  const widths=fitPaneWidths(460,520,901);
  assert.ok(widths.left>=180&&widths.right>=240);
  assert.ok(widths.left+widths.right<=542);
});
test('repeated viewport resizing does not mutate remembered preferences',()=>{
  const saved={left:420,right:500};
  fitPaneWidths(saved.left,saved.right,920);
  assert.deepEqual(fitPaneWidths(saved.left,saved.right,1600),saved);
});
test('sidebar separates virtual deck paths, defaults to Slides, and has safe media controls',()=>{
  const sidebar=fs.readFileSync('artifacts/html-presentation-studio/src/studio/ProjectSidebar.tsx','utf8');
  assert.match(sidebar,/useState<Tab>\('slides'\)/);
  assert.match(sidebar,/p\.split\('::'\)\[0\]/);
  assert.match(sidebar,/role="tablist"/);
  assert.match(sidebar,/role="tabpanel"/);
  assert.match(sidebar,/studio\.insertAsset\(f\.path\)/);
  assert.match(sidebar,/<video src=\{url\} controls/);
  assert.match(sidebar,/<audio src=\{url\} controls/);
  assert.doesNotMatch(sidebar,/autoPlay/);
});
test('media previews revoke blob URLs and render executable files only as text',()=>{
  const preview=fs.readFileSync('artifacts/html-presentation-studio/src/studio/AssetPreview.tsx','utf8');
  assert.match(preview,/URL\.revokeObjectURL\(u\)/);
  assert.match(preview,/file\.blob\.slice\(0, MAX_TEXT\)\.text\(\)/);
  assert.doesNotMatch(preview,/dangerouslySetInnerHTML|srcDoc=/);
});
test('resize handles support pointer capture, keyboard control, and reset without changing source',()=>{
  assert.match(source,/setPointerCapture/);
  assert.match(source,/ArrowLeft.*ArrowRight.*Home.*End/);
  assert.match(source,/onDoubleClick/);
  assert.doesNotMatch(source,/editFile|commit\(|setHistory/);
});