import { newTableEntityId } from '../contracts/tables';
import type {
  CellValue,
  ColumnType,
  FieldTarget,
  NumberFormat,
  SelectOption,
  TableColumn,
  TableCommand,
  TableDocument,
  TableIcon,
  TableRow,
  TableView,
} from '../contracts/tables';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { tableDocumentSchema } from '../contracts/tables';
import { COLUMN_SPECS, nextTagColor } from './tables-columns';
import { initialRanks, rankBetween } from './tables-rank';

export const MAX_IMPORT_CHARS = 2_000_000;
export const MAX_IMPORT_ROWS = 5_000;
const MAX_CUSTOM_COLUMNS = 60;
const NUMERIC_SAMPLE_RE = /^[+-]?(?:[¥$]\s*)?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/;
const BOOLEAN_TRUE_TOKENS = new Set(['true', '1', 'yes', 'y', '是', '已勾选', '已完成', '✓', '☑']);
const BOOLEAN_ALL_TOKENS = new Set([
  ...BOOLEAN_TRUE_TOKENS,
  'false',
  '0',
  'no',
  'n',
  '否',
  '未勾选',
  '未完成',
  '✗',
  '☐',
]);
const CATEGORICAL_HEADER_RE = /^(分类|品类|状态|阶段|优先级|渠道|类型|媒介|周期|部门|分组|category|status|stage|priority|type)$/i;
const TITLE_HEADER_RE = /^(标题|名称|事项|条目|title|name|item)$/i;
const DEPTH_HEADER_RE = /^(层级|级别|level|depth)$/i;

function importError(message: string): Result<never> {
  return {
    ok: false,
    error: {
      code: 'VALIDATION_ERROR',
      writeOutcome: 'not_committed',
      message,
      issues: [{ field: 'csv', message }],
    },
  };
}

function detectDelimiter(src: string): ',' | '\t' {
  let inQuotes = false;
  let tabs = 0;
  let commas = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '"') {
      if (inQuotes && src[i + 1] === '"') i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\n') break;
      if (ch === '\t') tabs += 1;
      else if (ch === ',') commas += 1;
    }
  }
  return tabs > commas ? '\t' : ',';
}

export interface DelimitedInspectResult {
  rows: string[][];
  dataRowCount: number;
  overflowRowCount: number;
  charLimitExceeded: boolean;
}

