import {randomBytes,randomUUID} from 'node:crypto';
import {createServer,type Socket} from 'node:net';
import type {FieldDef} from 'pg';
import {BackendError,createScramSha256Data} from 'pg-gateway';
import {fromNodeSocket} from 'pg-gateway/node';

import {parameterType,WireParameters} from './database-access-parameters';
import {WireStream} from './database-access-stream';
import type {AccessClientSession} from '../contracts/database-access';

type Query=(sql:string,params:WireParameters,fieldsOnly:boolean,stream?:WireStream)=>Promise<{fields:FieldDef[];rows:(string|null)[][]}>;
interface WireSession {
  update?:(sql:string,params:WireParameters)=>Promise<void>;
  query:Query;
  cancel:(source?:'workbench')=>Promise<void>;
  control:(command:string,statement:string)=>Promise<void>;
  rejectAborted:(sql:string,params:(string|null)[],fieldsOnly:boolean)=>never;
  close:()=>void;
}

// Only normalized transaction commands reach the backend. All data statements
// still pass through the grant-scoped SELECT compiler.
function transactionControl(source:string){
  if(!/^\s*(?:BEGIN|START|COMMIT|END|ROLLBACK|ABORT)\b/i.test(source))return;
  const sql=source.trim().replace(/;$/, '').trim().replace(/\s+/g,' ').toUpperCase();
  if(/^(?:COMMIT|END)(?: WORK| TRANSACTION)?$/.test(sql))return 'COMMIT';
  if(/^(?:ROLLBACK|ABORT)(?: WORK| TRANSACTION)?$/.test(sql))return 'ROLLBACK';
  const begin=/^(?:BEGIN(?: WORK| TRANSACTION)?|START TRANSACTION)(?: (.*))?$/.exec(sql);
  if(!begin)return;
  const modes=(begin[1]??'').replace(/ *, */g,' ');
  const isolation=/\bISOLATION LEVEL (READ COMMITTED|REPEATABLE READ|SERIALIZABLE|READ UNCOMMITTED)\b/.exec(modes);
  const remaining=isolation?modes.replace(isolation[0],'').trim():modes;
  if(remaining && remaining!=='READ ONLY')return;
  return 'BEGIN'+(isolation?' '+isolation[0]:'')+' READ ONLY';
}
const unsupported=()=>new Error('临时连接不支持此 PostgreSQL 协议操作。');
const cstring=(value:string)=>Buffer.from(value+'\0');
function int32(value:number){const b=Buffer.alloc(4);b.writeUInt32BE(value>>>0);return b;}
function int16(value:number){const b=Buffer.alloc(2);b.writeUInt16BE(value&0xffff);return b;}
function packet(code:string,...parts:Buffer[]){
  return Buffer.concat([Buffer.from(code),int32(4+parts.reduce((sum,p)=>sum+p.length,0)),...parts]);
}
function description(fields:FieldDef[]){
  return packet('T',int16(fields.length),...fields.flatMap(f=>[
    cstring(f.name),int32(f.tableID),int16(f.columnID),int32(f.dataTypeID),int16(f.dataTypeSize),int32(f.dataTypeModifier),int16(0),
  ]));
}
function dataRows(rows:(string|null)[][]){
  return rows.map(row=>packet('D',int16(row.length),...row.flatMap(value=>{
    if(value===null)return [int32(-1)];
    const bytes=Buffer.from(value);return [int32(bytes.length),bytes];
  })));
}
class Payload {
  private offset=5;
  constructor(private data:Buffer){}
  short(){const n=this.data.readUInt16BE(this.offset);this.offset+=2;return n;}
  long(){const n=this.data.readInt32BE(this.offset);this.offset+=4;return n;}
  byte(){return this.data.readUInt8(this.offset++);}
  text(){
    const end=this.data.indexOf(0,this.offset);
    if(end<0)throw unsupported();
    const value=this.data.toString('utf8',this.offset,end);this.offset=end+1;return value;
  }
  parameter(binary:boolean){
    const size=this.long();if(size===-1)return null;
    if(size<0||this.offset+size>this.data.length)throw unsupported();
    const bytes=this.data.subarray(this.offset,this.offset+size);this.offset+=size;
    return binary?Buffer.from(bytes):bytes.toString('utf8');
  }
  bindings(types:(string|undefined)[]){
    const formats=Array.from({length:this.short()},()=>this.short());
    const count=this.short();
    if((formats.length>1 && formats.length!==count) || types.length>count || formats.some(f=>f>1))throw unsupported();
    const values=Array.from({length:count},(_,i)=>this.parameter((formats.length===1?formats[0]:formats[i])===1));
    const results=this.short();
    for(let i=0;i<results;i++)if(this.short()!==0)throw new Error('临时连接目前仅支持文本格式的结果列。');
    return new WireParameters(types,values);
  }
}

