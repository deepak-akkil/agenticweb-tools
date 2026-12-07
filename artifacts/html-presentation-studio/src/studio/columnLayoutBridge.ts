import { COLUMN_CONTAINER_TAGS } from './columns';

export function columnLayoutBridge(){
  return `
    const COLUMN_CONTAINERS=${JSON.stringify(COLUMN_CONTAINER_TAGS)};
    function layoutChildren(el){return [...el.children].filter(child=>!child.matches('script,style,link,meta,template,[data-studio-outline],[data-studio-handle],[data-studio-marquee],[data-studio-group-outline]'))}
    function layoutRoot(){return ROOT?byPath(ROOT):document.body}
    function columnDefinition(el){
      const children=layoutChildren(el),c=getComputedStyle(el);
      const managed=el.hasAttribute('data-studio-columns');
      const count=managed?Number(el.getAttribute('data-studio-columns')):c.display==='grid'?c.gridTemplateColumns.split(' ').filter(value=>value&&!value.startsWith('[')).length:c.display==='flex'&&c.flexDirection==='row'?children.length:1;
      if(count<1||count>6||(!managed&&(count<2||children.length!==count)))return null;
      const columns=managed?children.filter(child=>child.hasAttribute('data-studio-column')):children;
      return columns.length===count?{el,count,columns,gap:parseFloat(c.columnGap)||0}:null;
    }
    function columnInfo(element){
      const root=layoutRoot(),definitions=[root,...root.querySelectorAll('*')].filter(el=>COLUMN_CONTAINERS.includes(el.tagName.toLowerCase())&&el.getBoundingClientRect().width>0).map(columnDefinition).filter(Boolean);
      let container=null;
      const parent=element?.parentElement,ok=el=>el&&root.contains(el);
      if(element){
        if(COLUMN_CONTAINERS.includes(element.tagName.toLowerCase())&&columnDefinition(element))container=element;
        else if(ok(parent)&&COLUMN_CONTAINERS.includes(parent.tagName.toLowerCase())&&columnDefinition(parent)?.columns.includes(element))container=parent;
        else if(COLUMN_CONTAINERS.includes(element.tagName.toLowerCase())&&!element.hasAttribute('data-studio-column')&&layoutChildren(element).length>0)container=element;
        else {
          for(let a=parent;ok(a);a=a.parentElement){if(COLUMN_CONTAINERS.includes(a.tagName.toLowerCase())&&columnDefinition(a)){container=a;break}}
          if(!container)container=parent;
        }
      }
      while(container&&root.contains(container)&&!COLUMN_CONTAINERS.includes(container.tagName.toLowerCase()))container=container.parentElement;
      container=container&&root.contains(container)?container:root;
      const definition=columnDefinition(container),c=getComputedStyle(container);
      const label=container===root?'Slide':container.id?'#'+container.id:container.tagName.toLowerCase()+' container';
      const targets=definitions.flatMap((definition,i)=>definition.columns.map((column,index)=>({path:getPath(column),label:(definition.el.id?'#'+definition.el.id:'Layout '+(i+1))+' · Column '+(index+1)})));
      const current=targets.filter(option=>{const col=byPath(option.path);return element&&col.contains(element)}).sort((a,b)=>b.path.length-a.path.length)[0];
      return {layout:{path:getPath(container)||[],tag:container.tagName.toLowerCase(),label,count:definition?.count||1,gap:definition?.gap??(parseFloat(c.columnGap)||24),columnPaths:definition?definition.columns.map(getPath):[]},targets,currentColumnPath:current?.path||null};
    }
    function postColumns(element){post('columns',{columns:columnInfo(element),path:[]})}
  `;
}