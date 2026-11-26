import {randomBytes} from 'node:crypto';
import {createServer,type Socket} from 'node:net';
import type {FieldDef} from 'pg';
import {BackendError,createScramSha256Data} from 'pg-gateway';
import {fromNodeSocket} from 'pg-gateway/node';

type Query=(sql:string,params:(string|null)[],fieldsOnly:boolean)=>Promise<{fields:FieldDef[];rows:(string|null)[][]}>;
const unsupported=()=>new Error('临时连接支持已授权表上的单条 SELECT 和文本格式参数。');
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
  parameter(){
    const size=this.long();if(size===-1)return null;
    if(size<0||this.offset+size>this.data.length)throw unsupported();
    const value=this.data.toString('utf8',this.offset,this.offset+size);this.offset+=size;return value;
  }
  textFormats(){const count=this.short();for(let i=0;i<count;i++)if(this.short()!==0)throw unsupported();}
}

function messages(query:Query){
  const statements=new Map<string,string>();
  const portals=new Map<string,{sql:string;params:(string|null)[]}>();
  const ready=packet('Z',Buffer.from('I'));
  let failed=false;
  return async(data:Uint8Array)=>{
    const code=String.fromCharCode(data[0]!);
    if(code==='X')return undefined; // Gateway handles disconnect.
    if(code==='S'){failed=false;portals.clear();return ready;}
    if(failed||code==='H')return Buffer.alloc(0);
    const body=new Payload(Buffer.from(data.buffer,data.byteOffset,data.byteLength));
    try{
      switch(code){
        case 'Q':{
          const result=await query(body.text(),[],false);
          return Buffer.concat([description(result.fields),...dataRows(result.rows),packet('C',cstring('SELECT '+result.rows.length)),ready]);
        }
        case 'P':{
          const name=body.text(),sql=body.text();
          if(body.short()!==0)throw unsupported();
          statements.set(name,sql);return packet('1');
        }
        case 'B':{
          const portal=body.text(),sql=statements.get(body.text());
          if(sql===undefined)throw new Error('预备语句不存在。');
          body.textFormats();
          const params=Array.from({length:body.short()},()=>body.parameter());
          body.textFormats();portals.set(portal,{sql,params});return packet('2');
        }
        case 'D':{
          if(body.byte()!==80)throw unsupported(); // Describe a bound portal.
          const portal=portals.get(body.text());if(!portal)throw unsupported();
          return description((await query(portal.sql,portal.params,true)).fields);
        }
        case 'E':{
          const portal=portals.get(body.text());if(!portal||body.long()!==0)throw unsupported();
          const {rows}=await query(portal.sql,portal.params,false);
          return Buffer.concat([...dataRows(rows),packet('C',cstring('SELECT '+rows.length))]);
        }
        case 'C':{
          const target=body.byte(),name=body.text();
          if(target===80)portals.delete(name);else if(target===83)statements.delete(name);else throw unsupported();
          return packet('3');
        }
        default:throw unsupported();
      }
    }catch(e){
      failed=code!=='Q';
      const error=BackendError.create({severity:'ERROR',code:'42000',message:e instanceof Error?e.message:'查询失败。'}).flush();
      return failed?error:Buffer.concat([error,ready]);
    }
  };
}

export async function listenReadonlyPostgres(database:string,active:()=>boolean,query:Query){
  const user='rei_task',password=randomBytes(32).toString('base64url');
  const verifier=await createScramSha256Data(password);
  const sockets=new Set<Socket>();
  const server=createServer(socket=>{
    sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>{});
    const handle=messages(query);
    void fromNodeSocket(socket,{
      auth:{method:'scram-sha-256',getScramSha256Data:({username},state)=>{
        if(!active()||username!==user||state.clientParams?.database!==database)
          throw BackendError.create({severity:'FATAL',code:'28000',message:'临时连接无效。'});
        return verifier;
      }},
      onMessage:(data,state)=>state.isAuthenticated?handle(data):undefined,
    }).catch(()=>socket.destroy());
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();if(!address||typeof address==='string'){server.close();throw new Error('无法启动临时连接。');}
  const uri='postgresql://'+user+':'+password+'@127.0.0.1:'+address.port+'/'+encodeURIComponent(database)+'?sslmode=disable';
  return {uri,close(){server.close();for(const socket of sockets)socket.destroy();}};
}
