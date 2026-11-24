import {z} from 'zod';

export const httpRequest=z.object({
  method:z.enum(['GET','POST']),
  url:z.string().max(32768).refine(value=>{
    try{const url=new URL(value);return ['http:','https:'].includes(url.protocol) && !url.username && !url.password;}
    catch{return false;}
  },'请填写有效的 HTTP 或 HTTPS 地址。'),
  headers:z.array(z.tuple([z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),z.string().max(65536).regex(/^[^\r\n\0]*$/)])).max(256),
  body:z.string().max(2*1024*1024),
}).refine(r=>r.method!=='GET' || !r.body,'GET 请求不能携带请求体。');
export type HttpRequest=z.infer<typeof httpRequest>;
export const savedRequest=z.object({id:z.uuid(),name:z.string().trim().min(1).max(120),request:httpRequest});
export type SavedRequest=z.infer<typeof savedRequest>;
export interface HttpResponse {status:number;statusText:string;elapsed:number;body:string;truncated:boolean}
export interface HttpClient {
  list():Promise<SavedRequest[]>;
  save(entry:SavedRequest):Promise<void>;
  send(request:HttpRequest):Promise<HttpResponse>;
}
