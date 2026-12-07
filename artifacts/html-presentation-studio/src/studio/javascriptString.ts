// Embedded presentations contain JavaScript string literals, not necessarily
// JSON strings. Decode literal syntax only; never evaluate imported code.
export function readJavaScriptString(literal:string):string {
  const quote=literal[0];
  if((quote!=='"'&&quote!=="'")||literal.at(-1)!==quote)throw new Error('Unterminated embedded slide string.');
  if(quote==='"'){
    try{return JSON.parse(literal) as string}catch{/* Valid JS escapes can be invalid JSON. */}
  }
  const end=literal.length-1,parts:string[]=[];
  const escapes:Record<string,string>={b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v'};
  let position=1;
  const appendPlain=(text:string)=>{
    if(/[\r\n]/.test(text)||text.includes(quote))throw new Error('Invalid unescaped line break or quote in embedded slide string.');
    parts.push(text);
  };
  while(position<end){
    const slash=literal.indexOf('\\',position);
    if(slash<0||slash>=end){appendPlain(literal.slice(position,end));break}
    appendPlain(literal.slice(position,slash));
    let next=slash+1;
    if(next>=end)throw new Error('Unterminated escape in embedded slide string.');
    const escape=literal[next++];
    if(escape==='\n'){position=next;continue}
    if(escape==='\r'){if(literal[next]==='\n')next++;position=next;continue}
    if(escape==='x'||escape==='u'){
      let hex:string;
      if(escape==='u'&&literal[next]==='{'){
        const close=literal.indexOf('}',next+1);
        if(close<0||close>=end)throw new Error('Invalid Unicode escape in embedded slide string.');
        hex=literal.slice(next+1,close);next=close+1;
        if(!/^[0-9a-f]+$/i.test(hex)||parseInt(hex,16)>0x10ffff)throw new Error('Invalid Unicode escape in embedded slide string.');
        parts.push(String.fromCodePoint(parseInt(hex,16)));
      }else{
        const length=escape==='x'?2:4;
        hex=literal.slice(next,next+length);
        if(next+length>end||hex.length!==length||!/^[0-9a-f]+$/i.test(hex))throw new Error('Invalid hexadecimal escape in embedded slide string.');
        parts.push(String.fromCharCode(parseInt(hex,16)));next+=length;
      }
    }else if(/[0-7]/.test(escape)){
      // Classic (non-module) scripts can contain legacy octal escapes.
      let octal=escape;
      const limit=escape<'4'?3:2;
      while(octal.length<limit&&next<end&&/[0-7]/.test(literal[next]))octal+=literal[next++];
      parts.push(String.fromCharCode(parseInt(octal,8)));
    }else{
      // JS identity escapes such as \\', \\`, or \\_ drop the backslash.
      parts.push(escapes[escape]??escape);
    }
    position=next;
  }
  return parts.join('');
}