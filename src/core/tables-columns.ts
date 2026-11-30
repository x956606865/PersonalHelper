import { newTableEntityId, tagColors } from '../contracts/tables';
import type {
  CellValue,
  ColumnType,
  FilterOperator,
  NumberFormat,
  RollupMode,
  SelectOption,
  TableColumn,
  TableRow,
  TagColor,
} from '../contracts/tables';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';

export interface ColumnTypeSpec {
  label: string;
  defaultRollup: RollupMode;
  supportedRollups: readonly RollupMode[];
  operators: readonly FilterOperator[];
}

export const FILTER_OPERATOR_LABELS: Record<FilterOperator, string> = {
  contains: '包含',
  notContains: '不包含',
  eq: '等于',
  neq: '不等于',
  gt: '大于',
  lt: '小于',
  isEmpty: '为空',
  isNotEmpty: '不为空',
  isChecked: '已勾选',
  isUnchecked: '未勾选',
};

export const ROLLUP_MODE_LABELS: Record<RollupMode, string> = {
  none: '不汇总',
  count: '总项数',
  filled: '已填写',
  checkedPercent: '完成进度',
  sum: '求和',
  avg: '平均值',
  min: '最小值',
  max: '最大值',
};

export const COLUMN_SPECS: Record<ColumnType, ColumnTypeSpec> = {
  text: {
    label: '文本',
    defaultRollup: 'none',
    supportedRollups: ['none', 'count', 'filled'],
    operators: ['contains', 'notContains', 'eq', 'neq', 'isEmpty', 'isNotEmpty'],
  },
  number: {
    label: '数字',
    defaultRollup: 'sum',
    supportedRollups: ['none', 'sum', 'avg', 'min', 'max', 'count', 'filled'],
    operators: ['eq', 'neq', 'gt', 'lt', 'isEmpty', 'isNotEmpty'],
  },
  select: {
    label: '单选',
    defaultRollup: 'none',
    supportedRollups: ['none', 'count', 'filled'],
    operators: ['eq', 'neq', 'isEmpty', 'isNotEmpty'],
  },
  multiSelect: {
    label: '多选',
    defaultRollup: 'none',
    supportedRollups: ['none', 'count', 'filled'],
    operators: ['contains', 'notContains', 'isEmpty', 'isNotEmpty'],
  },
  checkbox: {
    label: '复选框',
    defaultRollup: 'checkedPercent',
    supportedRollups: ['none', 'checkedPercent', 'count'],
    operators: ['isChecked', 'isUnchecked'],
  },
  date: {
    label: '日期',
    defaultRollup: 'none',
    supportedRollups: ['none', 'min', 'max', 'count', 'filled'],
    operators: ['eq', 'gt', 'lt', 'isEmpty', 'isNotEmpty'],
  },
  url: {
    label: '链接',
    defaultRollup: 'none',
    supportedRollups: ['none', 'count', 'filled'],
    operators: ['contains', 'isEmpty', 'isNotEmpty'],
  },
  rating: {
    label: '评分',
    defaultRollup: 'avg',
    supportedRollups: ['none', 'avg', 'max', 'min', 'count', 'filled'],
    operators: ['eq', 'neq', 'gt', 'lt', 'isEmpty', 'isNotEmpty'],
  },
  formula: {
    label: '公式',
    defaultRollup: 'sum',
    supportedRollups: ['none', 'sum', 'avg', 'min', 'max', 'count', 'filled'],
    operators: ['eq', 'neq', 'gt', 'lt', 'isEmpty', 'isNotEmpty'],
  },
};

export const TITLE_FILTER_OPERATORS: readonly FilterOperator[] = [
  'contains', 'notContains', 'eq', 'neq', 'isEmpty', 'isNotEmpty',
];

export function nextTagColor(existingCount: number): TagColor {
  return tagColors[existingCount % tagColors.length]!;
}

