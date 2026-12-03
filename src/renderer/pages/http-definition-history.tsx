import {useEffect,useMemo,useState} from 'react';
import type {ApiDefinition,ApiVersionPage,ApiVersionSource} from '../../contracts/project-knowledge-apis';
import {Dialog,Notice,useToast} from '../components/ui';
import {VersionDiff} from '../components/version-diff';
import {api} from '../lib/bridge';

const sources:Record<ApiVersionSource,string>={desktop:'工作台',mcp:'项目 MCP',baseline:'首次记录',external:'外部变更',restore:'工作台恢复'};
function definitionText(def:ApiDefinition) {
  return [
    '名称　'+def.name, '接口　'+def.method+' '+def.path, '目录　'+(def.folderPath.join(' / ') || '项目根目录'),
    '', '用途',def.purpose,'','使用约束',...def.constraints,'','说明示例',...def.examples,'','关联文档',...def.documentIds,
  ].join('\n');
}
const message=(e:unknown)=>e instanceof Error?e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''):'读取接口版本失败。';

export function HttpDefinitionHistory({projectId,id,onClose}:{projectId:string;id:string;onClose:()=>void}) {
  const client=useMemo(()=>api.httpForProject!(projectId),[projectId]);
  const [page,setPage]=useState<ApiVersionPage>();
  const [selected,setSelected]=useState<number>();
  const [target,setTarget]=useState<{version:number;data:ApiDefinition}>();
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [busy,setBusy]=useState(false);
  const toast=useToast();
  useEffect(()=>{
    let active=true;
    setError('');setPage(undefined);setSelected(undefined);
    client.listApiVersions(id).then(result=>{
      if(active){setPage(result);setSelected(result.items[1]?.version??result.currentVersion);}
    },cause=>{if(active)setError(message(cause));});
    return ()=>{active=false;};
  },[client,id,refresh]);
  useEffect(()=>{
    if(selected===undefined)return;
    let active=true;
    setTarget(undefined);setError('');
    client.readApiVersion(id,selected).then(data=>{if(active)setTarget({version:selected,data});},cause=>{if(active)setError(message(cause));});
    return ()=>{active=false;};
  },[client,id,selected,refresh]);
  const close=()=>{if(!busy)onClose();};
  const canRestore=page && target && target.version===selected && selected!==page.currentVersion;
  async function restore() {
    if(!canRestore || busy)return;
    setBusy(true);setError('');
    try {
      await client.restoreApiVersion(id,selected!,page!.currentVersion);
      toast('success','已恢复接口定义并创建新版本');setRefresh(v=>v+1);
    } catch(cause) {setError(message(cause));}
    finally {setBusy(false);}
  }
  async function more() {
    if(!page || busy)return;
    setBusy(true);
    try {
      const older=await client.listApiVersions(id,page.items.at(-1)?.version);
      if(page.currentVersion!==older.currentVersion)throw new Error('接口已更新，请刷新版本列表。');
      setPage({...page,items:[...page.items,...older.items]});
    } catch(cause){setError(message(cause));}
    finally {setBusy(false);}
  }
  return <Dialog wide title="接口版本历史" description={page?.current.name} onClose={close} closeLabel="关闭"
    footer={<><button className="btn btn-secondary" disabled={busy} onClick={close}>关闭历史</button>
      <button className="btn btn-primary" disabled={!canRestore || busy} onClick={()=>void restore()}>恢复此版本</button></>}>
    <div className="api-version-history">
      {error && <Notice tone="error" actions={<button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>setRefresh(v=>v+1)}>刷新版本</button>}>{error}</Notice>}
      {page && <>
        <div className="api-version-controls"><label>历史版本
          <select className="input" aria-label="历史版本" value={selected??''} disabled={busy} onChange={e=>setSelected(Number(e.target.value))}>
            {page.items.map(item=><option key={item.version} value={item.version}>
              v{item.version} · {sources[item.source]}{item.restoredFrom!==null?' v'+item.restoredFrom:''} · {new Date(item.createdAt).toLocaleString()}
            </option>)}
          </select></label>
          {page.items.at(-1)?.version!==1 && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={()=>void more()}>更早版本</button>}
        </div>
        {target && target.version===selected && <><p className="caption muted">当前 v{page.currentVersion} → 选定 v{selected}</p>
          <VersionDiff filename="接口定义" before={definitionText(page.current)} after={definitionText(target.data)}/></>}
      </>}
      {!page && !error && <span role="status">正在读取版本…</span>}
    </div>
  </Dialog>;
}
