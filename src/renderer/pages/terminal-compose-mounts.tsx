import type {ComposeInstance,ComposeMount} from '../../contracts/terminal-docker';

const types:Record<string,string>={volume:'数据卷',bind:'绑定挂载',tmpfs:'内存挂载'};

const targetPath=(mount:ComposeMount)=>mount.target.replace(/\/+$/,'') || '/';

function MountRow({label,mount,empty}:{label:string;mount?:ComposeMount;empty?:string}){
  return <tr>
    <th scope="row">{label}</th>
    {mount ? <><td><span>{types[mount.type] ?? mount.type}</span>
      {mount.source ? <code>{mount.source}</code> : mount.type==='volume' && <span>匿名卷</span>}</td>
      <td>{mount.readOnly?'只读':'读写'}</td></> : <td colSpan={2}>{empty}</td>}
  </tr>;
}

export function ComposeMounts({service,host,configured,instances,loading}:{
  service:string;host:string;configured:ComposeMount[];instances?:ComposeInstance[];loading:boolean;
}){
  const paths=new Set([...configured.map(targetPath),...(instances ?? []).flatMap(c=>c.mounts.map(targetPath))]);
  const emptyActual=instances?'未创建容器':loading?'正在读取…':'未能读取';
  return <section className="compose-mounts" aria-label={service+' 数据挂载'}>
    <header><strong>数据挂载</strong><span>主机 {host}</span></header>
    {paths.size===0 && <p>{instances?'无数据挂载':emptyActual}</p>}
    {[...paths].sort().map(target=><table key={target} aria-label={'挂载 '+target}>
      <caption>容器内路径 <code>{target}</code></caption>
      <thead><tr><th scope="col">记录</th><th scope="col">来源</th><th scope="col">模式</th></tr></thead>
      <tbody>
        <MountRow label="配置" mount={configured.find(m=>targetPath(m)===target)} empty="未声明"/>
        {instances?.length ? instances.map(c=><MountRow key={c.name} label={instances.length===1?'实际':c.name}
          mount={c.mounts.find(m=>targetPath(m)===target)} empty="未挂载"/>) : <MountRow label="实际" empty={emptyActual}/>}
      </tbody>
    </table>)}
  </section>;
}
