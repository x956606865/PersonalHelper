import {RawResponse} from './http-raw-response';
import {useMemo} from 'react';
import {ResponseTree,type TreeHit,type TreeLine} from './http-response-tree';

type Color='tag'|'attribute'|'value'|'markup';
interface Part {text:string;color?:Color}
interface XmlLine extends TreeLine {parts:Part[];name?:string}

function xmlLines(source:string):XmlLine[]|undefined{
  // DTDs can declare external resources. Show their original source without parsing them.
  if(source.includes('<!DOCTYPE')){
    const declarations=source.match(/<!--[\s\S]*?-->|<\?[^]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE\s/g);
    if(declarations?.some(part=>part.startsWith('<!DOCTYPE')))return;
  }
  const doc=new DOMParser().parseFromString(source,'application/xml');
  if(doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml','parsererror').length)return;

  const lines:XmlLine[]=[];
  const serializer=new XMLSerializer();
  function add(parts:Part[],parent:number,depth:number){
    const first=lines.length;
    let row:XmlLine={parts:[],parent,depth};
    lines.push(row);
    for(const part of parts){
      const segments=part.text.split(/\r\n?|\n/);
      for(const [i,text] of segments.entries()){
        if(i){row={parts:[],parent,depth};lines.push(row);}
        if(text)row.parts.push({text,color:part.color});
      }
    }
    return first;
  }
  function visit(node:Node,parent:number,depth:number,preserveSpace:boolean){
    if(node.nodeType!==Node.ELEMENT_NODE){
      if(node.nodeType===Node.TEXT_NODE && !preserveSpace && !node.nodeValue?.trim())return;
      add([{text:serializer.serializeToString(node),color:node.nodeType===Node.TEXT_NODE?undefined:'markup'}],parent,depth);
      return;
    }
    const element=node as Element;
    const name=element.tagName;
    const parts:Part[]=[{text:'<'+name,color:'tag'}];
    for(const attr of element.attributes){
      const value=attr.value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
        .replaceAll('\r','&#13;').replaceAll('\n','&#10;').replaceAll('\t','&#9;');
      parts.push({text:' '+attr.name,color:'attribute'},{text:'='},{text:'"'+value+'"',color:'value'});
    }
    const child=element.firstChild;
    if(!child){parts.push({text:'/>',color:'tag'});add(parts,parent,depth);return;}
    parts.push({text:'>',color:'tag'});
    const close:Part={text:'</'+name+'>',color:'tag'};
    if(child===element.lastChild && child.nodeType===Node.TEXT_NODE && !child.nodeValue?.includes('\n')){
      parts.push({text:serializer.serializeToString(child)},close);
      add(parts,parent,depth);return;
    }
    const start=add(parts,parent,depth);
    const space=element.getAttribute('xml:space');
    for(const nested of element.childNodes)visit(nested,start,depth+1,space===null?preserveSpace:space==='preserve');
    lines[start]!.name=name;
    lines[start]!.end=add([close],start,depth);
  }
  const declaration=source.match(/^\uFEFF?(<\?xml\s[\s\S]*?\?>)/)?.[1];
  if(declaration)add([{text:declaration,color:'markup'}],-1,0);
  for(const node of doc.childNodes)visit(node,-1,0,false);
  return lines;
}

function findXml(lines:XmlLine[],query:string){
  const hits:TreeHit[]=[];
  if(!query)return hits;
  const pattern=new RegExp(query.replace(/[.*+?^$\{\}()|[\]\\]/g,'\\$&'),'giu');
  for(const [line,row] of lines.entries())for(const [field,part] of row.parts.entries()){
    for(const match of part.text.matchAll(pattern))hits.push({line,field,start:match.index,end:match.index+match[0].length});
  }
  return hits;
}

export function XmlResponseBody({body}:{body:string}){
  const lines=useMemo(()=>xmlLines(body),[body]);
  if(!lines)return <RawResponse body={body}/>;
  return <ResponseTree key={body} body={body} format="XML" lines={lines} searchLabel="搜索标签、属性或文本"
    find={findXml} foldLabel={line=>'元素 '+line.name} renderLine={(line,index,closed,highlight)=><>
      {line.parts.map((part,field)=><span key={field} className={part.color && 'http-xml-'+part.color}>{highlight(part.text,index,field)}</span>)}
      {closed && <span className="http-json-ellipsis">{' … </'+line.name+'>'}</span>}
    </>}/>;
}
