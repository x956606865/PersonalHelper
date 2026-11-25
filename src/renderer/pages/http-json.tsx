import {useMemo} from 'react';
import {recordArrays,JsonRecordFilter} from './http-json-filter';
import {RawResponse} from './http-raw-response';
import {ResponseTree} from './http-response-tree';
import {findJson,jsonLines,responseField,type ResponseField} from './http-json-lines';

type SaveField=(field:ResponseField)=>void;

export function HttpResponseBody({body,truncated,saveField}:{body:string;truncated:boolean;saveField?:SaveField}){
  const lines=useMemo(()=>truncated?undefined:jsonLines(body),[body,truncated]);
  const arrays=useMemo(()=>lines?recordArrays(lines):[],[lines]);
  if(!lines)return <>{truncated && <p>仅显示前 2 MiB 正文。</p>}{body?<RawResponse body={body} wrap/>:<pre>（空正文）</pre>}</>;
  return <ResponseTree body={body} lines={lines} format="JSON" searchLabel="搜索字段名或值" find={findJson}
    filterView={arrays.length?clear=><JsonRecordFilter body={body} lines={lines} arrays={arrays} clear={clear}/>:undefined}
    foldLabel={line=>(line.token==='['?'数组':'对象')+(line.key?' '+line.key:'')}
    renderLine={(line,i,closed,highlight)=>{
      const comma=closed?lines[line.end!]!.comma:line.comma;
      return <>
        {line.key!==undefined && <><span className="http-json-key">{highlight(line.key,i,'key')}</span>{': '}</>}
        <span className={line.token.startsWith('"')?'http-json-string':undefined}>{highlight(line.token,i,'token')}</span>
        {closed && <span className="http-json-ellipsis">{' … '+lines[line.end!]!.token}</span>}{comma?',':''}
        {saveField && line.parent>=0 && line.token!==']' && line.token!=='}' &&
          <button className="http-json-save" onClick={()=>saveField(responseField(body,lines,i))}>存为环境变量</button>}
      </>;
    }}/>;
}
