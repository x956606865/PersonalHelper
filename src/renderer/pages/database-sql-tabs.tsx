import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {sshEndpoint} from '../../contracts/ssh';
import {Icon} from '../components/icon';
import {SqlEditor,type EditorConnection} from './database-sql';

interface QueryTab {id:string;name:string;sql:string}
interface Workspace {tabs:QueryTab[];active:string;next:number}

// Keep drafts when reconnecting to the same endpoint. Results and runs belong to the live session.
const workspaces=new Map<string,Workspace>();
const newTab=(n:number):QueryTab=>({id:crypto.randomUUID(),name:'查询 '+n,sql:''});

export function SqlTabs(connection:EditorConnection){
  const {profile}=connection;
  const target=JSON.stringify([profile.id,profile.database,profile.host,profile.port,profile.user,profile.ssh && sshEndpoint(profile.ssh)]);
  const [workspace,setWorkspace]=useState<Workspace>(()=>{
    const saved=workspaces.get(target);
    if(saved)return saved;
    const first=newTab(1);
    return {tabs:[first],active:first.id,next:2};
  });
  const {tabs,active,next}=workspace;
  const [renaming,setRenaming]=useState<string>();
  const [busy,setBusy]=useState<Set<string>>(()=>new Set());
  const root=useRef<HTMLDivElement>(null);
  const focusTab=useRef(false);
  useEffect(()=>{workspaces.set(target,workspace);},[target,workspace]);
  function focusDraft(){root.current?.querySelector<HTMLTextAreaElement>('[role="tabpanel"]:not([hidden]) textarea')?.focus({preventScroll:true});}
  useLayoutEffect(()=>{
    const tab=document.getElementById('tab-'+active);
    const strip=root.current?.querySelector('[role=tablist]');
    if(tab && strip){
      const box=tab.parentElement!.getBoundingClientRect(),bounds=strip.getBoundingClientRect();
      if(box.right>bounds.right)strip.scrollLeft+=box.right-bounds.right;
      else if(box.left<bounds.left)strip.scrollLeft-=bounds.left-box.left;
    }
    if(focusTab.current)tab?.focus({preventScroll:true});else focusDraft();
    focusTab.current=false;
  },[active]);
  function updateTab(id:string,patch:Partial<Pick<QueryTab,'name'|'sql'>>){
    setWorkspace(old=>({...old,tabs:old.tabs.map(tab=>tab.id===id?{...tab,...patch}:tab)}));
  }
  function select(id:string){setWorkspace(old=>({...old,active:id}));}
  function add(){
    const tab=newTab(next);
    setWorkspace({...workspace,tabs:[...tabs,tab],active:tab.id,next:next+1});
  }
  function close(id:string){
    if(busy.has(id))return;
    const index=tabs.findIndex(tab=>tab.id===id);
    const remaining=tabs.filter(tab=>tab.id!==id);
    if(!remaining.length){
      const blank=newTab(next);
      setWorkspace({tabs:[blank],active:blank.id,next:next+1});
    }else setWorkspace({...workspace,tabs:remaining,active:id===active?remaining[Math.min(index,remaining.length-1)]!.id:active});
  }
  function markBusy(id:string,running:boolean){
    setBusy(old=>{const ids=new Set(old);if(running)ids.add(id);else ids.delete(id);return ids;});
  }
  return <div ref={root} onKeyDown={e=>{
    if(!(e.metaKey || e.ctrlKey) || e.key!=='Enter' || e.nativeEvent.isComposing || e.keyCode===229 || renaming)return;
    if(!(e.target instanceof HTMLElement) || !e.currentTarget.contains(e.target) || e.target.closest('[role=dialog]'))return;
    e.preventDefault();
    if(!e.repeat)(document.getElementById('run-'+active) as HTMLFormElement|null)?.requestSubmit();
  }}>
    <div className="db-query-bar"><div role="tablist" aria-label="SQL 查询标签" className="db-query-tabs">
      {tabs.map((tab,index)=><div className="db-query-tab" key={tab.id} data-active={active===tab.id}>
        {renaming===tab.id?<input className="input" aria-label="查询标签名称" autoFocus defaultValue={tab.name} maxLength={80}
          onFocus={e=>e.target.select()} onBlur={e=>{const name=e.target.value.trim();if(name)updateTab(tab.id,{name});setRenaming(undefined);}}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing || e.keyCode===229)return;
            if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();focusDraft();}
            if(e.key==='Escape'){e.currentTarget.value=tab.name;e.currentTarget.blur();focusDraft();}
          }}/>:<button type="button" role="tab" id={'tab-'+tab.id} aria-controls={'panel-'+tab.id}
          aria-selected={active===tab.id} tabIndex={active===tab.id?0:-1} title={tab.name+' · 双击重命名'}
          onClick={()=>{select(tab.id);focusDraft();}} onDoubleClick={()=>setRenaming(tab.id)}
          onKeyDown={e=>{
            if(e.key==='F2'){e.preventDefault();setRenaming(tab.id);}
            if(e.key==='ArrowLeft' || e.key==='ArrowRight'){
              e.preventDefault();if(tabs.length>1){focusTab.current=true;select(tabs[(index+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length]!.id);}
            }
          }}>{tab.name}{busy.has(tab.id) && <span role="img" aria-label="运行中" className="db-query-running"/>}</button>}
        {active===tab.id && renaming!==tab.id && <>
          <button type="button" className="db-query-action" aria-label="重命名查询标签" title="重命名查询标签" onClick={()=>setRenaming(tab.id)}><Icon name="pencil" size={12}/></button>
          <button type="button" className="db-query-action" aria-label="关闭查询标签" title={busy.has(tab.id)?'请先取消查询':'关闭查询标签'}
            disabled={busy.has(tab.id)} onClick={()=>close(tab.id)}><Icon name="x" size={12}/></button></>}
      </div>)}
    </div><button className="db-query-add" aria-label="新建查询标签" title="新建查询标签" onClick={add}><Icon name="plus" size={16}/></button></div>
    {tabs.map(tab=><div role="tabpanel" id={'panel-'+tab.id} aria-labelledby={'tab-'+tab.id} hidden={active!==tab.id} key={tab.id}>
      <SqlEditor {...connection} target={target} formId={'run-'+tab.id} tabName={tab.name} sql={tab.sql} updateDraft={sql=>updateTab(tab.id,{sql})} onBusy={value=>markBusy(tab.id,value)}/>
    </div>)}
  </div>;
}
