import { useEffect, useState } from 'react';
import type { usePresentationStudio } from './usePresentationStudio';

type Studio = ReturnType<typeof usePresentationStudio>;

function SegmentField({ studio, index, text, number }: { studio:Studio; index:number; text:string; number:number }) {
  const [draft,setDraft]=useState(text);
  useEffect(()=>setDraft(text),[text]);
  return <label className="field">
    <span className="field-label">Text segment {number}</span>
    <textarea className="field-textarea" value={draft} data-testid={`input-text-segment-${index}`}
      onChange={event=>{setDraft(event.target.value);studio.previewTextSegment(index,event.target.value)}}
      onBlur={()=>{if(draft!==text)studio.updateTextSegment(index,draft)}}
      onKeyDown={event=>{if((event.ctrlKey||event.metaKey)&&event.key==='Enter')event.currentTarget.blur()}} />
  </label>;
}

export function MixedTextControls({studio}:{studio:Studio}) {
  return <div data-testid="mixed-text-controls">
    <p className="field-hint">Edit the plain-text parts below. Colored or emphasized parts keep their formatting; select them separately to edit their text.</p>
    {(studio.selected?.textSegments||[]).map((segment,number)=>
      <SegmentField key={segment.index} studio={studio} index={segment.index} text={segment.text} number={number+1} />)}
  </div>;
}