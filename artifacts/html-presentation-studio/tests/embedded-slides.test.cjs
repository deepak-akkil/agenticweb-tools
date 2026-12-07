const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const modules=new Map();

// Use the project's existing TypeScript compiler without adding a test runtime.
function load(file){
  file=path.resolve(__dirname,'../src/studio',file);
  if(path.basename(file) === 'preview.ts')return {
    getAtPath:(doc,indices)=>indices.reduce((element,index)=>element?.children[index],doc.body),
  };
  if(modules.has(file))return modules.get(file);
  const module={exports:{}};
  modules.set(file,module.exports);
  const compiled=ts.transpileModule(fs.readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  new Function('require','module','exports',compiled)(
    name=>name.startsWith('.')?load(path.resolve(path.dirname(file),`${name}.ts`)):require(name),
    module,module.exports,
  );
  return module.exports;
}
const {readJavaScriptString}=load('javascriptString.ts');
const {readEmbeddedSlides,parseEmbeddedSlides,replaceEmbeddedHtml,scriptString,collectEmbeddedImages}=load('embeddedSlides.ts');
const wrapper=(html,title='"Test"')=>`<!doctype html><script>const slides = [{title: ${title}, html: ${html}}]; iframe.srcdoc=slides[0].html;</script>`;

test('normal JSON strings retain quotes, slashes, Unicode, and backslashes',()=>{
  const text='CSS \\ path / quoted "text"\nУкраїна';
  assert.equal(readJavaScriptString(JSON.stringify(text)),text);
});
test('JavaScript identity escapes, vertical tabs, and hexadecimal escapes',()=>{
  assert.equal(readJavaScriptString("\"apostrophe \\' and backtick \\` and \\_\""),"apostrophe ' and backtick ` and _");
  assert.equal(readJavaScriptString('"\\x3cdiv\\x3e\\v\\0"'),'<div>\v\0');
});
test('Unicode code points, surrogate pairs, and legacy octal escapes',()=>{
  assert.equal(readJavaScriptString('"\\u{1F680}\\uD83D\\uDE80"'),'🚀🚀');
  assert.equal(readJavaScriptString('"\\101\\377\\400\\8"'),'A\xff 08');
});
test('JavaScript line continuations do not become HTML line breaks',()=>{
  assert.equal(readJavaScriptString('"first\\\nsecond\\\r\nthird"'),'firstsecondthird');
});
test('invalid escapes still fail explicitly',()=>{
  for(const literal of ['"\\xQ0"','"\\u12Q4"','"\\u{110000}"','"\\u{}"','"raw\nline"']){
    assert.throws(()=>readJavaScriptString(literal),/Invalid/);
  }
});
test('an invalid JSON escape at a large offset imports with JS semantics',()=>{
  const html='<h1>'+ 'a'.repeat(49590)+"apostrophe ' and backtick `</h1>";
  const literal=JSON.stringify(html).replace("apostrophe '","apostrophe \\'");
  assert.throws(()=>JSON.parse(literal),SyntaxError);
  const deck=readEmbeddedSlides(wrapper(literal));
  assert.equal(deck.slides.length,1);
  assert.equal(deck.slides[0].html,html);
});
test('editing escaped slide data keeps the single-file wrapper and exports safely',()=>{
  const original=wrapper('"\\x3ch1\\x3eOne\\\'s slide\\x3c/h1\\x3e"');
  const deck=readEmbeddedSlides(original);
  const changed='<h1>Updated</h1><script>const text="backtick `";</script>';
  const output=replaceEmbeddedHtml(original,0,changed);
  assert.equal(output.slice(0,deck.slides[0].htmlStart),original.slice(0,deck.slides[0].htmlStart));
  assert.ok(output.endsWith(original.slice(deck.slides[0].htmlEnd)));
  assert.equal(readEmbeddedSlides(output).slides[0].html,changed);
  assert.ok(scriptString(changed).includes('<\\/script>'));
});
test('imported expressions are never evaluated',()=>{
  delete globalThis.__studioImportExecuted;
  const source=wrapper('"<h1>Test</h1>"','"Title" + (globalThis.__studioImportExecuted=true)');
  assert.throws(()=>parseEmbeddedSlides(source));
  assert.equal(readEmbeddedSlides(source),null);
  assert.equal(globalThis.__studioImportExecuted,undefined);
});
test('a slides array that is not literal slide data is an ordinary page, not an import error',()=>{
  for(const script of [
    "const slides = [...document.querySelectorAll('.slide')]; frame.srcdoc='<p>x</p>';",
    "const slides = [{title:'Single quotes', html:'<h1>x</h1>'}]; frame.srcdoc=slides[0].html;",
    'const slides = [{title:`Template`, html:`<h1>x</h1>`}]; frame.srcdoc=slides[0].html;',
  ]){
    const source=`<!doctype html><script>${script}</script>`;
    assert.throws(()=>parseEmbeddedSlides(source));
    assert.equal(readEmbeddedSlides(source),null);
  }
});
test('one malformed embedded image does not stop the others from being copied',()=>{
  const good='data:image/png;base64,iVBORw0KGgo=';
  const bad='data:image/png;base64,A';
  const files=collectEmbeddedImages(`<img src="${bad}"><img src="${good}">`,'deck/index.html');
  assert.deepEqual(Object.keys(files),['deck/assets/index-embedded-02.png']);
});

test('a span in a paragraph or heading configures its enclosing container',()=>{
  const {columnLayoutBridge}=load('columnLayoutBridge.ts');
  const {getColumnControls}=load('columnControls.ts');
  class Element {
    constructor(tag,doc,id=''){
      this.tagName=tag.toUpperCase();this.ownerDocument=doc;this.id=id;
      this.nodeType=1;this.children=[];this.parentElement=null;this.attributes=new Map();
      this.style={display:'',width:'',height:'',flexBasis:'',minHeight:'',setProperty(key,value){this[key]=value},removeProperty(key){delete this[key]}};
    }
    get childNodes(){return this.children}
    get firstChild(){return this.children[0]||null}
    append(child){child.remove();this.children.push(child);child.parentElement=this}
    remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(child=>child!==this);this.parentElement=null}
    setAttribute(key,value){this.attributes.set(key,String(value))}
    getAttribute(key){return this.attributes.get(key)??null}
    hasAttribute(key){return this.attributes.has(key)}
    matches(selector){return selector.split(',').some(token=>token===this.tagName.toLowerCase())}
    contains(other){for(let element=other;element;element=element.parentElement)if(element===this)return true;return false}
    querySelectorAll(){return this.children.flatMap(child=>[child,...child.querySelectorAll()])}
    getBoundingClientRect(){return {width:400,height:300}}
  }
  const doc={createElement(tag){return new Element(tag,doc)}};doc.body=doc.createElement('body');
  const section=new Element('section',doc,'container');doc.body.append(section);
  const heading=doc.createElement('h2'),headingSpan=doc.createElement('span');heading.append(headingSpan);section.append(heading);
  const paragraph=doc.createElement('p'),paragraphSpan=doc.createElement('span');paragraph.append(paragraphSpan);section.append(paragraph);
  const pathOf=el=>{const result=[];while(el&&el!==doc.body){result.unshift(el.parentElement.children.indexOf(el));el=el.parentElement}return result};
  const byPath=indices=>indices.reduce((el,index)=>el.children[index],doc.body);
  const columnInfo=new Function('document','getComputedStyle','getPath','byPath','ROOT','post',
    `${columnLayoutBridge()};return columnInfo`)(
      doc,el=>({display:el.style.display||'block',columnGap:'24px',gridTemplateColumns:'none',flexDirection:'column'}),
      pathOf,byPath,null,()=>{},
    );
  const headingContext=columnInfo(headingSpan);
  const paragraphContext=columnInfo(paragraphSpan);
  for(const context of [headingContext,paragraphContext]){
    assert.deepEqual(context.layout.path,[0]);
    assert.equal(context.layout.tag,'section');
    assert.equal(context.layout.label,'#container');
  }
  let status='';
  const controls=getColumnControls({
    context:paragraphContext,activePage:'slide.html',selected:{path:[0,1,0]},selectedGroup:[],
    flushDraft(){},mutate(edit){assert.equal(edit(doc,section),true)},
    finish(){},setStatus(value){status=value},
  });
  controls.setColumnCount(2);
  assert.equal(section.getAttribute('data-studio-columns'),'2');
  assert.equal(section.children.length,2);
  assert.equal(headingSpan.parentElement,heading);
  assert.equal(paragraphSpan.parentElement,paragraph);
  assert.match(status,/2 columns/);
});

