import { diffWordsWithSpace, structuredPatch } from 'diff';

export type DiffLineKind = 'context' | 'add' | 'del';

export interface WordSpan {
  text: string;
  changed: boolean;
}

export interface DiffContentLine {
  kind: DiffLineKind;
  hunkIndex: number;
  rawLineIndex: number;
  oldLine: number | null;
  newLine: number | null;
  text: string;
  noNewline?: boolean;
  wordSpans?: WordSpan[];
}

export interface DiffFoldRow {
  type: 'fold';
  foldId: string;
  hiddenCount: number;
  oldStart: number;
  newStart: number;
}

export interface DiffHunkHeaderRow {
  type: 'hunk';
  hunkIndex: number;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

export type InlineDiffRow =
  | DiffFoldRow
  | DiffHunkHeaderRow
  | ({ type: 'line' } & DiffContentLine);

export type SideBySideDiffRow =
  | DiffFoldRow
  | DiffHunkHeaderRow
  | {
      type: 'pair';
      hunkIndex: number;
      left: DiffContentLine | null;
      right: DiffContentLine | null;
    };

export interface DiffHunkMeta {
  hunkIndex: number;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  additions: number;
  deletions: number;
}

export interface GitFileDiffModel {
  additions: number;
  deletions: number;
  hunks: DiffHunkMeta[];
  inlineRows: InlineDiffRow[];
  sideBySideRows: SideBySideDiffRow[];
}

export interface BuildDiffOptions {
  contextLines?: number;
  ignoreWhitespace?: boolean;
  expandedFolds?: Readonly<Record<string, number | 'all'>>;
}

function splitContentLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n');
  if (parts.at(-1) === '') parts.pop();
  return parts;
}

function computeWordPair(oldLine: string, newLine: string): { oldSpans: WordSpan[]; newSpans: WordSpan[] } | undefined {
  if (oldLine.length + newLine.length > 2400) return undefined;
  const parts = diffWordsWithSpace(oldLine, newLine);
  const oldSpans: WordSpan[] = [];
  const newSpans: WordSpan[] = [];
  for (const part of parts) {
    if (!part.added) oldSpans.push({ text: part.value, changed: Boolean(part.removed) });
    if (!part.removed) newSpans.push({ text: part.value, changed: Boolean(part.added) });
  }
  return { oldSpans, newSpans };
}

