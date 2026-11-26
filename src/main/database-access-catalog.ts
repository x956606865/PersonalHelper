import {escapeLiteral as literal} from 'pg';
import {tableKey,type ApprovedTable} from '../contracts/database-access';

// The catalog exposed by a temporary connection follows the grant, including both ends of a foreign key.
export function accessCatalog(approved:ApprovedTable[],relations:ReadonlyMap<string,{oid:string}>){
  const scope=approved.map(t=>({oid:relations.get(tableKey(t))?.oid,schema:t.schema,name:t.name,columns:t.columns}));
  const tables=`WITH rel AS (
    SELECT c.oid,c.relname,c.relkind,n.nspname,s.columns FROM pg_catalog.jsonb_to_recordset(${literal(JSON.stringify(scope))}::jsonb)
      AS s(oid oid,schema text,name text,columns text[])
    JOIN pg_catalog.pg_class c ON c.oid=s.oid AND c.relname=s.name
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace AND n.nspname=s.schema
    WHERE c.relkind IN ('r','p','v','m','f') AND pg_catalog.has_any_column_privilege(c.oid,'SELECT'))`;
  const columns=tables+`, col AS (SELECT r.*,a.attname,a.attnum,a.atttypid,a.atttypmod,a.attnotnull
    FROM rel r JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid
    WHERE a.attnum>0 AND NOT a.attisdropped AND (r.columns IS NULL OR a.attname=ANY(r.columns))
    AND pg_catalog.has_column_privilege(r.oid,a.attnum,'SELECT'))`;
  const keys=columns+`, fk AS (
    SELECT f.oid,f.conname,f.conrelid,f.confrelid,src.nspname,src.relname,dst.nspname AS target_schema,dst.relname AS target_table,
      k.pos,src.attname AS source,dst.attname AS target
    FROM pg_catalog.pg_constraint f
    CROSS JOIN LATERAL unnest(f.conkey,f.confkey) WITH ORDINALITY AS k(srcnum,dstnum,pos)
    JOIN col src ON src.oid=f.conrelid AND src.attnum=k.srcnum
    JOIN col dst ON dst.oid=f.confrelid AND dst.attnum=k.dstnum
    WHERE f.contype='f' AND NOT EXISTS (
      SELECT FROM unnest(f.conkey,f.confkey) AS pair(a,b)
      WHERE NOT EXISTS (SELECT FROM col WHERE oid=f.conrelid AND attnum=pair.a)
         OR NOT EXISTS (SELECT FROM col WHERE oid=f.confrelid AND attnum=pair.b)))`;
  function info(name:string){
    if(name==='tables')return tables+` SELECT current_database() AS table_catalog,nspname AS table_schema,relname AS table_name,CASE relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN' ELSE 'BASE TABLE' END AS table_type FROM rel`;
    if(name==='columns')return columns+` SELECT i.table_catalog,i.table_schema,i.table_name,i.column_name,i.ordinal_position,i.data_type,i.is_nullable,i.udt_schema,i.udt_name
      FROM information_schema.columns i JOIN col ON col.nspname=i.table_schema AND col.relname=i.table_name AND col.attname=i.column_name`;
  }
  const describe=keys+` SELECT attname AS column_name,pg_catalog.format_type(atttypid,atttypmod) AS data_type,NOT attnotnull AS nullable,
    EXISTS(SELECT FROM pg_catalog.pg_index i WHERE i.indrelid=col.oid AND i.indisprimary AND attnum=ANY((i.indkey::smallint[])[0:i.indnkeyatts-1])) AS primary_key,
    (SELECT json_agg(json_build_object('key',conname,'schema',target_schema,'table',target_table,'column',target,'position',pos) ORDER BY conname,pos)
      FROM fk WHERE conrelid=col.oid AND source=col.attname) AS foreign_keys
    FROM col WHERE col.oid=$1 ORDER BY attnum`;
  return {tables,columns,keys,info,describe};
}

