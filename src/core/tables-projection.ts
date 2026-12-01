import type {
  BoardRowScope,
  CellValue,
  SelectOption,
  TableColumn,
  TableDocument,
  TableRow,
  TableView,
  TagColor,
  ViewKind,
  ViewSort,
} from '../contracts/tables';
import {
  compareCellValues,
  computeColumnRollup,
  formatCellPlainText,
  isCellEmpty,
  matchesFieldFilter,
  resolveOptionMap,
} from './tables-columns';
import { evaluateFormulaForRow } from './tables-formula';

export interface ProjectedRow {
  row: TableRow;
  depth: number;
  ancestorPath: string[];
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
  viewKind: ViewKind;
  boardRowScope: BoardRowScope;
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

/**
 * Aggregates each record's own filled values once (#7).
 * Parent rows without an explicit value on a column do not inflate `count`/`checkedPercent` when descendants carry the items;
 * conversely, intermediate rows that DO carry an explicit value (e.g. an intermediate fee of 80) are counted once.
 */
function computeSummariesForRows(
  rows: readonly TableRow[],
  columns: readonly TableColumn[],
  parentIdsWithChildren: ReadonlySet<string>,
): Record<string, string> {
  const summaries: Record<string, string> = {};
  if (rows.length === 0) return summaries;
  for (const col of columns) {
    if (col.rollup === 'none') continue;
    const relevantRows =
      col.type === 'checkbox'
        ? rows.filter((r) => !parentIdsWithChildren.has(r.id) || r.cells[col.id] === true)
        : col.rollup === 'count' || col.rollup === 'filled'
          ? rows.filter((r) => !parentIdsWithChildren.has(r.id) || !isCellEmpty(col.type, r.cells[col.id]))
          : rows;
    const source = relevantRows.length > 0 ? relevantRows : rows;
    const values = source.map((r) => r.cells[col.id]);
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

export function projectTableView(
  doc: TableDocument,
  view: TableView,
  searchQuery: string,
  opts?: { todayIso?: string },
): TableProjection {
  const columnMap = new Map(doc.columns.map((c) => [c.id, c]));
  const hiddenSet = new Set(view.hiddenColumnIds);
  const visibleColumns = doc.columns.filter((c) => !hiddenSet.has(c.id));
  const needle = searchQuery.trim().toLowerCase();
  const hasFilterOrSearch = needle.length > 0 || view.filters.length > 0;

  const formulaCols = doc.columns.filter((c) => c.type === 'formula');
  const effectiveRows: TableRow[] =
    formulaCols.length === 0
      ? doc.rows
      : doc.rows.map((r) => {
          const nextCells = { ...r.cells };
          for (const fc of formulaCols) {
            const evalRes = evaluateFormulaForRow(fc.formula ?? '', r, doc.columns, {
              todayIso: opts?.todayIso,
              visited: new Set([fc.id]),
            });
            if (evalRes.ok && evalRes.value !== null) {
              nextCells[fc.id] = evalRes.value;
            } else {
              delete nextCells[fc.id];
            }
          }
          return { ...r, cells: nextCells };
        });

  const rowMap = new Map(effectiveRows.map((r) => [r.id, r]));
  const childrenMap = new Map<string | null, TableRow[]>();
  for (const row of effectiveRows) {
    const parentId = row.parentId && rowMap.has(row.parentId) && row.parentId !== row.id ? row.parentId : null;
    const list = childrenMap.get(parentId) ?? [];
    list.push(row);
    childrenMap.set(parentId, list);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => compareRows(a, b, view.sorts, columnMap));
  }

  const parentIdsWithChildren = new Set<string>();
  for (const [pid, kids] of childrenMap.entries()) {
    if (pid !== null && kids.length > 0) parentIdsWithChildren.add(pid);
  }

  // Bottom-up descendants & parent rollups (#7: every descendant's own filled value counted once, including middle tiers!)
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
      rollupsByRow.set(row.id, computeSummariesForRows(all, doc.columns, parentIdsWithChildren));
    }
    return all;
  }

