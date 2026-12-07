export function dragBridge(){
  return `
    function beginSingleMove(el,e,clickTarget){
      e.preventDefault();e.stopPropagation();
      const c=getComputedStyle(el),b=baseSize(el),r=el.getBoundingClientRect();
      const percent=c.position==='absolute'&&el.style.left.endsWith('%')&&el.style.top.endsWith('%');
      const parts=(c.translate==='none'?'0px 0px':c.translate).split(' ');
      dragging={kind:percent?'movePercent':'moveTranslate',x:e.clientX,y:e.clientY,moved:false,pointerId:e.pointerId,capture:el,bw:b.w,bh:b.h,left:parseFloat(el.style.left)||0,top:parseFloat(el.style.top)||0,tx:(parseFloat(parts[0])||0)*(parts[0]?.endsWith('%')?r.width/100:1),ty:(parseFloat(parts[1])||0)*(parts[1]?.endsWith('%')?r.height/100:1),inline:c.display==='inline',clickTarget,original:{translate:el.style.translate,left:el.style.left,top:el.style.top,display:el.style.display}};
    }
  `;
}