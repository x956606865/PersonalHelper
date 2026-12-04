import { escapeIdentifier as ident } from 'pg';
import {
  SLICE_MAX_ROWS_PER_TABLE,
  SLICE_MAX_TOTAL_ROWS,
  SLICE_STATEMENT_TIMEOUT_MS,
  type DriftResolution,
  type SchemaDriftIssue,
  type SliceConflictMode,
  type SliceExecutionReport,
  type SliceLogicalForeignKey,
  type SliceManifestV1,
  type SliceParam,
  type SliceTableRef,
  type SliceTableReport,
  type SliceTableSpec,
} from '../contracts/database-slice';
import { compileAccessSelect } from './database-access-select';

export interface SliceSqlClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[]; rowCount?: number | null }>;
}

export interface TableColumnMeta {
  name: string;
  primary: boolean;
  generated: boolean;
  sequenceName: string | null;
}

export interface PhysicalForeignKey {
  fromSchema: string;
  fromTable: string;
  toSchema: string;
  toTable: string;
  columns: { source: string; target: string }[];
}

interface NormalizedFkEdge {
  fromKey: string;
  toSchema: string;
  toTable: string;
  columns: { source: string; target: string }[];
  whenEquals?: { column: string; value: string };
}

export const sliceTableKey = (ref: SliceTableRef) => `${ref.schema}.${ref.name}`;

/**
 * Validate user/AI-supplied WHERE and ORDER BY fragments by compiling them as a single-table
 * SELECT through the existing AST whitelist compiler (`compileAccessSelect`).
 */
export function compileSliceClauses(
  schema: string,
  table: string,
  where?: string,
  orderBy?: string,
): { whereSql?: string; orderBySql?: string } {
  if (!where && !orderBy) return {};
  const qualified = `${ident(schema)}.${ident(table)}`;
  const raw = `SELECT 1 FROM ${qualified}${where ? ` WHERE (${where})` : ''}${orderBy ? ` ORDER BY ${orderBy}` : ''}`;
  const compiled = compileAccessSelect(raw, [{ schema, name: table }]).sql;

  const whereMatch = where ? compiled.match(/\bWHERE\s+([\s\S]+?)(?:\s+ORDER BY\s+[\s\S]+)?$/) : null;
  const orderMatch = orderBy ? compiled.match(/\bORDER BY\s+([\s\S]+)$/) : null;
  if (where && !whereMatch) throw new Error(`表 ${schema}.${table} 的 WHERE 条件校验失败。`);
  if (orderBy && !orderMatch) throw new Error(`表 ${schema}.${table} 的 ORDER BY 条件校验失败。`);
  return {
    whereSql: whereMatch?.[1],
    orderBySql: orderMatch?.[1],
  };
}

/** Shift $1, $2... parameter placeholders by offset when combining generated join predicates with user WHERE. */
function shiftPlaceholders(sql: string, offset: number): string {
  if (offset <= 0) return sql;
  return sql.replace(/\$([1-9][0-9]*)/g, (_, num) => `$${Number(num) + offset}`);
}

