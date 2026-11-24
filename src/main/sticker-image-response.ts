import { lookup } from 'node:dns/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';
import { fetchHttpResponse } from './chatgpt-auth';

const imageLimit = 16 * 1024 * 1024;
const nonPublic = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16],
  ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3],
] as const) nonPublic.addSubnet(address,prefix,'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::',3,'ipv6');
for (const [address, prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]] as const)
  nonPublic.addSubnet(address,prefix,'ipv6');

async function publicImageResponse(url:URL,signal:AbortSignal) {
  const hostname=url.hostname.replace(/^\[|\]$/g,'');
  const ip=isIP(hostname);
  const addresses=ip ? [{address:hostname,family:ip}] : await lookup(hostname,{all:true});
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({address,family}) => family===4
    ? nonPublic.check(address,'ipv4') : !globalV6.check(address,'ipv6') || nonPublic.check(address,'ipv6')))
    throw new Error('图片下载地址指向其他本机或内网服务。请让生图服务返回图片数据或公开下载地址。');

  // Connect to the address we checked. Keep the original host for virtual hosting and TLS.
  const {address,family}=addresses[0]!;
  const get=url.protocol==='https:' ? httpsGet : httpGet;
  return new Promise<Response>((resolve,reject)=>{
    const request=get(url,{signal,agent:false,family,lookup:(_host,_options,done)=>done(null,address,family)},res=>{
      const status=res.statusCode ?? 0;
      if(status<200 || status>=300){res.destroy();reject(new Error('图片下载失败，HTTP '+status));return;}
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>,{
        headers:{'content-length':res.headers['content-length'] ?? ''},
      }));
    });
    request.on('error',reject);
  });
}

export async function boundedImageBody(response:Response,limit:number) {
  const reader=response.body?.getReader();
  if(!reader)throw new Error('生图服务返回了空响应。');
  const chunks:Uint8Array[]=[];
  let bytes=0;
  try {
    if(Number(response.headers.get('content-length'))<=limit) {
      while(true) {
        const part=await reader.read();
        if(part.done)return Buffer.concat(chunks,bytes);
        bytes+=part.value.byteLength;
        if(bytes>limit)break;
        chunks.push(part.value);
      }
    }
    await reader.cancel();
    throw new Error('生图服务返回的图片数据过大。');
  } finally {reader.releaseLock();}
}

export async function imageReplyJson(response:Response) {
  const bytes=await boundedImageBody(response,Math.ceil(imageLimit*4/3)+1024*1024);
  try{return JSON.parse(bytes.toString('utf8'));}catch{return null;}
}

export async function downloadedSticker(url:URL,provider:URL,headers:Record<string,string>|undefined,signal:AbortSignal) {
  const response=url.origin===provider.origin || headers
    ? await fetchHttpResponse(url.href,{signal,headers})
    : await publicImageResponse(url,signal);
  if(!response.ok){await response.body?.cancel();throw new Error('图片下载失败，HTTP '+response.status);}
  const bytes=await boundedImageBody(response,imageLimit);
  const mime=bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? 'image/png'
    : bytes.subarray(0,3).equals(Buffer.from([255,216,255])) ? 'image/jpeg'
    : bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP' ? 'image/webp' : undefined;
  if(!mime)throw new Error('生图服务返回的文件不是 PNG、JPEG 或 WebP 图片。');
  return 'data:'+mime+';base64,'+bytes.toString('base64');
}
