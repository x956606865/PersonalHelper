import type {
  CellValue,
  SelectOption,
  TableColumn,
  TableDocument,
  TableRow,
  TableView,
  TagColor,
  ViewSort,
} from '../contracts/tables';
import {
  compareCellValues,
  computeColumnRollup,
  formatCellPlainText,
  matchesFieldFilter,
  resolveOptionMap,
} from './tables-columns';

export interface ProjectedRow {
  row: TableRow;
  depth: number;
  hasChildren: boolean;
  childCount: number;
  descendantCount: number;
  canIndent: boolean;
  canOutdent: boolean;
  matchedDirectly: boolean;
  /** Rollup text by columnId computed across all descendants when `hasChildren` is true. */
  rollups: Record<string, string>;
}

export interface ProjectedSubgroup {
  key: string;
  label: string;
  color: TagColor | null;
  rows: ProjectedRow[];
  itemCount: number;
  summaries: Record<string, string>;
}

export interface ProjectedGroup {
  key: string;
  label: string;
  color: TagColor | null;
  rows: ProjectedRow[];
  subgroups: ProjectedSubgroup[];
  itemCount: number;
  summaries: Record<string, string>;
}

export interface ProjectedBoardLane {
  optionId: string | null;
  label: string;
  color: TagColor | null;
  rows: ProjectedRow[];
}

export interface TableProjection {
  visibleColumns: TableColumn[];
  flatRows: ProjectedRow[];
  groups: ProjectedGroup[];
  boardColumn: TableColumn | null;
  boardLanes: ProjectedBoardLane[];
  footerSummaries: Record<string, string>;
  totalRowCount: number;
  matchedRowCount: number;
}

function compareRows(
  a: TableRow,
  b: TableRow,
  sorts: readonly ViewSort[],
  columnMap: ReadonlyMap<string, TableColumn>,
): number {
  for (const sort of sorts) {
    const dir = sort.direction === 'asc' ? 1 : -1;
    if (sort.columnId === 'title') {
      const cmp = a.title.localeCompare(b.title, 'zh-CN');
      if (cmp !== 0) return cmp * dir;
      continue;
    }
    const col = columnMap.get(sort.columnId);
    if (!col) continue;
    const cmp = compareCellValues(col, a.cells[col.id], b.cells[col.id]);
    if (cmp !== 0) return cmp * dir;
  }
  if (a.rank < b.rank) return -1;
  if (a.rank > b.rank) return 1;
  return a.id.localeCompare(b.id);
}

function rowMatchesQueryAndFilters(
  row: TableRow,
  view: TableView,
  needle: string,
  columns: readonly TableColumn[],
  columnMap: ReadonlyMap<string, TableColumn>,
): boolean {
  if (needle) {
    const titleHit = row.title.toLowerCase().includes(needle);
    const noteHit = row.note.toLowerCase().includes(needle);
    const cellHit = columns.some((col) => formatCellPlainText(col, row.cells[col.id]).toLowerCase().includes(needle));
    if (!titleHit && !noteHit && !cellHit) return false;
  }
  for (const filter of view.filters) {
    if (filter.columnId === 'title') {
      if (!matchesFieldFilter(null, row.title, filter.operator, filter.value)) return false;
      continue;
    }
    const col = columnMap.get(filter.columnId);
    if (!col) continue;
    if (!matchesFieldFilter(col, row.cells[col.id], filter.operator, filter.value)) return false;
  }
  return true;
}

function computeSummariesForRows(
  rows: readonly TableRow[],
  columns: readonly TableColumn[],
): Record<string, string> {
  const summaries: Record<string, string> = {};
  if (rows.length === 0) return summaries;
  for (const col of columns) {
    if (col.rollup === 'none') continue;
    const values = rows.map((r) => r.cells[col.id]);
    const summary = computeColumnRollup(col, values, col.rollup);
    if (summary !== null) summaries[col.id] = summary;
  }
  return summaries;
}