test('outside canvas clicks clear selection but interactive controls do not',()=>{
  const app=fs.readFileSync(path.resolve(__dirname,'../src/App.tsx'),'utf8');
  const handler=app.match(/className="canvas-scroll" onPointerDown=\{event => \{(.*?)\}\}/)?.[1];
  assert.ok(handler,'The outside-click handler is attached to the canvas, not the inspector.');
  const onPointerDown=new Function('studio','event',handler.replace('(event.target as Element)','event.target'));
  let clears=0;
  const studio={clearSelection(){clears++}};
  onPointerDown(studio,{button:0,target:{closest:()=>null}});
  assert.equal(clears,1);
  for(const button of [0,2]){
    onPointerDown(studio,{button,target:{closest:()=>({})}});
  }
  onPointerDown(studio,{button:2,target:{closest:()=>null}});
  assert.equal(clears,1);
});

test('parent clear message finishes inline editing before removing selection',()=>{
  const preview=fs.readFileSync(path.resolve(__dirname,'../src/studio/preview.ts'),'utf8');
  const helperStart=preview.indexOf('function finishRichTextEditing(){');
  const listenerMarker=/window\.addEventListener\(\s*['"]message['"]\s*,\s*event\s*=>\s*\{/g;
  listenerMarker.lastIndex=helperStart;
  const listenerMatch=listenerMarker.exec(preview);
  const start=listenerMatch?.index??-1;
  const selectMarker=preview.slice(start).match(/\n\s*function select\(/);
  const end=selectMarker?start+selectMarker.index:-1;
  assert.ok(helperStart>=0&&start>helperStart&&end>start);
  assert.match(preview.slice(helperStart,start),/__studioDesignCommand\s*:\s*['"]exit['"]/);
  assert.match(preview.slice(start,end),/__studioClear\)\s*\{\s*finishRichTextEditing\(\);\s*if\(target\?\.isContentEditable\)\s*target\.blur\(\)/);
  let listener;
  const events=[];
  const parent={},box={style:{display:'block'}};
  const target={isContentEditable:true,blur(){events.push('save-inline-text')}};
  class MessageEvent {
    constructor(type,init){this.type=type;Object.assign(this,init)}
  }
  const listeners=[];
  const window={
    addEventListener(type,callback){assert.equal(type,'message');listeners.push(callback);listener=callback},
    dispatchEvent(event){
      if(event.source===parent&&event.data?.__studioDesignCommand==='exit')events.push('commit-rich-text');
      listeners.forEach(callback=>callback(event));
    },
  };
  const readState=new Function('window','parent','target','box','setGroup','MessageEvent',
    `let dragging={},marquee={};${preview.slice(helperStart,end)};return()=>({dragging,marquee})`)(
      window,parent,target,box,paths=>{assert.deepEqual(paths,[]);events.push('clear-selection')},MessageEvent,
    );
  listener({source:{},data:{__studioClear:true}});
  assert.deepEqual(events,[]);
  listener({source:parent,data:{__studioClear:true}});
  assert.deepEqual(events,['commit-rich-text','save-inline-text','clear-selection']);
  assert.equal(box.style.display,'none');
  assert.deepEqual(readState(),{dragging:null,marquee:null});
});