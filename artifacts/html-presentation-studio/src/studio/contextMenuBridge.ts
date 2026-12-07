import { getReorderTargets } from './layoutReorder';

// Runs in the sandboxed iframe; the menu itself is rendered by the editor so
// its controls remain readable when the slide is scaled down.
export function contextMenuBridge() {
  return `
    const getReorderTargets=${getReorderTargets.toString()};
    function slideRoot(){
      if(ROOT)return byPath(ROOT)||document.body;
      return document.body;
    }
    function isSlide(el){return el===slideRoot()}
    function clearCanvasSelection(){
      if(target?.isContentEditable)target.blur();
      dragging=null;marquee=null;box.style.display='none';setGroup([]);
    }
    let contextTarget=null;
    document.addEventListener('contextmenu',e=>{
      e.preventDefault();e.stopPropagation();
      if(target?.isContentEditable)target.blur();
      const hit=e.target.closest?.('[data-studio-outline],[data-studio-handle],[data-studio-marquee],[data-studio-group-outline],[data-studio-bridge]')?target:e.target;
      contextTarget=hit&&hit!==document.documentElement?hit:slideRoot();
      const inGroup=group.length>1&&group.some(el=>el===hit||el.contains(hit));
      if(!inGroup){
        if(hit&&contentElement(hit)&&!isSlide(hit))select(hit);
        else clearCanvasSelection();
      }
      const parentEl=contextTarget?.parentElement;
      post('context',{x:e.clientX,y:e.clientY,viewportWidth:innerWidth,viewportHeight:innerHeight,
        canParent:!!parentEl&&slideRoot().contains(parentEl)&&parentEl!==slideRoot(),
        hasSelection:!!target||group.length>1,isSlide:!!target&&isSlide(target),groupCount:group.length,
        orderTargets:inGroup?[]:getReorderTargets(contextTarget,slideRoot())});
    },true);
    function contextAction(action){
      if(action==='selectSlide'){select(slideRoot(),true);return}
      if(action==='selectParent'){
        const el=contextTarget?.parentElement;
        if(el&&slideRoot().contains(el)&&el!==slideRoot())select(el);
      }
    }
  `;
}