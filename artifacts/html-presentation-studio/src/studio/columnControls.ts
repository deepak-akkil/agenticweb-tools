import { getAtPath } from './preview';
import {
  COLUMN_CONTAINER_TAGS, configureColumns, isWithinPath, moveIntoColumn,
  type ColumnContext, type ColumnLayout,
} from './columns';

type ColumnEditor = {
  context:ColumnContext|null;activePage:string|null;
  selected:{path:number[]}|null;selectedGroup:number[][];
  flushDraft:()=>void;
  mutate:(edit:(doc:Document,root:HTMLElement)=>boolean)=>void;
  finish:(selection:ColumnLayout|null)=>void;
  setStatus:(message:string)=>void;
};

export function getColumnControls(editor:ColumnEditor) {
  const {context,selected,selectedGroup}=editor;
  const paths=selectedGroup.length>1?selectedGroup:selected?[selected.path]:[];
  const targets=(context?.targets||[]).filter(target=>
    !paths.some(path=>isWithinPath(path,target.path)));
  const sharedColumn=paths.length>1?targets.filter(target=>paths.every(path=>isWithinPath(target.path,path)))
    .sort((a,b)=>b.path.length-a.path.length)[0]?.path||null:context?.currentColumnPath||null;
  const fail=(message:string)=>queueMicrotask(()=>editor.setStatus(message));
  const containerFor=(doc:Document,root:HTMLElement)=>{
    const container=context?getAtPath(doc,context.layout.path) as HTMLElement|null:root;
    if(!container||!COLUMN_CONTAINER_TAGS.includes(container.tagName.toLowerCase())){
      fail('Layout failed: Select a container or wait for the slide to finish loading.');
      return null;
    }
    return container;
  };
  const setColumnCount=(count:number)=>{
    if(!editor.activePage){editor.setStatus('Add or open a slide before creating columns.');return}
    if(!Number.isInteger(count)||count<1||count>4){editor.setStatus('Layout failed: Choose 1 to 4 columns.');return}
    editor.flushDraft();
    editor.mutate((doc,root)=>{
      const container=containerFor(doc,root);if(!container)return false;
      const columns=(context?.layout.columnPaths||[])
        .map(path=>getAtPath(doc,path)).filter((el):el is HTMLElement=>!!el&&el.parentElement===container);
      configureColumns(container,count,context?.layout.gap??24,columns);
      return true;
    });
    editor.finish(context?.layout||null);
    editor.setStatus(`${count} column${count===1?'':'s'} applied. Existing content was kept; Ctrl+Z restores the previous layout.`);
  };
  const setColumnGap=(gap:number)=>{
    if(!editor.activePage)return;
    if(!Number.isFinite(gap)||gap<0||gap>120){editor.setStatus('Layout failed: Column gap must be between 0 and 120 pixels.');return}
    editor.flushDraft();
    editor.mutate((doc,root)=>{
      const container=containerFor(doc,root);if(!container)return false;
      if(container.style.gap===`${gap}px`)return false;
      container.style.gap=`${gap}px`;return true;
    });
    editor.setStatus(`Column gap changed to ${gap}px.`);
  };
  const moveSelectedToColumn=(path:number[])=>{
    const target=targets.find(target=>target.path.length===path.length&&target.path.every((part,index)=>part===path[index]));
    if(!editor.activePage||!paths.length||!target){editor.setStatus('Move failed: Select content and a valid destination column.');return}
    editor.flushDraft();
    editor.mutate(doc=>{
      const destination=getAtPath(doc,path) as HTMLElement|null;
      const elements=paths.map(path=>getAtPath(doc,path)).filter((el):el is HTMLElement=>!!el);
      if(!destination||elements.length!==paths.length){fail('Move failed: The selection changed. Select the content again.');return false}
      const known=(context?.targets||[]).map(t=>getAtPath(doc,t.path) as HTMLElement|null).filter((el):el is HTMLElement=>!!el);
      return moveIntoColumn(elements,destination,known);
    });
    editor.finish(null);
    editor.setStatus(`Content moved to ${target.label}. Ctrl+Z restores its previous column.`);
  };
  return {
    columnLayout:context?.layout||null,columnTargets:targets,
    currentColumnPath:sharedColumn,
    setColumnCount,setColumnGap,moveSelectedToColumn,
  };
}