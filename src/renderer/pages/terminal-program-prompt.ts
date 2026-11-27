import type {Terminal} from '@xterm/xterm';

export interface ProgramOption { value:string; label:string; checked?:boolean }
export interface ProgramPrompt {
  title:string; kind:'confirm'|'text'|'choice'|'multiple'; options:ProgramOption[];
  initial?:number; separator?:string; native?:boolean;
}
export const sensitiveProgramPrompt=/password|passphrase|passcode|\b(?:pin|otp)\b|secret|token|credential|(?:api|private)[ _-]?key|(?:verification|authentication) code|one.time|密码|口令|密钥|验证码|令牌/i;
const selector=/select|choose|choice|pick|which|enter.*(?:number|option)|option|选择|请选择|输入.*(?:编号|序号|数字)/i;
const multiple=/multiple|one or more|all that apply|separat|多选|可选多项|多个|分隔|分隔符/i;
const end=/[:：?？]\s*$/;

function numbered(line:string) {
  const match=/^\s*(?:\[(\d{1,3})\]|(\d{1,3})[.)、:：])\s*(\S.*)$/.exec(line);
  return match ? {value:match[1] ?? match[2]!,label:match[3]!} : undefined;
}

export function parseProgramPrompt(rows:string[],cursor:number):ProgramPrompt|undefined {
  const current=rows[cursor]?.trim();
  if (current===undefined || sensitiveProgramPrompt.test(current)) return;
  const confirm=/^(.*?)\s*[\[（(]\s*(y(?:es)?|n(?:o)?)\s*\/\s*(y(?:es)?|n(?:o)?)\s*[\]）)]\s*[:：?？]?$/i.exec(current);
  if (confirm && confirm[2]![0]!.toLowerCase()!==confirm[3]![0]!.toLowerCase()) {
    const yes=confirm[2]!.length===1 && confirm[3]!.length===1 ? ['y','n'] : ['yes','no'];
    const def=confirm.slice(2).find(word=>word[0]===word[0]?.toUpperCase());
    return {kind:'confirm',title:confirm[1]?.trim() || '是否继续？',options:[{label:'是',value:yes[0]!},{label:'否',value:yes[1]!}],
      initial:def ? Number(def[0]!.toLowerCase()==='n') : undefined};
  }
  // Read printable rows from the painted screen. Arrow menus frequently redraw in place.
  const marker=/^\s*[❯❱›▶>]\s+/;
  let pointer=rows.length-1;
  while (pointer>=0 && !marker.test(rows[pointer]!)) pointer--;
  if (pointer>=0) {
    const checkbox=/^([◯○◉●☐☑])\s+(.+)$/;
    const body=(i:number)=>rows[i]?.replace(marker,'').trim() ?? '';
    const check=checkbox.test(body(pointer));
    const isOption=(i:number)=>Boolean(body(i)) && (check ? checkbox.test(body(i)) :
      (marker.test(rows[i]!) || /^\s{2,}\S/.test(rows[i]!)) && !end.test(body(i)));
    let first=pointer,last=pointer;
    while (first>0 && isOption(first-1)) first--;
    while (last+1<rows.length && isOption(last+1)) last++;
    const title=rows[first-1]?.trim();
    if (title && !sensitiveProgramPrompt.test(title) && (selector.test(title) || /^[?❓]/u.test(title)) &&
        first!==last && cursor>=first-1 && (cursor<=last || (cursor===last+1 && !current))) {
      const options=rows.slice(first,last+1).map((_,i)=>{
        const part=body(first+i), m=checkbox.exec(part);
        return {value:String(i),label:m?.[2] ?? part,checked:check ? /[◉●☑]/.test(m?.[1] ?? '') : undefined};
      });
      return {kind:check?'multiple':'choice',native:true,title,options,initial:pointer-first};
    }
  }
  const bareChoice=/^(?:#\?|[?>])$/.test(current);
  if (!current || (!end.test(current) && !bareChoice)) return;
  if (selector.test(current) || bareChoice) {
    const options:ProgramOption[]=[];
    for (let i=cursor-1;i>=0;i--) {
      const option=numbered(rows[i]!);
      if (!option) break;
      options.unshift(option);
    }
    if (options.length>=2 && new Set(options.map(o=>o.value)).size===options.length) {
      const hint=(rows[cursor-options.length-1] ?? '')+' '+current;
      const multi=multiple.test(hint);
      const separator=/comma|逗号|用[,，]|以[,，]/i.test(hint) ? ',' : /space|空格/i.test(hint) ? ' ' : undefined;
      if (multi && !separator) return;
      const title=bareChoice ? rows[cursor-options.length-1]?.trim() || '请选择' : current;
      return {kind:multi?'multiple':'choice',options,title,separator,initial:0};
    }
    return;
  }
  if (/^(?:[?❯]\s*)?(?:请输入|输入|enter\b|type\b|please enter\b|项目名(?:称)?|文件名(?:称)?|用户名|姓名|名称|name\b|project name\b|file ?name\b|username\b)/i.test(current))
    return {kind:'text',title:current,options:[]};
}

// Bound parsing to the current command and a small window around the live cursor.
export function screenPrompt(term:Terminal,firstRow:number,replies?:ReadonlyMap<string,string>):(ProgramPrompt & {replyTo?:string})|undefined {
  const buffer=term.buffer.active;
  if (buffer.type!=='normal' || term.modes.mouseTrackingMode!=='none') return;
  const y=buffer.baseY+buffer.cursorY;
  const rows:string[]=[];
  let cursor=0;
  for(let i=Math.max(0,firstRow,y-32);i<=Math.min(buffer.length-1,y+32);i++) {
    const row=buffer.getLine(i);
    if (!row) break;
    const next=buffer.getLine(i+1);
    // A double-width glyph that doesn't fit leaves an empty padding cell before the wrap.
    const widePadding=next?.getCell(0)?.getWidth()===2 && row.getCell(row.length-1)?.getCode()===0;
    const line=row.translateToString(!next?.isWrapped,0,widePadding && next.isWrapped?row.length-1:undefined);
    if (row.isWrapped && rows.length) rows[rows.length-1]+=line;
    else rows.push(line);
    if (i===y) cursor=rows.length-1;
  }
  const prompt=parseProgramPrompt(rows,cursor);
  const current=rows[cursor]?.trim();
  if(current && replies?.has(current) && !sensitiveProgramPrompt.test(current) && !prompt?.native){
    return {...(prompt ?? {title:current,kind:'text' as const,options:[]}),replyTo:current};
  }
  return prompt;
}

export function promptKey(p:ProgramPrompt) {
  return JSON.stringify([p.kind,p.title,p.native,p.separator,p.options.map(o=>[o.value,o.label])]);
}
