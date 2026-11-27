export interface RssFeed {
  id:string; title:string; url:string; refreshed:number; error:string|null; unread:number;
}
export interface RssItem {
  id:string; feedId:string; title:string; published:number|null; received:number; read:boolean;
}
export interface RssArticle extends RssItem {body:string;link:string|null}
export interface RssClient {
  list(feedId:string|null,unread:boolean,limit:number):Promise<{feeds:RssFeed[];items:RssItem[];more:boolean}>;
  add(url:string):Promise<string>;
  refresh(feedId:string):Promise<void>;
  remove(feedId:string):Promise<void>;
  article(id:string):Promise<RssArticle>;
  markRead(id:string,read:boolean):Promise<void>;
  openOriginal(id:string):Promise<void>;
  subscribe(listener:()=>void):()=>void;
}
