/**
 * Some decks draw every slide on a fixed canvas (for example 1920x1080) that their own script scales and centres
 * in the window. Edit mode and thumbnails never run imported scripts, so that canvas keeps its authored CSS: it sits
 * with its top-left corner at the middle of the page, unscaled, and most of the slide ends up outside the view.
 *
 * This source runs inside the preview document and puts the canvas where the script would have. A canvas is
 * recognised by the CSS it was left with: positioned, no transform, and its corner exactly on the centre of its
 * container, which only makes sense if a script supplies translate(-50%, -50%).
 *
 * - `scaleToFit` false (the editor): the canvas stays at its real size and reports the window size it needs. The
 *   editor then shows the preview at that size and scales the whole frame, so dragging and resizing stay 1:1.
 * - `scaleToFit` true (thumbnails, which are not interactive): the canvas is scaled to its container like the
 *   deck's own script does.
 */
export type StageSize = { width: number; height: number };

export function stageFitSource(rootPath: number[] | null, scaleToFit: boolean) {
  return `(function(){
    window.__studioStage=null;
    try{
    const ROOT=${JSON.stringify(rootPath)},SCALE=${JSON.stringify(scaleToFit)};
    if(!ROOT)return;
    let slide=document.body;
    for(const index of ROOT){slide=slide.children[index];if(!slide)return}
    for(let el=slide;el&&el!==document.body&&el!==document.documentElement;el=el.parentElement){
      const style=getComputedStyle(el);
      if(style.position!=='absolute'&&style.position!=='fixed')continue;
      if((style.transform||'none')!=='none'||(style.translate||'none')!=='none'||(style.scale||'none')!=='none'||(style.rotate||'none')!=='none')continue;
      const container=style.position==='absolute'&&el.offsetParent&&el.offsetParent!==document.body?el.offsetParent:null;
      const box=container?container.getBoundingClientRect():{left:0,top:0,width:innerWidth,height:innerHeight};
      const rect=el.getBoundingClientRect();
      if(!rect.width||!rect.height)continue;
      if(Math.abs(rect.left-(box.left+box.width/2))>2||Math.abs(rect.top-(box.top+box.height/2))>2)continue;
      const width=el.offsetWidth,height=el.offsetHeight;
      const scale=SCALE?Math.min(box.width/width,box.height/height):1;
      el.style.setProperty('transform','translate(-50%,-50%)'+(scale===1?'':' scale('+scale+')'),'important');
      // Whatever the page keeps around the canvas (a toolbar, margins) stays, so the window grows by the canvas size.
      window.__studioStage={width:Math.round(width+innerWidth-box.width),height:Math.round(height+innerHeight-box.height)};
      return;
    }
    }catch{/* A page this cannot measure simply keeps its authored layout. */}
  })();`;
}

/** Only sizes that can be a real window are used; anything else is ignored. */
export function readStageSize(value: unknown): StageSize | null {
  if (!value || typeof value !== 'object') return null;
  const { width, height } = value as Partial<StageSize>;
  const valid = (size: unknown): size is number => typeof size === 'number' && Number.isFinite(size) && size >= 200 && size <= 8000;
  return valid(width) && valid(height) ? { width, height } : null;
}
