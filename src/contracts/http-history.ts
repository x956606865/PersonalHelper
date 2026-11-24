import {z} from 'zod';

export const sendContext=z.object({
  download:z.boolean().optional(),
  sendId:z.uuid(),requestId:z.uuid(),name:z.string().max(120),
  environment:z.object({id:z.uuid(),name:z.string().max(120)}).optional(),
  secrets:z.array(z.string().max(32768)).max(128),
});
export type SendContext=z.infer<typeof sendContext>;

export const historyFilter=z.object({
  requestId:z.uuid().optional(),environmentId:z.uuid().nullable().optional(),
  page:z.number().int().min(0).max(1000000),
});
export type HistoryFilter=z.infer<typeof historyFilter>;
export interface HttpHistoryItem {
  id:number;name:string;started:number;environmentId:string|null;environmentName:string;
  method:string;host:string;status:number|null;statusText:string;elapsed:number;
}
export interface HttpHistoryPage {
  items:HttpHistoryItem[];more:boolean;environments:{id:string|null;name:string}[];
}
export interface SentRequest {
  environmentId:string|null;environmentName:string;method:string;url:string;
  headers:[string,string][];body:string;
  multipart?:{name:string;value:string;file:boolean}[];
}
export interface HttpHistoryDetail extends HttpHistoryItem {body:string;truncated:boolean;sentRequest?:SentRequest}
