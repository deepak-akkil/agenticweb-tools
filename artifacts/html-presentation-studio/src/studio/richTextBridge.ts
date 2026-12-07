/**
 * Self-installing bridge code for the editable preview. This is injected into
 * the bridge closure before its event listeners so it can use the current
 * selected target/path while owning capture-phase text editing events.
 */
export function richTextBridgeSource(): string {
  return `(()=>{
    if(typeof MODE!=='undefined'&&MODE!=='edit')return;
    const allowedBlocks=new Set(['div','p','h1','h2','h3','h4','h5','h6','blockquote','pre']);
    const inlineTags=new Set(['a','b','strong','em','i','u','s','mark','small','sub','sup','code','span','br','abbr','cite','del','ins','kbd','samp','var','q','time','data','dfn']);
    const textBlocks=new Set(['div','p','h1','h2','h3','h4','h5','h6','blockquote','pre','td','th','caption','button','label','figcaption','dt','dd','summary','address','legend','output']);
    const forbidden=new Set(['body','html','section','table','thead','tbody','tfoot','tr','script','style','link','meta','img','video','audio','source','track','picture','svg','canvas','iframe','object','embed','input','textarea','select','option','hr','form','nav','header','footer','main','aside']);
    let editing=null,savedRange=null,rangeTarget=null;
    function currentTarget(){return editing&&editing.isConnected?editing:(typeof target!=='undefined'&&target&&target.isConnected?target:null)}
    function inlineOnly(el){return Array.from(el.children).every(child=>!child.hasAttribute('data-slide')&&!child.classList.contains('slide')&&child.getAttribute('data-studio-locked')!=='true'&&inlineTags.has(child.tagName.toLowerCase())&&inlineOnly(child))}
    function blockOnly(el){return Array.from(el.children).every(child=>{
      if(child.hasAttribute('data-slide')||child.classList.contains('slide')||child.getAttribute('data-studio-locked')==='true'||(layoutRoot(child)&&!inlineOnly(child)))return false;
      const tag=child.tagName.toLowerCase();
      return inlineTags.has(tag)?inlineOnly(child):textBlocks.has(tag)?blockOnly(child):(tag==='ul'||tag==='ol')&&listOnly(child);
    })}
    function layoutRoot(el){
      const className=el.getAttribute('class')||'',role=el.getAttribute('role')||'',style=el.getAttribute('style')||'';
      return ['data-layout','data-columns','data-grid','data-row'].some(name=>el.hasAttribute(name))
        ||/\\b(?:grid|flex|table|tree|listbox|navigation)\\b/i.test(role)
        ||/(^|[-_\\s])(?:grid|flex|layout|container|columns?|row|table)(?=$|[-_\\s])/i.test(className)
        ||/(?:^|;)\\s*display\\s*:\\s*(?:inline-)?(?:grid|flex|table|contents)\\b|(?:grid-template|flex-direction)\\s*:/i.test(style);
    }
    function listOnly(el){
      const items=Array.from(el.children);
      return items.length>0&&items.every(item=>!item.hasAttribute('data-slide')&&!item.classList.contains('slide')&&item.tagName.toLowerCase()==='li'&&Array.from(item.children).every(child=>{
        const tag=child.tagName.toLowerCase();
        return !child.hasAttribute('data-slide')&&!child.classList.contains('slide')&&!layoutRoot(child)
          &&(inlineTags.has(tag)||(tag==='p'&&inlineOnly(child))||((tag==='ul'||tag==='ol')&&listOnly(child)));
      }))
    }
    function isRich(el){
      if(el?.closest?.('[data-studio-locked="true"]'))return false;
      if(!el||el.nodeType!==1||forbidden.has(el.tagName.toLowerCase())||el.hasAttribute('data-slide')||el.classList.contains('slide')||(el!==editing&&!(el.textContent||'').trim()))return false;
      const tag=el.tagName.toLowerCase();
      if(tag==='ul'||tag==='ol')return listOnly(el);
      if(tag==='li')return !!el.parentElement&&['ul','ol'].includes(el.parentElement.tagName.toLowerCase())
        &&Array.from(el.children).every(child=>{const childTag=child.tagName.toLowerCase();return !child.hasAttribute('data-slide')&&!child.classList.contains('slide')&&!layoutRoot(child)&&(inlineTags.has(childTag)||(childTag==='p'&&inlineOnly(child))||((childTag==='ul'||childTag==='ol')&&listOnly(child)))});
      if(['data-layout','data-columns','data-grid','data-row'].some(name=>el.hasAttribute(name))||(layoutRoot(el)&&!inlineOnly(el)))return false;
      if(inlineTags.has(tag))return inlineOnly(el);
      return textBlocks.has(tag)&&blockOnly(el);
    }
    function elementPath(el){
      if(typeof getPath==='function'){try{return getPath(el)}catch{}}
      const result=[];while(el&&el!==document.body){if(!el.parentElement)return null;result.unshift(Array.prototype.indexOf.call(el.parentElement.children,el));el=el.parentElement}
      return el===document.body?result:null;
    }
    function send(type,payload){
      try{window.parent.postMessage({__studio:true,type,...payload},'*')}catch{}
    }
    function textWords(text){
      const result=[];const re=/[\\p{L}\\p{N}]+(?:['’\\-][\\p{L}\\p{N}]+)*/gu;let match;
      while((match=re.exec(text))&&result.length<500)result.push({start:match.index,end:match.index+match[0].length,word:match[0]});
      return result;
    }
    function inside(range,el){return !!range&&el&&el.contains(range.startContainer)&&el.contains(range.endContainer)}
    function saveSelection(){
      const sel=window.getSelection(),el=editing||currentTarget();
      if(!sel||!sel.rangeCount||!el||!inside(sel.getRangeAt(0),el))return;
      savedRange=sel.getRangeAt(0).cloneRange();rangeTarget=el;
      reportStatus();
    }
    function paragraphBlock(tag){return ['div','p','h1','h2','h3','h4','h5','h6','blockquote','pre','ul','ol','li'].includes(tag)}
    function nodeHasText(node){return node.nodeType===3?!!node.nodeValue:node.nodeType===1&&node.tagName.toLowerCase()!=='br'&&!!node.textContent}
    function startsWithBreak(node){
      if(node.nodeType!==1)return false;
      if(node.tagName.toLowerCase()==='br')return true;
      for(const child of Array.from(node.childNodes)){
        if(child.nodeType===3&&child.nodeValue)return false;
        if(child.nodeType===1){
          if(startsWithBreak(child))return true;
          if(nodeHasText(child))return false;
        }
      }
      return false;
    }
    function normalizeParagraphChildren(parent){
      let lineHasContent=false,pendingBreak=false;
      for(const node of Array.from(parent.childNodes)){
        const tag=node.nodeType===1?node.tagName.toLowerCase():'';
        if(paragraphBlock(tag)){
          if(lineHasContent){parent.insertBefore(document.createElement('br'),node);lineHasContent=false;pendingBreak=false}
          const nested=normalizeParagraphChildren(node);
          while(node.firstChild)parent.insertBefore(node.firstChild,node);
          parent.removeChild(node);
          lineHasContent=nested.lineHasContent;pendingBreak=lineHasContent;
          continue;
        }
        if(pendingBreak&&(nodeHasText(node)||tag==='br')){
          if(tag!=='br'&&!startsWithBreak(node))parent.insertBefore(document.createElement('br'),node);
          pendingBreak=false;lineHasContent=false;
        }
        if(tag==='br'){lineHasContent=false;pendingBreak=false}
        else if(node.nodeType===1){
          const nested=normalizeParagraphChildren(node);
          lineHasContent=nested.lineHasContent||lineHasContent;
        }else if(node.nodeType===3&&node.nodeValue)lineHasContent=true;
      }
      return {lineHasContent};
    }
    function normalizeLiveTextRoot(el){
      const tag=el.tagName.toLowerCase();
      if(tag!=='p'&&!inlineTags.has(tag))return;
      const range=restoreRange(),preserved=range&&range.cloneRange();
      normalizeParagraphChildren(el);
      if(preserved){if(inside(preserved,el))setRange(preserved);else{const fallback=document.createRange();fallback.selectNodeContents(el);fallback.collapse(false);setRange(fallback)}}
    }
    function hasMeaningfulFollowingNode(node,root){
      let current=node;
      while(current&&current!==root){
        let sibling=current.nextSibling;
        while(sibling){
          if(sibling.nodeType===3&&sibling.nodeValue.trim())return true;
          if(sibling.nodeType===1&&sibling.tagName.toLowerCase()!=='br'&&(sibling.textContent||'').trim())return true;
          sibling=sibling.nextSibling;
        }
        current=current.parentNode;
      }
      return false;
    }
    function reportStatus(message){
      const el=editing||currentTarget();if(!el||!isRich(el))return;
      let selectedText='';
      if(savedRange&&rangeTarget===el&&inside(savedRange,el))selectedText=savedRange.toString().slice(0,1000);
       const text=el.textContent||'',words=textWords(text),p=elementPath(el);
      send('richTextStatus',{path:p,active:el===editing,wordCount:words.length,words,selectedText,message:message||''});
    }
    function commit(message){
      const el=editing;if(!el||!el.isConnected)return;
      // Native input has already advanced the caret. Capture it before any
      // normalization restores a range; the prior saved range is now stale.
      saveSelection();
      normalizeLiveTextRoot(el);
      saveSelection();
      const p=elementPath(el);if(!p)return;
      send('richHtml',{path:p,html:el.innerHTML,tag:el.tagName.toLowerCase()});
      reportStatus(message);
    }
    function scheduleCommit(){
      commit();
    }
    function beginEdit(el,selectAll){
      if(!isRich(el)){reportStatus('Select a text container without embedded media to edit its rich text.');return}
      if(typeof flushTextSegment==='function')flushTextSegment();
      if(editing&&editing!==el){commit();editing.contentEditable='false';}
      editing=el;el.contentEditable='true';el.focus();
      if(selectAll){const range=document.createRange();range.selectNodeContents(el);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);savedRange=range.cloneRange();rangeTarget=el}
      else saveSelection();
      reportStatus();
    }
    function restoreRange(){
      const el=editing||currentTarget();
      if(!el||!isRich(el))return null;
      if(savedRange&&rangeTarget===el&&inside(savedRange,el))return savedRange;
      const selection=window.getSelection();
      if(selection&&selection.rangeCount&&inside(selection.getRangeAt(0),el)){
        savedRange=selection.getRangeAt(0).cloneRange();rangeTarget=el;return savedRange;
      }
      return null;
    }
    function ensureEditRange(el){
      if(!editing)beginEdit(el,false);
      let range=restoreRange();
      if(!range){beginEdit(el,true);range=restoreRange()}
      return range;
    }
    function setRange(range){
      const selection=window.getSelection();if(!selection)return;
      selection.removeAllRanges();selection.addRange(range);savedRange=range.cloneRange();rangeTarget=editing||currentTarget();
    }
    function selectedTextNodes(range,el){
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);const nodes=[];
      while(walker.nextNode()){
        const node=walker.currentNode;
        if(!node.nodeValue||!range.intersectsNode(node))continue;
        let start=node===range.startContainer?range.startOffset:0;
        let end=node===range.endContainer?range.endOffset:node.nodeValue.length;
        start=Math.max(0,Math.min(start,node.nodeValue.length));end=Math.max(start,Math.min(end,node.nodeValue.length));
        if(end>start)nodes.push({node,start,end});
      }
      return nodes;
    }
    function wrapSelected(range,el,tagName,attrs){
      const pieces=selectedTextNodes(range,el);if(!pieces.length)return false;
      const wrapped=[];
      for(const piece of pieces.reverse()){
        let selected=piece.node;
        if(piece.end<selected.nodeValue.length)selected.splitText(piece.end);
        if(piece.start>0)selected=selected.splitText(piece.start);
        const wrapper=document.createElement(tagName);
        for(const [name,value] of Object.entries(attrs||{}))wrapper.setAttribute(name,value);
        selected.parentNode.insertBefore(wrapper,selected);wrapper.appendChild(selected);wrapped.unshift(selected);
      }
      const next=document.createRange();next.setStart(wrapped[0],0);next.setEnd(wrapped[wrapped.length-1],wrapped[wrapped.length-1].nodeValue.length);setRange(next);
      return true;
    }
    function rangeElement(range,el){
      let node=range.commonAncestorContainer.nodeType===1?range.commonAncestorContainer:range.commonAncestorContainer.parentElement;
      while(node&&node!==el&&!el.contains(node))node=node.parentElement;
      return node&&el.contains(node)?node:el;
    }
    function setInlineStyle(property,value,tag='span'){
      const el=editing||currentTarget(),range=restoreRange();
      if(!el||!range||range.collapsed){reportStatus('Select one or more words to format.');return false}
      if(!editing)beginEdit(el,false);
      if(!editing)return false;
      return wrapSelected(range,el,tag,{style:property+':'+value});
    }
    function cleanSelectedFormatting(range,el){
      return wrapSelected(range,el,'span',{style:'font-weight:normal !important;font-style:normal !important;text-decoration:none !important;color:inherit !important;background-color:transparent !important;font-size:inherit !important;font-family:inherit !important;text-transform:none !important;letter-spacing:normal !important;text-shadow:none !important;vertical-align:baseline !important'});
    }
    function safeLink(value){
      const link=String(value||'').trim().replace(/[\\u0000-\\u0020\\u007f-\\u009f]/g,'');
      return link.length<=2048&&!link.startsWith('//')&&(/^(https?:|mailto:|tel:)/i.test(link)||! /^[a-z][a-z0-9+.-]*:/i.test(link))?link:'';
    }
    function applyInline(command,payload){
      const el=editing||currentTarget(),range=restoreRange();
      if(!el||!range||range.collapsed){reportStatus('Select one or more words to format.');return}
      if(!editing)beginEdit(el,false);
      const selectionNode=range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement;
      const computed=selectionNode?getComputedStyle(selectionNode):null;
      let property='',value='';
      if(command==='bold'){property='font-weight';value=computed&&Number.parseInt(computed.fontWeight,10)>=600?'normal':'700'}
      else if(command==='italic'){property='font-style';value=computed&&computed.fontStyle==='italic'?'normal':'italic'}
      else if(command==='underline'){property='text-decoration';value=computed&&computed.textDecorationLine.includes('underline')?'none':'underline'}
      else if(command==='color'){property='color';value=payload}
      else if(command==='fontsize'){property='font-size';value=payload}
      else if(command==='highlight'){property='background-color';value=payload}
      else if(command==='case'){property='text-transform';value=payload}
      if(property&&typeof CSS!=='undefined'&&CSS.supports(property,value)&&setInlineStyle(property,value))scheduleCommit();
      else reportStatus('The selection could not be formatted.');
    }
    function selectedBlock(range,el){
      let node=range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement;
      while(node&&node!==el&&!allowedBlocks.has(node.tagName.toLowerCase()))node=node.parentElement;
      return node&&(node!==el||allowedBlocks.has(el.tagName.toLowerCase()))?node:null;
    }
    function copyAttributes(from,to){for(const attribute of Array.from(from.attributes))to.setAttribute(attribute.name,attribute.value)}
    function replaceEditableRoot(oldEl,nextEl,range,rangeParent=nextEl,mapRootOffset=offset=>offset,mapRangeNode=node=>node){
      const startNode=range&&range.startContainer===oldEl?rangeParent:range?.startContainer;
      const startOffset=range&&range.startContainer===oldEl?mapRootOffset(range.startOffset):range?.startOffset;
      const endNode=range&&range.endContainer===oldEl?rangeParent:range?.endContainer;
      const endOffset=range&&range.endContainer===oldEl?mapRootOffset(range.endOffset):range?.endOffset;
      const mappedStart=range&&startNode!==range.startContainer?startNode:mapRangeNode(startNode);
      const mappedEnd=range&&endNode!==range.endContainer?endNode:mapRangeNode(endNode);
      oldEl.parentNode.replaceChild(nextEl,oldEl);
      nextEl.contentEditable='true';editing=nextEl;
      if(typeof target!=='undefined'&&target===oldEl){target=nextEl;if(typeof path!=='undefined')path=elementPath(nextEl)}
      if(range&&mappedStart&&mappedEnd){
        const nextRange=document.createRange();
        nextRange.setStart(mappedStart,Math.min(startOffset,mappedStart.nodeType===1?mappedStart.childNodes.length:mappedStart.nodeValue.length));
        nextRange.setEnd(mappedEnd,Math.min(endOffset,mappedEnd.nodeType===1?mappedEnd.childNodes.length:mappedEnd.nodeValue.length));
        setRange(nextRange);
      }
      if(typeof paint==='function')paint();
      return nextEl;
    }
    function setBlock(tagName){
      if(!/^h[1-6]$|^p$|^blockquote$|^pre$/.test(tagName))return;
      const el=editing||currentTarget();
      if(!el){reportStatus('Select a text container first.');return}
      const range=ensureEditRange(el),block=range&&selectedBlock(range,el);
      if(!el||!block){reportStatus('Select text inside a paragraph or heading to change its block style.');return}
      if(block===el){
        const replacement=document.createElement(tagName);copyAttributes(el,replacement);
        while(el.firstChild)replacement.appendChild(el.firstChild);
        replaceEditableRoot(el,replacement,range);
        scheduleCommit();return;
      }
      const replacement=document.createElement(tagName);
      copyAttributes(block,replacement);
      while(block.firstChild)replacement.appendChild(block.firstChild);
      block.parentNode.replaceChild(replacement,block);
      scheduleCommit();
    }
    function applyList(kind){
      const el=editing||currentTarget();if(!el||!isRich(el))return;
      const range=ensureEditRange(el);
      const block=range&&selectedBlock(range,el);
      if(!block){reportStatus('Select a paragraph inside a text container before creating a list.');return}
      if(block===el){
        const list=document.createElement(kind==='ol'?'ol':'ul'),item=document.createElement('li');
        copyAttributes(el,list);
        while(el.firstChild)item.appendChild(el.firstChild);
        list.appendChild(item);
        replaceEditableRoot(el,list,range,item);
        scheduleCommit();return;
      }
      let top=block;while(top.parentElement&&top.parentElement!==el)top=top.parentElement;
      if(top.parentElement!==el||!['p','h1','h2','h3','h4','h5','h6','blockquote','div'].includes(top.tagName.toLowerCase())){reportStatus('Lists can be created from paragraphs within the selected text container.');return}
      const list=document.createElement(kind==='ol'?'ol':'ul'),item=document.createElement('li');
      for(const attribute of Array.from(top.attributes))if(['class','id','style','title','lang','dir'].includes(attribute.name))item.setAttribute(attribute.name,attribute.value);
      while(top.firstChild)item.appendChild(top.firstChild);
      top.parentNode.replaceChild(list,top);list.appendChild(item);scheduleCommit();
    }
    function unlist(){
      const el=editing||currentTarget();
      if(!el||!isRich(el)){reportStatus('Select a text container first.');return}
      let range=ensureEditRange(el);
      let node=range&&(range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement);
      let item=node&&node.closest('li');
      if(!item){
        item=el.querySelector('li');
        if(item){
          const fallbackRange=document.createRange();fallbackRange.selectNodeContents(item);setRange(fallbackRange);range=fallbackRange;
        }
      }
      const list=item&&item.parentElement;
      if(!item||!list||!el.contains(list)){reportStatus('Place the text cursor inside a list item to remove its list.');return}
      const paragraph=document.createElement('p');
      if(list.children.length===1){
        if(list===el){
          copyAttributes(list,paragraph);
          while(item.firstChild)paragraph.appendChild(item.firstChild);
          replaceEditableRoot(list,paragraph,range,paragraph,offset=>offset===0?0:paragraph.childNodes.length,n=>n===item?paragraph:n);
        }else{
          copyAttributes(item,paragraph);
          while(item.firstChild)paragraph.appendChild(item.firstChild);
          list.parentNode.replaceChild(paragraph,list);
        }
      }else{
        copyAttributes(item,paragraph);
        while(item.firstChild)paragraph.appendChild(item.firstChild);
        list.parentNode.insertBefore(paragraph,list.nextSibling);item.remove();
      }
      scheduleCommit();
    }
    function unlink(){
      const range=restoreRange(),el=editing||currentTarget();if(!range||!el)return;
      const node=range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement;
      const anchor=node&&node.closest('a');if(anchor&&el.contains(anchor)){const parent=anchor.parentNode;while(anchor.firstChild)parent.insertBefore(anchor.firstChild,anchor);anchor.remove();scheduleCommit()}
      else reportStatus('The current selection is not a hyperlink.');
    }
    function removeFormat(){
      const el=editing||currentTarget(),range=restoreRange();if(!el||!range||range.collapsed){reportStatus('Select text before removing its formatting.');return}
      if(!editing)beginEdit(el,false);
      if(cleanSelectedFormatting(range,el))scheduleCommit();
    }
    function run(command){
      if(typeof command!=='string'||command.length>600)return;
      const targetEl=currentTarget();
      if(command==='edit'){if(targetEl)beginEdit(targetEl,false);else reportStatus('Select a text container first.');return}
      if(command==='edit-all'){if(targetEl)beginEdit(targetEl,true);else reportStatus('Select a text container first.');return}
      if(command==='exit'){if(typeof flushTextSegment==='function')flushTextSegment();if(editing){commit();editing.contentEditable='false';editing=null;savedRange=null;rangeTarget=null}return}
      if(command==='undo'||command==='redo'){if(editing)commit();send('history',{action:command,path:[]});return}
      if(command==='bold'||command==='italic'||command==='underline'){applyInline(command,'');return}
      if(command==='removeFormat'){removeFormat();return}
      if(command==='unlink'){unlink();return}
      if(command==='list:ul'||command==='list:ol'){applyList(command.slice(5));return}
      if(command==='list:none'){unlist();return}
      if(command.startsWith('block:')){setBlock(command.slice(6));return}
      const colon=command.indexOf(':');if(colon<0)return;
      const kind=command.slice(0,colon),payload=command.slice(colon+1).trim();
      if(kind==='color'||kind==='highlight'){
        if(typeof CSS==='undefined'||!CSS.supports('color',payload))return;
        applyInline(kind,payload);return
      }
      if(kind==='fontsize'&&/^(?:\\d+(?:\\.\\d+)?)(?:px|pt|em|rem|%)$/i.test(payload)&&parseFloat(payload)>0&&parseFloat(payload)<=240){applyInline(kind,payload);return}
      if(kind==='case'&&['uppercase','lowercase','capitalize','none'].includes(payload)){applyInline(kind,payload);return}
      if(kind==='link'){
        const href=safeLink(payload),el=editing||currentTarget(),range=restoreRange();
        if(!href||!el||!range||range.collapsed){reportStatus('Select text and enter a safe web, mail, or telephone link.');return}
        if(!editing)beginEdit(el,false);
        const textNode=range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement;
        const existing=textNode&&textNode.closest('a');
        if(existing&&el.contains(existing)){existing.setAttribute('href',href);existing.setAttribute('rel','noopener noreferrer');scheduleCommit()}
        else if(wrapSelected(range,el,'a',{href,rel:'noopener noreferrer'}))scheduleCommit();
        return
      }
    }
    window.addEventListener('message',event=>{
      if(event.source!==window.parent)return;
      const data=event.data;
      if(!data)return;
      if(data.__studioFlush===true&&typeof data.requestId==='string'&&data.requestId.length<=128){
        if(editing)commit();
        if(typeof flushTextSegment==='function')flushTextSegment();
        send('flushAck',{requestId:data.requestId});
        return;
      }
      const command=typeof data.__studioDesignCommand==='string'?data.__studioDesignCommand:
        data.__studioDesignCommand===true&&typeof data.command==='string'?data.command:null;
      if(typeof command!=='string'||command.length>600)return;
      run(command);
    });
    document.addEventListener('selectionchange',saveSelection,true);
    document.addEventListener('beforeinput',event=>{
      const el=editing,rootTag=el&&el.tagName.toLowerCase();
      if(!el||event.target!==el&&!el.contains(event.target)||!['insertParagraph','insertLineBreak'].includes(event.inputType)
        ||rootTag!=='p'&&!inlineTags.has(rootTag)&&!['td','th','caption','button','label','figcaption','dt','dd','summary','legend','output','li'].includes(rootTag)&&!layoutRoot(el))return;
      event.preventDefault();event.stopImmediatePropagation();
      saveSelection();
      let range=restoreRange();
      if(!range){range=document.createRange();range.selectNodeContents(el);range.collapse(false);setRange(range)}
      range.deleteContents();
      const lineBreak=document.createElement('br');range.insertNode(lineBreak);
      if(!hasMeaningfulFollowingNode(lineBreak,el)){
        const next=lineBreak.nextSibling;
        if(!next||next.nodeType!==1||next.tagName.toLowerCase()!=='br')lineBreak.parentNode.insertBefore(document.createElement('br'),next||null);
      }
      range.setStartAfter(lineBreak);range.collapse(true);setRange(range);
      commit();
    },true);
    document.addEventListener('pointerdown',event=>{
      if(editing&&!editing.contains(event.target)){
        commit();editing.contentEditable='false';editing=null;savedRange=null;rangeTarget=null;
      }
    },true);
    document.addEventListener('dblclick',event=>{
      if(typeof textSegmentDraft!=='undefined'&&textSegmentDraft?.span.contains(event.target))return;
      if(event.target?.closest?.('[data-studio-locked="true"]'))return;
      let el=event.target?.nodeType===1?event.target:event.target?.parentElement;
      while(el&&el!==document.body){
        if(el.hasAttribute('data-slide')||el.classList.contains('slide')){el=null;break;}
        if(isRich(el))break;
        if(layoutRoot(el)||forbidden.has(el.tagName.toLowerCase())){el=null;break;}
        el=el.parentElement;
      }
      if(!el||!isRich(el))return;
      event.preventDefault();event.stopImmediatePropagation();
      if(typeof select==='function')select(el);
      else {if(typeof target!=='undefined')target=el;if(typeof path!=='undefined')path=elementPath(el);}
      beginEdit(el,true);
    },true);
    document.addEventListener('paste',event=>{
      if(!editing||event.target!==editing&&!editing.contains(event.target))return;
      event.preventDefault();event.stopImmediatePropagation();
      const text=event.clipboardData?.getData('text/plain')||'';
      const range=restoreRange();if(!range)return;
      range.deleteContents();
      const lines=text.replace(/\\r\\n?/g,'\\n').split('\\n');
      for(let index=0;index<lines.length;index++){
        if(lines[index]){const node=document.createTextNode(lines[index]);range.insertNode(node);range.setStartAfter(node)}
        if(index<lines.length-1){const lineBreak=document.createElement('br');range.insertNode(lineBreak);range.setStartAfter(lineBreak)}
      }
      range.collapse(true);setRange(range);scheduleCommit();
    },true);
    document.addEventListener('input',event=>{
      if(editing&&(event.target===editing||editing.contains(event.target)))commit();
    },true);
    document.addEventListener('focusout',event=>{
      if(editing&&(event.target===editing||editing.contains(event.target))){
        saveSelection();commit();event.stopImmediatePropagation();
      }
    },true);
    document.addEventListener('keydown',event=>{
      if(!editing||!(event.target===editing||editing.contains(event.target)))return;
      // Space activates native buttons/summary controls instead of reaching
      // their editable text. Insert it through the browser's editing command.
      if(event.key===' '&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&editing.closest('button,summary')){
        event.preventDefault();event.stopImmediatePropagation();
        if(document.execCommand('insertText',false,' '))commit();
        else reportStatus('The browser could not insert a space in this control.');
        return;
      }
      if(!(event.ctrlKey||event.metaKey))return;
      const key=event.key.toLowerCase();
      if(key==='b'||key==='i'||key==='u'){
        event.preventDefault();event.stopImmediatePropagation();applyInline(key==='b'?'bold':key==='i'?'italic':'underline','');
      }else if(key==='z'||key==='y'){
        event.preventDefault();event.stopImmediatePropagation();commit();
        send('history',{action:key==='y'||event.shiftKey?'redo':'undo',path:[]});
      }
    },true);
    window.addEventListener('beforeunload',()=>{if(editing)commit()});
    if(window.__studioRichTextTestHooks)Object.assign(window.__studioRichTextTestHooks,{
      isRich,run,beginEdit,selectedBlock,state:()=>({editing,target:typeof target!=='undefined'?target:null,savedRange,rangeTarget}),
    });
  })();`;
}