/** GIT-R21, R22: constructs Inline & Side-by-Side rows, word-level spans, and expandable context folds. */
export function buildDiffModel(oldText: string, newText: string, options: BuildDiffOptions = {}): GitFileDiffModel {
  const contextLines = options.contextLines ?? 3;
  const ignoreWhitespace = options.ignoreWhitespace ?? false;
  const expandedFolds = options.expandedFolds ?? {};

  const oldAll = splitContentLines(oldText);
  const newAll = splitContentLines(newText);

  const patch = structuredPatch('a', 'b', oldText, newText, '', '', {
    context: contextLines,
    ignoreWhitespace,
  });

  const inlineRows: InlineDiffRow[] = [];
  const sideBySideRows: SideBySideDiffRow[] = [];
  const hunks: DiffHunkMeta[] = [];
  let additions = 0;
  let deletions = 0;

  const emitGap = (foldId: string, oldFrom: number, oldTo: number, newFrom: number) => {
    const total = oldTo - oldFrom + 1;
    if (total <= 0) return;
    const expandSetting = expandedFolds[foldId];
    const expandCount = expandSetting === 'all' ? total : Math.min(total, Math.max(0, expandSetting ?? 0));

    for (let i = 0; i < expandCount; i++) {
      const oldNo = oldFrom + i;
      const newNo = newFrom + i;
      const text = newAll[newNo - 1] ?? oldAll[oldNo - 1] ?? '';
      const line: DiffContentLine = {
        kind: 'context',
        hunkIndex: -1,
        rawLineIndex: -1,
        oldLine: oldNo,
        newLine: newNo,
        text,
      };
      inlineRows.push({ type: 'line', ...line });
      sideBySideRows.push({ type: 'pair', hunkIndex: -1, left: line, right: line });
    }

    const remaining = total - expandCount;
    if (remaining > 0) {
      const fold: DiffFoldRow = {
        type: 'fold',
        foldId,
        hiddenCount: remaining,
        oldStart: oldFrom + expandCount,
        newStart: newFrom + expandCount,
      };
      inlineRows.push(fold);
      sideBySideRows.push(fold);
    }
  };

  if (patch.hunks.length === 0) {
    return { additions: 0, deletions: 0, hunks: [], inlineRows: [], sideBySideRows: [] };
  }

  let prevOldEnd = 0;
  let prevNewEnd = 0;

  for (let hunkIndex = 0; hunkIndex < patch.hunks.length; hunkIndex++) {
    const h = patch.hunks[hunkIndex]!;
    if (h.oldLines > 0 && h.oldStart > prevOldEnd + 1) {
      emitGap(`fold-before-${hunkIndex}`, prevOldEnd + 1, h.oldStart - 1, prevNewEnd + 1);
    } else if (h.oldLines === 0 && h.newLines > 0 && h.newStart > prevNewEnd + 1 && oldAll.length >= h.oldStart + 1) {
      emitGap(`fold-before-${hunkIndex}`, prevOldEnd + 1, h.oldStart, prevNewEnd + 1);
    }

    const header = `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
    const headerRow: DiffHunkHeaderRow = {
      type: 'hunk',
      hunkIndex,
      header,
      oldStart: h.oldStart,
      oldLines: h.oldLines,
      newStart: h.newStart,
      newLines: h.newLines,
    };
    inlineRows.push(headerRow);
    sideBySideRows.push(headerRow);

    let curOld = h.oldStart;
    let curNew = h.newStart;
    let hunkAdds = 0;
    let hunkDels = 0;

    const parsed: DiffContentLine[] = [];
    for (let rawIdx = 0; rawIdx < h.lines.length; rawIdx++) {
      const raw = h.lines[rawIdx]!;
      if (raw.startsWith('\\')) {
        const last = parsed.at(-1);
        if (last) last.noNewline = true;
        continue;
      }
      const prefix = raw[0];
      const text = raw.slice(1);
      if (prefix === '-') {
        deletions++;
        hunkDels++;
        parsed.push({ kind: 'del', hunkIndex, rawLineIndex: rawIdx, oldLine: curOld++, newLine: null, text });
      } else if (prefix === '+') {
        additions++;
        hunkAdds++;
        parsed.push({ kind: 'add', hunkIndex, rawLineIndex: rawIdx, oldLine: null, newLine: curNew++, text });
      } else {
        parsed.push({ kind: 'context', hunkIndex, rawLineIndex: rawIdx, oldLine: curOld++, newLine: curNew++, text });
      }
    }

    // Group contiguous del/add runs to compute word diffs and side-by-side pairs
    let idx = 0;
    while (idx < parsed.length) {
      const item = parsed[idx]!;
      if (item.kind === 'context') {
        inlineRows.push({ type: 'line', ...item });
        sideBySideRows.push({ type: 'pair', hunkIndex, left: item, right: item });
        idx++;
        continue;
      }
      const dels: DiffContentLine[] = [];
      const adds: DiffContentLine[] = [];
      while (idx < parsed.length && parsed[idx]!.kind === 'del') {
        dels.push(parsed[idx]!);
        idx++;
      }
      while (idx < parsed.length && parsed[idx]!.kind === 'add') {
        adds.push(parsed[idx]!);
        idx++;
      }
      const pairCount = Math.min(dels.length, adds.length);
      for (let k = 0; k < pairCount; k++) {
        const pairSpans = computeWordPair(dels[k]!.text, adds[k]!.text);
        if (pairSpans) {
          dels[k]!.wordSpans = pairSpans.oldSpans;
          adds[k]!.wordSpans = pairSpans.newSpans;
        }
      }
      for (const d of dels) inlineRows.push({ type: 'line', ...d });
      for (const a of adds) inlineRows.push({ type: 'line', ...a });

      const maxRows = Math.max(dels.length, adds.length);
      for (let k = 0; k < maxRows; k++) {
        sideBySideRows.push({
          type: 'pair',
          hunkIndex,
          left: dels[k] ?? null,
          right: adds[k] ?? null,
        });
      }
    }

    hunks.push({
      hunkIndex,
      header,
      oldStart: h.oldStart,
      oldLines: h.oldLines,
      newStart: h.newStart,
      newLines: h.newLines,
      additions: hunkAdds,
      deletions: hunkDels,
    });

    prevOldEnd = h.oldLines === 0 ? h.oldStart : h.oldStart + h.oldLines - 1;
    prevNewEnd = h.newLines === 0 ? h.newStart : h.newStart + h.newLines - 1;
  }

  if (prevOldEnd < oldAll.length && prevNewEnd < newAll.length) {
    emitGap('fold-after-end', prevOldEnd + 1, oldAll.length, prevNewEnd + 1);
  }

  return { additions, deletions, hunks, inlineRows, sideBySideRows };
}

export type PatchApplyTarget = 'stage' | 'unstage' | 'discard';

/** GIT-R24: builds an exact unified patch for a single hunk (`ignoreWhitespace` is always false). */
export function buildHunkPatch(input: {
  oldPath: string;
  newPath: string;
  oldText: string;
  newText: string;
  hunkIndex: number;
  contextLines?: number;
}): string | null {
  const patch = structuredPatch(input.oldPath, input.newPath, input.oldText, input.newText, '', '', {
    context: input.contextLines ?? 3,
    ignoreWhitespace: false,
  });
  const h = patch.hunks[input.hunkIndex];
  if (!h) return null;
  const isNewFile = input.oldText.length === 0 && h.oldLines === 0;
  const isDeletedFile = input.newText.length === 0 && h.newLines === 0;
  const oldHeader = isNewFile ? '--- /dev/null' : `--- a/${input.oldPath}`;
  const newHeader = isDeletedFile ? '+++ /dev/null' : `+++ b/${input.newPath}`;
  const oldStart = isNewFile ? 0 : h.oldStart;
  const newStart = isDeletedFile ? 0 : h.newStart;
  return [
    oldHeader,
    newHeader,
    `@@ -${oldStart},${h.oldLines} +${newStart},${h.newLines} @@`,
    ...h.lines,
    '',
  ].join('\n');
}

/**
 * GIT-R25: builds a valid unified patch for an arbitrary subset of `-` (`selectedOldLines`) and `+` (`selectedNewLines`)
 * lines across one or more hunks. Always uses `ignoreWhitespace: false` so `git apply --unidiff-zero` matches the index.
 */
export function buildSelectedLinesPatch(input: {
  oldPath: string;
  newPath: string;
  oldText: string;
  newText: string;
  selectedOldLines: ReadonlySet<number>;
  selectedNewLines: ReadonlySet<number>;
  target: PatchApplyTarget;
  contextLines?: number;
}): string | null {
  if (input.selectedOldLines.size === 0 && input.selectedNewLines.size === 0) return null;
  const patch = structuredPatch(input.oldPath, input.newPath, input.oldText, input.newText, '', '', {
    context: input.contextLines ?? 3,
    ignoreWhitespace: false,
  });
  if (patch.hunks.length === 0) return null;

  const isForward = input.target === 'stage';
  const renderedHunks: string[] = [];
  let cumDelta = 0;
  let totalOldCount = 0;
  let totalNewCount = 0;

  for (const h of patch.hunks) {
    interface RawHunkEntry {
      prefix: ' ' | '-' | '+';
      text: string;
      oldLine: number | null;
      newLine: number | null;
      noNewline: boolean;
    }
    const entries: RawHunkEntry[] = [];
    let curOld = h.oldStart;
    let curNew = h.newStart;
    for (const raw of h.lines) {
      if (raw.startsWith('\\')) {
        const prev = entries.at(-1);
        if (prev) prev.noNewline = true;
        continue;
      }
      const p = raw[0] as ' ' | '-' | '+';
      const text = raw.slice(1);
      if (p === '-') entries.push({ prefix: '-', text, oldLine: curOld++, newLine: null, noNewline: false });
      else if (p === '+') entries.push({ prefix: '+', text, oldLine: null, newLine: curNew++, noNewline: false });
      else entries.push({ prefix: ' ', text, oldLine: curOld++, newLine: curNew++, noNewline: false });
    }

    const rawTransformed: { prefix: ' ' | '-' | '+'; text: string; noNewline: boolean }[] = [];
    let hasChange = false;

    const transformSingle = (entry: RawHunkEntry) => {
      if (entry.prefix === ' ') {
        rawTransformed.push({ prefix: ' ', text: entry.text, noNewline: entry.noNewline });
      } else if (isForward) {
        if (entry.prefix === '-') {
          if (entry.oldLine !== null && input.selectedOldLines.has(entry.oldLine)) {
            hasChange = true;
            rawTransformed.push({ prefix: '-', text: entry.text, noNewline: entry.noNewline });
          } else {
            rawTransformed.push({ prefix: ' ', text: entry.text, noNewline: entry.noNewline });
          }
        } else if (entry.newLine !== null && input.selectedNewLines.has(entry.newLine)) {
          hasChange = true;
          rawTransformed.push({ prefix: '+', text: entry.text, noNewline: entry.noNewline });
        }
      } else {
        if (entry.prefix === '+') {
          if (entry.newLine !== null && input.selectedNewLines.has(entry.newLine)) {
            hasChange = true;
            rawTransformed.push({ prefix: '+', text: entry.text, noNewline: entry.noNewline });
          } else {
            rawTransformed.push({ prefix: ' ', text: entry.text, noNewline: entry.noNewline });
          }
        } else if (entry.oldLine !== null && input.selectedOldLines.has(entry.oldLine)) {
          hasChange = true;
          rawTransformed.push({ prefix: '-', text: entry.text, noNewline: entry.noNewline });
        }
      }
    };

    // Pair contiguous '-' and '+' blocks row-by-row so in-place line replacements stay at their exact row offset.
    let eIdx = 0;
    while (eIdx < entries.length) {
      if (entries[eIdx]!.prefix === ' ') {
        transformSingle(entries[eIdx]!);
        eIdx++;
        continue;
      }
      const dels: RawHunkEntry[] = [];
      const adds: RawHunkEntry[] = [];
      while (eIdx < entries.length && entries[eIdx]!.prefix === '-') dels.push(entries[eIdx++]!);
      while (eIdx < entries.length && entries[eIdx]!.prefix === '+') adds.push(entries[eIdx++]!);
      const maxLen = Math.max(dels.length, adds.length);
      for (let k = 0; k < maxLen; k++) {
        if (dels[k]) transformSingle(dels[k]!);
        if (adds[k]) transformSingle(adds[k]!);
      }
    }

    // Canonicalize contiguous change blocks between context lines so '-' precedes '+' within each sub-block.
    const outEntries: { prefix: ' ' | '-' | '+'; text: string; noNewline: boolean }[] = [];
    let rIdx = 0;
    while (rIdx < rawTransformed.length) {
      if (rawTransformed[rIdx]!.prefix === ' ') {
        outEntries.push(rawTransformed[rIdx++]!);
        continue;
      }
      const subDels: typeof outEntries = [];
      const subAdds: typeof outEntries = [];
      while (rIdx < rawTransformed.length && rawTransformed[rIdx]!.prefix !== ' ') {
        const cur = rawTransformed[rIdx++]!;
        if (cur.prefix === '-') subDels.push(cur);
        else subAdds.push(cur);
      }
      outEntries.push(...subDels, ...subAdds);
    }

    if (!hasChange) continue;

    let outOldLines = 0;
    let outNewLines = 0;
    const outLines: string[] = [];
    for (let i = 0; i < outEntries.length; i++) {
      const item = outEntries[i]!;
      if (item.prefix === ' ' || item.prefix === '-') outOldLines++;
      if (item.prefix === ' ' || item.prefix === '+') outNewLines++;
      outLines.push(`${item.prefix}${item.text}`);
      if (item.noNewline) {
        const isLast = i === outEntries.length - 1;
        if (item.prefix !== ' ' || isLast) {
          outLines.push('\\ No newline at end of file');
        }
      }
    }

    totalOldCount += outOldLines;
    totalNewCount += outNewLines;

    let outOldStart: number;
    let outNewStart: number;
    if (isForward) {
      outOldStart = outOldLines === 0 && input.oldText.length === 0 ? 0 : h.oldStart;
      outNewStart = outNewLines === 0 && input.newText.length === 0 ? 0 : (outOldStart === 0 ? 1 : h.oldStart + cumDelta);
    } else {
      outNewStart = outNewLines === 0 && input.newText.length === 0 ? 0 : h.newStart;
      outOldStart = outOldLines === 0 && input.oldText.length === 0 ? 0 : Math.max(1, h.newStart - cumDelta);
    }
    cumDelta += outNewLines - outOldLines;

    renderedHunks.push(`@@ -${outOldStart},${outOldLines} +${outNewStart},${outNewLines} @@`, ...outLines);
  }

  if (renderedHunks.length === 0) return null;

  const isNewFile = input.oldText.length === 0 && totalOldCount === 0;
  const isDeletedFile = input.newText.length === 0 && totalNewCount === 0;
  const oldHeader = isNewFile ? '--- /dev/null' : `--- a/${input.oldPath}`;
  const newHeader = isDeletedFile ? '+++ /dev/null' : `+++ b/${input.newPath}`;

  return [oldHeader, newHeader, ...renderedHunks, ''].join('\n');
}

export type CodeTokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type';
export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

const COMMON_KEYWORDS = new Set([
  'import', 'export', 'from', 'default', 'as', 'const', 'let', 'var', 'function', 'return',
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'finally', 'throw', 'new', 'typeof', 'instanceof', 'in', 'of', 'void', 'delete', 'await',
  'async', 'yield', 'class', 'extends', 'implements', 'interface', 'type', 'enum', 'namespace',
  'public', 'private', 'protected', 'readonly', 'static', 'true', 'false', 'null', 'undefined',
  'def', 'elif', 'lambda', 'pass', 'with', 'None', 'True', 'False', 'self',
  'fn', 'pub', 'mut', 'impl', 'struct', 'trait', 'match', 'use', 'mod', 'crate', 'where',
  'func', 'package', 'defer', 'go', 'chan', 'select', 'range', 'fallthrough',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'JOIN', 'LEFT', 'RIGHT',
  'INNER', 'ON', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'CREATE', 'TABLE', 'ALTER', 'DROP', 'AND', 'OR', 'NOT',
  'then', 'fi', 'esac', 'done',
]);

const HASH_COMMENT_EXTS = new Set(['py', 'sh', 'bash', 'zsh', 'yml', 'yaml', 'toml', 'rb', 'conf', 'env']);
const SQL_EXTS = new Set(['sql']);

function detectExt(filePath: string): string {
  const base = filePath.split('/').pop() ?? filePath;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : base.toLowerCase();
}

/** GIT-R22: zero-dependency single-line lexical tokenizer for readable Diff & Merge views. */
export function tokenizeCodeLine(line: string, filePath = ''): CodeToken[] {
  if (!line || line.length > 1000) return line ? [{ kind: 'plain', text: line }] : [];
  const ext = detectExt(filePath);
  if (ext === 'md' || ext === 'txt') {
    if (/^\s*#{1,6}\s/.test(line)) return [{ kind: 'keyword', text: line }];
    return [{ kind: 'plain', text: line }];
  }

  const tokens: CodeToken[] = [];
  const push = (kind: CodeTokenKind, text: string) => {
    if (!text) return;
    const prev = tokens.at(-1);
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };

  const hashComment = HASH_COMMENT_EXTS.has(ext);
  const sqlComment = SQL_EXTS.has(ext);
  const slashComment = !hashComment;

  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    const next = line[i + 1];

    // Single-line comments
    if (slashComment && ch === '/' && next === '/') {
      push('comment', line.slice(i));
      break;
    }
    if (slashComment && ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) {
        push('comment', line.slice(i));
        break;
      }
      push('comment', line.slice(i, end + 2));
      i = end + 2;
      continue;
    }
    if (hashComment && ch === '#') {
      push('comment', line.slice(i));
      break;
    }
    if (sqlComment && ch === '-' && next === '-') {
      push('comment', line.slice(i));
      break;
    }

    // String literals
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j++;
          break;
        }
        j++;
      }
      push('string', line.slice(i, j));
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(line[i - 1]!))) {
      let j = i + 1;
      while (j < line.length && /[0-9a-fA-FxXoObB_.]/.test(line[j]!)) j++;
      push('number', line.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers / keywords / PascalCase types
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_$]/.test(line[j]!)) j++;
      const word = line.slice(i, j);
      if (COMMON_KEYWORDS.has(word)) push('keyword', word);
      else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word)) push('type', word);
      else push('plain', word);
      i = j;
      continue;
    }

    push('plain', ch);
    i++;
  }

  return tokens;
}
