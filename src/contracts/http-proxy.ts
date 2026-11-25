import {z} from 'zod';

export const httpProxyUrl=z.string().trim().max(2048).refine(value=>{
  if(!/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(value))return false;
  const url=URL.parse(value);
  return !!url?.hostname && url.port!=='0';
},'代理地址请填写 http:// 或 https:// 开头的主机地址，可带端口。').transform(value=>new URL(value).origin);
