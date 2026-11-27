import {useEffect,useState} from 'react';
import type {RssFeed} from '../../contracts/rss';
import {success} from '../../contracts/result';
import {api} from '../lib/bridge';
import {useLive} from '../lib/live';
import {Dialog,Notice} from '../components/ui';
import {Icon} from '../components/icon';
import './rss.css';

const rss=()=>api.rss!;
const time=(ms:number)=>new Date(ms).toLocaleString('zh-CN',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
function message(error:unknown){return String(error).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/,'');}

function AddFeed({added,close}:{added:(id:string)=>void;close:()=>void}){
  const [url,setUrl]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function submit(){
    if(!url.trim() || busy)return;
    setBusy(true);setError('');
    try{added(await rss().add(url.trim()));}
    catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <Dialog title="添加订阅" onClose={()=>{if(!busy)close();}} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" form="rss-add-form" disabled={!url.trim() || busy}>{busy?'正在读取…':'订阅'}</button></>}>
    <form id="rss-add-form" onSubmit={e=>{e.preventDefault();void submit();}}>
      <label className="field">订阅地址<input autoFocus className="input full" type="url" placeholder="https://example.com/feed.xml"
        required disabled={busy} value={url} onChange={e=>setUrl(e.target.value)}/></label>
    </form>
    {error && <Notice tone="error">{error}</Notice>}
  </Dialog>;
}

function Reader({id,feeds,back}:{id:string;feeds:RssFeed[];back:()=>void}){
  const article=useLive(async()=>success(await rss().article(id)),[rss().subscribe],[id]);
  const [error,setError]=useState('');
  const item=article.data;
  async function toggleRead(){
    if(!item)return;
    try{await rss().markRead(id,!item.read);}catch(e){setError(message(e));}
  }
  return <section className="rss-reader" aria-label="文章阅读">
    <header className="rss-reader-tools"><button className="btn btn-ghost btn-sm" onClick={back}><Icon name="arrowLeft" size={14}/>文章列表</button>
      {item && <div><button className="btn btn-ghost btn-sm" onClick={()=>void toggleRead()}>{item.read?'标为未读':'标为已读'}</button>
        {item.link && <button className="btn btn-secondary btn-sm" onClick={()=>void rss().openOriginal(id).catch(e=>setError(message(e)))}>
          <Icon name="link" size={14}/>打开原文</button>}</div>}</header>
    {(error || article.error) && <Notice tone="error">{error || article.error?.message}</Notice>}
    {item && <article data-selectable><div className="rss-metadata">{feeds.find(f=>f.id===item.feedId)?.title} · {time(item.published??item.received)}</div>
      <h2>{item.title}</h2><div className="rss-body">{item.body || '订阅源未提供正文。'}</div></article>}
  </section>;
}

export function RssPage(){
  const [feedId,setFeedId]=useState<string|null>(null),[unread,setUnread]=useState(false),[limit,setLimit]=useState(60);
  const [article,setArticle]=useState<string>(),[adding,setAdding]=useState(false),[removing,setRemoving]=useState<RssFeed>();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const view=useLive(async()=>success({...await rss().list(feedId,unread,limit),requestedFeed:feedId}),[rss().subscribe],[feedId,unread,limit]);
  const feeds=view.data?.feeds??[],current=feeds.find(f=>f.id===feedId);
  const items=(view.data?.items??[]).filter(item=>(!feedId || item.feedId===feedId) && (!unread || !item.read));
  function select(id:string|null){setFeedId(id);setArticle(undefined);setLimit(60);setError('');}
  useEffect(()=>{
    if(feedId && view.data?.requestedFeed===feedId && !current)select(null);
  },[feedId,view.data,current]);
  async function refresh(){
    setBusy(true);setError('');
    const failures:string[]=[];
    for(const feed of current?[current]:feeds){
      try{await rss().refresh(feed.id);}catch(e){failures.push(feed.title+'：'+message(e));}
    }
    setBusy(false);setError(failures.join('；'));
  }
  function open(id:string){
    setArticle(id);setError('');
    void rss().markRead(id,true).catch(e=>setError(message(e)));
  }
  async function remove(){
    if(!removing)return;
    setBusy(true);
    try{await rss().remove(removing.id);select(null);}
    catch(e){setError(message(e));}
    finally{setBusy(false);setRemoving(undefined);}
  }
  const feedNames=new Map(feeds.map(f=>[f.id,f.title]));
  return <main className="page rss-page"><header className="rss-title"><h1 className="page-title">RSS 阅读</h1>
    <button className="btn btn-primary" onClick={()=>setAdding(true)}><Icon name="plus" size={16}/>添加订阅</button></header>
    <div className="rss-layout"><aside className="rss-sources" aria-label="订阅源"><h2>订阅源</h2>
      <button className="rss-source" aria-pressed={!feedId} onClick={()=>select(null)}><Icon name="inbox" size={16}/><span>全部文章</span>
        <small>{feeds.reduce((n,f)=>n+f.unread,0)}</small></button>
      {feeds.map(feed=><button key={feed.id} className="rss-source" aria-pressed={feed.id===feedId} onClick={()=>select(feed.id)} title={feed.title}>
        <Icon name="rss" size={14}/><span>{feed.title}</span><small>{feed.unread}</small></button>)}
    </aside>
    <div className="rss-content">
      {(error || view.error) && <Notice tone="error">{error || view.error?.message}</Notice>}
      {article?<Reader key={article} id={article} feeds={feeds} back={()=>setArticle(undefined)}/>:<>
        <header className="rss-list-head"><div><h2>{current?.title??'全部文章'}</h2>
          {current && <div className="rss-metadata">更新于 {time(current.refreshed)}</div>}</div>
          <div className="rss-actions"><button className="btn btn-secondary btn-sm" onClick={()=>void refresh()} disabled={busy || !feeds.length}>
            <Icon name="refresh" size={14}/>{busy?'刷新中…':'刷新'}</button>
          {current && <button className="btn btn-ghost btn-icon btn-sm" aria-label="移除订阅" title="移除订阅" disabled={busy} onClick={()=>setRemoving(current)}><Icon name="trash" size={14}/></button>}</div></header>
        {current?.error && !error && <Notice tone="warning">上次刷新失败：{current.error}</Notice>}
        {feeds.length>0 && <div className="rss-filters" aria-label="阅读状态">{['全部','未读'].map((name,i)=>
          <button key={name} aria-pressed={unread===Boolean(i)} onClick={()=>{setUnread(Boolean(i));setLimit(60);}}>{name}</button>)}</div>}
        <div className="rss-articles">{items.map(item=><button key={item.id} className="rss-item" data-read={item.read} onClick={()=>open(item.id)}>
          <span className="rss-item-title">{!item.read && <i aria-label="未读"/>}{item.title}</span>
          <span className="rss-metadata">{feedNames.get(item.feedId)} · {time(item.published??item.received)}</span></button>)}
          {view.data?.more && <button className="btn btn-secondary btn-sm" onClick={()=>setLimit(limit+60)}>显示更多</button>}
          {!items.length && !view.loading && !view.error && <div className="rss-empty"><Icon name="rss" size={20}/><p>{!feeds.length?'添加第一个 RSS 或 Atom 订阅，开始阅读。':unread?'没有未读文章':'订阅源暂无文章'}</p></div>}
        </div>
      </>}
    </div></div>
    {adding && <AddFeed close={()=>setAdding(false)} added={id=>{select(id);setUnread(false);setAdding(false);view.reload();}}/>}
    {removing && <Dialog title={'移除「'+removing.title+'」？'} onClose={()=>{if(!busy)setRemoving(undefined);}} footer={<>
      <button className="btn btn-secondary" disabled={busy} onClick={()=>setRemoving(undefined)}>取消</button>
      <button className="btn btn-danger" disabled={busy} onClick={()=>void remove()}>移除订阅</button></>}>将同时删除此订阅在本机保存的文章。</Dialog>}
  </main>;
}
