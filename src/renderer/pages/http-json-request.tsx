import type {BodyDefinition} from '../../contracts/http-body-definition';
import {BodyGenerator} from './http-body-generator';
import {coloredDraft} from './http-json-colors';
import {JsonBodyFind} from './http-json-body-find';
import {Icon} from '../components/icon';
import {VariableField} from './http-variable-field';
import {useId,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {format,ParseErrorCode,visit} from 'jsonc-parser';

interface JsonIssue {offset:number;line:number;column:number;message:string}

const messages:Partial<Record<ParseErrorCode,string>>={
  [ParseErrorCode.CommaExpected]:'缺少逗号',
  [ParseErrorCode.ColonExpected]:'字段名后缺少冒号',
  [ParseErrorCode.PropertyNameExpected]:'此处需要双引号包围的字段名',
  [ParseErrorCode.ValueExpected]:'此处需要 JSON 值',
  [ParseErrorCode.CloseBraceExpected]:'缺少右花括号',
  [ParseErrorCode.CloseBracketExpected]:'缺少右方括号',
  [ParseErrorCode.UnexpectedEndOfString]:'字符串缺少结束引号',
  [ParseErrorCode.EndOfFileExpected]:'JSON 值后有多余内容',
  [ParseErrorCode.InvalidCommentToken]:'JSON 中不能使用注释',
  [ParseErrorCode.InvalidEscapeCharacter]:'字符串转义无效',
  [ParseErrorCode.InvalidUnicode]:'Unicode 转义无效',
  [ParseErrorCode.InvalidNumberFormat]:'数字格式无效',
  [ParseErrorCode.UnexpectedEndOfNumber]:'数字不完整',
};

export function formatJsonDraft(source:string):{text:string}|{issue:JsonIssue}{
  // Standalone environment references represent values. Equal-length stand-ins keep
  // parser offsets usable on the draft, including when an environment is unavailable.
  const tokens=/"(?:\\[\s\S]|[^"\\])*(?:"|$)|\{\{\s*(?:[A-Za-z_][A-Za-z0-9_]*|\$guid|\$timestamp)\s*\}\}/g;
  const syntax=source.replace(tokens,token=>token.startsWith('"')?token:'"'+'x'.repeat(token.length-2)+'"');
  let issue:JsonIssue|undefined;
  visit(syntax,{onError:(code,offset)=>{
    if(issue)return;
    const prefix=source.slice(0,offset).split(/\r\n?|\n/);
    issue={offset,line:prefix.length,column:prefix.at(-1)!.length+1,message:messages[code]??'此处的 JSON 语法无效'};
  }},{disallowComments:true,allowTrailingComma:false});
  if(issue)return {issue};
  const pieces:string[]=[];
  let start=0;
  for(const edit of format(syntax,undefined,{tabSize:2,insertSpaces:true})){
    pieces.push(source.slice(start,edit.offset),edit.content);
    start=edit.offset+edit.length;
  }
  pieces.push(source.slice(start));
  return {text:pieces.join('')};
}

export function JsonRequestBody({value,change,children,definition,label='请求体',rows=8}:{label?:string;rows?:number;definition?:BodyDefinition;value:string;change:(text:string)=>void;children:ReactNode}){
  const [generating,setGenerating]=useState(false);
  const [replacement,setReplacement]=useState<{before:string;after:string}>();
  function apply(text:string){
    setReplacement(value && value!==text?{before:value,after:text}:undefined);
    setIssue(undefined);change(text);setGenerating(false);
  }
  const issueId=useId();
  const field=useRef<HTMLTextAreaElement>(null);
  const overlay=useRef<HTMLDivElement>(null);
  const searchInput=useRef<HTMLInputElement>(null);
  const [find,setFind]=useState<string|null>(null);
  function openFind(){
    if(find!==null){searchInput.current?.focus();searchInput.current?.select();return;}
    const selected=field.current?.value.slice(field.current.selectionStart,field.current.selectionEnd)??'';
    setFind(selected.includes('\n')?'':selected);
  }
  function closeFind(){setFind(null);field.current?.focus({preventScroll:true});}
  const [composing,setComposing]=useState(false);
  const colors=useMemo(()=>coloredDraft(value),[value]);
  function syncScroll(){
    if(!overlay.current || !field.current)return;
    overlay.current.scrollTop=field.current.scrollTop;
    overlay.current.scrollLeft=field.current.scrollLeft;
  }
  useLayoutEffect(syncScroll,[value]);
  const [issue,setIssue]=useState<JsonIssue>();
  function reformat(){
    const result=formatJsonDraft(value);
    if('issue' in result){setIssue(result.issue);return;}
    setIssue(undefined);
    if(result.text!==value)change(result.text);
  }
  function jump(){
    if(!issue || !field.current)return;
    field.current.setSelectionRange(issue.offset,issue.offset);
    field.current.focus();
  }
  return <>
    <div className="http-json-body-toolbar">{children}
      <div className="http-json-body-actions">
      {replacement?.after===value && <button type="button" className="btn btn-ghost btn-sm"
        onClick={()=>{change(replacement.before);setReplacement(undefined);setIssue(undefined);}}>撤销填入</button>}
      {definition && <button type="button" className="btn btn-secondary btn-sm" onClick={()=>setGenerating(true)}>生成草稿</button>}
      <button type="button" className="btn btn-ghost btn-icon btn-sm" title="查找与替换 (⌘F)" aria-label="查找与替换" aria-expanded={find!==null} onClick={openFind}><Icon name="search" size={14}/></button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={reformat} disabled={!value}>格式化</button></div>
    </div>
    {generating && definition && <BodyGenerator definition={definition} hasDraft={!!value} fill={apply} close={()=>setGenerating(false)}/>}
    {find!==null && <JsonBodyFind value={value} initialQuery={find} editor={field} overlay={overlay} input={searchInput} close={closeFind}/>}
    <VariableField value={value} change={text=>{setIssue(undefined);change(text);}}>{props=><div className="http-json-body-editor" data-composing={composing || undefined}>
      <div className="http-code http-json-body-highlight" aria-hidden="true" ref={overlay}>{colors}</div>
      <textarea {...props} ref={field} className="input http-code http-json-body-input" aria-label={label} placeholder="输入 JSON"
      rows={rows} spellCheck={false} aria-invalid={!!issue} aria-describedby={issue?issueId:undefined}
        onKeyDown={e=>{
          if(!e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase()==='f'){
            e.preventDefault();openFind();return;
          }
          props.onKeyDown(e);
          if(!e.defaultPrevented && !e.nativeEvent.isComposing && e.key==='Escape' && find!==null){e.preventDefault();closeFind();}
        }}
        onScroll={syncScroll} onCompositionStart={()=>{props.onCompositionStart();setComposing(true);}} onCompositionEnd={()=>setComposing(false)}
        />
    </div>}</VariableField>
    {issue && <div className="http-json-body-issue" id={issueId} role="status">
      <span>{issue.message}</span>
      <button type="button" onClick={jump}>第 {issue.line} 行，第 {issue.column} 列</button>
    </div>}
  </>;
}
