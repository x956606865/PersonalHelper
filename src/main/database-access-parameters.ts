import {types,type Client} from 'pg';

// Only built-in scalar input functions may be invoked while decoding a bind.
const oidTypes=new Map<number,string>();
for(const key of ['BOOL','INT2','INT4','INT8','FLOAT4','FLOAT8','NUMERIC','TEXT','VARCHAR','BYTEA','DATE','TIMESTAMP','TIMESTAMPTZ','UUID','JSON','JSONB'] as const)
  oidTypes.set(types.builtins[key],key.toLowerCase());

export function parameterType(oid:number){
  if(!oid)return undefined;
  const name=oidTypes.get(oid);
  if(!name)throw new Error('临时连接尚不支持参数类型 OID '+oid+'。');
  return name;
}

export class WireParameters {
  private decoded?:(string|null)[];
  constructor(readonly types:(string|undefined)[],private values:(string|Buffer|null)[]){}
  get length(){return this.values.length;}
  auditValues(){
    return this.decoded??this.values.map(value=>Buffer.isBuffer(value)?'\\x'+value.toString('hex'):value);
  }
  updateValues(){
    if(this.types.some(Boolean) || this.values.some(Buffer.isBuffer))throw new Error('审批更新仅支持未指定类型的文本绑定参数。');
    return this.auditValues();
  }
  async textValues(client:Client){
    if(!this.decoded && this.values.some(Buffer.isBuffer)){
      // PostgreSQL decodes the original binary values under the task role. Its text
      // output also preserves int8 precision and timestamp microseconds in the archive.
      const fields=this.values.map((value,i)=>{
        const type=Buffer.isBuffer(value)?this.types[i]:'text';
        if(!type)throw new Error('二进制参数需要声明 PostgreSQL 类型。');
        return '($'+(i+1)+'::pg_catalog.'+type+')::pg_catalog.text';
      });
      const result=await client.query<(string|null)[]>({text:'SELECT '+fields.join(', '),values:this.values,rowMode:'array'});
      this.decoded=result.rows[0]!;
    }
    return this.auditValues();
  }
}
