import {RawResponse} from './http-raw-response';
import {useMemo,useState} from 'react';

const elements=new Set(('head body title style main article section header footer nav aside div span p h1 h2 h3 h4 h5 h6 '+
  'a br hr pre code blockquote ol ul li dl dt dd table caption colgroup col thead tbody tfoot tr th td '+
  'b strong i em u s small sub sup abbr bdi bdo cite kbd samp time mark wbr figure figcaption img '+
  'details summary form fieldset legend label input button textarea select option').split(' '));
const attributes=new Set('id class title lang dir role aria-label alt width height colspan rowspan scope start reversed type value placeholder checked selected open'.split(' '));
const policy="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function staticDocument(body:string){
  // The template's owner document is inert, including while parsing the original resource URLs.
  const inert=document.createElement('template').content.ownerDocument;
  const html=inert.createElement('html');
  html.innerHTML=body;
  const inline:string[]=[];
  const declarations=inert.createElement('span').style;
  for(const node of [...html.querySelectorAll('*')].reverse()){
    if(node.namespaceURI!=='http://www.w3.org/1999/xhtml' || !elements.has(node.localName)){
      node.remove();continue;
    }
    if(node.localName==='img'){
      node.replaceWith(inert.createTextNode(node.getAttribute('alt')??''));
      continue;
    }
    declarations.cssText=node.getAttribute('style')??'';
    const style=declarations.cssText;
    for(const attr of [...node.attributes])if(!attributes.has(attr.name))node.removeAttributeNode(attr);
    if(style){
      // The desktop CSP allows embedded stylesheets but disallows style attributes.
      node.setAttribute('data-preview-style',String(inline.length));
      inline.push('[data-preview-style="'+inline.length+'"]{'+style+'}');
    }
    if(['input','textarea','select','button'].includes(node.localName))node.setAttribute('disabled','');
  }
  const head=html.querySelector('head')!;
  const csp=inert.createElement('meta');
  csp.httpEquiv='Content-Security-Policy';csp.content=policy;head.prepend(csp);
  if(inline.length){
    const sheet=inert.createElement('style');
    sheet.textContent=inline.join('\n').replaceAll('<','\\3c ');head.append(sheet);
  }
  return '<!doctype html>'+html.outerHTML;
}

export function HtmlResponseBody({body}:{body:string}){
  const [raw,setRaw]=useState(false);
  const preview=useMemo(()=>staticDocument(body),[body]);
  const modes=<div className="http-json-modes" role="group" aria-label="HTML 正文视图">
      <button aria-pressed={!raw} onClick={()=>setRaw(false)}>预览</button>
      <button aria-pressed={raw} onClick={()=>setRaw(true)}>原文</button>
    </div>;
  if(raw)return <RawResponse body={body} modes={modes}/>;
  return <div><div className="http-json-tools">{modes}</div>
      <iframe className="http-html-preview" sandbox="" referrerPolicy="no-referrer" title="HTML 响应预览" srcDoc={preview}/>
  </div>;
}
