import type { StudioFiles } from './preview';

export type DesignSelection = {
  path:number[]; tag:string; styles:Record<string,string>; isSlide?:boolean;
};
export type DesignToolsApi = {
  files:StudioFiles;
  pages:string[];
  activePage:string|null;
  selected:DesignSelection|null;
  selectedPaths:number[][];
  editActive:(edit:(doc:Document,root:HTMLElement)=>void,label:string,options?:{preserveSelection?:boolean})=>void;
  flush:()=>Promise<void>;
  editPages:(pages:string[],edit:(doc:Document,root:HTMLElement,page:string)=>void,label:string)=>void;
  editFiles:(edit:(files:StudioFiles)=>StudioFiles,label:string)=>void;
  send:(command:Record<string,unknown>)=>void;
  updateStyles:(styles:Record<string,string>)=>void;
  status:(message:string)=>void;
};