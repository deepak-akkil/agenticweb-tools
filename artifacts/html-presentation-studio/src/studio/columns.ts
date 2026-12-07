export type ColumnTarget = {path:number[];label:string};
export type ColumnLayout = {
  path:number[];tag:string;label:string;count:number;gap:number;
  columnPaths:number[][];
};
export type ColumnContext = {
  layout:ColumnLayout;targets:ColumnTarget[];currentColumnPath:number[]|null;
};

export const COLUMN_CONTAINER_TAGS=['body','div','section','main','article','aside','header','footer','td'];

export function isWithinPath(parent:number[],child:number[]) {
  return parent.length<=child.length&&parent.every((part,index)=>child[index]===part);
}

function makeColumn(doc:Document) {
  const column=doc.createElement('div');
  column.setAttribute('data-studio-column','');
  column.setAttribute('data-studio-generated-column','');
  column.style.cssText='min-width:0;min-height:80px;position:relative';
  return column;
}

// Place existing elements into normal column flow without carrying over their
// old absolute coordinates/drag offsets. Identity, text, media and animations stay.
export function flowInColumn(element:HTMLElement) {
  element.style.position='relative';
  for(const property of ['left','top','right','bottom'])element.style.setProperty(property,'auto');
  element.style.translate='none';
  element.style.removeProperty('grid-column');
  element.style.removeProperty('grid-row');
  element.style.removeProperty('order');
  if(!['img','video','audio','canvas','svg'].includes(element.tagName.toLowerCase()))element.style.width='auto';
  else {element.style.maxWidth='100%';element.style.height='auto'}
  if(element.style.height.endsWith('%')){
    element.style.height='auto';
    if(!element.children.length&&!element.textContent?.trim()&&element.tagName==='DIV')element.style.minHeight='80px';
  }
}

export function configureColumns(container:HTMLElement,count:number,gap:number,existingColumns:HTMLElement[]=[]) {
  const doc=container.ownerDocument;
  let columns=existingColumns.filter(column=>column.parentElement===container);
  if(!columns.length&&container.hasAttribute('data-studio-columns')){
    columns=Array.from(container.children).filter((child):child is HTMLElement=>child.hasAttribute('data-studio-column'));
  }
  if(!columns.length){
    columns=Array.from({length:count},()=>makeColumn(doc));
    const content=Array.from(container.childNodes).filter(node=>
      node.nodeType===3 ? !!node.textContent?.trim()
        : node.nodeType===1&&!['SCRIPT','STYLE','LINK','META','TEMPLATE'].includes((node as Element).tagName));
    const size=Math.max(1,Math.ceil(content.length/count));
    content.forEach((node,index)=>{
      if(node.nodeType===1)flowInColumn(node as HTMLElement);
      columns[Math.min(count-1,Math.floor(index/size))].append(node);
    });
    columns.forEach(column=>container.append(column));
  }else{
    while(columns.length<count){
      const column=makeColumn(doc);container.append(column);columns.push(column);
    }
    while(columns.length>count){
      const removed=columns.pop()!,destination=columns[count-1];
      if(removed.hasAttribute('data-studio-generated-column')){
        while(removed.firstChild)destination.append(removed.firstChild);
        removed.remove();
      }else{
        // Imported wrappers can carry IDs/styles/animations: preserve them.
        removed.removeAttribute('data-studio-column');
        flowInColumn(removed);destination.append(removed);
      }
    }
  }
  container.setAttribute('data-studio-columns',String(count));
  container.style.display='grid';
  container.style.gridTemplateColumns=`repeat(${count}, minmax(0, 1fr))`;
  container.style.gap=`${gap}px`;
  container.style.alignItems='start';
  container.style.removeProperty('column-count');
  columns.forEach((column,index)=>{
    column.setAttribute('data-studio-column',String(index+1));
    column.style.minWidth='0';
    column.style.minHeight=column.style.minHeight||'80px';
    column.style.removeProperty('grid-column');
    column.style.removeProperty('grid-row');
    if(column.style.width.endsWith('%'))column.style.width='auto';
    if(column.style.flexBasis.endsWith('%'))column.style.flexBasis='auto';
  });
}

export function moveIntoColumn(elements:HTMLElement[],destination:HTMLElement,knownColumns:HTMLElement[]=[]) {
  const roots=elements.filter(element=>!elements.some(parent=>parent!==element&&parent.contains(element)))
    .sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
  let moved=false;
  for(const element of roots){
    if(element===destination||element.contains(destination)||element.parentElement===destination)continue;
    const parent=element.parentElement;
    const isColumn=element.hasAttribute('data-studio-column')||knownColumns.includes(element);
    if(isColumn&&parent){
      const siblings=knownColumns.filter(column=>column.parentElement===parent);
      if(!siblings.includes(element))siblings.push(element);
      if(!parent.hasAttribute('data-studio-columns')){
        parent.setAttribute('data-studio-columns',String(siblings.length));
        siblings.forEach((column,index)=>column.setAttribute('data-studio-column',String(index+1)));
      }
      const placeholder=makeColumn(element.ownerDocument);
      placeholder.setAttribute('data-studio-column',element.getAttribute('data-studio-column')||'1');
      parent.insertBefore(placeholder,element);
      element.removeAttribute('data-studio-column');
      element.removeAttribute('data-studio-generated-column');
    }
    flowInColumn(element);
    destination.append(element);
    moved=true;
  }
  return moved;
}