export function isCellEmpty(type: ColumnType, value: CellValue | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (type === 'checkbox') return false;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

const NUMERIC_INPUT_PATTERN = /^[+-]?(?:[¥$]\s*)?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/;

function invalidCell(field: string, message: string): Result<never> {
  return {
    ok: false,
    error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field, message }] },
  };
}

function isValidIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
}

/**
 * Validates interactive user cell edits, distinguishing an intentional empty clear from malformed input (#6).
 */
export function parseCellInput(column: TableColumn, raw: unknown): Result<CellValue> {
  if (raw === null || raw === undefined) {
    return success(column.type === 'checkbox' ? false : column.type === 'multiSelect' ? [] : null);
  }
  switch (column.type) {
    case 'checkbox':
      return success(Boolean(raw));
    case 'number': {
      if (typeof raw === 'number') {
        return Number.isFinite(raw) ? success(raw) : invalidCell(column.id, `「${column.name}」请输入有效数字。`);
      }
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return success(null);
        if (!NUMERIC_INPUT_PATTERN.test(trimmed)) {
          return invalidCell(column.id, `「${column.name}」需输入有效数字（如 816 或 816.5），已保留原值。`);
        }
        const cleaned = trimmed.replace(/[¥$,%\s]/g, '');
        const parsed = Number(cleaned);
        if (!Number.isFinite(parsed)) {
          return invalidCell(column.id, `「${column.name}」数字超出有效范围，已保留原值。`);
        }
        return success(parsed);
      }
      return invalidCell(column.id, `「${column.name}」请输入有效数字。`);
    }
    case 'date': {
      if (typeof raw !== 'string') return invalidCell(column.id, `「${column.name}」请输入有效日期。`);
      const trimmed = raw.trim();
      if (!trimmed) return success(null);
      if (!isValidIsoDate(trimmed)) {
        return invalidCell(column.id, `「${column.name}」需使用 YYYY-MM-DD 有效日期，已保留原值。`);
      }
      return success(trimmed);
    }
    case 'select': {
      if (typeof raw !== 'string' || !raw.trim()) return success(null);
      const valid = new Set((column.options ?? []).map((opt) => opt.id));
      return valid.has(raw)
        ? success(raw)
        : invalidCell(column.id, `「${column.name}」中不存在该选项。`);
    }
    case 'multiSelect': {
      const list = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? [raw] : [];
      const valid = new Set((column.options ?? []).map((opt) => opt.id));
      const deduped = [...new Set(list.filter((item): item is string => typeof item === 'string' && valid.has(item)))];
      return success(deduped);
    }
    case 'url':
    case 'text': {
      const str = typeof raw === 'string' ? raw : String(raw);
      const normalized = column.type === 'url' ? str.trim() : str;
      return success(normalized.length > 0 ? normalized.slice(0, 4000) : null);
    }
    case 'rating': {
      if (typeof raw === 'number') {
        if (!Number.isFinite(raw) || raw < 0 || raw > 5) {
          return invalidCell(column.id, `「${column.name}」评分范围需在 1～5 星之间。`);
        }
        const rounded = Math.round(raw);
        return success(rounded === 0 ? null : rounded);
      }
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return success(null);
        if (/^★+$/.test(trimmed) && trimmed.length <= 5) {
          return success(trimmed.length);
        }
        const n = Number(trimmed);
        if (!Number.isFinite(n) || n < 0 || n > 5) {
          return invalidCell(column.id, `「${column.name}」评分范围需在 1～5 星之间。`);
        }
        const rounded = Math.round(n);
        return success(rounded === 0 ? null : rounded);
      }
      return invalidCell(column.id, `「${column.name}」评分范围需在 1～5 星之间。`);
    }
    case 'formula':
      return success(null);
  }
}

/**
 * Converts existing cell values across column type changes while preserving human-readable option labels (#2).
 */