  for (const root of childrenMap.get(null) ?? []) {
    gatherDescendants(root);
  }

  // Match evaluation (keep ancestors visible when a descendant matches)
  const directMatch = new Set<string>();
  const visibleRowIds = new Set<string>();
  for (const row of effectiveRows) {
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

  // Collect matched rows per root subtree ignoring `collapsed`, so collapsing never alters group summaries (#8)!
  const matchedSubtreeByRoot = new Map<string, TableRow[]>();
  function collectMatchedSubtree(rootId: string): TableRow[] {
    const out: TableRow[] = [];
    const seen = new Set<string>();
    const visit = (r: TableRow) => {
      if (seen.has(r.id)) return;
      seen.add(r.id);
      if (directMatch.has(r.id)) out.push(r);
      for (const child of childrenMap.get(r.id) ?? []) {
        if (visibleRowIds.has(child.id)) visit(child);
      }
    };
    const root = rowMap.get(rootId);
    if (root) visit(root);
    return out;
  }
  for (const root of childrenMap.get(null) ?? []) {
    if (visibleRowIds.has(root.id)) {
      matchedSubtreeByRoot.set(root.id, collectMatchedSubtree(root.id));
    }
  }

  // DFS flatten respecting collapse for table display rows, plus uncollapsed tree list for board leaf/all scopes (TABLE-R23)
  const flatRows: ProjectedRow[] = [];
  const allProjectedRows: ProjectedRow[] = [];
  const emitted = new Set<string>();
  const emittedAll = new Set<string>();

  function buildProjectedItem(
    row: TableRow,
    depth: number,
    index: number,
    ancestorPath: string[],
  ): ProjectedRow {
    const allDirect = childrenMap.get(row.id) ?? [];
    const descendants = descendantsByRow.get(row.id) ?? [];
    return {
      row,
      depth,
      ancestorPath,
      hasChildren: allDirect.length > 0,
      childCount: allDirect.length,
      descendantCount: descendants.length,
      canIndent: index > 0 && view.sorts.length === 0,
      canOutdent: depth > 0,
      matchedDirectly: directMatch.has(row.id),
      rollups: rollupsByRow.get(row.id) ?? {},
    };
  }

  function walk(parentId: string | null, depth: number, ancestorPath: string[]) {
    const siblings = (childrenMap.get(parentId) ?? []).filter((r) => visibleRowIds.has(r.id));
    siblings.forEach((row, index) => {
      if (emitted.has(row.id)) return;
      emitted.add(row.id);
      const allDirect = childrenMap.get(row.id) ?? [];
      const visibleChildren = allDirect.filter((c) => visibleRowIds.has(c.id));
      flatRows.push(buildProjectedItem(row, depth, index, ancestorPath));
      const expanded = hasFilterOrSearch ? visibleChildren.length > 0 : !row.collapsed;
      if (expanded && visibleChildren.length > 0) {
        walk(row.id, Math.min(depth + 1, 8), [...ancestorPath, row.title || '未命名条目']);
      }
    });
  }

  function walkAllUncollapsed(parentId: string | null, depth: number, ancestorPath: string[]) {
    const siblings = (childrenMap.get(parentId) ?? []).filter((r) => visibleRowIds.has(r.id));
    siblings.forEach((row, index) => {
      if (emittedAll.has(row.id)) return;
      emittedAll.add(row.id);
      const visibleChildren = (childrenMap.get(row.id) ?? []).filter((c) => visibleRowIds.has(c.id));
      allProjectedRows.push(buildProjectedItem(row, depth, index, ancestorPath));
      if (visibleChildren.length > 0) {
        walkAllUncollapsed(row.id, Math.min(depth + 1, 8), [...ancestorPath, row.title || '未命名条目']);
      }
    });
  }

  walk(null, 0, []);
  walkAllUncollapsed(null, 0, []);

  // Grouping (1 or 2 levels): display rows follow collapse state, while summaries aggregate full matched subtrees (#8)
  const groupCols = view.groupBy.map((id) => columnMap.get(id)).filter((c): c is TableColumn => Boolean(c)).slice(0, 2);
  const groups: ProjectedGroup[] = [];

  if (groupCols.length > 0) {
    const primaryCol = groupCols[0]!;
    const secondaryCol = groupCols[1] ?? null;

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

    const summaryRowsForChunks = (targetChunks: ReadonlyArray<ProjectedRow[]>): TableRow[] =>
      targetChunks.flatMap((chunk) => matchedSubtreeByRoot.get(chunk[0]!.row.id) ?? [chunk[0]!.row]);

    for (const key of groupOrder) {
      const entry = groupMeta.get(key)!;
      if (entry.chunks.length === 0) continue;
      const groupRows = entry.chunks.flat();
      const groupSummarySource = summaryRowsForChunks(entry.chunks);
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
          const subSummarySource = summaryRowsForChunks(sub.chunks);
          subgroups.push({
            key: `${key}::${subKey}`,
            label: sub.label,
            color: sub.color,
            rows: subRows,
            itemCount: sub.chunks.length,
            summaries: computeSummariesForRows(subSummarySource, doc.columns, parentIdsWithChildren),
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
        summaries: computeSummariesForRows(groupSummarySource, doc.columns, parentIdsWithChildren),
      });
    }
  }

  // Board projection (TABLE-R23: supports 'root' | 'leaf' | 'all' row scopes)
  const boardRowScope: BoardRowScope = view.boardRowScope ?? 'root';
  const boardColumn =
    (view.boardColumnId ? columnMap.get(view.boardColumnId) : undefined) ??
    doc.columns.find((c) => c.type === 'select') ??
    null;

  const boardLanes: ProjectedBoardLane[] = [];
  if (boardColumn && boardColumn.type === 'select') {
    const cardCandidates =
      boardRowScope === 'leaf'
        ? allProjectedRows.filter((item) => !item.hasChildren && item.matchedDirectly)
        : boardRowScope === 'all'
          ? allProjectedRows.filter((item) => item.matchedDirectly)
          : allProjectedRows.filter((item) => item.depth === 0);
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

  const matchedRows = effectiveRows.filter((r) => directMatch.has(r.id));
  const footerSummaries = computeSummariesForRows(matchedRows, doc.columns, parentIdsWithChildren);

  return {
    viewKind: view.kind,
    boardRowScope,
    visibleColumns,
    flatRows,
    groups,
    boardColumn,
    boardLanes,
    footerSummaries,
    totalRowCount: effectiveRows.length,
    matchedRowCount: directMatch.size,
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/** Exports rows matching the active view mode (`board` exports current lanes & cards in order; `table` exports tree rows) (#9, #10). */
export function exportTableAsCsv(doc: TableDocument, projection: TableProjection): string {
  const cols = projection.visibleColumns;
  const rawRowById = new Map(doc.rows.map((r) => [r.id, r]));

  if (projection.viewKind === 'board') {
    const boardColId = projection.boardColumn?.id;
    const otherCols = cols.filter((c) => c.id !== boardColId);
    const laneHeader = projection.boardColumn?.name ?? '分栏';
    const header = ['标题', laneHeader, ...otherCols.map((c) => c.name)].map(escapeCsvCell).join(',');
    const allCards = projection.boardLanes.flatMap((l) => l.rows);
    const exportedIds = new Set(allCards.map((c) => c.row.id));
    const lines = projection.boardLanes.flatMap((lane) =>
      lane.rows.map((item) => {
        const rawRow = rawRowById.get(item.row.id);
        const childrenAlsoExported =
          item.hasChildren && doc.rows.some((r) => r.parentId === item.row.id && exportedIds.has(r.id));
        const cells = otherCols.map((col) => {
          const rawCell = col.type === 'formula' ? item.row.cells[col.id] : rawRow?.cells[col.id];
          const direct = formatCellPlainText(col, rawCell);
          if (direct) return direct;
          return childrenAlsoExported ? '' : (item.rollups[col.id] || '');
        });
        return [item.row.title, lane.label, ...cells].map(escapeCsvCell).join(',');
      }),
    );
    return [header, ...lines].join('\n');
  }

  const header = ['标题', '层级', ...cols.map((c) => c.name)].map(escapeCsvCell).join(',');
  const lines = projection.flatRows.map((item) => {
    const rawRow = rawRowById.get(item.row.id);
    const cells = cols.map((col) => {
      const rawCell = col.type === 'formula' ? item.row.cells[col.id] : rawRow?.cells[col.id];
      return formatCellPlainText(col, rawCell);
    });
    const indentedTitle = `${'  '.repeat(item.depth)}${item.row.title}`;
    return [indentedTitle, String(item.depth + 1), ...cells].map(escapeCsvCell).join(',');
  });
  return [header, ...lines].join('\n');
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export const VIRTUAL_ROW_HEIGHT_PX = 38;
export const VIRTUALIZE_ROW_THRESHOLD = 80;

export interface VirtualRowWindow {
  enabled: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
}

/**
 * TABLE-R28: Pure windowed slice math for large ungrouped tree tables.
 */
export function computeVirtualRowWindow(opts: {
  totalRows: number;
  scrollTop: number;
  viewportHeight: number;
  rowHeight?: number;
  overscan?: number;
  threshold?: number;
}): VirtualRowWindow {
  const rowHeight = opts.rowHeight ?? VIRTUAL_ROW_HEIGHT_PX;
  const overscan = opts.overscan ?? 12;
  const threshold = opts.threshold ?? VIRTUALIZE_ROW_THRESHOLD;
  if (opts.totalRows < threshold || opts.viewportHeight <= 0) {
    return {
      enabled: false,
      startIndex: 0,
      endIndex: opts.totalRows,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
    };
  }
  const rawStart = Math.floor(Math.max(0, opts.scrollTop) / rowHeight) - overscan;
  const visibleCount = Math.ceil(opts.viewportHeight / rowHeight) + overscan * 2;
  const startIndex = Math.max(0, Math.min(opts.totalRows - 1, rawStart));
  const endIndex = Math.max(startIndex + 1, Math.min(opts.totalRows, startIndex + visibleCount));
  return {
    enabled: true,
    startIndex,
    endIndex,
    topSpacerPx: startIndex * rowHeight,
    bottomSpacerPx: Math.max(0, (opts.totalRows - endIndex) * rowHeight),
  };
}

export function exportTableAsMarkdown(doc: TableDocument, projection: TableProjection): string {
  const cols = projection.visibleColumns;
  if (projection.viewKind === 'board') {
    const boardColId = projection.boardColumn?.id;
    const otherCols = cols.filter((c) => c.id !== boardColId);
    const laneHeader = escapeMdCell(projection.boardColumn?.name ?? '分栏');
    const headers = ['标题', laneHeader, ...otherCols.map((c) => escapeMdCell(c.name))];
    const divider = headers.map(() => '---');
    const rows = projection.boardLanes.flatMap((lane) =>
      lane.rows.map((item) => {
        const title = escapeMdCell(item.row.title || '未命名');
        const vals = otherCols.map((col) => {
          const direct = formatCellPlainText(col, item.row.cells[col.id]);
          return escapeMdCell(direct || item.rollups[col.id] || '');
        });
        return `| ${[title, escapeMdCell(lane.label), ...vals].join(' | ')} |`;
      }),
    );
    return [`# ${doc.name}`, '', `| ${headers.join(' | ')} |`, `| ${divider.join(' | ')} |`, ...rows].join('\n');
  }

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
  return [`# ${doc.name}`, '', `| ${headers.join(' | ')} |`, `| ${divider.join(' | ')} |`, ...rows].join('\n');
}
