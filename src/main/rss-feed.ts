import {DOMParser,XMLSerializer,type Element as XmlElement} from '@xmldom/xmldom';
import {parseFragment,type DefaultTreeAdapterTypes} from 'parse5';
import {createHash} from 'node:crypto';

export function webUrl(raw:string,base?:string){
  if(!raw.trim())return null;
  const url=URL.parse(raw,base);
  return url && ['https:','http:'].includes(url.protocol) && !url.username && !url.password?url.href:null;
}
function plainHtml(html:string,xhtml=false){
  const parts:string[]=[];
  function visit(node:DefaultTreeAdapterTypes.ChildNode){
    if(node.nodeName==='#text' && 'value' in node){parts.push(node.value);return;}
    const tag=xhtml?node.nodeName.split(':').at(-1)!:node.nodeName;
    if(!('childNodes' in node) || ['script','style','template','iframe','svg'].includes(tag))return;
    const block=['p','div','li','h1','h2','h3','blockquote','br','pre','tr'].includes(tag);
    if(block)parts.push('\n');
    for(const child of node.childNodes)visit(child);
    if(block)parts.push('\n');
  }
  for(const node of parseFragment(html).childNodes)visit(node);
  return parts.join('').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
function children(el:XmlElement,tag:string){return Array.from(el.children).filter(child=>child.localName===tag);}
function value(el:XmlElement|undefined){return el?.textContent?.trim()??'';}
function atomText(el:XmlElement|undefined){
  if(!el)return '';
  const type=el.getAttribute('type')?.toLowerCase();
  if(type==='xhtml' || type==='application/xhtml+xml'){
    const serializer=new XMLSerializer();
    return plainHtml(Array.from(el.childNodes,node=>serializer.serializeToString(node)).join(''),true);
  }
  return type==='html' || type==='text/html'?plainHtml(value(el)):value(el);
}
function elementBase(el:XmlElement,fallback:string):string{
  const parent=el.parentNode;
  const base=parent?.nodeType===1?elementBase(parent as XmlElement,fallback):fallback;
  return webUrl(el.getAttribute('xml:base')??'',base)??base;
}
export function parseFeed(xml:string,base:string){
  let root:XmlElement|null;
  try{
    root=new DOMParser({onError(level){if(level!=='warning')throw new Error('XML');}}).parseFromString(xml,'application/xml').documentElement;
  }catch{throw new Error('订阅源 XML 格式无效。');}
  if(!root)throw new Error('订阅源为空。');
  const atom=root.localName==='feed';
  const channel=atom?root:root.localName==='rss' || root.localName==='RDF'?children(root,'channel')[0]:undefined;
  if(!channel)throw new Error('请输入 RSS 或 Atom 订阅地址。');
  const entries=children(root.localName==='RDF'?root:channel,atom?'entry':'item');
  return {title:(atom?atomText:value)(children(channel,'title')[0])||new URL(base).hostname,items:entries.map(entry=>{
    const links=children(entry,'link');
    const alternate=links.find(l=>l.getAttribute('href') && (!l.getAttribute('rel') || l.getAttribute('rel')==='alternate'));
    const rssLink=atom?undefined:links.find(l=>l.namespaceURI===entry.namespaceURI && value(l));
    const linkElement=rssLink??alternate;
    const guid=children(entry,atom?'id':'guid')[0];
    const linkText=rssLink?value(rssLink):alternate?.getAttribute('href');
    const permalink=!atom && guid?.getAttribute('isPermaLink')!=='false'?webUrl(value(guid)):null;
    const link=linkText?webUrl(linkText,elementBase(linkElement??entry,base)):permalink;
    const titleElement=children(entry,'title')[0];
    const title=atom?atomText(titleElement):value(titleElement);
    const body=atom?(atomText(children(entry,'content')[0]) || atomText(children(entry,'summary')[0]))
      :(plainHtml(value(children(entry,'encoded')[0])) || plainHtml(value(children(entry,'description')[0])));
    const date=value(children(entry,atom?'published':'pubDate')[0])||value(children(entry,atom?'updated':'date')[0]);
    const timestamp=Date.parse(date);
    const key=value(guid)||link||createHash('sha256').update(JSON.stringify([title||body,date])).digest('hex');
    return {key,title:title||body.slice(0,90)||'无标题',link,body,published:Number.isFinite(timestamp)?timestamp:null};
  })};
}
export async function downloadFeed(url:string){
  const response=await fetch(url,{signal:AbortSignal.timeout(20000),headers:{Accept:'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'}});
  if(!response.ok || !response.body){await response.body?.cancel();throw new Error('订阅源返回 HTTP '+response.status+'。');}
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];
  let size=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>8*1024*1024){await reader.cancel();throw new Error('订阅源超过 8 MB。');}
    chunks.push(value);
  }
  const bytes=Buffer.concat(chunks);
  const charset=/charset=["']?([\w-]+)/i.exec(response.headers.get('content-type')??'')?.[1]
    ?? /<\?xml[^>]+encoding=["']([^"']+)/i.exec(bytes.subarray(0,180).toString('ascii'))?.[1]??'utf-8';
  let decoder:TextDecoder;
  try{decoder=new TextDecoder(charset);}catch{throw new Error('订阅源使用了不支持的字符编码：'+charset);}
  return parseFeed(decoder.decode(bytes),response.url);
}
