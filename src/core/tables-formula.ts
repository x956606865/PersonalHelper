import type { TableColumn, TableRow } from '../contracts/tables';

export type FormulaResult =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'ref'; name: string }
  | { kind: 'ident'; name: string }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' }
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'comma' };

type ExprNode =
  | { kind: 'num'; value: number }
  | { kind: 'ref'; name: string }
  | { kind: 'unary'; op: '+' | '-'; arg: ExprNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: ExprNode; right: ExprNode }
  | { kind: 'call'; fn: string; args: ExprNode[] };

const SUPPORTED_FUNCTIONS = new Set([
  'round',
  'min',
  'max',
  'abs',
  'ifempty',
  'daysuntil',
  '剩余天数',
  'daysbetween',
  '天数差',
]);

export function localTodayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseIsoUtcDays(iso: string): number | null {
  const trimmed = iso.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m! - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return Math.floor(dt.getTime() / 86_400_000);
}

/**
 * Rewrites `{OldName}` references inside formula expressions when a column is renamed.
 */
export function rewriteFormulaColumnRename(expr: string, oldName: string, newName: string): string {
  const prev = oldName.trim().toLowerCase();
  const next = newName.trim();
  if (!expr || !prev || !next || prev === next.toLowerCase()) return expr;
  return expr.replace(/\{([^{}]+)\}/g, (full, inner: string) => {
    return inner.trim().toLowerCase() === prev ? `{${next}}` : full;
  });
}

function tokenizeFormula(input: string): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '{') {
      const close = input.indexOf('}', i + 1);
      if (close < 0) return { ok: false, error: '公式中缺少右花括号 `}`。' };
      const name = input.slice(i + 1, close).trim();
      if (!name) return { ok: false, error: '字段引用 `{}` 不能为空。' };
      tokens.push({ kind: 'ref', name });
      i = close + 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' });
      i += 1;
      continue;
    }
    if (ch === ',' || ch === '，') {
      tokens.push({ kind: 'comma' });
      i += 1;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ kind: 'op', op: ch });
      i += 1;
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(input[i + 1] ?? ''))) {
      let end = i + 1;
      while (end < input.length && /[\d.]/.test(input[end]!)) end += 1;
      const rawNum = input.slice(i, end);
      const parsed = Number(rawNum);
      if (!Number.isFinite(parsed)) return { ok: false, error: `无效数字「${rawNum}」。` };
      tokens.push({ kind: 'num', value: parsed });
      i = end;
      continue;
    }
    if (/[\p{L}_]/u.test(ch)) {
      let end = i + 1;
      while (end < input.length && /[\p{L}\p{N}_]/u.test(input[end]!)) end += 1;
      tokens.push({ kind: 'ident', name: input.slice(i, end) });
      i = end;
      continue;
    }
    return { ok: false, error: `不支持的字符「${ch}」。` };
  }
  return { ok: true, tokens };
}

function parseFormulaAst(input: string): { ok: true; ast: ExprNode } | { ok: false; error: string } {
  const tokRes = tokenizeFormula(input);
  if (!tokRes.ok) return tokRes;
  const { tokens } = tokRes;
  if (tokens.length === 0) return { ok: false, error: '公式不能为空。' };

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpr = (): ExprNode => parseAddSub();

  const parseAddSub = (): ExprNode => {
    let node = parseMulDiv();
    while (true) {
      const next = peek();
      if (next?.kind === 'op' && (next.op === '+' || next.op === '-')) {
        consume();
        const right = parseMulDiv();
        node = { kind: 'binary', op: next.op, left: node, right };
      } else {
        break;
      }
    }
    return node;
  };

  const parseMulDiv = (): ExprNode => {
    let node = parseUnary();
    while (true) {
      const next = peek();
      if (next?.kind === 'op' && (next.op === '*' || next.op === '/')) {
        consume();
        const right = parseUnary();
        node = { kind: 'binary', op: next.op, left: node, right };
      } else {
        break;
      }
    }
    return node;
  };

  const parseUnary = (): ExprNode => {
    const next = peek();
    if (next?.kind === 'op' && (next.op === '+' || next.op === '-')) {
      consume();
      return { kind: 'unary', op: next.op, arg: parseUnary() };
    }
    return parsePrimary();
  };

  const parsePrimary = (): ExprNode => {
    const tok = consume();
    if (!tok) throw new Error('公式末尾不完整。');
    if (tok.kind === 'num') return { kind: 'num', value: tok.value };
    if (tok.kind === 'ref') return { kind: 'ref', name: tok.name };
    if (tok.kind === 'lparen') {
      const inner = parseExpr();
      const close = consume();
      if (close?.kind !== 'rparen') throw new Error('括号未闭合，缺少 `)`。');
      return inner;
    }
    if (tok.kind === 'ident') {
      const fnLower = tok.name.toLowerCase();
      if (!SUPPORTED_FUNCTIONS.has(fnLower)) {
        throw new Error(`未知函数「${tok.name}」（如需引用列请使用 {${tok.name}}）。`);
      }
      if (consume()?.kind !== 'lparen') {
        throw new Error(`函数「${tok.name}」后需紧跟 \`(\`。`);
      }
      const args: ExprNode[] = [];
      if (peek()?.kind !== 'rparen') {
        args.push(parseExpr());
        while (peek()?.kind === 'comma') {
          consume();
          args.push(parseExpr());
        }
      }
      if (consume()?.kind !== 'rparen') {
        throw new Error(`函数「${tok.name}」参数列表缺少 \`)\`。`);
      }
      return { kind: 'call', fn: fnLower, args };
    }
    throw new Error('公式语法错误，请检查运算符或括号位置。');
  };

  try {
    const ast = parseExpr();
    if (pos < tokens.length) {
      return { ok: false, error: '公式包含多余的尾部内容，请检查运算符或括号。' };
    }
    return { ok: true, ast };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '公式语法错误。' };
  }
}

