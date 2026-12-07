const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
const source=fs.readFileSync('artifacts/html-presentation-studio/src/studio/usePreviewFrames.ts','utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;

function harness(){
  const slots=[],effects=[],listeners=new Set(),timers=new Map();
  let cursor=0,dirty=false,timerId=0,output,props={html:'first',version:1};
  const ref={current:{contentWindow:{id:1}}},ready=[];
  const react={
    useRef(value){const i=cursor++;if(!slots[i])slots[i]={current:value};return slots[i]},
    useState(value){const i=cursor++;if(!slots[i])slots[i]={value};return [slots[i].value,next=>{
      const value=typeof next==='function'?next(slots[i].value):next;
      if(value!==slots[i].value){slots[i].value=value;dirty=true;}
    }]},
    useEffect(fn,deps){const i=cursor++;if(!slots[i]||deps.some((value,index)=>value!==slots[i].deps[index])){
      slots[i]?.cleanup?.();slots[i]={deps};effects.push(()=>{slots[i].cleanup=fn()});
    }},
  };
  react.useLayoutEffect=react.useEffect;
  const module={exports:{}};
  new Function('require','module','exports','window','setTimeout','clearTimeout',code)(
    ()=>react,module,module.exports,
    {addEventListener:(name,fn)=>listeners.add(fn),removeEventListener:(name,fn)=>listeners.delete(fn)},
    (fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id},
    id=>timers.delete(id),
  );
  function render(){
    let count=0;
    do {
      cursor=0;dirty=false;
      output=module.exports.usePreviewFrames(props.html,props.version,ref,version=>ready.push(version));
      while(effects.length)effects.shift()();
      if(++count>10)throw Error('render loop');
    }while(dirty);
    return output;
  }
  render();
  return {
    ready,ref,
    get state(){return output},
    change(html,version){props={html,version};ref.current={contentWindow:{id:version}};return render()},
    paint(window=ref.current.contentWindow){
      for(const fn of listeners)fn({source:window,data:{__studioPreviewReady:true}});
      return render();
    },
    nativeLoad(version){output.loaded(version);return render()},
    tick(delay){for(const [id,timer] of [...timers])if(timer.delay===delay){timers.delete(id);timer.fn()}return render()},
    unmount(){for(const slot of slots)slot?.cleanup?.()},
    timers,
  };
}
test('replacement keeps the last painted canvas visible until the new frame is ready',()=>{
  const h=harness();h.paint();
  h.change('second',2);
  assert.equal(h.state.previous.html,'first');
  assert.equal(h.state.current.html,'second');
  assert.equal(h.state.ready,false);
  h.paint();
  assert.equal(h.state.ready,true);
  assert.equal(h.state.previous.html,'first');
  h.tick(220);
  assert.equal(h.state.previous,null);
  assert.deepEqual(h.ready,[1,2]);
});
test('rapid rebuilds retain the last ready frame and ignore obsolete readiness',()=>{
  const h=harness();h.paint();h.change('second',2);
  const stale=h.ref.current.contentWindow;
  h.change('third',3);h.paint(stale);h.nativeLoad(2);
  assert.equal(h.state.previous.version,1);
  assert.equal(h.state.ready,false);
  h.paint();
  assert.deepEqual(h.ready,[1,3]);
});
test('duplicate readiness cannot initialize the preview twice',()=>{
  const h=harness();h.paint();h.paint();h.nativeLoad(1);
  assert.deepEqual(h.ready,[1]);
});
test('native load provides a bounded fallback but never replaces the old canvas early',()=>{
  const h=harness();h.paint();h.change('second',2);h.nativeLoad(2);
  assert.equal(h.state.ready,false);
  assert.equal(h.state.previous.version,1);
  h.tick(1800);
  assert.equal(h.state.ready,true);
});
test('undo can rebuild an identical srcdoc while retaining the actual edited old iframe',()=>{
  const h=harness();h.paint();h.change('first',2);
  assert.equal(h.state.current.html,h.state.previous.html);
  assert.notEqual(h.state.current.version,h.state.previous.version);
  assert.equal(h.state.ready,false);
  h.paint();h.unmount();
  assert.equal(h.timers.size,0);
});
test('transition honors reduced motion and readiness works in Edit and Present',()=>{
  const css=fs.readFileSync('artifacts/html-presentation-studio/src/index.css','utf8');
  assert.match(css,/prefers-reduced-motion:reduce.*preview-current.*transition:none/);
  const bridge=fs.readFileSync('artifacts/html-presentation-studio/src/studio/preview.ts','utf8');
  assert.ok(bridge.indexOf('__studioPreviewReady')<bridge.indexOf("if(MODE!=='edit')return"));
});