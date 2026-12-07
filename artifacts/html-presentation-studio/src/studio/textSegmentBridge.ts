/** Edit a direct text node without replacing its neighbouring icons or media. */
export function textSegmentBridge() {
  return `
    let textSegmentDraft=null;
    function saveTextSegment(){
      const draft=textSegmentDraft;if(!draft)return;
      const text=draft.span.innerText??draft.span.textContent??'';
      if(text!==draft.last){draft.last=text;post('textSegment',{path:draft.path,index:draft.index,text});}
    }
    function flushTextSegment(){
      const draft=textSegmentDraft;if(!draft)return;
      saveTextSegment();
      const original=draft.original,trimmed=(draft.span.innerText??draft.span.textContent??'').trim();
      const leading=original.trim()?(original.match(/^\\s*/)?.[0]||''):draft.index===0?'':original;
      const trailing=original.trim()?(original.match(/\\s*$/)?.[0]||''):draft.index===0?original:'';
      draft.node.textContent=(leading+trimmed+trailing)||' ';
      textSegmentDraft=null;
      draft.span.replaceWith(draft.node);
    }
    document.addEventListener('pointerdown',event=>{
      if(!textSegmentDraft)return;
      if(textSegmentDraft.span.contains(event.target)){event.stopImmediatePropagation();return;}
      flushTextSegment();
    },true);
    document.addEventListener('click',event=>{
      if(textSegmentDraft?.span.contains(event.target)){
        event.stopImmediatePropagation();
        if(event.target.closest?.('a'))event.preventDefault();
      }
    },true);
    document.addEventListener('dblclick',event=>{
      if(textSegmentDraft?.span.contains(event.target)){event.stopImmediatePropagation();return;}
      const range=document.caretRangeFromPoint?.(event.clientX,event.clientY);
      const position=!range&&document.caretPositionFromPoint?.(event.clientX,event.clientY);
      const node=range?.startContainer||position?.offsetNode;
      const parent=node?.parentElement;
      if(!parent||node.nodeType!==3||!node.textContent?.trim()||isSlide(parent)
        ||designIsLocked(parent)||!contentElement(parent)||NON_TEXT_TAGS.includes(parent.tagName.toLowerCase()))return;
      const p=getPath(parent);if(!p)return;
      event.preventDefault();event.stopImmediatePropagation();
      flushTextSegment();
      const index=Array.prototype.indexOf.call(parent.childNodes,node);
      const span=document.createElement('span'),original=node.textContent;
      span.textContent=original;span.contentEditable='plaintext-only';
      span.style.cssText='display:inline!important;font:inherit!important;color:inherit!important;margin:0!important;padding:0!important;pointer-events:auto!important';
      select(parent);
      node.replaceWith(span);
      textSegmentDraft={node,span,original,path:p,index,last:original};
      span.focus();
      const selected=document.createRange();selected.selectNodeContents(span);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(selected);
    },true);
    document.addEventListener('input',event=>{if(textSegmentDraft?.span.contains(event.target))saveTextSegment();},true);
    document.addEventListener('focusout',event=>{if(event.target===textSegmentDraft?.span)flushTextSegment();},true);
    document.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&textSegmentDraft?.span.contains(event.target)){
        event.preventDefault();event.stopImmediatePropagation();flushTextSegment();
      }
    },true);
  `;
}