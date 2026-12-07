const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const vm=require('node:vm');
const moduleResult={exports:{}};
const helper=fs.readFileSync('artifacts/html-presentation-studio/src/studio/slideReorder.ts','utf8');
new Function('exports',ts.transpileModule(helper,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(moduleResult.exports);
const {moveSlideInOrder,canReorderSlides}=moduleResult.exports;
const source=fs.readFileSync('artifacts/html-presentation-studio/src/studio/usePresentationStudio.ts','utf8');
const ast=ts.createSourceFile('studio.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
let reorder;
function visit(node){
  if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='reorderPage')reorder=node.initializer.getText(ast);
  ts.forEachChild(node,visit);
}
visit(ast);
const pageParts=page=>{const match=page.match(/^(.*)::(\d+)$/);return match?{path:match[1],index:Number(match[2])}:{path:page,index:null};};

test('drag supports first to last, last to first, and dropping on either half of a row',()=>{
  const order=['a.html','b.html','c.html','d.html'];
  assert.deepEqual(moveSlideInOrder(order,'a.html','d.html','after'),['b.html','c.html','d.html','a.html']);
  assert.deepEqual(moveSlideInOrder(order,'d.html','a.html','before'),['d.html','a.html','b.html','c.html']);
  assert.deepEqual(moveSlideInOrder(order,'a.html','c.html','before'),['b.html','a.html','c.html','d.html']);
  assert.deepEqual(moveSlideInOrder(order,'d.html','b.html','after'),['a.html','b.html','d.html','c.html']);
  assert.deepEqual(order,['a.html','b.html','c.html','d.html']);
});
test('self-drop, adjacent no-op, missing and incompatible targets do not create a reorder',()=>{
  const order=['deck.html::0','deck.html::1','deck.html::2'];
  assert.equal(moveSlideInOrder(order,order[0],order[0],'after'),order);
  assert.equal(moveSlideInOrder(order,order[0],order[1],'before'),order);
  assert.equal(moveSlideInOrder(order,'missing.html',order[1],'after'),order);
  assert.equal(moveSlideInOrder(order,order[0],'other.html::0','after'),order);
  assert.equal(canReorderSlides(order[0],'other.html'),false);
});

function harness({embedded=false,native=false,active=0}={}){
  let values=['A','B','C'],project={
    files:{'deck.html':{text:JSON.stringify(values)}},
    page:`deck.html::${active}`,order:[0,1,2].map(index=>`deck.html::${index}`),
  };
  if(!embedded&&!native)project={files:{'a.html':{text:'A'},'b.html':{text:'B'},'c.html':{text:'C'}},page:'b.html',order:['a.html','b.html','c.html']};
  const original=project,history=[],events=[],status=[];
  const context={
    canReorderSlides,moveSlideInOrder,pageParts,Map,
    getPages:files=>embedded||native?JSON.parse(files['deck.html'].text).map((_,i)=>`deck.html::${i}`):Object.keys(files),
    flushCanvas:async()=>{events.push('flush canvas');},
    flushLiveDraft:()=>events.push('flush draft'),
    commit:change=>{events.push('commit');const next=change(project);if(next!==project){history.push(project);project=next;}},
    readEmbeddedSlides:()=>embedded?{slides:values}:null,
    editEmbeddedSlides:(text,edit)=>{const slides=JSON.parse(text);edit(slides);return JSON.stringify(slides);},
    htmlFile:(path,text)=>({path,text}),
    parseHtml:text=>{
      const doc={slides:JSON.parse(text).map(value=>({value}))};
      for(const node of doc.slides)for(const placement of ['before','after'])node[placement]=moved=>{
        doc.slides.splice(doc.slides.indexOf(moved),1);
        doc.slides.splice(doc.slides.indexOf(node)+(placement==='after'?1:0),0,moved);
      };
      return doc;
    },
    slideElements:doc=>[...doc.slides],
    serializeHtml:doc=>JSON.stringify(doc.slides.map(node=>node.value)),
    setSelected:()=>{},setSelectedGroup:()=>{},setColumnContext:()=>{},setContextMenu:()=>{},
    setStatus:value=>status.push(value),
  };
  const fn=vm.runInNewContext(ts.transpileModule(`(${reorder})`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  return {fn,original,history,events,status,get project(){return project;}};
}
test('separate-file drag preserves all files and active slide, and is one undoable change',async()=>{
  const h=harness();
  await h.fn('a.html','c.html','after');
  assert.deepEqual([...h.project.order],['b.html','c.html','a.html']);
  assert.equal(h.project.files,h.original.files);
  assert.equal(h.project.page,'b.html');
  assert.equal(h.history.length,1);
  assert.equal(h.history[0],h.original);
  assert.deepEqual(h.events,['flush canvas','flush draft','commit']);
});
for(const native of [false,true]){
  test(`${native?'native DOM':'embedded array'} drag persists source order and retains the selected slide identity`,async()=>{
    const h=harness({embedded:!native,native,active:1});
    await h.fn('deck.html::0','deck.html::2','after');
    assert.deepEqual(JSON.parse(h.project.files['deck.html'].text),['B','C','A']);
    assert.equal(h.project.page,'deck.html::0');
    assert.deepEqual([...h.project.order],['deck.html::0','deck.html::1','deck.html::2']);
    assert.equal(h.history.length,1);
    assert.deepEqual(JSON.parse(h.history[0].files['deck.html'].text),['A','B','C']);
  });
  test(`${native?'native DOM':'embedded array'} supports upward moves and moving the active slide`,async()=>{
    const h=harness({embedded:!native,native,active:2});
    await h.fn('deck.html::2','deck.html::0','before');
    assert.deepEqual(JSON.parse(h.project.files['deck.html'].text),['C','A','B']);
    assert.equal(h.project.page,'deck.html::0');
  });
}
test('no-op drops leave history and files untouched',async()=>{
  const h=harness();
  await h.fn('a.html','b.html','before');
  assert.equal(h.project,h.original);
  assert.equal(h.history.length,0);
});