import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {accessTable,type AccessTable} from '../contracts/database-access';

export interface AccessTools {
  catalog():unknown;
  request(purpose:string,tables:AccessTable[]):unknown;
  status(id:string):unknown;
  read(id:string,table:AccessTable,limit:number,filter?:{column:string;value:string}):Promise<unknown>;
}
const content=(value:unknown)=>({content:[{type:'text' as const,text:JSON.stringify(value)}]});
export async function listenDatabaseMcp(tools:AccessTools){
  const token=randomBytes(32).toString('base64url');
  const http=createServer(async(req,res)=>{
    if(req.headers.host!==address || req.headers.origin || req.url!=='/mcp' || req.headers.authorization!=='Bearer '+token){
      res.writeHead(403).end();return;
    }
    if(req.method!=='POST'){res.writeHead(405,{Allow:'POST'}).end();return;}
    const server=new McpServer({name:'reipanel-database',version:'1.0.0'});
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.on('close',()=>void server.close().catch(()=>{}));
    try{
      server.registerTool('list_tables',{description:'List the connection, database and tables available to request.'},()=>content(tools.catalog()));
      server.registerTool('request_access',{description:'Request read access for one task. Show the user the purpose and tables in Rei 工作台. Keep the returned request ID private.',
        inputSchema:{purpose:z.string().trim().min(1).max(500),tables:z.array(accessTable).min(1).max(32)}},({purpose,tables})=>content(tools.request(purpose,tables)));
      server.registerTool('access_status',{description:'Check a previous request and its approved table subset.',inputSchema:{id:z.uuid()}},({id})=>content(tools.status(id)));
      server.registerTool('read_rows',{description:'Read up to 50 rows of an approved table, optionally matching a column value as text. All results are archived locally.',
        inputSchema:{id:z.uuid(),table:accessTable,limit:z.number().int().min(1).max(50).default(25),
          filter:z.object({column:accessTable.shape.name,value:z.string().max(4096)}).strict().optional()}},async({id,table,limit,filter})=>content(await tools.read(id,table,limit,filter)));
      await server.connect(transport);
      await transport.handleRequest(req,res);
    }catch{if(!res.headersSent)res.writeHead(500);res.end();}
  });
  let address='';
  await new Promise<void>((resolve,reject)=>{http.once('error',reject);http.listen(0,'127.0.0.1',resolve);});
  const info=http.address();
  if(!info || typeof info==='string'){http.close();throw new Error('本地 MCP 启动失败。');}
  address='127.0.0.1:'+info.port;
  return {url:'http://'+address+'/mcp',token,close(){http.close();http.closeAllConnections();}};
}