export function convertColumnValues(
  fromCol: TableColumn,
  toCol: TableColumn,
  rows: readonly TableRow[],
): { column: TableColumn; rows: TableRow[] } {
  const fromOptMap = resolveOptionMap(fromCol.options);
  const nextOptions: SelectOption[] = [...(toCol.options ?? [])];
  const byLowerLabel = new Map(nextOptions.map((o) => [o.label.toLowerCase(), o]));

  const ensureOption = (rawLabel: string, preferredColor?: TagColor): string | null => {
    const label = rawLabel.trim().slice(0, 60);
    if (!label) return null;
    const hit = byLowerLabel.get(label.toLowerCase());
    if (hit) return hit.id;
    if (nextOptions.length >= 80) return null;
    const created: SelectOption = {
      id: newTableEntityId(),
      label,
      color: preferredColor ?? nextTagColor(nextOptions.length),
    };
    nextOptions.push(created);
    byLowerLabel.set(label.toLowerCase(), created);
    return created.id;
  };

  const extractTokens = (raw: CellValue | undefined): Array<{ text: string; color?: TagColor }> => {
    if (raw === null || raw === undefined) return [];
    if (fromCol.type === 'select' && typeof raw === 'string') {
      const opt = fromOptMap.get(raw);
      return opt ? [{ text: opt.label, color: opt.color }] : [];
    }
    if (fromCol.type === 'multiSelect' && Array.isArray(raw)) {
      return raw
        .map((id) => fromOptMap.get(id))
        .filter((o): o is SelectOption => Boolean(o))
        .map((o) => ({ text: o.label, color: o.color }));
    }
    if (fromCol.type === 'checkbox') {
      return raw === true ? [{ text: '是' }] : [];
    }
    if (fromCol.type === 'number' && typeof raw === 'number') {
      return Number.isFinite(raw) ? [{ text: String(raw) }] : [];
    }
    const text = String(raw).trim();
    return text ? [{ text }] : [];
  };

  const convertedRows = rows.map((row) => {
    const raw = row.cells[fromCol.id];
    const tokens = extractTokens(raw);
    let nextVal: CellValue = null;

    switch (toCol.type) {
      case 'text':
      case 'url': {
        const joined = tokens.map((t) => t.text).join(', ');
        nextVal = joined ? joined.slice(0, 4000) : null;
        break;
      }
      case 'select': {
        const first = tokens[0];
        const firstLabel = first ? first.text.split(/[,，]/)[0]?.trim() ?? '' : '';
        nextVal = firstLabel ? ensureOption(firstLabel, first?.color) : null;
        break;
      }
      case 'multiSelect': {
        const parts: Array<{ text: string; color?: TagColor }> =
          fromCol.type === 'multiSelect' || fromCol.type === 'select'
            ? tokens
            : tokens.flatMap((t) =>
                t.text
                  .split(/[,，;；]/)
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .map((s) => ({ text: s })),
              );
        const ids = [...new Set(parts.map((p) => ensureOption(p.text, p.color)).filter((id): id is string => Boolean(id)))];
        nextVal = ids;
        break;
      }
      case 'number': {
        const candidate = tokens[0]?.text ?? '';
        nextVal = normalizeCellValue(toCol, candidate);
        break;
      }
      case 'date': {
        const candidate = tokens[0]?.text ?? '';
        nextVal = isValidIsoDate(candidate) ? candidate : null;
        break;
      }
      case 'checkbox': {
        if (fromCol.type === 'checkbox') nextVal = Boolean(raw);
        else {
          const first = tokens[0]?.text.toLowerCase() ?? '';
          nextVal = Boolean(first && first !== '0' && first !== 'false' && first !== '否');
        }
        break;
      }
      case 'rating': {
        const candidate = tokens[0]?.text ?? '';
        nextVal = normalizeCellValue(toCol, candidate);
        break;
      }
      case 'formula': {
        nextVal = null;
        break;
      }
    }

    const nextCells = { ...row.cells };
    if (nextVal === null || (Array.isArray(nextVal) && nextVal.length === 0)) {
      delete nextCells[fromCol.id];
    } else {
      nextCells[fromCol.id] = nextVal;
    }
    return { ...row, cells: nextCells };
  });

  const finalColumn: TableColumn =
    toCol.type === 'select' || toCol.type === 'multiSelect'
      ? { ...toCol, options: nextOptions }
      : toCol;

  return { column: finalColumn, rows: convertedRows };
}

