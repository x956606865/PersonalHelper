import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {z} from 'zod';
import {observationSource} from './ai-host-observation';
import type {Tool,ToolCall,ToolResultMessage} from '@earendil-works/pi-ai';
import type {AgentToolId,AgentToolStatus} from '../contracts/terminal';
import {localToolEnvironment} from './terminal-agent-tools';
import type {RemoteShell} from './terminal-remote-shell';

const relative=z.string().min(1).max(4096).refine(value=>!value.startsWith('/') && !value.includes('\0'),'需要项目相对路径');
const text=z.string().min(1).max(1024).refine(value=>!value.includes('\0'));
const field=z.object({path:relative,keys:z.array(z.union([z.string().max(256),z.number().int().nonnegative()])).min(1).max(32)});
const port=z.object({port:z.number().int().min(1).max(65535)});
const script=z.object({path:relative});
const code=z.object({path:relative,language:z.string().regex(/^[a-zA-Z][\w-]{0,30}$/),pattern:text});
const find=z.object({path:relative,name:text,type:z.enum(['file','directory','any']).optional()});
const pathParam={type:'string',description:'相对当前项目目录的路径。'};
const fields={path:pathParam,keys:{type:'array',items:{anyOf:[{type:'string'},{type:'integer',minimum:0}]},description:'从根开始的字段名和数组下标，例如 ["services","web","ports",0]。'}};
function action(name:string,description:string,properties:Record<string,unknown>,required=Object.keys(properties)):Tool {
  return {name,description,parameters:{type:'object',properties,required,additionalProperties:false}};
}
const catalog=[
  ['jq',action('read_json_field','从项目 JSON 文件提取指定字段，可用于大型锁文件。',fields)],
  ['lsof',action('inspect_listening_port','查询当前主机指定 TCP 监听端口。用户只问占用者时，直接报告返回的进程名、PID 和地址。',{port:{type:'integer',minimum:1,maximum:65535}})],
  ['yq',action('read_yaml_field','按字段名和数组下标读取项目 YAML 配置。',fields)],
  ['shellcheck',action('check_shell_script','静态检查 sh 或 Bash 等脚本，返回带行号的诊断。不支持 zsh。',{path:pathParam})],
  ['ast-grep',action('search_code_pattern','按语法结构搜索源码，如 fetch($ARG)。返回匹配位置。',{path:pathParam,language:{type:'string'},pattern:{type:'string'}})],
  ['fd',action('find_project_paths','按名称片段查找项目文件或目录。',{path:pathParam,name:{type:'string'},type:{type:'string',enum:['file','directory','any']}},['path','name'])],
] as const;

export function installedUtilityTools(status:AgentToolStatus[]) {
  return catalog.flatMap(([id,tool])=>{
    const item=status.find(item=>item.id===id && item.location);
    return item ? [{tool,item}] : [];
  });
}

// The bootstrap and argv are identical on the Mac and the SSH master channel.
// Resolve the last path on the target host before handing it to the read-only CLI.
const bootstrap=[
  'emulate -L zsh', 'root=$1 rel=$2 kind=$3', 'shift 3',
  'if [[ $kind != port ]]; then',
  '  target=$root/$rel; target=${target:A}',
  '  [[ -d $root && $root = ${root:A} && ( $target = "$root" || $target = "${root%/}/"* ) ]] || { print -u2 "路径超出当前信任目录"; exit 64; }',
  '  case $kind in file) [[ -f $target ]];; directory) [[ -d $target ]];; source) [[ -d $target || -f $target ]];; esac || { print -u2 "目标路径或类型无效"; exit 64; }',
  '  set -- "$@" "$target"',
  'fi',
  'builtin cd -q / || exit 64',
  'unset SHELLCHECK_OPTS',
  'exec "$@"',
].join('\n');

