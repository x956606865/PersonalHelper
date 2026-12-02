import {useEffect,useState} from 'react';
import type {DatabaseProfile,DbReply,DbRequest,DbColumn} from '../../contracts/database';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';
import {fieldKey,fieldValue,readFieldModes} from './database-definitions';

export type RecordRequest=Extract<DbRequest,{kind:'record'}>;

export function RecordFields({profile,schema,table,columns,row}:{
  profile:DatabaseProfile;schema:string;table:string;columns:DbColumn[];row:(string|null)[];
}){
  const [modes]=useState(()=>readFieldModes(fieldKey(profile,schema,table)));
  return <dl className="db-record-fields">{columns.map((c,i)=><div key={c.name}>
    <dt>{c.name}</dt><dd>{fieldValue(row[i]!,c.type,modes[c.name])}</dd></div>)}</dl>;
}

export function RelatedRecord({request,profile,source,close}:{
  request:RecordRequest;profile:DatabaseProfile;source:string;close:()=>void;
}){
  const [data,setData]=useState<Extract<DbReply,{kind:'data'}>>(),[error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    api.database!.request(request).then(reply=>{
      if(live && reply.kind==='data')setData(reply);
    },e=>{if(live)setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));});
    return ()=>{live=false;};
  },[request]);
  const row=data?.rows[0];
  return <Dialog title={request.schema+'.'+request.table} description={profile.name+' · '+profile.database}
    onClose={close} footer={<button className="btn btn-secondary" onClick={close}><Icon name="arrowLeft" size={14}/>返回 {source}</button>}>
    {error?<Notice tone="error">{error}</Notice>:!data?<p role="status">正在读取关联记录…</p>:
      !row?<p role="status">当前账号看不到匹配的关联记录。</p>:
      <RecordFields profile={profile} schema={request.schema} table={request.table} columns={data.columns} row={row}/>}
  </Dialog>;
}
