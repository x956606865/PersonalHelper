import {looksLikeHttpFile,readHttpFile} from './http-file';
import {parse} from 'yaml';
import {importCurl} from '../http-curl';
import {ImportPreview,obj,str} from './common';
import {readOpenApi} from './openapi';
import {readApifox,readHar,readInsomnia,readPostman,readYapi} from './collections';

export const isCurl=(text:string)=>/^(?:\/usr\/bin\/)?curl\s/.test(text.trimStart());
export function previewImport(source:string,documentUrl?:string){
  const text=source.trim();
  if(isCurl(text)){
    const request=importCurl(text);
    const preview=new ImportPreview('cURL');
    preview.add(request.method+' '+request.url,[],()=>request);
    return preview;
  }
  if(!/^[{\[]/.test(text) && looksLikeHttpFile(text))return readHttpFile(text);
  let data:unknown;
  try{data=JSON.parse(text);}catch{try{data=parse(text);}catch{throw new Error('无法解析文件，请检查 JSON 或 YAML 语法。');}}
  const doc=obj(data);
  if(/^3\./.test(str(doc.openapi)) || doc.swagger==='2.0')return readOpenApi(doc,documentUrl);
  if(Array.isArray(doc.item) && doc.info)return readPostman(doc);
  if(Array.isArray(obj(doc.log).entries))return readHar(doc);
  if(doc._type==='export' && Array.isArray(doc.resources) || /^(?:collection|spec)\.insomnia\.rest\/5/.test(str(doc.type)))return readInsomnia(doc);
  if(Array.isArray(doc.apiCollection))return readApifox(doc);
  if(Array.isArray(data) && data.some(item=>Array.isArray(obj(item).list)))return readYapi(data);
  throw new Error('未识别接口格式，请选择接口文档、集合、HAR 或粘贴 cURL。');
}
