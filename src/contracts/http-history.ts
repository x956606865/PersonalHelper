import {httpProxyUrl} from './http-proxy';
import {z} from 'zod';
import {browserGrant,oauthCredentials} from './http-oauth';
import {headerName,httpAuth,type HttpAuth} from './http-auth';
import type {HttpMethod} from './http-method';

// Only a variable reference may cross this boundary, never a literal header value.
const headerBinding=z.tuple([headerName,z.string().regex(/^(?:(?:Bearer|Basic) )?\{\{[A-Za-z_][A-Za-z0-9_]*\}\}$/i)]);

export const sendContext=z.object({
  download:z.boolean().optional(),oauth:oauthCredentials.optional(),browserGrant:browserGrant.optional(),auth:httpAuth.optional(),headerBindings:z.array(headerBinding).max(256).optional(),
  sendId:z.uuid(),requestId:z.uuid(),name:z.string().max(120),
  environment:z.object({id:z.uuid(),name:z.string().max(120),proxyUrl:httpProxyUrl.optional()}).optional(),
  exampleBindings:z.array(z.tuple([z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),z.number().int().nonnegative()])).max(128).optional(),
  secrets:z.array(z.string().max(32768)).max(128),
});
export type SendContext=z.infer<typeof sendContext>;

export const historyFilter=z.object({
  requestId:z.uuid().optional(),environmentId:z.uuid().nullable().optional(),
  search:z.string().trim().max(512).optional(),status:z.number().int().min(100).max(599).nullable().optional(),
  page:z.number().int().min(0).max(1000000),
});
export type HistoryFilter=z.infer<typeof historyFilter>;
export interface HttpTiming {
  oauthMs?:number;oauthReused?:boolean;headersMs?:number;bodyMs?:number;
}
export interface HttpResponseSize {
  capturedBytes:number;
  declaredBytes?:number;
}
export interface HttpHistoryItem {
  id:number;name:string;started:number;environmentId:string|null;environmentName:string;
  method:string;host:string;path:string|null;status:number|null;statusText:string;elapsed:number;
}
export interface HttpHistoryPage {
  items:HttpHistoryItem[];more:boolean;statuses:(number|null)[];environments:{id:string|null;name:string}[];
}
export interface SentRequest {
  environmentId:string|null;environmentName:string;method:HttpMethod;url:string;
  headers:[string,string][];body:string;
  binary?:{name:string;bytes:number};
  multipart?:{name:string;value:string;file:boolean;mediaType?:string}[];
  edit?:{headerNames:string[];auth?:HttpAuth;headerBindings?:[string,string][];followRedirects?:boolean;timeoutSeconds?:number};
}
export interface HttpHistoryDetail extends HttpHistoryItem {size?:HttpResponseSize;timing?:HttpTiming;body:string;truncated:boolean;sentRequest?:SentRequest;needsCookie?:boolean}
