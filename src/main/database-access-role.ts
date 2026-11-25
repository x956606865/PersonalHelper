import {Client,escapeIdentifier as ident,escapeLiteral,type ClientConfig} from 'pg';
import type {AccessGrant,AccessTable} from '../contracts/database-access';

export const roleName=(id:string)=>'rei_mcp_'+id.replaceAll('-','');
export const roleApplication=(id:string)=>'reiPanel MCP '+id;
type Relation=AccessTable & {oid:string};
const qualified=(t:AccessTable)=>ident(t.schema)+'.'+ident(t.name);

// Catalog writes stay on a separate connection. The browser and MCP readers
// keep their original read-only settings even when provisioning fails.
async function manage(config:ClientConfig,operation:(client:Client)=>Promise<void>){
  const client=new Client({...config,application_name:'reiPanel role manager',options:'-c search_path=pg_catalog',statement_timeout:12000});
  client.on('error',()=>{});
  try{
    await client.connect();await client.query('BEGIN READ WRITE');
    await operation(client);await client.query('COMMIT');
  }finally{await client.end().catch(()=>{});}
}
export async function grantAccessTables(config:ClientConfig,id:string,tables:Relation[],existing?:Relation[]){
  const name=roleName(id),role=ident(name);
  await manage(config,async client=>{
    const version=Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
    if(existing){
      const {rows}=await client.query("SELECT shobj_description(oid,'pg_authid') AS marker FROM pg_roles WHERE rolname=$1",[name]);
      if(rows[0]?.marker!=='reiPanel MCP '+id)throw new Error('原任务角色已失效。');
    }else{
      await client.query('CREATE ROLE '+role+' NOLOGIN NOINHERIT');
      await client.query('COMMENT ON ROLE '+role+' IS '+escapeLiteral('reiPanel MCP '+id));
      await client.query('GRANT '+role+' TO CURRENT_USER'+(version>=160000?' WITH SET TRUE, INHERIT FALSE':''));
    }
    for(const schema of new Set(tables.map(t=>t.schema))){
      const {rows}=await client.query("SELECT has_schema_privilege($1,$2,'USAGE') AS ok",[name,schema]);
      if(!rows[0].ok)await client.query('GRANT USAGE ON SCHEMA '+ident(schema)+' TO '+role);
    }
    for(const t of tables){
      await client.query('LOCK TABLE ONLY '+qualified(t)+' IN ACCESS SHARE MODE');
      const {rows}=await client.query('SELECT to_regclass($1)::oid::text AS oid',[qualified(t)]);
      if(rows[0].oid!==t.oid)throw new Error('表已更换，请重新启用 MCP。');
      await client.query('GRANT SELECT ON TABLE '+qualified(t)+' TO '+role);
    }
    // GRANT can succeed with a warning and no privileges. PUBLIC privileges
    // also apply to new roles, including grants on individual columns.
    await client.query('SET LOCAL ROLE '+role);
    const oids=[...(existing??[]),...tables].map(t=>t.oid);
    const {rows}=await client.query(`SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE c.relkind IN ('r','p','f','v','m') AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND (
        (c.oid=ANY($1::oid[]) AND NOT (has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(c.oid,'SELECT')))
        OR (has_schema_privilege(n.oid,'USAGE') AND (
          (NOT c.oid=ANY($1::oid[]) AND (has_any_column_privilege(c.oid,'SELECT') OR has_table_privilege(c.oid,'SELECT')))
          OR has_table_privilege(c.oid,$2) OR has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')
        ))) LIMIT 1`,[oids,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'+(version>=170000?',MAINTAIN':'')]);
    if(rows[0])throw new Error('角色实际表权限与审批不符：'+rows[0].nspname+'.'+rows[0].relname+'。请检查授权账号的转授权权限及 PUBLIC 权限。');
  });
}

export async function removeAccessRole(config:ClientConfig,grant:AccessGrant){
  const name=roleName(grant.id),role=ident(name);
  await manage(config,async client=>{
    const {rows}=await client.query("SELECT oid,shobj_description(oid,'pg_authid') AS marker FROM pg_roles WHERE rolname=$1",[name]);
    if(!rows.length)return;
    if(rows[0].marker!=='reiPanel MCP '+grant.id)throw new Error('角色标记不符，无法自动清理。');
    // Each MCP reader logs in as the issuer, with a unique application name for this lease.
    await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database()
      AND usename=session_user AND application_name=$1`,[roleApplication(grant.id)]);
    // Use live ACLs so renamed tables and schemas can still be released.
    const tables=await client.query<Relation>(`SELECT n.nspname AS schema,c.relname AS name FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace,LATERAL aclexplode(c.relacl) a
      WHERE a.grantee=$1 AND a.privilege_type='SELECT'`,[rows[0].oid]);
    for(const t of tables.rows)await client.query('REVOKE SELECT ON TABLE '+qualified(t)+' FROM '+role);
    const schemas=await client.query<{name:string}>(`SELECT nspname AS name FROM pg_namespace,LATERAL aclexplode(nspacl) a
      WHERE a.grantee=$1 AND a.privilege_type='USAGE'`,[rows[0].oid]);
    for(const s of schemas.rows)await client.query('REVOKE USAGE ON SCHEMA '+ident(s.name)+' FROM '+role);
    await client.query('DROP ROLE '+role);
  });
}
