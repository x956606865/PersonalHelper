import {z} from 'zod';

export async function loadImportDocument(input:unknown){
  const url=URL.parse(z.string().parse(input));
  if(!url || !['https:','http:'].includes(url.protocol) || url.username || url.password)throw new Error('请输入 HTTP 或 HTTPS 文档地址。');
  const response=await fetch(url,{signal:AbortSignal.timeout(60000)});
  if(!response.ok || !response.body){
    await response.body?.cancel();
    throw new Error('读取文档失败（HTTP '+response.status+'）');
  }
  const reader=response.body.getReader(),decoder=new TextDecoder(),chunks:string[]=[];
  let size=0;
  for(;;){
    const {done,value}=await reader.read();if(done)break;
    size+=value.length;
    if(size>32*1024*1024){await reader.cancel();throw new Error('在线文档超过 32 MiB，请下载后选择本地文件。');}
    chunks.push(decoder.decode(value,{stream:true}));
  }
  return {url:response.url,text:chunks.join('')+decoder.decode()};
}
