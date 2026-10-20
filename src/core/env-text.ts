import { envKeySchema, envTextSchema } from '../contracts/env';
import type { EnvDiagnostic } from '../contracts/env';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';

export interface EnvAssignment {
  id: string; key: string; rawValue: string; start: number; end: number;
  keyStart: number; keyEnd: number; valueStart: number; valueEnd: number; line: number;
}
export interface EnvDocument {
  text: string; bom: boolean; newline: '\n' | '\r\n'; assignments: EnvAssignment[]; diagnostics: EnvDiagnostic[];
}
export type EnvTextEdit = { kind: 'append'; key: string; rawValue: string }
  | { kind: 'update'; occurrenceId: string; key: string; rawValue: string }
  | { kind: 'delete'; occurrenceId: string };
export const envInvalid = <T>(field: string, message: string): Result<T> => ({
  ok: false, error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field, message }] },
});

/** Offsets are UTF-16 source offsets. IDs belong to exactly this text, not a persisted config. */
export function parseEnvText(text: string): EnvDocument {
  const doc: EnvDocument = { text, bom: text.startsWith('\uFEFF'), newline: /\r?\n/.exec(text)?.[0] === '\r\n' ? '\r\n' : '\n',
    assignments: [], diagnostics: [] };
  let fingerprint = 144066263297769815596495629667062367629n;
  for (let i = 0; i < text.length; i++) fingerprint = BigInt.asUintN(128, (fingerprint ^ BigInt(text.charCodeAt(i))) * 309485009821345068724781371n);
  const idPrefix = fingerprint.toString(16);
  let pos = doc.bom ? 1 : 0;
  let line = 1;
  const assignedKeys = new Set<string>();
  const diagnostic = (start: number, end: number, message: string, severity: EnvDiagnostic['severity'] = 'error', atLine = line) =>
    doc.diagnostics.push({ severity, start, end, message, line: atLine });
  if (!envTextSchema.safeParse(text).success) diagnostic(0, text.length, '文本必须是有效 Unicode，且不含 NUL。');
  while (pos < text.length) {
    const start = pos;
    const firstEnd = text.indexOf('\n', start);
    const lineEnd = firstEnd < 0 ? text.length : firstEnd + 1;
    const first = text.slice(start, lineEnd);
    if (/^[ \t]*(?:#.*)?(?:\r?\n)?$/.test(first)) { pos = lineEnd; line++; continue; }
    const match = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*/.exec(first);
    if (!match) { diagnostic(start, lineEnd, '此行不在支持的 dotenv 语法范围内。'); pos = lineEnd; line++; continue; }
    const key = match[1]!;
    const keyStart = start + match[0].indexOf(key, match[0].trimStart().startsWith('export ') || match[0].trimStart().startsWith('export\t') ? match[0].indexOf('export') + 6 : 0);
    const valueStart = start + match[0].length;
    let valueEnd: number;
    let end = lineEnd;
    const quote = text[valueStart];
    let invalid = false;
    if (quote === '"' || quote === "'") {
      let cursor = valueStart + 1;
      while (cursor < text.length && text[cursor] !== quote) cursor++;
      if (cursor === text.length) {
        diagnostic(start, text.length, '引号未闭合。'); pos = text.length; continue;
      }
      valueEnd = cursor + 1;
      const finalLf = text.indexOf('\n', valueEnd);
      end = finalLf < 0 ? text.length : finalLf + 1;
      if (text[cursor - 1] === '\\' || !/^[ \t]*(?:#.*)?(?:\r?\n)?$/.test(text.slice(valueEnd, end))) invalid = true;
    } else {
      const rawLineEnd = firstEnd < 0 ? text.length : firstEnd - (text[firstEnd - 1] === '\r' ? 1 : 0);
      const relativeHash = text.slice(valueStart, rawLineEnd).indexOf('#');
      const hash = relativeHash < 0 ? -1 : valueStart + relativeHash;
      valueEnd = hash >= 0 && hash < rawLineEnd ? hash : rawLineEnd;
      while (valueEnd > valueStart && /[ \t]/.test(text[valueEnd - 1]!)) valueEnd--;
    }
    const rawValue = text.slice(valueStart, valueEnd);
    if (rawValue.includes('`') || (!quote?.match(/['"]/) && /['"]/.test(rawValue))) invalid = true;
    if (invalid) diagnostic(start, end, '不支持此值写法；请保留原文或修正语法。');
    else {
      if (assignedKeys.has(key)) diagnostic(start, end, '重复变量；合并时使用本配置最后一次赋值。', 'warning');
      assignedKeys.add(key);
      doc.assignments.push({ id: `${idPrefix}:${start}`, key, rawValue, start, end, keyStart,
        keyEnd: keyStart + key.length, valueStart, valueEnd, line });
    }
    line += (text.slice(start, end).match(/\n/g) ?? []).length;
    pos = end;
  }
  return doc;
}

export function editEnvText(text: string, edit: EnvTextEdit): Result<string> {
  const doc = parseEnvText(text);
  if (doc.diagnostics.some(d => d.severity === 'error')) return envInvalid('text', '先修正原文语法，再使用表格编辑。');
  if (edit.kind !== 'delete') {
    if (!envKeySchema.safeParse(edit.key).success) return envInvalid('key', '变量名不合法。');
    const check = parseEnvText(`${edit.key}=${edit.rawValue}`);
    if (check.diagnostics.length || check.assignments.length !== 1 || check.assignments[0]?.rawValue !== edit.rawValue)
      return envInvalid('rawValue', '请输入一个完整的原始值写法。');
  }
  if (edit.kind === 'append') {
    const separator = text.length > (doc.bom ? 1 : 0) && !text.endsWith('\n') ? doc.newline : '';
    return success(`${text}${separator}${edit.key}=${edit.rawValue}${doc.newline}`);
  }
  const entry = doc.assignments.find(a => a.id === edit.occurrenceId);
  if (!entry) return envInvalid('occurrenceId', '文档已改变，请重新读取表格。');
  if (edit.kind === 'delete') return success(text.slice(0, entry.start) + text.slice(entry.end));
  return success(text.slice(0, entry.keyStart) + edit.key + text.slice(entry.keyEnd, entry.valueStart)
    + edit.rawValue + text.slice(entry.valueEnd));
}
