import {z} from 'zod';

export const socketDraft=z.object({url:z.string(),format:z.enum(['text','json']),body:z.string()});
export type SocketDraft=z.infer<typeof socketDraft>;
export function socketAddress(value:string){
  if(!/^wss?:\/\//i.test(value.trim()))return undefined;
  const url=URL.parse(value.trim());
  if(url && !url.username && !url.password && !url.href.includes('#'))return url.href;
}
export const socketAction=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('connect'),id:z.uuid(),url:z.string().refine(value=>!!socketAddress(value))}),
  z.object({kind:z.literal('send'),id:z.uuid(),body:z.string()}),
  z.object({kind:z.literal('disconnect'),id:z.uuid()}),
]);
export type SocketAction=z.infer<typeof socketAction>;
export interface SocketMessage {time:number;direction:'发送'|'接收';body:string}
export type SocketUpdate={id:string;kind:'opened'}|{id:string;kind:'closed';error?:string}|{id:string;kind:'message';message:SocketMessage};
