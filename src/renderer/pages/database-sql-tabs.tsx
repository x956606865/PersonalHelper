import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {z} from 'zod';
import {sshEndpoint} from '../../contracts/ssh';
import {Icon} from '../components/icon';
import {Notice} from '../components/ui';
import {SqlEditor,type EditorConnection} from './database-sql';

const queryTab=z.object({id:z.uuid(),name:z.string(),sql:z.string(),start:z.number().int().nonnegative(),end:z.number().int().nonnegative()});
const savedWorkspace=z.object({tabs:z.array(queryTab).min(1),active:z.uuid(),next:z.number().int().positive()});
type QueryTab=z.infer<typeof queryTab>;
type Workspace=z.infer<typeof savedWorkspace>;
const newTab=(n:number):QueryTab=>({id:crypto.randomUUID(),name:'查询 '+n,sql:'',start:0,end:0});

export function SqlTabs(connection:EditorConnection){
  const {profile}=connection;
  const target=JSON.stringify([profile.id,profile.database,profile.host,profile.port,profile.user,profile.ssh && sshEndpoint(profile.ssh)]);
  const storageKey='reipanel.database.sqlTabs.v1.'+target+'.'+profile.tls;
  const [workspace,setWorkspace]=useState<Workspace>(()=>{
    try{
      const raw=localStorage.getItem(storageKey);
      if(raw){
        const saved=savedWorkspace.parse(JSON.parse(raw));
        if(saved.tabs.some(tab=>tab.id===saved.active))return saved;
      }
    }catch{/* Start with an empty tab when a saved layout is unreadable. */}
    const first=newTab(1);
    return {tabs:[first],active:first.id,next:2};
  });
  const {tabs,active,next}=workspace;
  const [renaming,setRenaming]=useState<string>();
  const [busy,setBusy]=useState<Set<string>>(()=>new Set());
  const [saveFailed,setSaveFailed]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const focusTab=useRef(false);
  useEffect(()=>{
    try{localStorage.setItem(storageKey,JSON.stringify(workspace));setSaveFailed(false);}
    catch{setSaveFailed(true);}
  },[storageKey,workspace]);
  function focusDraft(){root.current?.querySelector<HTMLTextAreaElement>('[role="tabpanel"]:not([hidden]) textarea')?.focus({preventScroll:true});}
  useLayoutEffect(()=>{
    const tab=document.getElementById('tab-'+active);
    const draft=root.current?.querySelector<HTMLTextAreaElement>('[role="tabpanel"]:not([hidden]) textarea');
    const selected=tabs.find(item=>item.id===active)!;
    draft?.setSelectionRange(selected.start,selected.end);
    const strip=root.current?.querySelector('[role=tablist]');
    if(tab && strip){
      const box=tab.parentElement!.getBoundingClientRect(),bounds=strip.getBoundingClientRect();
      if(box.right>bounds.right)strip.scrollLeft+=box.right-bounds.right;
      else if(box.left<bounds.left)strip.scrollLeft-=bounds.left-box.left;
    }
    if(focusTab.current)tab?.focus({preventScroll:true});else focusDraft();
    focusTab.current=false;
  },[active]);
  function updateTab(id:string,patch:Partial<Omit<QueryTab,'id'>>){
    setWorkspace(old=>{
      const tab=old.tabs.find(item=>item.id===id);
      if(!tab || (Object.keys(patch) as (keyof typeof patch)[]).every(key=>tab[key]===patch[key]))return old;
      return {...old,tabs:old.tabs.map(item=>item.id===id?{...item,...patch}:item)};
    });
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
    {saveFailed && <Notice tone="error">此设备无法保存 SQL 草稿。退出前请复制需要保留的内容。</Notice>}
    {tabs.map(tab=><div role="tabpanel" id={'panel-'+tab.id} aria-labelledby={'tab-'+tab.id} hidden={active!==tab.id} key={tab.id}
      onSelect={e=>{
        const input=e.target;
        if(input instanceof HTMLTextAreaElement && active===tab.id)updateTab(tab.id,{start:input.selectionStart,end:input.selectionEnd});
      }}>
      <SqlEditor {...connection} target={target} formId={'run-'+tab.id} tabName={tab.name} sql={tab.sql} start={tab.start} end={tab.end} updateDraft={(sql,start,end)=>updateTab(tab.id,{sql,start,end})} onBusy={value=>markBusy(tab.id,value)}/>
    </div>)}
  </div>;
}