export function normalizeCellValue(column: TableColumn, raw: unknown): CellValue {
  if (raw === null || raw === undefined) return column.type === 'checkbox' ? false : null;
  switch (column.type) {
    case 'checkbox':
      return Boolean(raw);
    case 'number': {
      if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
      if (typeof raw === 'string') {
        const cleaned = raw.replace(/[¥$,%\s,]/g, '').trim();
        if (!cleaned) return null;
        const parsed = Number(cleaned);
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
    }
    case 'select': {
      if (typeof raw !== 'string' || !raw.trim()) return null;
      const valid = new Set((column.options ?? []).map((opt) => opt.id));
      return valid.has(raw) ? raw : null;
    }
    case 'multiSelect': {
      const list = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? [raw] : [];
      const valid = new Set((column.options ?? []).map((opt) => opt.id));
      const deduped = [...new Set(list.filter((item): item is string => typeof item === 'string' && valid.has(item)))];
      return deduped.length > 0 ? deduped : [];
    }
    case 'date': {
      if (typeof raw !== 'string') return null;
      const trimmed = raw.trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
    }
    case 'url':
    case 'text': {
      if (typeof raw !== 'string') return String(raw);
      const trimmed = column.type === 'url' ? raw.trim() : raw;
      return trimmed.length > 0 ? trimmed.slice(0, 4000) : null;
    }
    case 'rating': {
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        const clamped = Math.round(raw);
        return clamped >= 1 ? Math.min(5, clamped) : null;
      }
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        if (/^★+$/.test(trimmed)) return Math.min(5, trimmed.length);
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          const clamped = Math.round(parsed);
          return clamped >= 1 ? Math.min(5, clamped) : null;
        }
      }
      return null;
    }
    case 'formula':
      return null;
  }
}

export function progressStepIndex(num: number): number {
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (num >= 100) return 20;
  return Math.max(1, Math.min(19, Math.round(num / 5)));
}

