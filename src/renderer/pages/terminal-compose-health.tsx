import type {ComposeDependency,ComposeInstance} from '../../contracts/terminal-docker';

const states:Record<string,string>={created:'尚未启动',running:'运行中',exited:'已退出',restarting:'正在重启',paused:'已暂停',dead:'已终止',removing:'正在移除'};
const healthNames:Record<string,string>={healthy:'健康',unhealthy:'不健康',starting:'健康检查中'};
export const conditions={service_healthy:'健康',service_started:'启动',service_completed_successfully:'成功退出'};

function stateName(c:ComposeInstance){
  const state=states[c.state] || c.state;
  if(c.state==='exited' || c.state==='dead')return state+' · 退出码 '+c.exitCode;
  if(c.state==='running' && c.health && healthNames[c.health])return state+' · '+healthNames[c.health];
  return state;
}

type WaitingLink=ComposeDependency & {problem?:{label:string;message:string}};

export function nodeStatus(instances:ComposeInstance[],waiting:WaitingLink[]){
  if(!instances.length)return '未创建';
  if(waiting.length)return waiting.map(link=>link.problem?.message || '等待 '+link.to+' '+conditions[link.condition]).join('、');
  if(instances.length===1){
    const instance=instances[0]!;
    return instance.state==='running' && instance.health==='starting' ? '健康检查中' : stateName(instance);
  }
  const running=instances.filter(c=>c.state==='running').length;
  const unhealthy=instances.filter(c=>c.state==='running' && c.health==='unhealthy').length;
  const checking=instances.filter(c=>c.state==='running' && c.health==='starting').length;
  const healthy=instances.filter(c=>c.state==='running' && c.health==='healthy').length;
  const details=[unhealthy && unhealthy+' 不健康',checking && checking+' 检查中',healthy===instances.length && '健康'];
  return [running+'/'+instances.length+' 运行中',...details].filter(Boolean).join(' · ');
}

export function waitingLinks(links:ComposeDependency[],instances:ComposeInstance[]){
  const waiting:WaitingLink[]=[];
  for(const link of links){
    if(!link.required)continue;
    const children=instances.filter(c=>c.service===link.from);
    if(!children.length || !children.every(c=>c.state==='created'))continue;
    const parents=instances.filter(c=>c.service===link.to);
    if(link.condition==='service_completed_successfully'){
      const exited=parents.filter(c=>c.state==='exited');
      const failed=exited.find(c=>c.exitCode!==0);
      if(failed){
        // Compose inspects exited containers in its own order. A snapshot with mixed
        // results can identify the failed replica, but cannot prove which exit it saw.
        const mixed=exited.some(c=>c.exitCode===0);
        const label=mixed?'退出不同':'依赖失败';
        waiting.push({...link,problem:{label,message:link.to+' · '+(mixed?'副本结果不一致':label)+' · '+failed.name+' 退出码 '+failed.exitCode}});
      }
      else if(!exited.length)waiting.push(link);
    }else if(!parents.length || !parents.every(c=>c.state==='running' && (link.condition!=='service_healthy' || c.health==='healthy')))waiting.push(link);
  }
  return waiting;
}

export function ComposeServiceDetail({name,instances,waiting,showLogs,openShell}:{openShell:(id:string,name:string)=>void;showLogs:(id:string,name:string)=>void;name:string;instances:ComposeInstance[];waiting:WaitingLink[]}){
  return <section className="compose-service-detail" aria-label={name+' 运行详情'}>
    <header><strong>{name}</strong><span>运行详情</span></header>
    {waiting.length>0 && <p>{nodeStatus(instances,waiting)}</p>}
    {!instances.length && <p>未创建容器</p>}
    {instances.map(c=><article key={c.id} aria-label={c.name}>
      <div><code>{c.name}</code><span>{stateName(c)}</span>
        <div className="compose-instance-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={()=>showLogs(c.id,c.name)}>查看日志</button>
          {c.state==='running' && <button type="button" className="btn btn-secondary btn-sm" onClick={()=>openShell(c.id,c.name)}>打开 Shell 标签</button>}
        </div></div>
      <dl className="compose-running-image"><dt>运行镜像</dt><dd><code>{c.imageRef}</code></dd>
        <dt>镜像 ID</dt><dd><code aria-label="运行镜像 ID">{c.imageId}</code></dd></dl>
      {c.bindings.length>0 && <div className="compose-bindings"><span>当前监听</span>{c.bindings.map(binding=><code key={binding}>{binding}</code>)}</div>}
      {c.check ? <><div className="compose-check-meta"><strong>最近健康检查</strong><time dateTime={c.check.at}>{new Date(c.check.at).toLocaleTimeString()}</time><span>退出码 {c.check.code}</span></div>
        <pre aria-label="健康检查输出">{c.check.output || '（无输出）'}</pre></> :
        c.health && <p>尚无健康检查记录</p>}
    </article>)}
  </section>;
}