function resolveGroupBucket(col: TableColumn, row: TableRow): { key: string; label: string; color: TagColor | null } {
  const raw: CellValue | undefined = row.cells[col.id];
  if (col.type === 'select' && typeof raw === 'string') {
    const opt: SelectOption | undefined = resolveOptionMap(col.options).get(raw);
    if (opt) return { key: opt.id, label: opt.label, color: opt.color };
  }
  if (col.type === 'multiSelect' && Array.isArray(raw) && raw.length > 0) {
    const opt = resolveOptionMap(col.options).get(raw[0]!);
    if (opt) return { key: opt.id, label: opt.label, color: opt.color };
  }
  const text = formatCellPlainText(col, raw).trim();
  if (!text) return { key: '__empty__', label: '未填写', color: null };
  return { key: text, label: text, color: null };
}

export function projectTableView(doc: TableDocument, view: TableView, searchQuery: string): TableProjection {
  const columnMap = new Map(doc.columns.map((c) => [c.id, c]));
  const hiddenSet = new Set(view.hiddenColumnIds);
  const visibleColumns = doc.columns.filter((c) => !hiddenSet.has(c.id));
  const needle = searchQuery.trim().toLowerCase();
  const hasFilterOrSearch = needle.length > 0 || view.filters.length > 0;

  const rowMap = new Map(doc.rows.map((r) => [r.id, r]));
  const childrenMap = new Map<string | null, TableRow[]>();
  for (const row of doc.rows) {
    const parentId = row.parentId && rowMap.has(row.parentId) && row.parentId !== row.id ? row.parentId : null;
    const list = childrenMap.get(parentId) ?? [];
    list.push(row);
    childrenMap.set(parentId, list);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => compareRows(a, b, view.sorts, columnMap));
  }

  // Bottom-up descendants & parent rollups
  const descendantsByRow = new Map<string, TableRow[]>();
  const rollupsByRow = new Map<string, Record<string, string>>();
  const visitedTree = new Set<string>();

  function gatherDescendants(row: TableRow): TableRow[] {
    if (visitedTree.has(row.id)) return [];
    visitedTree.add(row.id);
    const direct = childrenMap.get(row.id) ?? [];
    const all: TableRow[] = [];
    for (const child of direct) {
      all.push(child, ...gatherDescendants(child));
    }
    descendantsByRow.set(row.id, all);
    if (all.length > 0) {
      // Leaf descendants carry concrete values cleanly when intermediate sub-parents are headers;
      // if leaf set is non-empty we aggregate leaves, or all descendants that hold values.
      const leafDescendants = all.filter((d) => (childrenMap.get(d.id)?.length ?? 0) === 0);
      const source = leafDescendants.length > 0 ? leafDescendants : all;
      rollupsByRow.set(row.id, computeSummariesForRows(source, doc.columns));
    }
    return all;
  }

  for (const root of childrenMap.get(null) ?? []) {
    gatherDescendants(root);
  }

  // Match evaluation (keep ancestors visible when a descendant matches)
  const directMatch = new Set<string>();
  const visibleRowIds = new Set<string>();
  for (const row of doc.rows) {
    if (rowMatchesQueryAndFilters(row, view, needle, doc.columns, columnMap)) {
      directMatch.add(row.id);
      visibleRowIds.add(row.id);
      let cursor = row.parentId;
      let hops = 0;
      while (cursor && rowMap.has(cursor) && hops < 32) {
        visibleRowIds.add(cursor);
        cursor = rowMap.get(cursor)!.parentId;
        hops++;
      }
    }
  }

  // DFS flatten respecting collapse (auto-expand ancestors during active search/filter so hits are visible)
  const flatRows: ProjectedRow[] = [];
  const emitted = new Set<string>();

  function walk(parentId: string | null, depth: number) {
    const siblings = (childrenMap.get(parentId) ?? []).filter((r) => visibleRowIds.has(r.id));
    siblings.forEach((row, index) => {
      if (emitted.has(row.id)) return;
      emitted.add(row.id);
      const allDirect = childrenMap.get(row.id) ?? [];
      const visibleChildren = allDirect.filter((c) => visibleRowIds.has(c.id));
      const descendants = descendantsByRow.get(row.id) ?? [];
      flatRows.push({
        row,
        depth,
        hasChildren: allDirect.length > 0,
        childCount: allDirect.length,
        descendantCount: descendants.length,
        canIndent: index > 0 && view.sorts.length === 0,
        canOutdent: depth > 0,
        matchedDirectly: directMatch.has(row.id),
        rollups: rollupsByRow.get(row.id) ?? {},
      });
      const expanded = hasFilterOrSearch ? visibleChildren.length > 0 : !row.collapsed;
      if (expanded && visibleChildren.length > 0) {
        walk(row.id, Math.min(depth + 1, 8));
      }
    });
  }

  walk(null, 0);

  // Grouping (1 or 2 levels): group top-level units alongside their indented descendants so tree context stays intact
  const groupCols = view.groupBy.map((id) => columnMap.get(id)).filter((c): c is TableColumn => Boolean(c)).slice(0, 2);
  const groups: ProjectedGroup[] = [];

  if (groupCols.length > 0) {
    const primaryCol = groupCols[0]!;
    const secondaryCol = groupCols[1] ?? null;

    // Partition flatRows into root chunks `[rootRow, ...itsVisibleDescendants]`
    const chunks: ProjectedRow[][] = [];
    for (const item of flatRows) {
      if (item.depth === 0 || chunks.length === 0) {
        chunks.push([item]);
      } else {
        chunks[chunks.length - 1]!.push(item);
      }
    }

    const groupOrder: string[] = [];
    const groupMeta = new Map<string, { label: string; color: TagColor | null; chunks: ProjectedRow[][] }>();
    // Pre-seed select options in defined column order when applicable
    if (primaryCol.type === 'select') {
      for (const opt of primaryCol.options ?? []) {
        groupOrder.push(opt.id);
        groupMeta.set(opt.id, { label: opt.label, color: opt.color, chunks: [] });
      }
    }

    for (const chunk of chunks) {
      const head = chunk[0]!;
      const bucket = resolveGroupBucket(primaryCol, head.row);
      if (!groupMeta.has(bucket.key)) {
        groupOrder.push(bucket.key);
        groupMeta.set(bucket.key, { label: bucket.label, color: bucket.color, chunks: [] });
      }
      groupMeta.get(bucket.key)!.chunks.push(chunk);
    }

    for (const key of groupOrder) {
      const entry = groupMeta.get(key)!;
      if (entry.chunks.length === 0) continue;
      const groupRows = entry.chunks.flat();
      const summarySource = groupRows.filter((item) => !item.hasChildren).map((item) => item.row);
      const subgroups: ProjectedSubgroup[] = [];

      if (secondaryCol) {
        const subOrder: string[] = [];
        const subMap = new Map<string, { label: string; color: TagColor | null; chunks: ProjectedRow[][] }>();
        for (const chunk of entry.chunks) {
          const subBucket = resolveGroupBucket(secondaryCol, chunk[0]!.row);
          if (!subMap.has(subBucket.key)) {
            subOrder.push(subBucket.key);
            subMap.set(subBucket.key, { label: subBucket.label, color: subBucket.color, chunks: [] });
          }
          subMap.get(subBucket.key)!.chunks.push(chunk);
        }
        for (const subKey of subOrder) {
          const sub = subMap.get(subKey)!;
          const subRows = sub.chunks.flat();
          const subSummarySource = subRows.filter((item) => !item.hasChildren).map((item) => item.row);
          subgroups.push({
            key: `${key}::${subKey}`,
            label: sub.label,
            color: sub.color,
            rows: subRows,
            itemCount: sub.chunks.length,
            summaries: computeSummariesForRows(subSummarySource, doc.columns),
          });
        }
      }

      groups.push({
        key,
        label: entry.label,
        color: entry.color,
        rows: groupRows,
        subgroups,
        itemCount: entry.chunks.length,
        summaries: computeSummariesForRows(summarySource, doc.columns),
      });
    }
  }

  // Board projection (grouped by chosen select column; shows top-level or standalone matched rows cleanly)
  const boardColumn =
    (view.boardColumnId ? columnMap.get(view.boardColumnId) : undefined) ??
    doc.columns.find((c) => c.type === 'select') ??
    null;

  const boardLanes: ProjectedBoardLane[] = [];
  if (boardColumn && boardColumn.type === 'select') {
    // Show leaf items + standalone items on board, or top-level cards with sub-item badges
    const cardCandidates = flatRows.filter((item) => item.depth === 0);
    const byOption = new Map<string | null, ProjectedRow[]>();
    for (const opt of boardColumn.options ?? []) byOption.set(opt.id, []);
    byOption.set(null, []);

    for (const item of cardCandidates) {
      const val = item.row.cells[boardColumn.id];
      const key = typeof val === 'string' && byOption.has(val) ? val : null;
      byOption.get(key)!.push(item);
    }

    for (const opt of boardColumn.options ?? []) {
      boardLanes.push({
        optionId: opt.id,
        label: opt.label,
        color: opt.color,
        rows: byOption.get(opt.id) ?? [],
      });
    }
    const uncategorized = byOption.get(null) ?? [];
    if (uncategorized.length > 0 || (boardColumn.options ?? []).length === 0) {
      boardLanes.push({
        optionId: null,
        label: '未归类',
        color: null,
        rows: uncategorized,
      });
    }
  }

  // Footer summaries across matched leaf rows so parent rows are never double-counted!
  const matchedLeaves = doc.rows.filter(
    (r) => directMatch.has(r.id) && (childrenMap.get(r.id)?.length ?? 0) === 0,
  );
  const footerSummaries = computeSummariesForRows(matchedLeaves, doc.columns);

  return {
    visibleColumns,
    flatRows,
    groups,
    boardColumn,
    boardLanes,
    footerSummaries,
    totalRowCount: doc.rows.length,
    matchedRowCount: directMatch.size,
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function exportTableAsCsv(doc: TableDocument, projection: TableProjection): string {
  const cols = projection.visibleColumns;
  const header = ['标题', '层级', ...cols.map((c) => c.name)].map(escapeCsvCell).join(',');
  const lines = projection.flatRows.map((item) => {
    const cells = cols.map((col) => {
      const direct = formatCellPlainText(col, item.row.cells[col.id]);
      return direct || item.rollups[col.id] || '';
    });
    const indentedTitle = `${'  '.repeat(item.depth)}${item.row.title}`;
    return [indentedTitle, String(item.depth + 1), ...cells].map(escapeCsvCell).join(',');
  });
  return [header, ...lines].join('\n');
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function exportTableAsMarkdown(doc: TableDocument, projection: TableProjection): string {
  const cols = projection.visibleColumns;
  const headers = ['标题', ...cols.map((c) => escapeMdCell(c.name))];
  const divider = headers.map(() => '---');
  const rows = projection.flatRows.map((item) => {
    const prefix = item.depth > 0 ? `${'　'.repeat(item.depth)}↳ ` : '';
    const title = escapeMdCell(`${prefix}${item.row.title || '未命名'}`);
    const vals = cols.map((col) => {
      const direct = formatCellPlainText(col, item.row.cells[col.id]);
      return escapeMdCell(direct || item.rollups[col.id] || '');
    });
    return `| ${[title, ...vals].join(' | ')} |`;
  });
  return [
    `# ${doc.name}`,
    '',
    `| ${headers.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
    ...rows,
  ].join('\n');
}