export function formatNumberValue(num: number, format: NumberFormat = 'plain'): string {
  const rounded = Math.round(num * 100) / 100;
  if (format === 'currency') {
    return '¥' + rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  if (format === 'percent' || format === 'progress') {
    return `${rounded}%`;
  }
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function resolveOptionMap(options: SelectOption[] | undefined): Map<string, SelectOption> {
  return new Map((options ?? []).map((opt) => [opt.id, opt]));
}

export function formatCellPlainText(column: TableColumn, value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  switch (column.type) {
    case 'checkbox':
      return value === true ? '是' : '否';
    case 'number':
    case 'formula':
      return typeof value === 'number'
        ? formatNumberValue(value, column.numberFormat)
        : typeof value === 'string'
          ? value
          : '';
    case 'rating': {
      if (typeof value !== 'number' || value < 1) return '';
      const stars = Math.min(5, Math.max(1, Math.round(value)));
      return `${'★'.repeat(stars)} (${stars})`;
    }
    case 'select': {
      if (typeof value !== 'string') return '';
      return resolveOptionMap(column.options).get(value)?.label ?? '';
    }
    case 'multiSelect': {
      if (!Array.isArray(value)) return '';
      const map = resolveOptionMap(column.options);
      return value.map((id) => map.get(id)?.label).filter(Boolean).join(', ');
    }
    case 'date':
    case 'url':
    case 'text':
      return typeof value === 'string' ? value : '';
  }
}

export function compareCellValues(column: TableColumn, a: CellValue | undefined, b: CellValue | undefined): number {
  const aEmpty = isCellEmpty(column.type, a);
  const bEmpty = isCellEmpty(column.type, b);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  if ((column.type === 'number' || column.type === 'rating' || column.type === 'formula') && typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  if (column.type === 'checkbox') {
    return Number(Boolean(a)) - Number(Boolean(b));
  }
  return formatCellPlainText(column, a).localeCompare(formatCellPlainText(column, b), 'zh-CN');
}

export function matchesFieldFilter(
  column: TableColumn | null,
  rawValue: CellValue | undefined,
  operator: FilterOperator,
  targetRaw: string,
): boolean {
  if (operator === 'isChecked') return rawValue === true;
  if (operator === 'isUnchecked') return rawValue !== true;

  const empty = column ? isCellEmpty(column.type, rawValue) : !String(rawValue ?? '').trim();
  if (operator === 'isEmpty') return empty;
  if (operator === 'isNotEmpty') return !empty;

  const target = targetRaw.trim();
  if (!target) return true;

  if (column?.type === 'number' || column?.type === 'rating' || column?.type === 'formula') {
    if (typeof rawValue !== 'number') return false;
    const expected = Number(target);
    if (!Number.isFinite(expected)) return true;
    if (operator === 'eq') return rawValue === expected;
    if (operator === 'neq') return rawValue !== expected;
    if (operator === 'gt') return rawValue > expected;
    if (operator === 'lt') return rawValue < expected;
    return false;
  }

  if (column?.type === 'select') {
    const label = formatCellPlainText(column, rawValue).toLowerCase();
    const idMatch = typeof rawValue === 'string' && rawValue === target;
    const textMatch = label === target.toLowerCase();
    if (operator === 'eq') return idMatch || textMatch;
    if (operator === 'neq') return !(idMatch || textMatch);
  }

  const text = (column ? formatCellPlainText(column, rawValue) : String(rawValue ?? '')).toLowerCase();
  const needle = target.toLowerCase();
  switch (operator) {
    case 'contains':
      return text.includes(needle);
    case 'notContains':
      return !text.includes(needle);
    case 'eq':
      return text === needle;
    case 'neq':
      return text !== needle;
    case 'gt':
      return text > needle;
    case 'lt':
      return text < needle;
    default:
      return true;
  }
}

export function computeColumnRollup(
  column: TableColumn,
  values: ReadonlyArray<CellValue | undefined>,
  mode: RollupMode = column.rollup,
): string | null {
  if (mode === 'none' || values.length === 0) return null;
  if (mode === 'count') return `${values.length}`;
  if (mode === 'filled') {
    const filled = values.filter((v) => !isCellEmpty(column.type, v)).length;
    return `${filled}/${values.length}`;
  }
  if (mode === 'checkedPercent') {
    const checked = values.filter((v) => v === true).length;
    const pct = Math.round((checked / values.length) * 100);
    return `${checked}/${values.length} (${pct}%)`;
  }

  if (column.type === 'date' && (mode === 'min' || mode === 'max')) {
    const dates = values.filter((v): v is string => typeof v === 'string' && v.length > 0).sort();
    if (dates.length === 0) return null;
    return mode === 'min' ? dates[0]! : dates[dates.length - 1]!;
  }

  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (nums.length === 0) return null;
  const sum = nums.reduce((acc, n) => acc + n, 0);
  if (column.type === 'rating') {
    if (mode === 'sum') return `★ ${formatNumberValue(sum, 'plain')}`;
    if (mode === 'avg') return `★ ${formatNumberValue(sum / nums.length, 'plain')}`;
    if (mode === 'min') return `★ ${formatNumberValue(Math.min(...nums), 'plain')}`;
    if (mode === 'max') return `★ ${formatNumberValue(Math.max(...nums), 'plain')}`;
    return null;
  }
  if (mode === 'sum') return formatNumberValue(sum, column.numberFormat);
  if (mode === 'avg') return formatNumberValue(sum / nums.length, column.numberFormat);
  if (mode === 'min') return formatNumberValue(Math.min(...nums), column.numberFormat);
  if (mode === 'max') return formatNumberValue(Math.max(...nums), column.numberFormat);
  return null;
}