function findColumnByRef(name: string, columns: readonly TableColumn[]): TableColumn | undefined {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  return columns.find((c) => c.name.trim().toLowerCase() === lower || c.id === trimmed);
}

export function validateFormulaSyntax(
  expr: string,
  columns: readonly TableColumn[],
  selfColumnId?: string,
): { ok: true } | { ok: false; error: string } {
  const trimmed = expr.trim();
  if (!trimmed) return { ok: true };
  const parsed = parseFormulaAst(trimmed);
  if (!parsed.ok) return parsed;

  const checkNode = (node: ExprNode): string | null => {
    switch (node.kind) {
      case 'num':
        return null;
      case 'ref': {
        const col = findColumnByRef(node.name, columns);
        if (!col) return `找不到字段「${node.name}」。`;
        if (selfColumnId && col.id === selfColumnId) return `公式不能直接引用自身字段「${col.name}」。`;
        return null;
      }
      case 'unary':
        return checkNode(node.arg);
      case 'binary':
        return checkNode(node.left) ?? checkNode(node.right);
      case 'call': {
        if ((node.fn === 'daysuntil' || node.fn === '剩余天数') && node.args.length !== 1) {
          return 'daysUntil({日期列}) 需要且仅需要 1 个日期字段参数。';
        }
        if ((node.fn === 'daysbetween' || node.fn === '天数差') && node.args.length !== 2) {
          return 'daysBetween({开始日期}, {结束日期}) 需要 2 个日期字段参数。';
        }
        if (node.args.length === 0) return `函数「${node.fn}」至少需要 1 个参数。`;
        for (const a of node.args) {
          const err = checkNode(a);
          if (err) return err;
        }
        return null;
      }
    }
  };

  const refErr = checkNode(parsed.ast);
  if (refErr) return { ok: false, error: refErr };
  return { ok: true };
}

/**
 * Pure, zero-eval recursive-descent evaluator for same-row arithmetic and date-diff formulas (TABLE-R25).
 */
