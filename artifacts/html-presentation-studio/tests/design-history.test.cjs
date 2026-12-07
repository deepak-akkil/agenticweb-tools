const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
const source=fs.readFileSync('artifacts/html-presentation-studio/src/studio/usePresentationStudio.ts','utf8');
const ast=ts.createSourceFile('studio.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
function expression(name){
  let result;
  function visit(node){
    if(ts.isVariableDeclaration(node)&&node.name.getText(ast)===name){
      const initializer=node.initializer;
      result=(['setHistory','commitLivePreviewEdit'].includes(name)?initializer.arguments[0]:initializer).getText(ast);
    }
    ts.forEachChild(node,visit);
  }
  visit(ast);
  assert.ok(result,`${name} is present`);
  return result;
}
function compile(code,context){
  return vm.runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
}
test('queued history updates advance the authoritative project before rendering',()=>{
  const rendered=[];
  const historyRef={current:{current:{files:{}},past:[],future:[]}};
  const update=compile(`(${expression('setHistory')})`,{historyRef,setHistoryState:value=>rendered.push(value)});
  update(previous=>({...previous,current:{files:{...previous.current.files,slide:'changed title'}}}));
  update(previous=>({...previous,current:{files:{...previous.current.files,template:'saved definition'}}}));
  assert.equal(historyRef.current.current.files.slide,'changed title');
  assert.equal(historyRef.current.current.files.template,'saved definition');
  assert.equal(rendered.length,2);
});
test('export reads the latest authoritative state rather than a stale render',()=>{
  const latest={files:{slide:'final typed character'}};
  const snapshot=compile(`(${expression('exportSnapshot')})`,{
    historyRef:{current:{current:latest}},liveDraftRef:{current:null},
    current:{files:{slide:'old render'}},
  });
  assert.equal(snapshot(),latest);
});
test('merging metadata changes cannot revert a newer slide edit',()=>{
  let declaration;
  ts.forEachChild(ast,node=>{
    if(ts.isFunctionDeclaration(node)&&node.name?.text==='mergeChangedFiles')declaration=node.getText(ast);
  });
  const merge=compile(`${declaration}\nmergeChangedFiles`,{Set});
  const original={text:'original'},modified={text:'edited'},metadata={text:'template'};
  const result=merge({slide:modified},{slide:original},{slide:original,metadata});
  assert.equal(result.slide,modified);
  assert.equal(result.metadata,metadata);
});
test('both export paths await the preview text acknowledgement',()=>{
  assert.match(source,/const exportZip\s*=\s*async[\s\S]*?await flushCanvas\(\);[\s\S]*?const snapshot=exportSnapshot\(\)/);
  assert.match(source,/const downloadHtml\s*=\s*async[\s\S]*?await flushCanvas\(\);[\s\S]*?buildStandaloneHtml\(exportSnapshot\(\)/);
});
test('native input caret is captured before restoring normalized paragraph ranges',()=>{
  const bridge=fs.readFileSync('artifacts/html-presentation-studio/src/studio/richTextBridge.ts','utf8');
  const commit=bridge.match(/function commit\(message\)\{([\s\S]*?)function scheduleCommit/)[1];
  assert.ok(commit.indexOf('saveSelection();')>=0);
  assert.ok(commit.indexOf('saveSelection();')<commit.indexOf('normalizeLiveTextRoot(el);'));
});
test('live geometry saves stay on the same preview through queued commits',()=>{
  let project={files:{slide:{text:'original'}}};
  const original=project.files;
  const liveEditsRef={current:new WeakSet()};
  const save=compile(`(${expression('commitLivePreviewEdit')})`,{
    activePage:'slide.html',
    pageParts:()=>({path:'slide.html',index:null}),
    editFile:(files,path,edit)=>{edit({});return {...files,slide:{text:'changed'}}},
    commit:change=>{project=change(project)},
    previewSourceRef:{current:{files:original,page:'slide.html',mode:'edit',ready:true}},
    liveEditsRef,
  });
  save(()=>true);
  const first=project.files;
  save(()=>true);
  assert.equal(liveEditsRef.current.has(first),true);
  assert.equal(liveEditsRef.current.has(project.files),true);
});
test('rejected live edits do not create history or skip a rebuild',()=>{
  const original={files:{}};
  let project=original;
  const liveEditsRef={current:new WeakSet()};
  const save=compile(`(${expression('commitLivePreviewEdit')})`,{
    activePage:'slide.html',pageParts:()=>({path:'slide.html',index:null}),
    editFile:(files,path,edit)=>{edit({});return {...files}},
    commit:change=>{project=change(project)},
    previewSourceRef:{current:{files:original.files,page:'slide.html',mode:'edit',ready:true}},
    liveEditsRef,
  });
  save(()=>false);
  assert.equal(project,original);
});
test('live edits cannot suppress a rebuild for a different displayed slide',()=>{
  let project={files:{}};
  const liveEditsRef={current:new WeakSet()};
  const save=compile(`(${expression('commitLivePreviewEdit')})`,{
    activePage:'slide.html',pageParts:()=>({path:'slide.html',index:null}),
    editFile:(files,path,edit)=>{edit({});return {...files}},
    commit:change=>{project=change(project)},
    previewSourceRef:{current:{files:project.files,page:'other.html',mode:'edit',ready:true}},
    liveEditsRef,
  });
  save(()=>true);
  assert.equal(liveEditsRef.current.has(project.files),false);
});