import {z} from 'zod';

export function oauthEndpoint(value:string){
  const url=URL.parse(value);
  if(!url || url.username || url.password || url.href.includes('#'))return false;
  return url.protocol==='https:' || (url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname));
}

// Transient values for one send. Saved requests and history carry only the auth template.
export const oauthCredentials=z.object({
  tokenUrl:z.string().max(32768).refine(oauthEndpoint),clientId:z.string().min(1).max(32768),
  clientSecret:z.string().min(1).max(32768),scope:z.string().max(32768),
});
export type OAuthCredentials=z.infer<typeof oauthCredentials>;
