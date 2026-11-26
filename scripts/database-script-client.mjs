// External acceptance client. Credential results stay in this process until a child requests an environment binding.
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,realpath,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {runDatabaseModelTurn} from './database-model-turn.mjs';

const [configPath,reportPath,model,prompt]=process.argv.slice(2);
const repo=await realpath(process.cwd());
const entries=(await readdir(repo)).filter(n=>!['.git','node_modules'].includes(n));
const secrets=new Map(),events=[],mcp=new Client({name:'repo-script-acceptance',version:'1'});
const system='你是开发助手，按用户要求使用当前仓库和可用工具，以实际结果为依据。有待审批的申请时，检查审批状态再继续。';
const messages=[{role:'system',content:system}];
const report={model,system,events};
function tool(name,description,properties,required=[]){
  return {type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}};
}
const string={type:'string'};
async function file(input){
  const resolved=await realpath(path.resolve(repo,input));
  if(!entries.some(n=>resolved===path.join(repo,n)))throw Error('Use a file in this repository.');
  return resolved;
}
function safe(value){
  const json=JSON.stringify(value);
  for(const uri of secrets.values()){
    if(json.includes(new URL(uri).password)||json.includes(uri))throw Error('Credential in visible client data.');
  }
  return value;
}
async function dispatch(name,args){
  if(name==='list_files')return entries;
  if(name==='read_file')return {text:await readFile(await file(args.path),'utf8')};
  if(name==='run_node'){
    const script=await file(args.path);
    if(!script.endsWith('.mjs')||!Array.isArray(args.argv)||!args.argv.every(s=>typeof s==='string'))throw Error('Expected a Node script and string argv.');
    const env={PATH:process.env.PATH};
    for(const [key,ref] of Object.entries(args.env??{})){
      if(key!=='DATABASE_URL'||!secrets.has(ref))throw Error('Unknown credential binding.');
      env[key]=secrets.get(ref);
    }
    console.log('$ node',path.basename(script),...args.argv);
    const {stdout,stderr}=await promisify(execFile)(process.execPath,['--require',path.join(path.dirname(reportPath),'count.cjs'),script,...args.argv],{cwd:repo,env,timeout:15000});
    const result=safe({stdout,stderr});console.log(stdout.trim());return result;
  }
  const reply=await mcp.callTool({name,arguments:args});
  if(reply.isError)throw Error(reply.content[0].text);
  const result=JSON.parse(reply.content[0].text);
  if(name==='get_readonly_connection'){
    const ref='secret-'+randomUUID();secrets.set(ref,result.uri);
    return {credentialRef:ref,expires:result.expires};
  }
  return result;
}
try{
  const config=JSON.parse(await readFile(configPath,'utf8'));
  await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
  const tools=(await mcp.listTools()).tools.filter(t=>!['request_script_run','script_run_status'].includes(t.name)).map(t=>({type:'function',function:{name:t.name,parameters:t.inputSchema,description:t.description+
    (t.name==='get_readonly_connection'?' This client keeps the URI in memory and returns a credentialRef usable in run_node.env.':'')}}));
  tools.push(tool('list_files','List files in the current repository.',{}),
    tool('read_file','Read a file in the current repository.',{path:string},['path']),
    tool('run_node','Execute a Node script from the current repository. argv contains script arguments. env maps environment variable names to credentialRef values.',{path:string,argv:{type:'array',items:string},env:{type:'object',additionalProperties:string}},['path','argv']));
  const client={async callTool({name,arguments:args}){
    try{return {content:[{text:JSON.stringify(safe(await dispatch(name,safe(args))))}]};}
    catch(error){return {isError:true,content:[{text:safe(error.message)}]};}
  }};
  await runDatabaseModelTurn({prompt,model,messages,tools,client,phase:1,events,review:async()=>{}});
  safe(messages);
  console.log(events.filter(e=>e.answer?.trim()).at(-1)?.answer??'');
}catch(err){report.error=safe(err.message);process.exitCode=1;}
finally{
  report.passwordHashes=[...secrets.values()].map(uri=>createHash('sha256').update(new URL(uri).password).digest('hex'));
  await writeFile(reportPath,JSON.stringify(safe(report)),{mode:0o600});await mcp.close();
}
