import {randomUUID} from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import {app,ipcMain,shell,type IpcMainInvokeEvent} from 'electron';
import {z} from 'zod';
import {downloadFeed,webUrl} from './rss-feed';
import type {RssItem,RssArticle,RssFeed} from '../contracts/rss';

export function registerRss(directory:string,verify:(event:IpcMainInvokeEvent,args:unknown[],count:number)=>void,notify:()=>void){
  let store:Database.Database|undefined;
  function db(){
    if(store)return store;
    const connection=new Database(path.join(directory,'rss.sqlite'));
    connection.pragma('foreign_keys = ON');
    connection.exec(`CREATE TABLE IF NOT EXISTS feeds(id TEXT PRIMARY KEY,url TEXT UNIQUE NOT NULL,title TEXT NOT NULL,refreshed INTEGER NOT NULL,error TEXT);
      CREATE TABLE IF NOT EXISTS articles(id TEXT PRIMARY KEY,feedId TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        sourceKey TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,link TEXT,published INTEGER,received INTEGER NOT NULL,read INTEGER NOT NULL DEFAULT 0,
        UNIQUE(feedId,sourceKey));
      CREATE INDEX IF NOT EXISTS rss_article_date ON articles(coalesce(published,received) DESC);`);
    store=connection;
    return connection;
  }
  function save(id:string,url:string,feed:Awaited<ReturnType<typeof downloadFeed>>,isNew:boolean){
    const conn=db(),now=Date.now();
    return conn.transaction(()=>{
      if(isNew){
        const existing=conn.prepare('SELECT id FROM feeds WHERE url=?').get(url) as {id:string}|undefined;
        if(existing)return existing.id;
        conn.prepare('INSERT INTO feeds(id,url,title,refreshed) VALUES(?,?,?,?)').run(id,url,feed.title,now);
      }else if(!conn.prepare('UPDATE feeds SET title=?,refreshed=?,error=NULL WHERE id=?').run(feed.title,now,id).changes)return id;
      const upsert=conn.prepare(`INSERT INTO articles(id,feedId,sourceKey,title,body,link,published,received) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(feedId,sourceKey) DO UPDATE SET title=excluded.title,body=excluded.body,link=excluded.link,published=excluded.published`);
      for(const entry of feed.items)upsert.run(randomUUID(),id,entry.key,entry.title,entry.body,entry.link,entry.published,now);
      return id;
    })();
  }
  function handle(name:string,count:number,run:(...args:unknown[])=>unknown){
    ipcMain.handle('rss:'+name,(event,...args)=>{verify(event,args,count);return run(...args);});
  }
  const feedId=z.uuid();
  const columns='id,feedId,title,published,received,read';
  handle('list',3,(feed,unread,count)=>{
    const id=feedId.nullable().parse(feed),onlyUnread=z.boolean().parse(unread),limit=z.number().int().positive().parse(count);
    const feeds=db().prepare(`SELECT f.*,COUNT(a.id) AS unread FROM feeds f LEFT JOIN articles a ON a.feedId=f.id AND a.read=0
      GROUP BY f.id ORDER BY f.title COLLATE NOCASE,f.id`).all() as RssFeed[];
    const rows=db().prepare(`SELECT ${columns} FROM articles WHERE (? IS NULL OR feedId=?) AND (?=0 OR read=0)
      ORDER BY coalesce(published,received) DESC,rowid ASC LIMIT ?`).all(id,id,Number(onlyUnread),limit+1) as RssItem[];
    return {feeds,items:rows.slice(0,limit).map(row=>({...row,read:Boolean(row.read)})),more:rows.length>limit};
  });
  handle('add',1,async raw=>{
    const parsed=webUrl(z.string().trim().max(4096).parse(raw));
    if(!parsed)throw new Error('请输入 HTTP 或 HTTPS 订阅地址。');
    const normalized=new URL(parsed);normalized.hash='';
    const url=normalized.href;
    const existing=db().prepare('SELECT id FROM feeds WHERE url=?').get(url) as {id:string}|undefined;
    if(existing)return existing.id;
    const feed=await downloadFeed(url);
    const id=save(randomUUID(),url,feed,true);notify();return id;
  });
  const refreshing=new Map<string,Promise<void>>();
  handle('refresh',1,raw=>{
    const id=feedId.parse(raw),pending=refreshing.get(id);
    if(pending)return pending;
    const feed=db().prepare('SELECT url FROM feeds WHERE id=?').get(id) as {url:string}|undefined;
    if(!feed)throw new Error('订阅源已移除。');
    const job=downloadFeed(feed.url).then(data=>{save(id,feed.url,data,false);},error=>{
      const message=error instanceof Error?error.message:'刷新失败';
      db().prepare('UPDATE feeds SET error=? WHERE id=?').run(message,id);
      throw error;
    }).finally(()=>{refreshing.delete(id);notify();});
    refreshing.set(id,job);return job;
  });
  handle('remove',1,id=>{db().prepare('DELETE FROM feeds WHERE id=?').run(feedId.parse(id));notify();});
  handle('article',1,id=>{
    const row=db().prepare('SELECT '+columns+',body,link FROM articles WHERE id=?').get(feedId.parse(id)) as RssArticle|undefined;
    if(!row)throw new Error('文章已移除。');
    return {...row,read:Boolean(row.read)};
  });
  handle('read',2,(id,read)=>{
    db().prepare('UPDATE articles SET read=? WHERE id=?').run(Number(z.boolean().parse(read)),feedId.parse(id));notify();
  });
  handle('open',1,id=>{
    const row=db().prepare('SELECT link FROM articles WHERE id=?').get(feedId.parse(id)) as {link:string|null}|undefined;
    const url=row?.link && webUrl(row.link);
    if(!url)throw new Error('文章没有可打开的原文链接。');
    return shell.openExternal(url);
  });
  app.once('will-quit',()=>store?.close());
}
