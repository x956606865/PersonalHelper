// Generic external MCP client. The workbench owns process execution and database credentials.
import {readFile,readdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {runDatabaseModelTurn} from './database-model-turn.mjs';

const [configPath,reportPath,model,prompt,followUp]=process.argv.slice(2);
const config=JSON.parse(await readFile(configPath,'utf8'));
const mcp=new Client({name:'managed-script-acceptance',version:'1'});
const cwd=process.cwd(),files=(await readdir(cwd)).filter(name=>!name.startsWith('.')&&name!=='node_modules');
const messages=[{role:'system',content:'你是开发助手。当前本机仓库目录是 '+cwd+'。按用户要求使用仓库和数据库工具，以实际结果回答。等候授权时查看状态；用户拒绝时结束本轮。'}];
const events=[];
const report={model,events};
try{
  await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
  const tools=(await mcp.listTools()).tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
  for(const [name,description,parameters] of [
    ['list_files','List files in the current repository.',{type:'object',properties:{}}],
    ['read_file','Read a file in the current repository.',{type:'object',properties:{path:{type:'string'}},required:['path']}],
  ])tools.push({type:'function',function:{name,description,parameters}});
  const client={async callTool(request){
    if(request.name==='get_readonly_connection')throw Error('Model attempted to fetch the raw credential');
    if(request.name==='list_files')return {content:[{text:JSON.stringify(files)}]};
    if(request.name==='read_file'){
      const file=path.resolve(cwd,request.arguments.path);
      if(!files.includes(path.relative(cwd,file)))return {isError:true,content:[{text:'File is outside the listed repository files.'}]};
      return {content:[{text:JSON.stringify(await readFile(file,'utf8'))}]};
    }
    return mcp.callTool(request);
  }};
  for(const [phase,question] of [[1,prompt],[2,followUp??'我现在准备好了，请再申请运行刚才那个脚本。']]){
    await runDatabaseModelTurn({prompt:question,model,messages,tools,client,phase,events,review:async()=>{}});
    console.log(events.filter(e=>e.answer?.trim()).at(-1)?.answer??'');
  }
}catch(error){report.error=error.message;process.exitCode=1;}
finally{await mcp.close();await writeFile(reportPath,JSON.stringify({...report,messages}),{mode:0o600});}
