import { applyStackOrder } from './stackingOrder';

/**
 * Runtime bridge for live canvas geometry. This is stringified into the existing
 * sandbox bridge so it runs in the same closure as selection, paths and drag state.
 */
export function installDesignCanvas() {
  return `
    const applyStackOrder=${applyStackOrder.toString()};
    const DESIGN_ALLOWED_COMMANDS=new Set(['align','distribute','match','refreshConnectors','snap','select','stack']);
    const DESIGN_GROUP='data-studio-group',DESIGN_LOCKED='data-studio-locked';
    const DESIGN_CONNECTOR='[data-studio-connector]',DESIGN_CONNECTOR_LINE='[data-studio-connector-line]';
    let designSnapEnabled=false,designGuideX=null,designGuideY=null;
    const designConnectorObserver=new MutationObserver(()=>designSyncConnectors());
    const designObservedTargets=new WeakSet();
    try{designSnapEnabled=localStorage.getItem('studio-design-smart-snap')!=='false'}catch{}
    const designGuides=document.createElement('div');
    designGuides.setAttribute('data-studio-design-guides','');
    Object.assign(designGuides.style,{position:'fixed',inset:'0',zIndex:'2147483647',pointerEvents:'none',display:'none'});
    const designGuideVertical=document.createElement('div'),designGuideHorizontal=document.createElement('div');
    Object.assign(designGuideVertical.style,{position:'absolute',top:'0',bottom:'0',width:'1px',background:'#20a5e8',boxShadow:'0 0 0 1px #fff8',display:'none'});
    Object.assign(designGuideHorizontal.style,{position:'absolute',left:'0',right:'0',height:'1px',background:'#20a5e8',boxShadow:'0 0 0 1px #fff8',display:'none'});
    designGuides.append(designGuideVertical,designGuideHorizontal);document.body.append(designGuides);
    function designIsLocked(el){
      for(let node=el;node&&node!==document.body;node=node.parentElement)if(node.getAttribute?.(DESIGN_LOCKED)==='true')return true;
      return false;
    }
    function designHideGuides(){designGuideX=designGuideY=null;designGuides.style.display='none';designGuideVertical.style.display=designGuideHorizontal.style.display='none'}
    function designDrawGuides(x,y){
      designGuideX=x;designGuideY=y;designGuides.style.display=x===null&&y===null?'none':'block';
      designGuideVertical.style.display=x===null?'none':'block';designGuideHorizontal.style.display=y===null?'none':'block';
      if(x!==null)designGuideVertical.style.left=x+'px';if(y!==null)designGuideHorizontal.style.top=y+'px';
    }
    function designVisible(el){
      if(!el||el===document.body||el===document.documentElement||el.hasAttribute('data-studio-bridge')
        ||el.closest('[data-studio-design-guides],[data-studio-outline],[data-studio-handle],[data-studio-group-outline],[data-studio-marquee]'))return false;
      const c=getComputedStyle(el),r=el.getBoundingClientRect();
      return c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)!==0&&r.width>0&&r.height>0;
    }
    function designSelection(){
      const values=group.length>1?group:(target&&!isSlide(target)?[target]:[]);
      const unique=[...new Set(values)].filter(el=>el&&el.isConnected&&!isSlide(el));
      return unique.filter(el=>!unique.some(other=>other!==el&&other.contains(el)));
    }
    function designRoot(){return ROOT?byPath(ROOT):document.body}
    function designBounds(elements){
      const rects=elements.map(el=>el.getBoundingClientRect());
      if(!rects.length)return null;
      return {left:Math.min(...rects.map(r=>r.left)),top:Math.min(...rects.map(r=>r.top)),
        right:Math.max(...rects.map(r=>r.right)),bottom:Math.max(...rects.map(r=>r.bottom))};
    }
    function designTranslate(el,dx,dy){
      const current=getComputedStyle(el).translate;
      const parts=(current&&current!=='none'?current:'0px 0px').split(/\\s+/);
      const x=parseFloat(parts[0])||0,y=parseFloat(parts[1])||0;
      el.style.translate=(x+dx)+'px '+(y+dy)+'px';
      return {path:getPath(el),styles:{translate:el.style.translate}};
    }
    function designApplyMoves(changes){
      changes=changes.filter(change=>change.path&&change.path.every(n=>Number.isInteger(n)&&n>=0));
      if(changes.length)post('stylesBatch',{changes});
      if(target)select(target,true,true);
      paint();designSyncConnectors();
    }
    function designAlign(command){
      const items=designSelection();if(!items.length)return;
      const rects=items.map(el=>el.getBoundingClientRect());let box;
      if(command.target==='slide'){
        const root=designRoot();if(!root)return;
        const r=root.getBoundingClientRect();box={left:r.left,right:r.right,top:r.top,bottom:r.bottom};
      }else{
        if(items.length<2)return;
        box=designBounds(items);
      }
      if(!box)return;
      const changes=[];
      for(let i=0;i<items.length;i++){
        const r=rects[i];let dx=0,dy=0;
        if(command.align==='left')dx=box.left-r.left;
        else if(command.align==='center')dx=(box.left+box.right-r.left-r.right)/2;
        else if(command.align==='right')dx=box.right-r.right;
        else if(command.align==='top')dy=box.top-r.top;
        else if(command.align==='middle')dy=(box.top+box.bottom-r.top-r.bottom)/2;
        else if(command.align==='bottom')dy=box.bottom-r.bottom;
        if((dx||dy)&&!designIsLocked(items[i]))changes.push(designTranslate(items[i],dx,dy));
      }
      designApplyMoves(changes);
    }
    function designDistribute(axis){
      const items=designSelection();if(items.length<3)return;
      const horizontal=axis==='horizontal';
      items.sort((a,b)=>horizontal?a.getBoundingClientRect().left-b.getBoundingClientRect().left:a.getBoundingClientRect().top-b.getBoundingClientRect().top);
      const rects=items.map(el=>el.getBoundingClientRect()),start=horizontal?rects[0].left:rects[0].top;
      const end=horizontal?rects[rects.length-1].right:rects[rects.length-1].bottom;
      const total=rects.reduce((sum,r)=>sum+(horizontal?r.width:r.height),0),gap=(end-start-total)/(items.length-1);
      if(!Number.isFinite(gap))return;
      let cursor=start;const changes=[];
      items.forEach((el,i)=>{
        const r=rects[i],current=horizontal?r.left:r.top,delta=cursor-current;
        if(delta&&!designIsLocked(el))changes.push(designTranslate(el,horizontal?delta:0,horizontal?0:delta));
        cursor+=(horizontal?r.width:r.height)+gap;
      });
      designApplyMoves(changes);
    }
    function designMatch(dimension){
      const items=designSelection();if(items.length<2)return;
      const source=items[0].getBoundingClientRect(),changes=[];
      items.slice(1).forEach(el=>{
        if(designIsLocked(el))return;
        const r=el.getBoundingClientRect(),c=getComputedStyle(el),style={};
        const horizontal=dimension==='width';
        const padding=horizontal?parseFloat(c.paddingLeft)+parseFloat(c.paddingRight):parseFloat(c.paddingTop)+parseFloat(c.paddingBottom);
        const border=horizontal?parseFloat(c.borderLeftWidth)+parseFloat(c.borderRightWidth):parseFloat(c.borderTopWidth)+parseFloat(c.borderBottomWidth);
        style[dimension]=Math.max(0,(horizontal?source.width:source.height)-(c.boxSizing==='border-box'?0:(padding||0)+(border||0)))+'px';
        if((horizontal?c.maxWidth:c.maxHeight)!=='none')style[horizontal?'max-width':'max-height']='none';
        changes.push({path:getPath(el),styles:style});
      });
      designApplyMoves(changes);
    }
    function designSnapDelta(dx,dy){
      if(!designSnapEnabled||!dragging||!target&&!group.length)return {dx,dy};
      if(!dragging.designStartBounds){
        const bounds=group.length>1?designBounds(group):target?.getBoundingClientRect();
        if(bounds)dragging.designStartBounds={left:bounds.left,top:bounds.top,right:bounds.right,bottom:bounds.bottom};
      }
      const start=dragging.designStartBounds;if(!start)return {dx,dy};
      const moving=group.length>1?group:(target?[target]:[]);
      const excluded=new Set(moving);
      const root=designRoot(),rootRect=root?.getBoundingClientRect();
      const candidatesX=[],candidatesY=[];
      if(rootRect){candidatesX.push(rootRect.left,rootRect.right,(rootRect.left+rootRect.right)/2);candidatesY.push(rootRect.top,rootRect.bottom,(rootRect.top+rootRect.bottom)/2)}
      for(const el of document.body.querySelectorAll('*')){
        if(excluded.has(el)||[...excluded].some(item=>item.contains(el))||!designVisible(el))continue;
        const r=el.getBoundingClientRect();candidatesX.push(r.left,r.right,(r.left+r.right)/2);candidatesY.push(r.top,r.bottom,(r.top+r.bottom)/2);
      }
      const xEdges=[start.left+dx,start.right+dx,(start.left+start.right)/2+dx];
      const yEdges=[start.top+dy,start.bottom+dy,(start.top+start.bottom)/2+dy];
      const closest=(edges,candidates)=>{let best=null;for(const edge of edges)for(const candidate of candidates){const delta=candidate-edge;if(Math.abs(delta)<=7&&(!best||Math.abs(delta)<Math.abs(best.delta)))best={delta,line:candidate}}return best};
      const x=closest(xEdges,candidatesX),y=closest(yEdges,candidatesY);
      designDrawGuides(x?.line??null,y?.line??null);
      return {dx:dx+(x?.delta||0),dy:dy+(y?.delta||0)};
    }
    function designTargetById(id){
      if(!id)return null;
      id=String(id).replace(/^#/,'');
      return document.getElementById(id)||null;
    }
    function designSyncConnectors(){
      for(const svg of document.querySelectorAll(DESIGN_CONNECTOR)){
        const from=designTargetById(svg.getAttribute('data-studio-connector-from'));
        const to=designTargetById(svg.getAttribute('data-studio-connector-to'));
        if(!from||!to)continue;
        for(const endpoint of [from,to])if(!designObservedTargets.has(endpoint)){
          designObservedTargets.add(endpoint);
          designConnectorObserver.observe(endpoint,{attributes:true,attributeFilter:['style','class','hidden']});
        }
        const a=from.getBoundingClientRect(),b=to.getBoundingClientRect();
        const area=svg.getBoundingClientRect(),x1=(a.left+a.right)/2-area.left,y1=(a.top+a.bottom)/2-area.top,
          x2=(b.left+b.right)/2-area.left,y2=(b.top+b.bottom)/2-area.top;
        svg.setAttribute('viewBox','0 0 '+Math.max(1,area.width)+' '+Math.max(1,area.height));
        svg.setAttribute('width','100%');svg.setAttribute('height','100%');
        const line=svg.querySelector(DESIGN_CONNECTOR_LINE);if(!line)continue;
        line.setAttribute('d','M '+x1+' '+y1+' L '+x2+' '+y2);
        const end=svg.getAttribute('data-studio-connector-end')||'arrow';
        const marker=svg.querySelector('marker');
        line.setAttribute('marker-end',end==='none'?'none':'url(#'+(marker?.id||'')+')');
        line.setAttribute('marker-start',svg.getAttribute('data-studio-connector-start')==='arrow'?'url(#'+(marker?.id||'')+')':'none');
      }
    }
    function designBeginGroupMove(e){
      e.preventDefault();e.stopPropagation();
      const movable=group.filter(el=>!designIsLocked(el));
      if(movable.length!==group.length)return;
      dragging={kind:'group',x:e.clientX,y:e.clientY,moved:false,items:movable.map(el=>{
        const parts=(el.style.translate||'0px 0px').split(' '),r=el.getBoundingClientRect();
        return {el,path:getPath(el),original:el.style.translate,tx:(parseFloat(parts[0])||0)*(parts[0]?.endsWith('%')?r.width/100:1),ty:(parseFloat(parts[1])||0)*(parts[1]?.endsWith('%')?r.height/100:1)};
      })};
      e.target.setPointerCapture?.(e.pointerId);
    }
    function designCommand(command){
      if(!command||typeof command!=='object'||!DESIGN_ALLOWED_COMMANDS.has(command.command))return;
      if(command.command==='stack'&&['front','back','forward','backward'].includes(command.order)){
        const paths=command.paths;
        const items=Array.isArray(paths)?paths.filter(p=>Array.isArray(p)&&p.length>0&&p.every(n=>Number.isInteger(n)&&n>=0)).map(byPath).filter(Boolean):designSelection();
        const changes=applyStackOrder(items,designRoot(),command.order).map(change=>({path:getPath(change.element),styles:change.styles}));
        designApplyMoves(changes);return;
      }
      if(command.command==='snap'&&typeof command.enabled==='boolean'){
        designSnapEnabled=command.enabled;try{localStorage.setItem('studio-design-smart-snap',String(designSnapEnabled))}catch{}
        if(!designSnapEnabled)designHideGuides();return;
      }
      if(command.command==='refreshConnectors'){designSyncConnectors();return}
      if(command.command==='select'&&Array.isArray(command.path)&&command.path.length>0&&command.path.length<100
        &&command.path.every(n=>Number.isInteger(n)&&n>=0)){
        const el=byPath(command.path);if(!el||el===document.body||el.hasAttribute('data-studio-bridge'))return;
        if(el.getAttribute(DESIGN_GROUP)){
          const id=el.getAttribute(DESIGN_GROUP),members=[...document.querySelectorAll('['+DESIGN_GROUP+']')].filter(item=>item.getAttribute(DESIGN_GROUP)===id);
          if(members.length>1){setGroup(members);return}
        }
        select(el,true);return;
      }
      if(command.command==='align'&&['left','center','right','top','middle','bottom'].includes(command.align)
        &&['slide','selection'].includes(command.target)){designAlign(command);return}
      if(command.command==='distribute'&&['horizontal','vertical'].includes(command.axis)){designDistribute(command.axis);return}
      if(command.command==='match'&&['width','height'].includes(command.dimension))designMatch(command.dimension);
    }
    window.addEventListener('message',event=>{
      const data=event.data;
      if(event.source!==parent||!data?.__studioDesignCommand||typeof data.__studioDesignCommand!=='object')return;
      designCommand(data.__studioDesignCommand);
    });
    window.addEventListener('scroll',designSyncConnectors);window.addEventListener('resize',designSyncConnectors);
    document.addEventListener('pointerup',()=>{designHideGuides();designSyncConnectors()});
    document.addEventListener('pointercancel',designHideGuides);
    designSyncConnectors();
  `;
}