import {useCallback,useEffect,useRef,useState} from 'react';
import type {DatabaseProfile,PlanStep} from '../../contracts/database';
import {Dialog,Notice} from '../components/ui';
import {api} from '../lib/bridge';
import {PlanTable} from './database-plan-table';

export function PlanParameters({types,busy,submit,onChange}:{
  types:string[];busy:boolean;submit:(values:string[])=>void;onChange:()=>void;
}){
  const [values,setValues]=useState(()=>types.map(()=>''));
  return <form aria-label="计划参数" onSubmit={e=>{e.preventDefault();submit(values);}}>
    {types.map((type,i)=><label key={i}><span><code>${i+1}</code> · {type}</span>
      <input className="input" aria-label={'$'+(i+1)+' 示例值'} placeholder="示例值" autoFocus={i===0} disabled={busy}
        maxLength={65536} value={values[i]} onChange={e=>{
          setValues(values.map((value,j)=>i===j?e.target.value:value));onChange();
        }}/></label>)}
    <button className="btn btn-primary btn-sm" disabled={busy}>生成计划</button>
  </form>;
}

export function StatementPlan({session,profile,sql,close}:{
  session:string;profile:DatabaseProfile;sql:string;close:()=>void;
}){
  const [types,setTypes]=useState<string[]>([]);
  const [steps,setSteps]=useState<PlanStep[]>(),[error,setError]=useState(''),[busy,setBusy]=useState(true);
  const active=useRef<string|undefined>(undefined);
  const explain=useCallback(async (samples:string[])=>{
    if(active.current)return;
    const run=crypto.randomUUID();active.current=run;
    setBusy(true);setError('');setSteps(undefined);
    try{
      const reply=await api.database!.request({kind:'explain',session,sql,run,values:samples});
      if(active.current!==run)return;
      if(reply.kind==='planParameters'){
        setTypes(reply.types);
      }else if(reply.kind==='plan')setSteps(reply.steps);
    }catch(e){
      if(active.current===run)setError(String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/,''));
    }finally{
      if(active.current===run){active.current=undefined;setBusy(false);}
    }
  },[session,sql]);
  useEffect(()=>{
    void explain([]);
    return ()=>{
      const run=active.current;active.current=undefined;
      if(run)void api.database!.request({kind:'cancelSql',session,run}).catch(()=>{});
    };
  },[session,explain]);
  return <Dialog title="预计执行计划" description={profile.name+' · '+profile.database}
    wide onClose={close} closeLabel="关闭计划" footer={<button className="btn btn-secondary" onClick={close}>返回排行</button>}>
    <div className="db-statement-plan db-plan">
      <pre>{sql}</pre>
      {types.length>0 && <PlanParameters types={types} busy={busy} submit={explain} onChange={()=>{setSteps(undefined);setError('');}}/>}
      {busy && <p role="status">正在读取计划…</p>}
      {error && <Notice tone="error">{error}</Notice>}
      {steps && <PlanTable steps={steps}/>}
    </div>
  </Dialog>;
}
