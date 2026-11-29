import type {
  CellValue,
  ColumnType,
  FilterOperator,
  NumberFormat,
  RollupMode,
  SelectOption,
  TableColumn,
  TagColor,
} from '../contracts/tables';
import { tagColors } from '../contracts/tables';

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
  }
}

export function formatNumberValue(num: number, format: NumberFormat = 'plain'): string {
  const rounded = Math.round(num * 100) / 100;
  if (format === 'currency') {
    return '¥' + rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  if (format === 'percent') {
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
      return typeof value === 'number' ? formatNumberValue(value, column.numberFormat) : '';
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

  if (column.type === 'number') {
    return (a as number) - (b as number);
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

  if (column?.type === 'number') {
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
  if (mode === 'sum') return formatNumberValue(sum, column.numberFormat);
  if (mode === 'avg') return formatNumberValue(sum / nums.length, column.numberFormat);
  if (mode === 'min') return formatNumberValue(Math.min(...nums), column.numberFormat);
  if (mode === 'max') return formatNumberValue(Math.max(...nums), column.numberFormat);
  return null;
}