function argumentsFor(id:AgentToolId,call:ToolCall,version:string) {
  const arg=call.arguments;
  switch (id) {
    case 'lsof': return {kind:'port',path:'.',args:['-nP','-a','-iTCP:'+port.parse(arg).port,'-sTCP:LISTEN','-Fpcn']};
    case 'jq': case 'yq': {
      const {path,keys}=field.parse(arg);
      if (id==='jq' || !version.includes('mikefarah')) return {kind:'file',path,args:['-c','--argjson','keys',JSON.stringify(keys),'getpath($keys)']};
      // Literal bracket access keeps YAML keys separate from yq operators.
      if (keys.some(key=>typeof key==='string' && !/^[\p{L}\p{N} _.@:/-]+$/u.test(key))) throw new Error('该 YAML 字段名不受支持。');
      return {kind:'file',path,args:['-o=json','-I=0','.'+keys.map(key=>'['+JSON.stringify(key)+']').join('')]};
    }
    case 'shellcheck': return {kind:'file',path:script.parse(arg).path,args:['--norc','-f','gcc','--']};
    case 'ast-grep': {
      const {path,language,pattern}=code.parse(arg);
      return {kind:'source',path,args:['run','--lang',language,'--pattern='+pattern,'--color=never','--heading=never','--']};
    }
    case 'fd': {
      const {path,name,type}=find.parse(arg);
      return {kind:'directory',path,args:['--color=never','--fixed-strings',...(type && type!=='any'?['--type',type==='file'?'f':'d']:[]),'--',name]};
    }
    default: throw new Error('无效的工具。');
  }
}

function listeningProcesses(output:string) {
  const processes:{pid:number;name:string;addresses:string[]}[]=[];
  let current:typeof processes[number]|undefined;
  for (const line of output.split('\n')) {
    const value=line.slice(1);
    if (line.startsWith('p')) {
      current={pid:Number(value),name:'',addresses:[]};
      processes.push(current);
    } else if (current && line.startsWith('c')) current.name=value;
    else if (current && line.startsWith('n')) current.addresses.push(value);
  }
  return processes;
}

const run=promisify(execFile);
export async function runUtilityTool(root:string,call:ToolCall,item:AgentToolStatus,signal:AbortSignal,remote?:RemoteShell):Promise<ToolResultMessage> {
  const result={role:'toolResult' as const,toolName:call.name,toolCallId:call.id,timestamp:Date.now()};
  try {
    if (!item.location?.startsWith('/')) throw new Error('请在当前窗格的工具抽屉安装此工具。');
    const op=argumentsFor(item.id,call,item.version ?? '');
    const args=[root,op.path,op.kind,item.location,...op.args];
    const output=await (remote ? remote.runUtility(root,bootstrap,args,signal) :
      run('/bin/zsh',['-fc',bootstrap,'--',...args],{signal,cwd:'/',env:await localToolEnvironment(),timeout:15000,maxBuffer:256*1024})).then(r=>r.stdout).catch(err=>{
      if (err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && err.stdout) return err.stdout+'\n（结果已截取）';
      if (err.code===1 && item.id==='shellcheck' && err.stdout) return err.stdout;
      if (err.code===1 && !err.stderr?.trim() && ['lsof','ast-grep'].includes(item.id)) return '';
      throw new Error(err.stderr?.trim().slice(0,1000) || '工具查询未能完成。');
    });
    const limit=16000;
    if (item.id==='lsof') {
      const text=JSON.stringify({...observationSource(remote?.label??'本机 Mac','host','lsof · 当前用户可见的 TCP 监听端口'),
        port:call.arguments.port,listeners:listeningProcesses(output)});
      return {...result,isError:false,content:[{type:'text',text}]};
    }
    const empty=item.id==='shellcheck'?'检查完成，没有诊断。':'未找到匹配。';
    const value=output.trim() || empty;
    return {...result,isError:false,content:[{type:'text',text:value.length>limit?value.slice(0,limit)+'\n（结果已截取）':value}]};
  } catch (error) {
    const message=error instanceof z.ZodError?'工具参数无效，请核对路径、字段或端口。':error instanceof Error?error.message:String(error);
    return {...result,isError:true,content:[{type:'text',text:message}]};
  }
}