function parseSimpleEqualityWhen(when?: string): { column: string; value: string } | undefined {
  if (!when) return undefined;
  const m = when.trim().match(/^"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s*=\s*'([^']*)'$/);
  if (!m) return undefined;
  return { column: m[1]!, value: m[2]! };
}

export async function loadTableColumns(
  client: SliceSqlClient,
  schema: string,
  table: string,
): Promise<TableColumnMeta[]> {
  const { rows } = await client.query<{
    name: string;
    primary: boolean;
    generated: boolean;
    sequence_name: string | null;
  }>(
    `SELECT a.attname AS name,
      EXISTS(
        SELECT 1 FROM pg_index i
        WHERE i.indrelid = c.oid AND i.indisprimary
          AND a.attnum = ANY((i.indkey::smallint[])[0:i.indnkeyatts - 1])
      ) AS primary,
      (a.attgenerated <> '') AS generated,
      pg_get_serial_sequence(quote_ident(n.nspname) || '.' || quote_ident(c.relname), a.attname) AS sequence_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p')
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum`,
    [schema, table],
  );
  return rows.map(r => ({
    name: r.name,
    primary: Boolean(r.primary),
    generated: Boolean(r.generated),
    sequenceName: r.sequence_name ?? null,
  }));
}

export async function loadPhysicalForeignKeys(
  client: SliceSqlClient,
  schemas: string[],
): Promise<PhysicalForeignKey[]> {
  if (!schemas.length) return [];
  const { rows } = await client.query<{
    from_schema: string;
    from_table: string;
    to_schema: string;
    to_table: string;
    columns: { source: string; target: string }[];
  }>(
    `SELECT ns.nspname AS from_schema, src.relname AS from_table,
      nt.nspname AS to_schema, dst.relname AS to_table,
      json_agg(json_build_object('source', sa.attname, 'target', da.attname) ORDER BY k.pos) AS columns
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = src.relnamespace
    JOIN pg_class dst ON dst.oid = con.confrelid
    JOIN pg_namespace nt ON nt.oid = dst.relnamespace
    CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(snum, dnum, pos)
    JOIN pg_attribute sa ON sa.attrelid = con.conrelid AND sa.attnum = k.snum
    JOIN pg_attribute da ON da.attrelid = con.confrelid AND da.attnum = k.dnum
    WHERE con.contype = 'f' AND ns.nspname = ANY($1::text[])
    GROUP BY con.oid, ns.nspname, src.relname, nt.nspname, dst.relname`,
    [schemas],
  );
  return rows.map(r => ({
    fromSchema: r.from_schema,
    fromTable: r.from_table,
    toSchema: r.to_schema,
    toTable: r.to_table,
    columns: r.columns,
  }));
}

export async function detectSchemaDrift(
  sourceClient: SliceSqlClient,
  localClient: SliceSqlClient,
  tables: SliceTableRef[],
): Promise<SchemaDriftIssue[]> {
  const seen = new Set<string>();
  const issues: SchemaDriftIssue[] = [];
  for (const ref of tables) {
    const key = sliceTableKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    const [srcCols, localCols] = await Promise.all([
      loadTableColumns(sourceClient, ref.schema, ref.name),
      loadTableColumns(localClient, ref.schema, ref.name),
    ]);
    if (!srcCols.length) continue;
    if (!localCols.length) {
      issues.push({ schema: ref.schema, name: ref.name, kind: 'missing_table' });
      continue;
    }
    const localSet = new Set(localCols.map(c => c.name));
    const missing = srcCols.filter(c => !c.generated && !localSet.has(c.name)).map(c => c.name);
    if (missing.length) {
      issues.push({ schema: ref.schema, name: ref.name, kind: 'missing_columns', missingColumns: missing });
    }
  }
  return issues;
}

function rowTupleKey(row: Record<string, unknown>, columns: string[]): string | null {
  const values: unknown[] = [];
  for (const col of columns) {
    const val = row[col];
    if (val === null || val === undefined) return null;
    values.push(val);
  }
  return JSON.stringify(values);
}

interface CollectedTable {
  schema: string;
  name: string;
  role: 'manifest' | 'parent';
  conflict: SliceConflictMode;
  columns: TableColumnMeta[];
  rowsByKey: Map<string, Record<string, unknown>>;
  orderedRows: Record<string, unknown>[];
  warnings: string[];
}

export async function executeSliceManifest(params: {
  manifest: SliceManifestV1;
  sourceClient: SliceSqlClient;
  localClient: SliceSqlClient;
  sandboxId: string;
  registeredProfileId: string;
  driftResolution?: DriftResolution;
  onStage?: (stage: string) => void;
}): Promise<SliceExecutionReport> {
  const startedAt = Date.now();
  const { manifest, sourceClient, localClient, sandboxId, registeredProfileId, driftResolution, onStage } = params;

  // Validate all WHERE / ORDER BY clauses up-front before touching either database.
  const compiledMap = new Map<SliceTableSpec, { whereSql?: string; orderBySql?: string }>();
  for (const spec of manifest.tables) {
    if (spec.strategy === 'query' || spec.strategy === 'expand') {
      compiledMap.set(spec, compileSliceClauses(spec.schema, spec.name, spec.where, spec.orderBy));
    }
  }
  for (const lfk of manifest.logicalForeignKeys) {
    if (lfk.when) compileSliceClauses(lfk.from.schema, lfk.from.name, lfk.when);
  }

  const metaCache = new Map<string, TableColumnMeta[]>();
  const getSourceMeta = async (ref: SliceTableRef): Promise<TableColumnMeta[]> => {
    const key = sliceTableKey(ref);
    const cached = metaCache.get(key);
    if (cached) return cached;
    const cols = await loadTableColumns(sourceClient, ref.schema, ref.name);
    if (!cols.length) throw new Error(`源库中未找到表 ${ref.schema}.${ref.name} 或无读取权限。`);
    metaCache.set(key, cols);
    return cols;
  };

  const collected = new Map<string, CollectedTable>();
  let totalFetched = 0;
  let truncatedByLimit = false;

  const ensureCollected = async (
    ref: SliceTableRef,
    role: 'manifest' | 'parent',
    conflict: SliceConflictMode,
  ): Promise<CollectedTable> => {
    const key = sliceTableKey(ref);
    const existing = collected.get(key);
    if (existing) {
      if (role === 'manifest') existing.role = 'manifest';
      if (conflict === 'upsert') existing.conflict = 'upsert';
      return existing;
    }
    const columns = await getSourceMeta(ref);
    const entry: CollectedTable = {
      schema: ref.schema,
      name: ref.name,
      role,
      conflict,
      columns,
      rowsByKey: new Map(),
      orderedRows: [],
      warnings: [],
    };
    collected.set(key, entry);
    return entry;
  };

  const addRows = (entry: CollectedTable, rows: Record<string, unknown>[]): Record<string, unknown>[] => {
    const pkCols = entry.columns.filter(c => c.primary).map(c => c.name);
    const newlyAdded: Record<string, unknown>[] = [];
    for (const row of rows) {
      if (totalFetched >= SLICE_MAX_TOTAL_ROWS) {
        truncatedByLimit = true;
        break;
      }
      const key = pkCols.length ? rowTupleKey(row, pkCols) : null;
      if (key !== null) {
        if (entry.rowsByKey.has(key)) continue;
        entry.rowsByKey.set(key, row);
      }
      entry.orderedRows.push(row);
      newlyAdded.push(row);
      totalFetched++;
    }
    return newlyAdded;
  };

  // Phase A + B: Read-only snapshot transaction on source DB.
  onStage?.('正在从源库只读拉取切片数据…');
  await sourceClient.query('BEGIN TRANSACTION READ ONLY');
  try {
    await sourceClient.query(`SET LOCAL statement_timeout = '${SLICE_STATEMENT_TIMEOUT_MS}ms'`);

    const bfsFrontier: { tableKey: string; rows: Record<string, unknown>[] }[] = [];

    for (const spec of manifest.tables) {
      if (totalFetched >= SLICE_MAX_TOTAL_ROWS) {
        truncatedByLimit = true;
        break;
      }
      const ref: SliceTableRef = { schema: spec.schema, name: spec.name };
      const entry = await ensureCollected(ref, 'manifest', spec.conflict ?? manifest.defaultConflict);
      const selectCols = entry.columns.map(c => ident(c.name)).join(', ');
      const qualified = `${ident(spec.schema)}.${ident(spec.name)}`;
      const remaining = Math.max(0, SLICE_MAX_TOTAL_ROWS - totalFetched);
      const effectiveLimit = Math.min(spec.limit, SLICE_MAX_ROWS_PER_TABLE, remaining);
      if (effectiveLimit <= 0) {
        truncatedByLimit = true;
        break;
      }

      if (spec.strategy === 'full') {
        const probeLimit = Math.min(spec.limit, SLICE_MAX_ROWS_PER_TABLE) + 1;
        const { rows } = await sourceClient.query(`SELECT ${selectCols} FROM ${qualified} LIMIT $1`, [probeLimit]);
        if (rows.length > Math.min(spec.limit, SLICE_MAX_ROWS_PER_TABLE)) {
          throw new Error(
            `表 ${spec.schema}.${spec.name} 行数超过全量小表上限（${Math.min(spec.limit, SLICE_MAX_ROWS_PER_TABLE)} 行），请改用 query 策略并加上 WHERE 与 LIMIT。`,
          );
        }
        const added = addRows(entry, rows);
        if (added.length) bfsFrontier.push({ tableKey: sliceTableKey(ref), rows: added });
      } else if (spec.strategy === 'query') {
        const compiled = compiledMap.get(spec)!;
        const queryParams: SliceParam[] = [...(spec.params ?? []), effectiveLimit];
        const limitParam = `$${queryParams.length}`;
        const sql = `SELECT ${selectCols} FROM ${qualified}`
          + (compiled.whereSql ? ` WHERE ${compiled.whereSql}` : '')
          + (compiled.orderBySql ? ` ORDER BY ${compiled.orderBySql}` : '')
          + ` LIMIT ${limitParam}`;
        const { rows } = await sourceClient.query(sql, queryParams);
        const added = addRows(entry, rows);
        if (added.length) bfsFrontier.push({ tableKey: sliceTableKey(ref), rows: added });
      } else if (spec.strategy === 'expand') {
        const parentEntry = collected.get(sliceTableKey(spec.fromTable));
        if (!parentEntry || !parentEntry.orderedRows.length) continue;

        const tuples = new Map<string, unknown[]>();
        for (const row of parentEntry.orderedRows) {
          const vals: unknown[] = [];
          let valid = true;
          for (const pair of spec.joinOn) {
            const v = row[pair.from];
            if (v === null || v === undefined) { valid = false; break; }
            vals.push(v);
          }
          if (valid) tuples.set(JSON.stringify(vals), vals);
        }
        if (!tuples.size) continue;

        const compiled = compiledMap.get(spec)!;
        const tupleList = [...tuples.values()];
        let remainingForSpec = effectiveLimit;
        const batchSize = 200;

        for (let i = 0; i < tupleList.length && remainingForSpec > 0; i += batchSize) {
          const batch = tupleList.slice(i, i + batchSize);
          const queryParams: unknown[] = [];
          let joinPredicate: string;
          if (spec.joinOn.length === 1) {
            const colIdent = ident(spec.joinOn[0]!.local);
            const placeholders = batch.map(t => { queryParams.push(t[0]); return `$${queryParams.length}`; });
            joinPredicate = `${colIdent} IN (${placeholders.join(', ')})`;
          } else {
            const colTuple = `(${spec.joinOn.map(j => ident(j.local)).join(', ')})`;
            const valTuples = batch.map(t => {
              const ps = t.map(v => { queryParams.push(v); return `$${queryParams.length}`; });
              return `(${ps.join(', ')})`;
            });
            joinPredicate = `${colTuple} IN (${valTuples.join(', ')})`;
          }
          const userOffset = queryParams.length;
          for (const p of spec.params ?? []) queryParams.push(p);
          queryParams.push(remainingForSpec);
          const limitPlaceholder = `$${queryParams.length}`;
          const extraWhere = compiled.whereSql ? ` AND (${shiftPlaceholders(compiled.whereSql, userOffset)})` : '';
          const sql = `SELECT ${selectCols} FROM ${qualified} WHERE ${joinPredicate}${extraWhere}`
            + (compiled.orderBySql ? ` ORDER BY ${shiftPlaceholders(compiled.orderBySql, userOffset)}` : '')
            + ` LIMIT ${limitPlaceholder}`;
          const { rows } = await sourceClient.query(sql, queryParams);
          const added = addRows(entry, rows);
          remainingForSpec -= added.length;
          if (added.length) bfsFrontier.push({ tableKey: sliceTableKey(ref), rows: added });
        }
      }
    }

    // Phase B: Upward parent dependency resolution (physical FKs + logicalForeignKeys).
    if (manifest.autoResolveParents && manifest.maxParentDepth > 0 && bfsFrontier.length > 0) {
      onStage?.('正在沿物理与逻辑外键向上补齐父记录…');
      const schemas = [...new Set([
        ...manifest.tables.map(t => t.schema),
        ...manifest.logicalForeignKeys.flatMap(fk => [fk.from.schema, fk.to.schema]),
      ])];
      const physicalFks = await loadPhysicalForeignKeys(sourceClient, schemas);

      const edgesByFrom = new Map<string, NormalizedFkEdge[]>();
      const pushEdge = (edge: NormalizedFkEdge) => {
        const list = edgesByFrom.get(edge.fromKey) ?? [];
        list.push(edge);
        edgesByFrom.set(edge.fromKey, list);
      };
      for (const fk of physicalFks) {
        pushEdge({
          fromKey: `${fk.fromSchema}.${fk.fromTable}`,
          toSchema: fk.toSchema,
          toTable: fk.toTable,
          columns: fk.columns,
        });
      }
      for (const lfk of manifest.logicalForeignKeys) {
        pushEdge({
          fromKey: sliceTableKey(lfk.from),
          toSchema: lfk.to.schema,
          toTable: lfk.to.name,
          columns: lfk.columns,
          whenEquals: parseSimpleEqualityWhen(lfk.when),
        });
      }

      let currentLayer = bfsFrontier;
      for (let depth = 0; depth < manifest.maxParentDepth && currentLayer.length > 0 && totalFetched < SLICE_MAX_TOTAL_ROWS; depth++) {
        const nextLayer: { tableKey: string; rows: Record<string, unknown>[] }[] = [];
        // Group missing parent key tuples by (toTable, targetColumns).
        const pendingFetches = new Map<string, {
          toRef: SliceTableRef;
          targetCols: string[];
          tuples: Map<string, unknown[]>;
        }>();

        for (const item of currentLayer) {
          const edges = edgesByFrom.get(item.tableKey);
          if (!edges?.length) continue;
          for (const edge of edges) {
            const toRef: SliceTableRef = { schema: edge.toSchema, name: edge.toTable };
            const toKey = sliceTableKey(toRef);
            const targetCols = edge.columns.map(c => c.target);
            const existingParent = collected.get(toKey);
            const parentPkCols = existingParent?.columns.filter(c => c.primary).map(c => c.name);
            const matchesPk = parentPkCols && parentPkCols.length === targetCols.length
              && parentPkCols.every((c, idx) => c === targetCols[idx]);

            const groupKey = `${toKey}:${targetCols.join(',')}`;
            for (const row of item.rows) {
              if (edge.whenEquals && String(row[edge.whenEquals.column] ?? '') !== edge.whenEquals.value) continue;
              const vals: unknown[] = [];
              let valid = true;
              for (const c of edge.columns) {
                const v = row[c.source];
                if (v === null || v === undefined) { valid = false; break; }
                vals.push(v);
              }
              if (!valid) continue;
              const tupleStr = JSON.stringify(vals);
              if (matchesPk && existingParent?.rowsByKey.has(tupleStr)) continue;

              let group = pendingFetches.get(groupKey);
              if (!group) {
                group = { toRef, targetCols, tuples: new Map() };
                pendingFetches.set(groupKey, group);
              }
              group.tuples.set(tupleStr, vals);
            }
          }
        }

        for (const group of pendingFetches.values()) {
          if (totalFetched >= SLICE_MAX_TOTAL_ROWS) {
            truncatedByLimit = true;
            break;
          }
          const parentEntry = await ensureCollected(group.toRef, 'parent', 'ignore');
          const selectCols = parentEntry.columns.map(c => ident(c.name)).join(', ');
          const qualified = `${ident(group.toRef.schema)}.${ident(group.toRef.name)}`;
          const tupleList = [...group.tuples.values()];
          const batchSize = 200;

          for (let i = 0; i < tupleList.length && totalFetched < SLICE_MAX_TOTAL_ROWS; i += batchSize) {
            const batch = tupleList.slice(i, i + batchSize);
            const queryParams: unknown[] = [];
            let predicate: string;
            if (group.targetCols.length === 1) {
              const colIdent = ident(group.targetCols[0]!);
              const ps = batch.map(t => { queryParams.push(t[0]); return `$${queryParams.length}`; });
              predicate = `${colIdent} IN (${ps.join(', ')})`;
            } else {
              const colTuple = `(${group.targetCols.map(c => ident(c)).join(', ')})`;
              const valTuples = batch.map(t => {
                const ps = t.map(v => { queryParams.push(v); return `$${queryParams.length}`; });
                return `(${ps.join(', ')})`;
              });
              predicate = `${colTuple} IN (${valTuples.join(', ')})`;
            }
            const remaining = Math.max(1, SLICE_MAX_TOTAL_ROWS - totalFetched);
            queryParams.push(Math.min(SLICE_MAX_ROWS_PER_TABLE, remaining));
            const sql = `SELECT ${selectCols} FROM ${qualified} WHERE ${predicate} LIMIT $${queryParams.length}`;
            const { rows } = await sourceClient.query(sql, queryParams);
            const added = addRows(parentEntry, rows);
            if (added.length) nextLayer.push({ tableKey: sliceTableKey(group.toRef), rows: added });
          }
        }
        currentLayer = nextLayer;
      }
    }

    await sourceClient.query('COMMIT');
  } catch (error) {
    await sourceClient.query('ROLLBACK').catch(() => {});
    throw error;
  }

  // Phase C: Write collected rows into local Docker PG in replica mode + advance sequences.
  onStage?.('正在写入本地 Docker PG 并同步自增序列…');
  const tableReports: SliceTableReport[] = [];
  let totalWritten = 0;

  await localClient.query('BEGIN');
  try {
    await localClient.query("SET LOCAL session_replication_role = 'replica'");

    for (const entry of collected.values()) {
      const localCols = await loadTableColumns(localClient, entry.schema, entry.name);
      if (!localCols.length) {
        if (driftResolution === 'intersection') {
          entry.warnings.push('本地库缺少该表，已按交集模式跳过写入。');
          tableReports.push({
            schema: entry.schema,
            name: entry.name,
            role: entry.role,
            fetchedRows: entry.orderedRows.length,
            writtenRows: 0,
            skippedRows: entry.orderedRows.length,
            warnings: entry.warnings,
          });
          continue;
        }
        throw new Error(`本地 DB 库缺少表 ${entry.schema}.${entry.name}，请先重建本地结构。`);
      }

      const localColSet = new Set(localCols.filter(c => !c.generated).map(c => c.name));
      const writableCols = entry.columns
        .filter(c => !c.generated && localColSet.has(c.name))
        .map(c => c.name);
      const missingCols = entry.columns
        .filter(c => !c.generated && !localColSet.has(c.name))
        .map(c => c.name);

      if (missingCols.length) {
        if (driftResolution !== 'intersection') {
          throw new Error(
            `本地 DB 库的表 ${entry.schema}.${entry.name} 缺少列：${missingCols.join(', ')}。请选择“交集列同步”或“重建本地结构”。`,
          );
        }
        entry.warnings.push(`已跳过本地缺失列：${missingCols.join(', ')}`);
      }

      if (!entry.orderedRows.length || !writableCols.length) {
        tableReports.push({
          schema: entry.schema,
          name: entry.name,
          role: entry.role,
          fetchedRows: entry.orderedRows.length,
          writtenRows: 0,
          skippedRows: entry.orderedRows.length,
          warnings: entry.warnings.length ? entry.warnings : undefined,
        });
        continue;
      }

      const pkCols = localCols.filter(c => c.primary && writableCols.includes(c.name)).map(c => c.name);
      const qualified = `${ident(entry.schema)}.${ident(entry.name)}`;
      const colListSql = writableCols.map(c => ident(c)).join(', ');

      let conflictSql = '';
      if (pkCols.length) {
        const pkSql = pkCols.map(c => ident(c)).join(', ');
        const nonPkCols = writableCols.filter(c => !pkCols.includes(c));
        if (entry.conflict === 'upsert' && nonPkCols.length) {
          const updates = nonPkCols.map(c => `${ident(c)} = EXCLUDED.${ident(c)}`).join(', ');
          conflictSql = ` ON CONFLICT (${pkSql}) DO UPDATE SET ${updates}`;
        } else {
          conflictSql = ` ON CONFLICT (${pkSql}) DO NOTHING`;
        }
      } else {
        entry.warnings.push('该表没有主键，增量写入无法自动去重。');
      }

      let writtenForTable = 0;
      const batchSize = Math.max(1, Math.min(100, Math.floor(30000 / Math.max(1, writableCols.length))));
      for (let i = 0; i < entry.orderedRows.length; i += batchSize) {
        const batch = entry.orderedRows.slice(i, i + batchSize);
        const values: unknown[] = [];
        const rowsSql = batch.map(row => {
          const ps = writableCols.map(col => {
            values.push(row[col] ?? null);
            return `$${values.length}`;
          });
          return `(${ps.join(', ')})`;
        });
        const insertSql = `INSERT INTO ${qualified} (${colListSql}) VALUES ${rowsSql.join(', ')}${conflictSql}`;
        const res = await localClient.query(insertSql, values);
        writtenForTable += res.rowCount ?? batch.length;
      }

      // Advance any serial / identity sequences on this table so local inserts do not collide.
      for (const col of localCols) {
        if (!col.sequenceName) continue;
        await localClient.query(
          `SELECT setval($1::regclass, GREATEST(COALESCE((SELECT MAX(${ident(col.name)})::bigint FROM ${qualified}), 1), 1), true)`,
          [col.sequenceName],
        );
      }

      totalWritten += writtenForTable;
      tableReports.push({
        schema: entry.schema,
        name: entry.name,
        role: entry.role,
        fetchedRows: entry.orderedRows.length,
        writtenRows: writtenForTable,
        skippedRows: Math.max(0, entry.orderedRows.length - writtenForTable),
        warnings: entry.warnings.length ? entry.warnings : undefined,
      });
    }

    await localClient.query('COMMIT');
  } catch (error) {
    await localClient.query('ROLLBACK').catch(() => {});
    throw error;
  }

  return {
    sandboxId,
    registeredProfileId,
    tables: tableReports,
    totalFetched,
    totalWritten,
    truncatedByLimit,
    elapsedMs: Date.now() - startedAt,
  };
}
