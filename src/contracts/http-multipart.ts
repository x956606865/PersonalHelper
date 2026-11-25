import {z} from 'zod';

export const multipartType='multipart/form-data';
const name=z.string().min(1).max(1024).regex(/^[^\r\n\0]+$/);
export const multipartPart=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('text'),mediaType:z.literal('application/json').optional(),disabled:z.literal(true).optional(),name,value:z.string().max(2*1024*1024)}),
  z.object({kind:z.literal('file'),disabled:z.literal(true).optional(),name,hint:z.string().max(1024).optional(),mediaType:z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).optional()}),
]);
export type MultipartPart=z.infer<typeof multipartPart>;

export function curlFormParts(argument:string,literal:boolean):MultipartPart[]{
  const equals=argument.indexOf('=');
  if(equals<1)throw new Error('表单字段需要使用 名称=值 的格式。');
  const name=argument.slice(0,equals),value=argument.slice(equals+1);
  if(literal)return [{kind:'text',name,value}];
  if(!value.startsWith('@') && !value.startsWith('<')){
    const type=/;\s*type=application\/json\s*$/i.exec(value);
    if(type){
      const raw=value.slice(0,type.index);
      // In curl's -F grammar a double-quoted part value escapes quotes and backslashes.
      const quoted=/^"((?:[^"\\]|\\.)*)"$/s.exec(raw);
      return [{kind:'text',mediaType:'application/json',name,value:quoted?quoted[1]!.replace(/\\(["\\])/g,'$1'):raw}];
    }
  }
  if(value.startsWith('<') || /;\s*(?:headers|encoder|filename)=/i.test(value))
    throw new Error('请将文本内容直接填入表单，上传文件请使用 @文件名。');
  if(!value.startsWith('@')){
    if(/;\s*type=/i.test(value))throw new Error('暂不支持指定文本字段的媒体类型。');
    return [{kind:'text',name,value}];
  }
  // Only retain a basename hint. File access comes from a later user selection.
  const files=value.slice(1);
  const paths=files.match(/(?:"(?:[^"\\]|\\.)*"|[^,;"]+)(?:;type=[\w.+-]+\/[\w.+-]+)?/g);
  if(!paths || paths.join(',')!==files)throw new Error('请使用 -F 名称=@文件名，可重复添加同名文件字段。');
  return paths.map(path=>{
    const [,source,type]=/^(.+?)(?:;type=([\w.+-]+\/[\w.+-]+))?$/s.exec(path)!;
    const unquoted=source!.replace(/^"(.*)"$/s,'$1');
    return {kind:'file',name,hint:unquoted.split(/[/\\]/).at(-1),mediaType:type};
  });
}