export function evaluateFormulaForRow(
  expr: string,
  row: TableRow,
  columns: readonly TableColumn[],
  opts?: { todayIso?: string; visited?: ReadonlySet<string> },
): FormulaResult {
  const trimmed = expr.trim();
  if (!trimmed) return { ok: true, value: null };

  const parsed = parseFormulaAst(trimmed);
  if (!parsed.ok) return parsed;

  const visited = opts?.visited ?? new Set<string>();
  const todayIso = opts?.todayIso ?? localTodayIso();
  const todayDays = parseIsoUtcDays(todayIso) ?? Math.floor(Date.now() / 86_400_000);

  let sawRef = false;
  let sawFilledRef = false;

  const readDateDaysFromNode = (node: ExprNode): number | null => {
    if (node.kind !== 'ref') throw new Error('日期函数参数请传入 `{日期列名}`。');
    const col = findColumnByRef(node.name, columns);
    if (!col) throw new Error(`未知字段「${node.name}」。`);
    sawRef = true;
    const raw = row.cells[col.id];
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const days = parseIsoUtcDays(raw);
    if (days === null) return null;
    sawFilledRef = true;
    return days;
  };

  const evalNode = (node: ExprNode): number | null => {
    switch (node.kind) {
      case 'num':
        return node.value;
      case 'ref': {
        const col = findColumnByRef(node.name, columns);
        if (!col) throw new Error(`未知字段「${node.name}」。`);
        sawRef = true;
        if (col.type === 'formula') {
          if (visited.has(col.id)) throw new Error('公式存在循环引用。');
          const nextVisited = new Set(visited);
          nextVisited.add(col.id);
          const sub = evaluateFormulaForRow(col.formula ?? '', row, columns, {
            todayIso,
            visited: nextVisited,
          });
          if (!sub.ok) throw new Error(sub.error);
          if (sub.value !== null) {
            sawFilledRef = true;
            return sub.value;
          }
          return 0;
        }
        const raw = row.cells[col.id];
        if (col.type === 'number' || col.type === 'rating') {
          if (typeof raw === 'number' && Number.isFinite(raw)) {
            sawFilledRef = true;
            return raw;
          }
          return 0;
        }
        if (col.type === 'checkbox') {
          if (raw === true) {
            sawFilledRef = true;
            return 1;
          }
          return 0;
        }
        if (col.type === 'multiSelect' && Array.isArray(raw) && raw.length > 0) {
          sawFilledRef = true;
          return raw.length;
        }
        return 0;
      }
      case 'unary': {
        const v = evalNode(node.arg);
        if (v === null) return null;
        return node.op === '-' ? -v : v;
      }
      case 'binary': {
        const left = evalNode(node.left);
        const right = evalNode(node.right);
        if (left === null || right === null) return null;
        if (node.op === '+') return left + right;
        if (node.op === '-') return left - right;
        if (node.op === '*') return left * right;
        if (right === 0) return null;
        const quotient = left / right;
        return Number.isFinite(quotient) ? quotient : null;
      }
      case 'call': {
        if (node.fn === 'daysuntil' || node.fn === '剩余天数') {
          if (node.args.length !== 1) throw new Error('daysUntil 需要 1 个日期字段参数。');
          const targetDays = readDateDaysFromNode(node.args[0]!);
          return targetDays === null ? null : targetDays - todayDays;
        }
        if (node.fn === 'daysbetween' || node.fn === '天数差') {
          if (node.args.length !== 2) throw new Error('daysBetween 需要 2 个日期字段参数。');
          const startDays = readDateDaysFromNode(node.args[0]!);
          const endDays = readDateDaysFromNode(node.args[1]!);
          return startDays === null || endDays === null ? null : endDays - startDays;
        }
        if (node.fn === 'ifempty') {
          if (node.args.length !== 2) throw new Error('ifEmpty 需要 2 个参数。');
          const prevRef = sawRef;
          const prevFilled = sawFilledRef;
          sawRef = false;
          sawFilledRef = false;
          const primary = evalNode(node.args[0]!);
          const arg0SawRef = sawRef;
          const arg0SawFilledRef = sawFilledRef;
          sawRef = prevRef || arg0SawRef;
          sawFilledRef = prevFilled || arg0SawFilledRef;
          if (primary !== null && (!arg0SawRef || arg0SawFilledRef)) {
            return primary;
          }
          const fallback = evalNode(node.args[1]!);
          if (fallback !== null) sawFilledRef = true;
          return fallback;
        }
        if (node.fn === 'round') {
          if (node.args.length < 1 || node.args.length > 2) throw new Error('round 需要 1～2 个参数。');
          const val = evalNode(node.args[0]!);
          if (val === null) return null;
          const digitsRaw = node.args[1] ? evalNode(node.args[1]) : 0;
          const digits = Math.max(0, Math.min(6, Math.trunc(digitsRaw ?? 0)));
          const factor = 10 ** digits;
          return Math.round(val * factor) / factor;
        }
        if (node.fn === 'abs') {
          if (node.args.length !== 1) throw new Error('abs 需要 1 个参数。');
          const val = evalNode(node.args[0]!);
          return val === null ? null : Math.abs(val);
        }
        if (node.fn === 'min' || node.fn === 'max') {
          if (node.args.length === 0) throw new Error(`${node.fn} 至少需要 1 个参数。`);
          const vals = node.args.map(evalNode).filter((v): v is number => v !== null && Number.isFinite(v));
          if (vals.length === 0) return null;
          return node.fn === 'min' ? Math.min(...vals) : Math.max(...vals);
        }
        throw new Error(`未知函数「${node.fn}」。`);
      }
    }
  };

  try {
    const rawResult = evalNode(parsed.ast);
    if (rawResult === null || !Number.isFinite(rawResult)) return { ok: true, value: null };
    if (sawRef && !sawFilledRef) return { ok: true, value: null };
    return { ok: true, value: rawResult };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '公式计算错误。' };
  }
}
