import type {ComposeGraph,ComposePortChange} from '../../contracts/terminal-docker';

export type PortDraft=Omit<ComposePortChange,'published'> & {value:string};
export function validPort(draft:PortDraft){
  return /^\d+$/.test(draft.value) && Number(draft.value)>=1 && Number(draft.value)<=65535;
}
export function ComposePorts({name,ports,drafts,edit}:{name:string;ports:ComposeGraph['ports'][string];drafts:PortDraft[];edit:(draft:PortDraft)=>void}){
  if(!ports.length)return null;
  return <section className="compose-port-config" aria-label={name+' 端口映射'}>
    <strong>配置端口映射</strong>
    <table><thead><tr><th>绑定地址</th><th>宿主机端口</th><th>容器端口</th></tr></thead>
      <tbody>{ports.map((port,index)=>{
        const draft=drafts.find(d=>d.service===name && d.index===index);
        return <tr key={index}><td><code>{port.host_ip || '默认地址'}</code></td>
          <td>{port.editable ? <input className="input" type="text" inputMode="numeric" aria-label={name+' 宿主机端口 '+(index+1)}
            aria-invalid={!!draft && !validPort(draft)} value={draft?.value ?? port.published}
            onChange={e=>edit({service:name,index,value:e.target.value})}/> : <code title="请在源文件中修改此映射">{port.published || '自动分配'}</code>}</td>
          <td><code>{port.target}/{port.protocol ?? 'tcp'}</code></td></tr>;
      })}</tbody></table>
  </section>;
}