// psql implements its backslash commands with catalog SQL. Recognize the requests, then
// answer with fixed projections; no part of the incoming SQL is executed as a catalog query.
export function psqlCatalogQuery(source:string,catalog:ReturnType<typeof accessCatalog>){
  const sql=source.trim().replace(/\s+/g,' ');
  if(sql.replace(/;$/,'').includes(';'))return;
  const list=/^SELECT n\.nspname as "Schema", c\.relname as "Name", CASE c\.relkind /i.test(sql);
  const lookup=/^SELECT c\.oid, n\.nspname, c\.relname FROM pg_catalog\.pg_class c /i.test(sql);
  if(list||lookup){
    const conditions:string[]=[];
    for(const [reference,column] of [['n.nspname','nspname'],['c.relname','relname']] as const){
      const field=reference.replace('.','\\.');
      const pat=new RegExp(field+" OPERATOR\\(pg_catalog\\.~\\) '((?:[^']|'')*)'","i").exec(source);
      if(pat)conditions.push(column+' OPERATOR(pg_catalog.~) '+literal(pat[1]!.replaceAll("''","'")));
    }
    const select=list?`SELECT nspname AS "Schema",relname AS "Name",CASE relkind WHEN 'p' THEN 'partitioned table' WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table' ELSE 'table' END AS "Type",NULL::text AS "Owner"`:'SELECT oid,nspname,relname';
    return catalog.tables+' '+select+' FROM rel'+(conditions.length?' WHERE '+conditions.join(' AND '):'')+' ORDER BY nspname,relname';
  }
  const oid=/\b(?:c\.oid|a\.attrelid|r\.conrelid) = '(\d+)'/.exec(sql)?.[1];
  if(oid && /^SELECT c\.relchecks, c\.relkind,/.test(sql)){
    // Only the relation core, columns and foreign keys are part of this catalog.
    return catalog.keys+` SELECT 0,relkind,false,false,EXISTS(SELECT FROM fk WHERE conrelid=rel.oid OR confrelid=rel.oid),false,false,false,false,''::text,0,''::text,'p'::text,'d'::text,NULL::text FROM rel WHERE oid=${oid}::oid`;
  }
  if(oid && /^SELECT a\.attname, pg_catalog\.format_type\(/.test(sql)){
    return catalog.columns+` SELECT attname,pg_catalog.format_type(atttypid,atttypmod),NULL::text,attnotnull,NULL::text,''::text,''::text FROM col WHERE oid=${oid}::oid ORDER BY attnum`;
  }
  if(oid && /^SELECT true as sametable, conname,/.test(sql)){
    return catalog.keys+` SELECT DISTINCT true AS sametable,conname,pg_catalog.pg_get_constraintdef(oid,true) AS condef,
      pg_catalog.format('%I.%I',nspname,relname) AS ontable FROM fk WHERE conrelid=${oid}::oid ORDER BY conname`;
  }
  if(/^SELECT conname, conrelid::pg_catalog.regclass AS ontable,/.test(sql)){
    const referenced=/(?:pg_partition_ancestors\(|confrelid = )'(\d+)'/.exec(sql)?.[1];
    if(referenced)return catalog.keys+` SELECT DISTINCT conname,pg_catalog.format('%I.%I',nspname,relname) AS ontable,
      pg_catalog.pg_get_constraintdef(oid,true) AS condef FROM fk WHERE confrelid=${referenced}::oid ORDER BY conname`;
  }
  // Ancillary sections of psql's table description have no entries in the scoped catalog.
  if(/^SELECT t\.tgname, pg_catalog\.pg_get_triggerdef\(/.test(sql) && sql.includes('FROM pg_catalog.pg_trigger t'))return 'SELECT NULL::text WHERE false';
  if(/^(?:SELECT pol\.polname,|SELECT oid, stxrelid::|SELECT pubname[, ]|SELECT c\.oid::pg_catalog\.regclass(?:, c\.relkind[^;]*?)? FROM pg_catalog\.pg_class c, pg_catalog\.pg_inherits i)/i.test(sql))
    return 'SELECT NULL::text WHERE false';
}
