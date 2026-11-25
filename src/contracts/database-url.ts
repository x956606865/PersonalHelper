import {databaseProfile} from './database';

const fields=databaseProfile.pick({host:true,port:true,database:true,user:true,tls:true,schema:true}).partial({database:true,user:true,tls:true});

export function parseDatabaseUrl(input:string) {
  let value=input.trim().replace(/^(?:export\s+)?[A-Za-z_]\w*\s*=\s*/, '');
  if((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))value=value.slice(1,-1);
  if(/^prisma(?:\+postgres)?:\/\//i.test(value))throw new Error('这是 Prisma 代理地址，请改用数据库的 PostgreSQL 直连地址。');
  if(!/^postgres(?:ql)?:\/\//i.test(value) || /[\r\n\t]/.test(value))throw new Error('请粘贴 postgres://、postgresql:// 地址或单行 DATABASE_URL 配置。');
  let url:URL;
  try{url=new URL(value);}catch{throw new Error('连接地址格式有误，请检查主机、端口和特殊字符的编码。');}
  if(url.hash)throw new Error('连接地址中的 # 需要编码为 %23。');
  const params=url.searchParams;
  const tuning=['connection_limit','pool_timeout','pgbouncer','connect_timeout','socket_timeout','statement_cache_size'];
  for(const key of params.keys()){
    if(!['schema','sslmode','host','port','dbname','user','password',...tuning].includes(key) || params.getAll(key).length!==1)
      throw new Error('地址含有重复或未支持的参数，请核对后手动填写连接。');
  }
  const ssl=params.get('sslmode');
  if(ssl!==null && !['disable','require','verify-ca','verify-full','prefer','allow'].includes(ssl))
    throw new Error('无法识别 sslmode，请手动设置 TLS。');
  const decode=(s:string)=>{try{return decodeURIComponent(s);}catch{throw new Error('地址含有无效的百分号编码。');}};
  const user=params.get('user') ?? decode(url.username);
  const hasPassword=/^postgres(?:ql)?:\/\/[^/?#@]*:[^/?#@]*@/i.test(value);
  const password=params.get('password') ?? (hasPassword?decode(url.password):undefined);
  const database=params.get('dbname') ?? decode(url.pathname.slice(1));
  const parsed=fields.safeParse({host:(params.get('host') ?? url.hostname).replace(/^\[|\]$/g,''),port:Number(params.get('port') ?? (url.port || 5432)),
    database:database || undefined,user:user || undefined,
    tls:ssl==='verify-full'?true:ssl==='disable'?false:ssl??undefined,schema:params.get('schema') ?? undefined});
  if(!parsed.success || (password!==undefined && (password.includes('\0') || password.length>8192)))throw new Error('请检查用户名、主机、端口、库名和 Schema。');
  const notes=['已填入连接信息'];
  if(tuning.some(key=>params.has(key)))notes.push('客户端连接池和超时参数未导入');
  return {...parsed.data,password,note:notes.join('，')+'。'};
}
