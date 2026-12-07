let sequence=0;

/** Await all text edits queued by the opaque preview before exporting or navigating. */
export function flushDesignBridge(frame:HTMLIFrameElement|null):Promise<void> {
  const source=frame?.contentWindow;
  if(!source)return Promise.resolve();
  const requestId=`design-flush-${++sequence}`;
  return new Promise((resolve,reject)=>{
    const finish=(error?:Error)=>{
      clearTimeout(timer);
      window.removeEventListener('message',receive);
      if(error)reject(error);else resolve();
    };
    const receive=(event:MessageEvent)=>{
      if(event.source!==source||event.data?.__studio!==true
        ||event.data.type!=='flushAck'||event.data.requestId!==requestId)return;
      finish();
    };
    const timer=window.setTimeout(()=>finish(new Error('The slide has not finished saving its text. Wait for the preview to load, then try again.')),2500);
    window.addEventListener('message',receive);
    source.postMessage({__studioFlush:true,requestId},'*');
  });
}