export function inspectDelimitedText(
  rawText: string,
  delimiter: ',' | '\t' | 'auto' = 'auto',
  hasHeader = true,
  opts?: { preserveBlankCells?: boolean },
): DelimitedInspectResult {
  if (!rawText) {
    return { rows: [], dataRowCount: 0, overflowRowCount: 0, charLimitExceeded: false };
  }
  const withoutBom = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const charLimitExceeded = withoutBom.length > MAX_IMPORT_CHARS;
  let stripped = withoutBom
    .slice(0, MAX_IMPORT_CHARS)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  if (opts?.preserveBlankCells) {
    if (stripped.endsWith('\n')) stripped = stripped.slice(0, -1);
    if (stripped.length === 0) {
      return { rows: [], dataRowCount: 0, overflowRowCount: 0, charLimitExceeded };
    }
  } else if (!stripped.trim()) {
    return { rows: [], dataRowCount: 0, overflowRowCount: 0, charLimitExceeded };
  }
  const sep = delimiter === 'auto' ? detectDelimiter(stripped) : delimiter;
  const rowCap = MAX_IMPORT_ROWS + (hasHeader ? 1 : 0);

  const rows: string[][] = [];
  let overflowRowCount = 0;
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  const commitParsedRow = (candidate: string[]) => {
    if (rows.length < rowCap) {
      rows.push(candidate);
    } else if (opts?.preserveBlankCells || candidate.some((c) => c.trim().length > 0)) {
      overflowRowCount += 1;
    }
  };

  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (stripped[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      commitParsedRow(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    commitParsedRow(row);
  }

  if (overflowRowCount === 0 && !opts?.preserveBlankCells) {
    while (rows.length > 0 && rows[rows.length - 1]!.every((c) => c.trim().length === 0)) {
      rows.pop();
    }
  }

  const rawDataRows = hasHeader ? rows.slice(1) : rows;
  const dataRowCount = rawDataRows.filter((r) => r.some((c) => c.trim().length > 0)).length;
  return { rows, dataRowCount, overflowRowCount, charLimitExceeded };
}

/**
 * TABLE-R20: Zero-dependency RFC 4180 CSV / TSV parser supporting UTF-8 BOM,
 * quoted fields, escaped quotes (`""`), and embedded newlines.
 */
export function parseDelimitedGrid(
  rawText: string,
  delimiter: ',' | '\t' | 'auto' = 'auto',
): string[][] {
  return inspectDelimitedText(rawText, delimiter, true).rows;
}

export function normalizeFlexibleIsoDate(raw: string): string | null {
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function inferColumnFromSamples(rawHeader: string, samples: readonly string[]): TableColumn {
  const name = rawHeader.trim().slice(0, 60) || '字段';
  const nonEmpty = samples.map((s) => s.trim()).filter((s) => s.length > 0 && s !== '—' && s !== '-');

  let type: ColumnType = 'text';
  let numberFormat: NumberFormat | undefined;
  let options: SelectOption[] | undefined;

  if (nonEmpty.length > 0) {
    if (nonEmpty.every((s) => BOOLEAN_ALL_TOKENS.has(s.toLowerCase()))) {
      type = 'checkbox';
    } else if (nonEmpty.every((s) => normalizeFlexibleIsoDate(s) !== null)) {
      type = 'date';
    } else if (nonEmpty.every((s) => NUMERIC_SAMPLE_RE.test(s))) {
      type = 'number';
      if (nonEmpty.some((s) => /[¥$]/.test(s))) numberFormat = 'currency';
      else if (nonEmpty.some((s) => s.endsWith('%'))) numberFormat = 'percent';
      else numberFormat = 'plain';
    } else if (nonEmpty.every((s) => /^https?:\/\/\S+$/i.test(s))) {
      type = 'url';
    } else if (
      nonEmpty.every((s) => s.length <= 28 && !s.includes('\n')) &&
      (() => {
        const uniq = new Map<string, string>();
        for (const s of nonEmpty) {
          const lower = s.toLowerCase();
          if (!uniq.has(lower)) uniq.set(lower, s);
          if (uniq.size > 12) return false;
        }
        return (
          uniq.size > 0 &&
          uniq.size <= 12 &&
          ((nonEmpty.length >= 2 && uniq.size < nonEmpty.length) || CATEGORICAL_HEADER_RE.test(name))
        );
      })()
    ) {
      type = 'select';
      const seen = new Set<string>();
      options = [];
      for (const s of nonEmpty) {
        const lower = s.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        options.push({
          id: newTableEntityId(),
          label: s.slice(0, 60),
          color: nextTagColor(options.length),
        });
      }
    }
  }

  const spec = COLUMN_SPECS[type];
  return {
    id: newTableEntityId(),
    name,
    type,
    width: type === 'checkbox' ? 136 : type === 'date' ? 152 : 148,
    rollup: type === 'date' ? 'min' : spec.defaultRollup,
    ...(type === 'number' ? { numberFormat: numberFormat ?? 'plain' } : {}),
    ...(type === 'select' ? { options: options ?? [] } : {}),
  };
}

function coerceTextIntoColumn(
  column: TableColumn,
  rawText: string,
  mutableOptionsByCol: Map<string, SelectOption[]>,
): CellValue {
  const trimmed = rawText.trim();
  if (column.type === 'checkbox') {
    return BOOLEAN_TRUE_TOKENS.has(trimmed.toLowerCase());
  }
  if (!trimmed || trimmed === '—') {
    return column.type === 'multiSelect' ? [] : null;
  }

  switch (column.type) {
    case 'number': {
      if (!NUMERIC_SAMPLE_RE.test(trimmed)) return null;
      const cleaned = trimmed.replace(/[¥$,%\s]/g, '');
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed : null;
    }
    case 'date':
      return normalizeFlexibleIsoDate(trimmed);
    case 'select': {
      const opts = mutableOptionsByCol.get(column.id) ?? [...(column.options ?? [])];
      const existing = opts.find(
        (o) => o.id === trimmed || o.label.toLowerCase() === trimmed.toLowerCase(),
      );
      if (existing) return existing.id;
      if (opts.length >= 80) return null;
      const created: SelectOption = {
        id: newTableEntityId(),
        label: trimmed.slice(0, 60),
        color: nextTagColor(opts.length),
      };
      const nextOpts = [...opts, created];
      mutableOptionsByCol.set(column.id, nextOpts);
      return created.id;
    }
    case 'multiSelect': {
      const tokens = trimmed
        .split(/[,，;；|]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (tokens.length === 0) return [];
      let opts = mutableOptionsByCol.get(column.id) ?? [...(column.options ?? [])];
      const ids: string[] = [];
      for (const tok of tokens) {
        const hit = opts.find((o) => o.id === tok || o.label.toLowerCase() === tok.toLowerCase());
        if (hit) {
          if (!ids.includes(hit.id)) ids.push(hit.id);
        } else if (opts.length < 80) {
          const created: SelectOption = {
            id: newTableEntityId(),
            label: tok.slice(0, 60),
            color: nextTagColor(opts.length),
          };
          opts = [...opts, created];
          mutableOptionsByCol.set(column.id, opts);
          ids.push(created.id);
        }
      }
      return ids;
    }
    case 'url':
      return trimmed.slice(0, 4000);
    case 'text':
      return rawText.slice(0, 4000);
    case 'rating': {
      if (/^★+$/.test(trimmed)) return Math.min(5, trimmed.length);
      const n = Number(trimmed);
      return Number.isFinite(n) && n >= 1 ? Math.min(5, Math.round(n)) : null;
    }
    case 'formula':
      return null;
  }
}

function isDepthColumnValues(samples: readonly string[]): boolean {
  const nonEmpty = samples.map((s) => s.trim()).filter(Boolean);
  return nonEmpty.length > 0 && nonEmpty.every((s) => /^[1-9]$/.test(s));
}

function defaultViewsForColumns(columns: readonly TableColumn[]): TableView[] {
  const mainView: TableView = {
    id: newTableEntityId(),
    name: '多层级主表',
    kind: 'table',
    groupBy: [],
    boardColumnId: null,
    filters: [],
    sorts: [],
    hiddenColumnIds: [],
    titleWidth: 344,
  };
  const firstSelect = columns.find((c) => c.type === 'select');
  if (!firstSelect) return [mainView];
  return [
    mainView,
    {
      ...mainView,
      id: newTableEntityId(),
      name: `${firstSelect.name}看板`,
      kind: 'board',
      boardColumnId: firstSelect.id,
    },
  ];
}

/**
 * TABLE-R20: Builds a complete, validated `TableDocument` from CSV/TSV text with inferred column types & hierarchy.
 */
export function createTableFromCsv(opts: {
  id?: string;
  name: string;
  csvText: string;
  hasHeader?: boolean;
  icon?: TableIcon;
  group?: string | null;
  projectId?: string | null;
  now: string;
}): Result<TableDocument> {
  const hasHeader = opts.hasHeader !== false;
  const inspected = inspectDelimitedText(opts.csvText, 'auto', hasHeader);
  if (inspected.charLimitExceeded) {
    return importError('CSV 内容超过单次导入 2 MB 大小上限，请拆分文件后再导入。');
  }
  if (inspected.overflowRowCount > 0) {
    const total = inspected.dataRowCount + inspected.overflowRowCount;
    return importError(
      `CSV 共包含 ${total.toLocaleString('en-US')} 行数据，超过单次导入 5,000 行上限（超出 ${inspected.overflowRowCount.toLocaleString('en-US')} 行），请拆分后导入。`,
    );
  }
  const grid = inspected.rows;
  if (grid.length === 0) return importError('CSV 内容为空，请检查文件或粘贴文本。');

  const maxCols = Math.max(...grid.map((r) => r.length));
  if (maxCols === 0) return importError('未能从 CSV 中识别到任何有效列。');

  const headers = hasHeader
    ? Array.from({ length: maxCols }, (_, i) => grid[0]![i]?.trim() || `列 ${i + 1}`)
    : Array.from({ length: maxCols }, (_, i) => (i === 0 ? '标题' : `字段 ${i}`));
  const dataRows = hasHeader ? grid.slice(1) : grid;
  if (dataRows.length === 0) return importError('CSV 仅包含表头，没有可导入的数据行。');

  const titleIdx = Math.max(
    0,
    headers.findIndex((h) => TITLE_HEADER_RE.test(h.trim())),
  );
  const depthCandidateIdx = headers.findIndex(
    (h, idx) => idx !== titleIdx && DEPTH_HEADER_RE.test(h.trim()),
  );
  const depthIdx =
    depthCandidateIdx >= 0 && isDepthColumnValues(dataRows.map((r) => r[depthCandidateIdx] ?? ''))
      ? depthCandidateIdx
      : -1;

  const colBindings: Array<{ csvIdx: number; col: TableColumn }> = [];
  for (let c = 0; c < maxCols; c++) {
    if (c === titleIdx || c === depthIdx) continue;
    if (colBindings.length >= MAX_CUSTOM_COLUMNS) break;
    const colSamples = dataRows.map((r) => r[c] ?? '');
    colBindings.push({ csvIdx: c, col: inferColumnFromSamples(headers[c]!, colSamples) });
  }
  if (colBindings.length === 0) {
    colBindings.push({
      csvIdx: -1,
      col: { id: newTableEntityId(), name: '备注', type: 'text', width: 180, rollup: 'none' },
    });
  }

  const mutableOptions = new Map<string, SelectOption[]>();
  const stackByDepth: string[] = [];
  const lastRankByParent = new Map<string | null, string | null>();
  const builtRows: TableRow[] = [];

  for (const rawRow of dataRows) {
    if (rawRow.every((c) => c.trim().length === 0)) continue;
    const rowId = newTableEntityId();
    const rawTitle = rawRow[titleIdx] ?? '';
    const depth =
      depthIdx >= 0 && /^[1-9]$/.test((rawRow[depthIdx] ?? '').trim())
        ? Math.max(0, Number((rawRow[depthIdx] ?? '1').trim()) - 1)
        : 0;
    const title = (depthIdx >= 0 ? rawTitle.replace(/^\s+/, '') : rawTitle.trim()).slice(0, 300);

    let parentId: string | null = null;
    if (depth > 0 && stackByDepth.length > 0) {
      const clampedDepth = Math.min(depth, stackByDepth.length);
      parentId = stackByDepth[clampedDepth - 1] ?? null;
      stackByDepth.length = clampedDepth;
      stackByDepth[clampedDepth] = rowId;
    } else {
      stackByDepth.length = 0;
      stackByDepth[0] = rowId;
    }

    const prevRank = lastRankByParent.get(parentId) ?? null;
    const rank = rankBetween(prevRank, null);
    lastRankByParent.set(parentId, rank);

    const cells: Record<string, CellValue> = {};
    for (const { csvIdx, col } of colBindings) {
      if (csvIdx < 0) continue;
      const val = coerceTextIntoColumn(col, rawRow[csvIdx] ?? '', mutableOptions);
      if (val !== null && !(Array.isArray(val) && val.length === 0)) {
        cells[col.id] = val;
      } else if (col.type === 'checkbox') {
        cells[col.id] = false;
      }
    }

    builtRows.push({
      id: rowId,
      parentId,
      rank,
      title,
      collapsed: false,
      cells,
      note: '',
      createdAt: opts.now,
      updatedAt: opts.now,
    });
  }

  if (builtRows.length === 0) {
    const seedRanks = initialRanks(1);
    builtRows.push({
      id: newTableEntityId(),
      parentId: null,
      rank: seedRanks[0]!,
      title: '第一条记录',
      collapsed: false,
      cells: {},
      note: '',
      createdAt: opts.now,
      updatedAt: opts.now,
    });
  }

  const finalColumns = colBindings.map(({ col }) =>
    mutableOptions.has(col.id) ? { ...col, options: mutableOptions.get(col.id)! } : col,
  );

  const doc: TableDocument = {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name.trim(),
    icon: opts.icon ?? 'table',
    group: opts.group ?? null,
    projectId: opts.projectId ?? null,
    columns: finalColumns,
    views: defaultViewsForColumns(finalColumns),
    rows: builtRows,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
  return validate(tableDocumentSchema, doc);
}

/**
 * TABLE-R20: Prepares a deterministic `table.upserts` command appending CSV rows to an existing table.
 */
export function buildCsvAppendCommand(
  doc: TableDocument,
  csvText: string,
  opts?: { hasHeader?: boolean },
): Result<{
  command: Extract<TableCommand, { kind: 'table.upserts' }>;
  addedRowCount: number;
  addedColumnCount: number;
}> {
  const hasHeader = opts?.hasHeader !== false;
  const inspected = inspectDelimitedText(csvText, 'auto', hasHeader);
  if (inspected.charLimitExceeded) {
    return importError('CSV 内容超过单次导入 2 MB 大小上限，请拆分文件后再追加。');
  }
  if (inspected.overflowRowCount > 0) {
    const total = inspected.dataRowCount + inspected.overflowRowCount;
    return importError(
      `CSV 共包含 ${total.toLocaleString('en-US')} 行数据，超过单次导入 5,000 行上限（超出 ${inspected.overflowRowCount.toLocaleString('en-US')} 行），请拆分后追加。`,
    );
  }
  const grid = inspected.rows;
  if (grid.length === 0) return importError('CSV 内容为空，没有可追加的数据。');

  const maxCols = Math.max(...grid.map((r) => r.length));
  const dataRows = hasHeader ? grid.slice(1) : grid;
  if (dataRows.length === 0) return importError('CSV 仅包含表头，没有可追加的数据行。');
  if (doc.rows.length + dataRows.length > 10_000) {
    return importError('追加后将超过单张表 10,000 行上限。');
  }

  const headers = hasHeader
    ? Array.from({ length: maxCols }, (_, i) => grid[0]![i]?.trim() || `列 ${i + 1}`)
    : [];

  const titleIdx = hasHeader
    ? Math.max(
        0,
        headers.findIndex((h) => TITLE_HEADER_RE.test(h)),
      )
    : 0;
  const depthCandidateIdx = hasHeader
    ? headers.findIndex((h, idx) => idx !== titleIdx && DEPTH_HEADER_RE.test(h))
    : -1;
  const depthIdx =
    depthCandidateIdx >= 0 && isDepthColumnValues(dataRows.map((r) => r[depthCandidateIdx] ?? ''))
      ? depthCandidateIdx
      : -1;

  const addedColumns: TableColumn[] = [];
  const colByCsvIdx = new Map<number, TableColumn>();

  for (let c = 0; c < maxCols; c++) {
    if (c === titleIdx || c === depthIdx) continue;
    if (hasHeader) {
      const hName = headers[c]!;
      const matched = doc.columns.find((col) => col.name.trim().toLowerCase() === hName.toLowerCase());
      if (matched) {
        colByCsvIdx.set(c, matched);
        continue;
      }
      if (doc.columns.length + addedColumns.length < MAX_CUSTOM_COLUMNS) {
        const inferred = inferColumnFromSamples(
          hName,
          dataRows.map((r) => r[c] ?? ''),
        );
        addedColumns.push(inferred);
        colByCsvIdx.set(c, inferred);
      }
    } else {
      const targetDocCol = doc.columns[colByCsvIdx.size];
      if (targetDocCol) colByCsvIdx.set(c, targetDocCol);
    }
  }

  const mutableOptions = new Map<string, SelectOption[]>();
  const stackByDepth: string[] = [];
  const addedRows: NonNullable<Extract<TableCommand, { kind: 'table.upserts' }>['addedRows']> = [];

  for (const rawRow of dataRows) {
    if (rawRow.every((c) => c.trim().length === 0)) continue;
    const rowId = newTableEntityId();
    const rawTitle = rawRow[titleIdx] ?? '';
    const depth =
      depthIdx >= 0 && /^[1-9]$/.test((rawRow[depthIdx] ?? '').trim())
        ? Math.max(0, Number((rawRow[depthIdx] ?? '1').trim()) - 1)
        : 0;
    const title = (depthIdx >= 0 ? rawTitle.replace(/^\s+/, '') : rawTitle.trim()).slice(0, 300);

    let parentId: string | null = null;
    if (depth > 0 && stackByDepth.length > 0) {
      const clampedDepth = Math.min(depth, stackByDepth.length);
      parentId = stackByDepth[clampedDepth - 1] ?? null;
      stackByDepth.length = clampedDepth;
      stackByDepth[clampedDepth] = rowId;
    } else {
      stackByDepth.length = 0;
      stackByDepth[0] = rowId;
    }

    const cells: Record<string, CellValue> = {};
    for (const [csvIdx, col] of colByCsvIdx.entries()) {
      const val = coerceTextIntoColumn(col, rawRow[csvIdx] ?? '', mutableOptions);
      if (val !== null && !(Array.isArray(val) && val.length === 0)) {
        cells[col.id] = val;
      }
    }
    addedRows.push({ id: rowId, parentId, title, cells });
  }

  if (addedRows.length === 0) return importError('没有识别到可导入的非空数据行。');

  const finalAddedColumns = addedColumns.map((col) => {
    if (!mutableOptions.has(col.id)) return col;
    const patched = { ...col, options: mutableOptions.get(col.id)! };
    mutableOptions.delete(col.id);
    return patched;
  });

  const columnOptionsPatch: Record<string, SelectOption[]> = {};
  for (const [colId, optsList] of mutableOptions.entries()) {
    columnOptionsPatch[colId] = optsList;
  }

  return success({
    command: {
      kind: 'table.upserts',
      ...(finalAddedColumns.length > 0 ? { addedColumns: finalAddedColumns } : {}),
      ...(Object.keys(columnOptionsPatch).length > 0 ? { columnOptionsPatch } : {}),
      addedRows,
    },
    addedRowCount: addedRows.length,
    addedColumnCount: finalAddedColumns.length,
  });
}

function parsePastedCell(
  column: TableColumn,
  rawText: string,
  mutableOptionsByCol: Map<string, SelectOption[]>,
):
  | { kind: 'ok'; value: CellValue }
  | { kind: 'skipFormula' }
  | { kind: 'invalid'; sample: string } {
  if (column.type === 'formula') return { kind: 'skipFormula' };
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      kind: 'ok',
      value: column.type === 'multiSelect' ? [] : column.type === 'checkbox' ? false : null,
    };
  }
  const sample = `${column.name}="${trimmed.slice(0, 24)}"`;
  switch (column.type) {
    case 'checkbox':
      if (!BOOLEAN_ALL_TOKENS.has(trimmed.toLowerCase())) return { kind: 'invalid', sample };
      return { kind: 'ok', value: BOOLEAN_TRUE_TOKENS.has(trimmed.toLowerCase()) };
    case 'number': {
      if (!NUMERIC_SAMPLE_RE.test(trimmed)) return { kind: 'invalid', sample };
      const parsed = Number(trimmed.replace(/[¥$,%\s]/g, ''));
      if (!Number.isFinite(parsed)) return { kind: 'invalid', sample };
      if (column.numberFormat === 'progress' && (parsed < 0 || parsed > 100)) {
        return { kind: 'invalid', sample };
      }
      return { kind: 'ok', value: parsed };
    }
    case 'date': {
      const iso = normalizeFlexibleIsoDate(trimmed);
      return iso ? { kind: 'ok', value: iso } : { kind: 'invalid', sample };
    }
    case 'rating': {
      if (/^★+$/.test(trimmed)) {
        return trimmed.length <= 5 ? { kind: 'ok', value: trimmed.length } : { kind: 'invalid', sample };
      }
      const n = Number(trimmed);
      return Number.isInteger(n) && n >= 1 && n <= 5
        ? { kind: 'ok', value: n }
        : { kind: 'invalid', sample };
    }
    default: {
      const coerced = coerceTextIntoColumn(column, rawText, mutableOptionsByCol);
      return coerced !== null ? { kind: 'ok', value: coerced } : { kind: 'invalid', sample };
    }
  }
}

/**
 * TABLE-R20: Prepares a deterministic `table.upserts` command for `⌘V` 2D TSV paste starting at `start`.
 * Overflow rows beyond `visibleRowIds` are automatically appended beneath the anchor row's parent.
 */
export function buildGridPasteCommand(
  doc: TableDocument,
  opts: {
    visibleRowIds: readonly string[];
    fieldOrder: readonly FieldTarget[];
    start: { rowId: string; columnId: FieldTarget };
    text: string;
  },
): Result<{
  command: Extract<TableCommand, { kind: 'table.upserts' }>;
  updatedCellCount: number;
  addedRowCount: number;
  skippedInvalidCount: number;
  invalidSamples: string[];
}> {
  const { rows: matrix, overflowRowCount, charLimitExceeded } = inspectDelimitedText(opts.text, '\t', false, { preserveBlankCells: true });
  if (charLimitExceeded) return importError('剪贴板内容超过 2 MB，请拆分后粘贴。');
  if (overflowRowCount > 0) {
    const rowCount = matrix.length + overflowRowCount;
    return importError(`剪贴板共 ${rowCount.toLocaleString('en-US')} 行，超过单次粘贴 5,000 行上限，请拆分后粘贴。`);
  }
  if (matrix.length === 0) return importError('剪贴板中没有可粘贴的文本。');

  const startRowIdx = opts.visibleRowIds.indexOf(opts.start.rowId);
  const startColIdx = opts.fieldOrder.indexOf(opts.start.columnId);
  if (startRowIdx < 0 || startColIdx < 0) {
    return importError('请先选中起始单元格后再粘贴。');
  }

  const colMap = new Map(doc.columns.map((c) => [c.id, c]));
  const rowMap = new Map(doc.rows.map((r) => [r.id, r]));
  const lastVisibleRow = rowMap.get(opts.visibleRowIds[opts.visibleRowIds.length - 1] ?? '');
  const overflowParentId = lastVisibleRow?.parentId ?? null;

  const mutableOptions = new Map<string, SelectOption[]>();
  const updatedRows: NonNullable<Extract<TableCommand, { kind: 'table.upserts' }>['updatedRows']> = [];
  const addedRows: NonNullable<Extract<TableCommand, { kind: 'table.upserts' }>['addedRows']> = [];
  let updatedCellCount = 0;
  let skippedInvalidCount = 0;
  const invalidSamples: string[] = [];

  for (let rOff = 0; rOff < matrix.length; rOff++) {
    const pastedCols = matrix[rOff]!;
    const targetVisRowId = opts.visibleRowIds[startRowIdx + rOff];

    if (targetVisRowId) {
      let nextTitle: string | undefined;
      const cellsPatch: Record<string, CellValue> = {};
      let touched = false;

      for (let cOff = 0; cOff < pastedCols.length; cOff++) {
        const targetField = opts.fieldOrder[startColIdx + cOff];
        if (!targetField) break;
        const cellRaw = pastedCols[cOff] ?? '';
        if (targetField === 'title') {
          nextTitle = cellRaw.trim().slice(0, 300);
          touched = true;
          updatedCellCount += 1;
        } else {
          const col = colMap.get(targetField);
          if (!col) continue;
          const parsed = parsePastedCell(col, cellRaw, mutableOptions);
          if (parsed.kind === 'skipFormula') continue;
          if (parsed.kind === 'invalid') {
            skippedInvalidCount += 1;
            if (invalidSamples.length < 3) invalidSamples.push(parsed.sample);
            continue;
          }
          cellsPatch[col.id] = parsed.value;
          touched = true;
          updatedCellCount += 1;
        }
      }

      if (touched) {
        updatedRows.push({
          rowId: targetVisRowId,
          ...(nextTitle !== undefined ? { title: nextTitle } : {}),
          ...(Object.keys(cellsPatch).length > 0 ? { cellsPatch } : {}),
        });
      }
    } else if (doc.rows.length + addedRows.length < 10_000) {
      let newTitle = '';
      const cells: Record<string, CellValue> = {};
      let rowValidCells = 0;
      for (let cOff = 0; cOff < pastedCols.length; cOff++) {
        const targetField = opts.fieldOrder[startColIdx + cOff];
        if (!targetField) break;
        const cellRaw = pastedCols[cOff] ?? '';
        if (targetField === 'title') {
          newTitle = cellRaw.trim().slice(0, 300);
          rowValidCells += 1;
        } else {
          const col = colMap.get(targetField);
          if (!col) continue;
          const parsed = parsePastedCell(col, cellRaw, mutableOptions);
          if (parsed.kind === 'skipFormula') continue;
          if (parsed.kind === 'invalid') {
            skippedInvalidCount += 1;
            if (invalidSamples.length < 3) invalidSamples.push(parsed.sample);
            continue;
          }
          if (parsed.value !== null && !(Array.isArray(parsed.value) && parsed.value.length === 0)) {
            cells[col.id] = parsed.value;
          }
          rowValidCells += 1;
        }
      }
      if (rowValidCells > 0) {
        updatedCellCount += rowValidCells;
        addedRows.push({
          id: newTableEntityId(),
          parentId: overflowParentId,
          title: newTitle,
          cells,
        });
      }
    }
  }

  if (updatedCellCount === 0 && addedRows.length === 0) {
    if (skippedInvalidCount > 0) {
      return importError(
        `粘贴内容格式无效（如 ${invalidSamples.join('、')}），未覆盖原有数据。`,
      );
    }
    return importError('没有可写入的目标单元格。');
  }

  const columnOptionsPatch: Record<string, SelectOption[]> = {};
  for (const [colId, optsList] of mutableOptions.entries()) {
    columnOptionsPatch[colId] = optsList;
  }

  return success({
    command: {
      kind: 'table.upserts',
      ...(Object.keys(columnOptionsPatch).length > 0 ? { columnOptionsPatch } : {}),
      ...(updatedRows.length > 0 ? { updatedRows } : {}),
      ...(addedRows.length > 0 ? { addedRows } : {}),
    },
    updatedCellCount,
    addedRowCount: addedRows.length,
    skippedInvalidCount,
    invalidSamples,
  });
}
