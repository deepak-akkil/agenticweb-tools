// Runs inside the sandboxed slide's existing editing bridge.
export function groupSelectionBridge(){
  return `
    let group=[],groupOutlines=[],marquee=null,selectionTool='move';
    const box=document.createElement('div');
    box.setAttribute('data-studio-marquee','');
    Object.assign(box.style,{position:'fixed',zIndex:'2147483647',border:'1px dashed #e97d56',background:'#e97d5626',pointerEvents:'none',display:'none'});
    document.body.append(box);
    function clearGroup(){group=[];groupOutlines.forEach(el=>el.remove());groupOutlines=[]}
    function paintGroup(){
      const rects=group.filter(el=>el.isConnected).map(el=>el.getBoundingClientRect());
      if(!rects.length){clearGroup();return}
      const left=Math.min(...rects.map(r=>r.left)),top=Math.min(...rects.map(r=>r.top)),right=Math.max(...rects.map(r=>r.right)),bottom=Math.max(...rects.map(r=>r.bottom));
      outline.style.display='block';handle.style.display='none';
      Object.assign(outline.style,{left:left+'px',top:top+'px',width:(right-left)+'px',height:(bottom-top)+'px'});
      groupOutlines.forEach((el,i)=>{const r=rects[i];if(r)Object.assign(el.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'})});
    }
    function setGroup(elements){
      clearGroup();
      elements=[...new Set(elements)].filter(el=>el&&el!==document.body&&el!==document.documentElement&&!isSlide(el));
      elements=elements.filter(el=>!elements.some(parent=>parent!==el&&parent.contains(el)));
      if(elements.length===1){select(elements[0]);return}
      target=null;path=null;group=elements;
      if(!group.length){outline.style.display=handle.style.display='none';post('clear',{path:[],columns:columnInfo(null)});return}
      groupOutlines=group.map(()=>{const el=document.createElement('div');el.setAttribute('data-studio-group-outline','');Object.assign(el.style,{position:'fixed',zIndex:'2147483645',border:'1px solid #e97d56',pointerEvents:'none'});document.body.append(el);return el});
      paintGroup();post('group',{paths:group.map(getPath),columns:columnInfo(group[0])});
    }
    function contentElement(el){
      if(!el||el.nodeType!==1||el===document.body||el===document.documentElement||isSlide(el))return false;
      if(el.closest('[data-studio-bridge],[data-studio-outline],[data-studio-handle],[data-studio-marquee],[data-studio-group-outline]'))return false;
      if(el.closest('svg')&&el.tagName.toLowerCase()!=='svg')return false;
      if(/^(script|style|link|meta|source|track|br|wbr|template|noscript|defs|symbol|title|desc)$/i.test(el.tagName))return false;
      if(/^(h[1-6]|p|li|ul|ol|dl|dt|dd|img|picture|video|audio|svg|canvas|table|td|th|caption|hr|input|textarea|select|button|blockquote|pre|label|figcaption|summary|legend|output)$/i.test(el.tagName))return true;
      if([...el.childNodes].some(node=>node.nodeType===3&&node.textContent.trim()))return true;
      const c=getComputedStyle(el);
      return !!el.children.length||c.backgroundColor!=='rgba(0, 0, 0, 0)'||c.backgroundImage!=='none'||parseFloat(c.borderWidth)>0;
    }
    function resolveCanvasElement(el){
      if(el?.closest?.('[data-studio-outline],[data-studio-handle],[data-studio-marquee],[data-studio-group-outline]'))return null;
      if(el?.closest?.('svg'))el=el.closest('svg');
      while(el&&el!==document.body&&!isSlide(el)){
        if(contentElement(el))return el;
        el=el.parentElement;
      }
      return null;
    }
    function beginRectangle(e){
      e.preventDefault();e.stopPropagation();
      marquee={x:e.clientX,y:e.clientY,original:e.target,moved:false};
      Object.assign(box.style,{display:'block',left:e.clientX+'px',top:e.clientY+'px',width:'0px',height:'0px'});
      e.target.setPointerCapture?.(e.pointerId);
    }
    function moveRectangle(e){
      const left=Math.min(marquee.x,e.clientX),top=Math.min(marquee.y,e.clientY);
      const width=Math.abs(e.clientX-marquee.x),height=Math.abs(e.clientY-marquee.y);
      marquee.moved=marquee.moved||width+height>4;
      Object.assign(box.style,{left:left+'px',top:top+'px',width:width+'px',height:height+'px'});
    }
    function finishRectangle(){
      const r=box.getBoundingClientRect(),gesture=marquee;
      marquee=null;box.style.display='none';
      if(gesture.moved){
        const elements=[...document.body.querySelectorAll('*')].filter(el=>{
          if(!contentElement(el))return false;
          const b=el.getBoundingClientRect(),c=getComputedStyle(el);
          return b.width>0&&b.height>0&&c.visibility!=='hidden'&&c.display!=='none'&&b.left>=r.left&&b.top>=r.top&&b.right<=r.right&&b.bottom<=r.bottom;
        });
        setGroup(elements);
      }else if(contentElement(gesture.original)&&!isSlide(gesture.original))select(gesture.original);
      else setGroup([]);
      selectionTool='move';document.body.style.cursor='';post('tool',{tool:'move',path:[]});
    }
    function beginGroupMove(e){
      e.preventDefault();e.stopPropagation();
      dragging={kind:'group',x:e.clientX,y:e.clientY,moved:false,items:group.map(el=>{
        const parts=(el.style.translate||'0px 0px').split(' '),r=el.getBoundingClientRect();
        return {el,path:getPath(el),original:el.style.translate,tx:(parseFloat(parts[0])||0)*(parts[0]?.endsWith('%')?r.width/100:1),ty:(parseFloat(parts[1])||0)*(parts[1]?.endsWith('%')?r.height/100:1)};
      })};
      e.target.setPointerCapture?.(e.pointerId);
    }
  `;
}