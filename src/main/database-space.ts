import type {Client} from 'pg';
import type {DbRequest,DbReply,TableSpace,IndexSpace} from '../contracts/database';

// Physical tables include partition leaves. Virtual parents have no storage of their own.
const visibleTable=`t.relkind='r' AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
  AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(t.oid,'SELECT')`;

export async function databaseSpace(client:Client,request:Extract<DbRequest,{kind:'tableSpace'|'indexSpace'}>):Promise<DbReply>{
  if(request.kind==='indexSpace'){
    const {rows}=await client.query<IndexSpace>(`SELECT i.relname AS name, pg_total_relation_size(i.oid) AS bytes,
        pg_get_indexdef(i.oid) AS definition
      FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
      JOIN pg_index x ON x.indrelid=t.oid JOIN pg_class i ON i.oid=x.indexrelid
      WHERE t.oid=$1::oid AND ${visibleTable}
      ORDER BY bytes DESC, i.relname`,[request.tableOid]);
    // Concurrently dropped indexes can lose their size or definition during the scan.
    return {kind:'indexSpace',indexes:rows.filter(index=>index.bytes!=null && index.definition!=null)};
  }
  const {rows}=await client.query<TableSpace>(`WITH sizes AS (
      SELECT t.oid, n.nspname AS schema,t.relname AS name,
        pg_table_size(t.oid) AS data, pg_indexes_size(t.oid) AS indexes
      FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace WHERE ${visibleTable}
    ) SELECT *, data+indexes AS total FROM sizes WHERE data IS NOT NULL AND indexes IS NOT NULL
    ORDER BY total DESC, schema, name`);
  return {kind:'tableSpace',tables:rows};
}
