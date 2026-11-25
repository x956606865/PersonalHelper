import {forEachChild,parse,type SyntaxNode,type Word} from 'unbash';
import type {CommandParameter,SavedCommand} from './terminal-saved-commands';
import {quoteShellArgument} from '../../contracts/terminal-shell-argument';

import {sensitiveProgramPrompt} from './terminal-program-prompt';

function validPromptReply(value:string) {
  return !/[\x00-\x1f\x7f]/.test(value);
}

export function validatePromptFields(prompts:string[],values:string[]) {
  if(prompts.some(p=>!p || !validPromptReply(p)))return '请填写脚本显示的单行提示原文。';
  if(prompts.some(p=>sensitiveProgramPrompt.test(p)))return '密码和验证码等敏感提示需在终端手动回答。';
  if(new Set(prompts).size!==prompts.length)return '同一个脚本提示只能绑定一个回答。';
  if(values.some(v=>!validPromptReply(v)))return '交互回答必须是单行文本。';
}

export function parameterOptions(parameter:CommandParameter) {
  return [...new Set((parameter.options ?? '').split('\n').map(s=>s.trim()).filter(Boolean))];
}

export function validActionValue(parameter:CommandParameter,value:string) {
  if(value.includes('\0'))return false;
  if(parameter.type==='number')return value.trim()!=='' && Number.isFinite(Number(value));
  if(parameter.type==='choice')return parameterOptions(parameter).includes(value);
  return true;
}

function simpleArgument(value:string) {
  return /^[a-zA-Z0-9_./:-]+$/.test(value) ? value : quoteShellArgument(value);
}

function replacement(value:string,quote:string) {
  if(!quote)return simpleArgument(value);
  // Preserve a surrounding quote when possible. Isolate control bytes and
  // history expansions using the same quoting used by Finder drops.
  if(/[\x00-\x1f\x7f]/.test(value) || (quote==='"' && value.includes('!')))return quote+quoteShellArgument(value)+quote;
  return quote==="'" ? value.replaceAll("'", "'\\''") : value.replace(/["$`\\]/g,'\\$&');
}

function literalField(word:Word,parameter:CommandParameter,command:string) {
  const {start,end}=parameter;
  const part=word.parts?.find(p=>p.pos<=start && end<=p.end);
  const raw=command.slice(start,end);
  if(part?.type==='SingleQuoted' || part?.type==='DoubleQuoted') {
    const quote=part.type==='SingleQuoted'?"'":'"';
    if(start===part.pos && end===part.end) {
      if(part.type==='SingleQuoted')return {parameter,start,end,value:part.value,quote:''};
      if(part.parts.every(p=>p.type==='Literal'))return {parameter,start,end,value:part.parts.map(p=>p.value).join(''),quote:''};
      return;
    }
    if(start<=part.pos || end>=part.end)return;
    if(part.type==='DoubleQuoted' && (!part.parts.some(p=>p.type==='Literal' && p.pos<=start && end<=p.end) ||
        command[start-1]==='\\'))return;
    return {parameter,start,end,value:raw,quote};
  }
  if((!word.parts?.length || part?.type==='Literal') && command[start-1]!=='\\'){
    return {parameter,start,end,value:word.pos===start && word.end===end ? word.value : raw,quote:''};
  }
}

// Offsets come from the same saved command as its text, including on relaunch.
export function prepareAction(entry:SavedCommand) {
  const words:Word[]=[];
  if(entry.parameters.length) {
    const script=parse(entry.command);
    if(script.errors?.length)throw new Error('请核对命令中的引号和参数位置。');
    const visit=(node:SyntaxNode)=>{
      if(node.type==='Command') for(const item of node.suffix) if(item.type==='Word')words.push(item);
      forEachChild(node,visit);
    };
    visit(script);
  }
  const fields=entry.parameters.map(parameter=>{
    const {start,end}=parameter;
    const word=words.find(w=>w.pos<=start && end<=w.end);
    const field=word && start<end && literalField(word,parameter,entry.command);
    if(!field)throw new Error('请在常用命令中将「'+parameter.label+'」标记为参数值，例如端口或路径。');
    return field;
  });
  return {fields,render(values:string[]) {
    let offset=0, command='';
    for(const [i,field] of fields.entries()){
      command+=entry.command.slice(offset,field.start)+replacement(values[i] ?? '',field.quote);
      offset=field.end;
    }
    return command+entry.command.slice(offset);
  }};
}
