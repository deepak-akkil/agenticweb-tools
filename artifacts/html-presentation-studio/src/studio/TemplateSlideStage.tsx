import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import {
  TEMPLATE_ITEM_KINDS, TEMPLATE_STAGE_HEIGHT, TEMPLATE_STAGE_WIDTH, slideNumber, templateBackgroundDeclarations,
  templateItemDeclarations, templateItemEnabled, templateItemLayout, type DeckTemplate, type TemplateItemKind,
} from './deckTemplates';

const camelCase = (property:string)=>property.replace(/-([a-z])/g,(_match,letter:string)=>letter.toUpperCase());

function declarationsToStyle(declarations:[string,string][]):CSSProperties {
  return Object.fromEntries(declarations.map(([property,value])=>[camelCase(property),value])) as CSSProperties;
}

const ITEM_LABELS:Record<TemplateItemKind,string> = {logo:'Logo',footer:'Footer text',number:'Slide number'};
const clamp = (value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
const round = (value:number)=>Math.round(value*10)/10;

type Drag = {
  kind:TemplateItemKind;pointerId:number;startX:number;startY:number;x:number;y:number;
  frameWidth:number;frameHeight:number;widthPercent:number;heightPercent:number;
};

type Props = {
  template:DeckTemplate;
  /** Items can be dragged and nudged with the keyboard. */
  interactive?:boolean;
  selected?:TemplateItemKind|null;
  onSelect?:(kind:TemplateItemKind)=>void;
  onMove?:(kind:TemplateItemKind,x:number,y:number)=>void;
  label:string;
  testId?:string;
};

/**
 * A 16:9 template slide rendered at slide size (1280 × 720) and scaled to fit, so the percentages
 * and pixel sizes it shows are the ones slides receive. The sample title and text only show type.
 */
export function TemplateSlideStage({template,interactive=false,selected=null,onSelect,onMove,label,testId}:Props) {
  const frame=useRef<HTMLDivElement>(null);
  const drag=useRef<Drag|null>(null);
  const [scale,setScale]=useState(0.25);

  useLayoutEffect(()=>{
    const node=frame.current;
    if(!node)return;
    const update=()=>{if(node.clientWidth)setScale(node.clientWidth/TEMPLATE_STAGE_WIDTH)};
    update();
    const observer=new ResizeObserver(update);
    observer.observe(node);
    return ()=>observer.disconnect();
  },[]);

  const begin=(event:PointerEvent<HTMLElement>,kind:TemplateItemKind)=>{
    if(!interactive||event.button!==0)return;
    event.preventDefault();
    event.currentTarget.focus({preventScroll:true});
    onSelect?.(kind);
    const frameRect=frame.current?.getBoundingClientRect();
    if(!frameRect||!frameRect.width||!frameRect.height)return;
    const itemRect=event.currentTarget.getBoundingClientRect();
    const layout=templateItemLayout(template,kind);
    drag.current={
      kind,pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,x:layout.x,y:layout.y,
      frameWidth:frameRect.width,frameHeight:frameRect.height,
      widthPercent:itemRect.width/frameRect.width*100,heightPercent:itemRect.height/frameRect.height*100,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move=(event:PointerEvent<HTMLElement>)=>{
    const current=drag.current;
    if(!current||current.pointerId!==event.pointerId)return;
    const x=clamp(current.x+(event.clientX-current.startX)/current.frameWidth*100,0,Math.max(0,100-current.widthPercent));
    const y=clamp(current.y+(event.clientY-current.startY)/current.frameHeight*100,0,Math.max(0,100-current.heightPercent));
    onMove?.(current.kind,round(x),round(y));
  };
  const end=(event:PointerEvent<HTMLElement>)=>{
    if(drag.current?.pointerId!==event.pointerId)return;
    drag.current=null;
    if(event.currentTarget.hasPointerCapture?.(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const nudge=(event:KeyboardEvent<HTMLElement>,kind:TemplateItemKind)=>{
    if(!interactive)return;
    const step=event.shiftKey?2:0.5;
    const delta:Record<string,[number,number]>={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]};
    const change=delta[event.key];
    if(!change)return;
    event.preventDefault();
    event.stopPropagation();
    const layout=templateItemLayout(template,kind);
    onMove?.(kind,round(clamp(layout.x+change[0],0,100)),round(clamp(layout.y+change[1],0,100)));
  };

  const slideStyle:CSSProperties={
    ...declarationsToStyle(templateBackgroundDeclarations(template)),
    backgroundColor:template.background,color:template.text,fontFamily:template.bodyFont,
    transform:`scale(${scale})`,width:TEMPLATE_STAGE_WIDTH,height:TEMPLATE_STAGE_HEIGHT,
  };

  return <div className="tss-frame" ref={frame} data-testid={testId} data-interactive={interactive} role="group" aria-label={label}>
    <div className="tss-slide" style={slideStyle}>
      <div className="tss-sample" aria-hidden="true">
        <div className="tss-sample-bar" style={{background:template.accent}} />
        <p className="tss-sample-title" style={{color:template.title,fontFamily:template.headingFont,fontSize:template.titleSize}}>Slide title</p>
        <p className="tss-sample-body" style={{color:template.text,fontFamily:template.bodyFont,fontSize:template.bodySize}}>
          Body text, tables and images use the slide area above the footer.
        </p>
      </div>
      {TEMPLATE_ITEM_KINDS.filter(kind=>templateItemEnabled(template,kind)).map(kind=>{
        const props={
          className:'tss-item',style:declarationsToStyle(templateItemDeclarations(template,kind)),
          'data-testid':`stage-item-${kind}`,'data-selected':interactive&&selected===kind,
          ...(interactive?{
            tabIndex:0,role:'button',draggable:false,
            'aria-label':`${ITEM_LABELS[kind]}. Drag, or use the arrow keys, to move.`,
            onPointerDown:(event:PointerEvent<HTMLElement>)=>begin(event,kind),onPointerMove:move,onPointerUp:end,onPointerCancel:end,
            onFocus:()=>onSelect?.(kind),onKeyDown:(event:KeyboardEvent<HTMLElement>)=>nudge(event,kind),
          }:{'aria-hidden':true}),
        };
        return kind==='logo'
          ?<img key={kind} src={template.logo} alt={interactive?ITEM_LABELS.logo:''} {...props} />
          :<div key={kind} {...props}>{kind==='footer'?template.footerText:slideNumber(0,12)}</div>;
      })}
    </div>
  </div>;
}