function messages(session:WireSession,client:AccessClientSession,socket:Socket){
  async function running<T>(sql:string,operation:()=>Promise<T>){
    client.sql=sql;
    try{return await operation();}finally{delete client.sql;}
  }
  const statements=new Map<string,{sql:string;types:(string|undefined)[]}>();
  const portals=new Map<string,{sql:string;params:WireParameters;completed?:Buffer}>();
  let activePortal:{key:string;stream:WireStream}|undefined;
  async function closePortal(){
    const portal=activePortal;
    if(portal){await portal.stream.close();activePortal=undefined;}
  }
  let transaction:'I'|'T'|'E'='I';
  const ready=()=>packet('Z',Buffer.from(transaction));
  async function execute(sql:string,params:WireParameters,simple:boolean,key='',limit=0){
    const control=transactionControl(sql);
    if(control && params.length)throw unsupported();
    if(control==='ROLLBACK'||control==='COMMIT'){
      const command=transaction==='E'?'ROLLBACK':control;
      await closePortal();
      if(transaction!=='I'){
        try{await session.control(command,sql);}finally{transaction='I';}
      }
      return packet('C',cstring(command));
    }
    if(transaction==='E')session.rejectAborted(sql,params.auditValues(),false);
    if(control){
      if(transaction==='I'){await session.control(control,sql);transaction='T';}
      return packet('C',cstring('BEGIN'));
    }
    if(activePortal && activePortal.key!==key)throw new Error('请先关闭当前客户端游标。');
    if(session.update && /^\s*UPDATE\b/i.test(sql)){
      await running(sql,()=>session.update!(sql,params));
      return packet('C',cstring('UPDATE 1'));
    }
    if(!activePortal){
      let describe=simple;
      const stream=new WireStream(async(fields,rows)=>{
        const packets=[...(describe?[description(fields)]:[]),...dataRows(rows)];
        describe=false;
        if(packets.length)await new Promise<void>((resolve,reject)=>{
          socket.write(Buffer.concat(packets),err=>err?reject(err):resolve());
        });
      });
      activePortal={key,stream};
    }
    const {stream}=activePortal;
    const page=await stream.fetch(limit,()=>running(sql,async()=>{await session.query(sql,params,false,stream);}));
    if(page.suspended)return packet('s');
    activePortal=undefined;
    return packet('C',cstring('SELECT '+page.count));
  }
  let failed=false;
  return async(data:Uint8Array)=>{
    const code=String.fromCharCode(data[0]!);
    if(code==='X')return undefined; // Gateway handles disconnect.
    if(code==='S'){failed=false;if(transaction!=='T'){await closePortal();portals.clear();}return ready();}
    if(failed||code==='H')return Buffer.alloc(0);
    const body=new Payload(Buffer.from(data.buffer,data.byteOffset,data.byteLength));
    try{
      switch(code){
        case 'Q':{
          const sql=body.text();
          await closePortal();
          return Buffer.concat([await execute(sql,new WireParameters([],[]),true),ready()]);
        }
        case 'P':{
          const name=body.text(),sql=body.text();
          const types=Array.from({length:body.short()},()=>parameterType(body.long()));
          statements.set(name,{sql,types});return packet('1');
        }
        case 'B':{
          const portal=body.text(),statement=statements.get(body.text());
          if(activePortal?.key===portal)await closePortal();
          if(!statement)throw new Error('预备语句不存在。');
          portals.set(portal,{sql:statement.sql,params:body.bindings(statement.types)});return packet('2');
        }
        case 'D':{
          if(body.byte()!==80)throw unsupported(); // Describe a bound portal.
          const portal=portals.get(body.text());if(!portal)throw unsupported();
          if(transactionControl(portal.sql) || (session.update && /^\s*UPDATE\b/i.test(portal.sql)))return packet('n');
          if(transaction==='E')session.rejectAborted(portal.sql,portal.params.auditValues(),true);
          if(activePortal)throw new Error('请先关闭当前客户端游标。');
          return description((await running(portal.sql,()=>session.query(portal.sql,portal.params,true))).fields);
        }
        case 'E':{
          const key=body.text(),portal=portals.get(key),limit=body.long();if(!portal||limit<0)throw unsupported();
          if(portal.completed)return portal.completed;
          const response=await execute(portal.sql,portal.params,false,key,limit);
          if(!activePortal)portal.completed=response;
          return response;
        }
        case 'C':{
          const target=body.byte(),name=body.text();
          if(target===80){if(activePortal?.key===name)await closePortal();portals.delete(name);}else if(target===83)statements.delete(name);else throw unsupported();
          return packet('3');
        }
        default:throw unsupported();
      }
    }catch(e){
      await closePortal();
      if(transaction==='T'){
        // A local policy rejection does not abort PostgreSQL's transaction.
        // Disconnect its backend to roll back and release locks immediately.
        session.close();
        transaction='E';
      }
      failed=code!=='Q';
      const sqlstate=e instanceof Error && 'code' in e && (e.code==='25P02'||e.code==='57014'||e.code==='42501')?e.code:'42000';
      const error=BackendError.create({severity:'ERROR',code:sqlstate,message:e instanceof Error?e.message:'查询失败。'}).flush();
      return failed?error:Buffer.concat([error,ready()]);
    }
  };
}

