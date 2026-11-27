import {useEffect,useState} from 'react';
import type {ComposeEnvironmentRow,ComposeInstance,DockerRequest,DockerView} from '../../contracts/terminal-docker';

const labels={changed:'有差异',same:'一致',noContainer:'待创建',containerOnly:'仅容器'};

export function ComposeEnvironment({service,instances,loading,request}:{
  service:string;instances?:ComposeInstance[];loading:boolean;request:(r:DockerRequest)=>Promise<DockerView|null>;
}){
  const [replica,setReplica]=useState('');
  const selected=instances?.find(c=>c.name===replica) ?? instances?.[0];
  const id=selected?.id,ready=!!instances && !loading;
  const [rows,setRows]=useState<ComposeEnvironmentRow[]>();
  const [error,setError]=useState('');
  useEffect(()=>{
    let current=true;
    setRows(undefined);setError('');
    if(ready)void request({kind:'composeEnvironment',service,id}).then(result=>{
      if(current && result?.kind==='composeEnvironment')setRows(result.rows);
    }).catch(e=>{if(current)setError(String(e).replace(/^(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/,''));});
    return ()=>{current=false;};
  },[service,id,ready,request]);
  const declared=rows?.filter(row=>row.status!=='containerOnly') ?? [];
  const extra=rows?.filter(row=>row.status==='containerOnly') ?? [];
  return <section className="compose-env" aria-label={service+' 环境变量'}>
    <header><strong>环境变量</strong>
      {instances && instances.length>1 ? <select className="input" aria-label="对照副本" value={selected?.name}
        onChange={event=>setReplica(event.target.value)}>{instances.map(c=><option key={c.id}>{c.name}</option>)}</select>
        : selected && <code>{selected.name}</code>}
    </header>
    {error ? <p role="alert" className="docker-error">{error}</p>
      : !rows ? <p>{loading || ready?'正在读取…':'未能读取运行状态'}</p> : <>
        {declared.length ? <table aria-label="配置与容器环境变量对照"><thead><tr>
          <th scope="col">变量</th><th scope="col">配置值</th><th scope="col">容器值</th><th scope="col">状态</th>
        </tr></thead><tbody>{declared.map(row=><tr key={row.name} data-changed={row.status==='changed'}>
          <th scope="row"><code>{row.name}</code></th><td><code>{row.configured ?? '未设置'}</code>{row.configured==='' && '空字符串'}</td>
          <td><code>{row.actual ?? (id?'未设置':'—')}</code>{row.actual==='' && '空字符串'}</td>
          <td>{labels[row.status]}</td></tr>)}</tbody></table> : <p>服务未声明环境变量</p>}
        {extra.length>0 && <details><summary>仅容器中存在的变量（{extra.length}）</summary>
          <table aria-label="仅容器中存在的变量"><tbody>{extra.map(row=><tr key={row.name}>
            <th scope="row"><code>{row.name}</code></th><td><code>{row.actual || '空字符串'}</code></td>
          </tr>)}</tbody></table></details>}
      </>}
  </section>;
}
