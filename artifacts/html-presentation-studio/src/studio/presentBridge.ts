export const PRESENT_SLIDE_ATTRIBUTE = 'data-studio-present-slide';

/**
 * Runs inside the preview while presenting, before any script of the deck. Deck scripts share the page, so the editor
 * trusts nothing this reports: it only hears about keys, link clicks and the deck changing its own slide, and decides
 * what to do with them.
 *
 * `current` is the index of the shown slide when the page is one slide of a scripted multi-slide file. For those decks
 * the editor drives navigation: the deck's own arrow-key handlers are bypassed, and when its script switches slides
 * anyway (a click on its own Next button) the editor follows, instead of leaving a hidden slide on screen.
 */
export function presentBridge(current: number | null) {
  return `(function(){
    const CURRENT=${JSON.stringify(current)},SLIDE=${JSON.stringify(PRESENT_SLIDE_ATTRIBUTE)};
    const send=(type,payload)=>parent.postMessage(Object.assign({__studio:true,type,path:[]},payload),'*');
    const typing=el=>!!el&&(el.isContentEditable||/^(?:input|textarea|select)$/i.test(el.tagName||''));
    // Once the slide has focus, keys no longer reach the editor's own shortcuts.
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape'){send('presentKey',{key:e.key});return}
      if(!['ArrowRight','ArrowLeft','PageDown','PageUp'].includes(e.key)||e.ctrlKey||e.metaKey||e.altKey||typing(e.target))return;
      if(CURRENT!==null){e.preventDefault();e.stopImmediatePropagation()}
      send('presentKey',{key:e.key});
    },true);
    // The frame has no address of its own: following a link would load a page of the editor's site, or leave it.
    document.addEventListener('click',e=>{
      const link=e.target&&e.target.closest?e.target.closest('a,area'):null;
      const href=link&&(link.getAttribute('href')||link.getAttribute('xlink:href'));
      if(!href||href.charAt(0)==='#'||/^\\s*javascript:/i.test(href))return;
      e.preventDefault();
      send('presentLink',{href:String(href).slice(0,2048)});
    },true);
    if(CURRENT===null)return;
    window.addEventListener('load',()=>setTimeout(()=>{
      const slides=Array.from(document.querySelectorAll('['+SLIDE+']'));
      const shownSlide=slides.find(slide=>slide.getAttribute(SLIDE)===String(CURRENT));
      if(!shownSlide||slides.length<2)return;
      const before=new Map(slides.map(slide=>[slide,new Set(slide.classList)]));
      const visible=slide=>getComputedStyle(slide).display!=='none';
      let reported=false;
      const check=()=>{
        if(reported)return;
        // A deck marks its current slide with a class of its own choosing, or shows and hides slides directly.
        const lost=Array.from(before.get(shownSlide)).filter(name=>!shownSlide.classList.contains(name));
        const next=slides.find(slide=>slide!==shownSlide&&lost.some(name=>slide.classList.contains(name)&&!before.get(slide).has(name)))
          ||(!visible(shownSlide)?slides.find(slide=>slide!==shownSlide&&visible(slide)):null);
        if(!next)return;
        reported=true;observer.disconnect();
        send('presentSlide',{index:Number(next.getAttribute(SLIDE)),step:slides.indexOf(next)-slides.indexOf(shownSlide),count:slides.length});
      };
      const observer=new MutationObserver(()=>setTimeout(check,0));
      for(const slide of slides)observer.observe(slide,{attributes:true,attributeFilter:['class','style','hidden']});
    },60),{once:true});
  })();`;
}