export type ClientSessions=Map<AccessClientSession,WireSession['cancel']>;
export async function listenReadonlyPostgres(database:string,serverVersion:string,clients:ClientSessions,active:()=>boolean,openSession:(client:AccessClientSession)=>WireSession){
  const user='rei_task',password=randomBytes(32).toString('base64url');
  const verifier=await createScramSha256Data(password);
  const sockets=new Set<Socket>();
  const cancelKeys=new Map<string,WireSession>();
  const server=createServer(socket=>{
    const client:AccessClientSession={id:randomUUID(),application:'',connected:0};
    const session=openSession(client);
    let cancelKey:string|undefined;
    sockets.add(socket);socket.once('close',()=>{
      sockets.delete(socket);
      clients.delete(client);
      if(cancelKey)cancelKeys.delete(cancelKey);
      session.close();
    });socket.on('error',()=>{});
    const handle=messages(session,client,socket);
    void fromNodeSocket(socket,{
      serverVersion,
      auth:{method:'scram-sha-256',getScramSha256Data:({username},state)=>{
        if(!active()||username!==user||state.clientParams?.database!==database)
          throw BackendError.create({severity:'FATAL',code:'28000',message:'临时连接无效。'});
        return verifier;
      }},
      onAuthenticated:state=>{
        client.application=state.clientParams?.application_name??'';
        client.connected=Date.now();
        clients.set(client,session.cancel);
        // Protocol 3.0 BackendKeyData: a virtual PID and secret for this frontend only.
        const key=randomBytes(8);
        key.writeUInt32BE((key.readUInt32BE() & 0x7fffffff) || 1);
        cancelKey=key.toString('hex');
        cancelKeys.set(cancelKey,session);
        socket.write(packet('K',key));
      },
      onMessage:async(data,state)=>{
        if(state.isAuthenticated)return handle(data);
        if(state.hasStarted || data.length!==16)return;
        const request=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
        if(request.readUInt32BE(4)!==80877102)return;
        try{
          if(active())await cancelKeys.get(request.subarray(8).toString('hex'))?.cancel();
        }finally{socket.destroy();}
        return Buffer.alloc(0);
      },
    }).catch(()=>socket.destroy());
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();if(!address||typeof address==='string'){server.close();throw new Error('无法启动临时连接。');}
  const uri='postgresql://'+user+':'+password+'@127.0.0.1:'+address.port+'/'+encodeURIComponent(database)+'?sslmode=disable';
  return {uri,close(){server.close();for(const socket of sockets)socket.destroy();}};
}
