import { diffArrays, diffWordsWithSpace, structuredPatch } from 'diff';
import type { GitFileStatus } from '../contracts/git';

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
  /** GIT-R36: true when `filterFormattingNoise` is enabled and this +/- line has zero semantic token changes. */
  formattingNoise?: boolean;
}

export interface DiffFoldRow {
  type: 'fold';
  foldId: string;
  hiddenCount: number;
  oldStart: number;
  newStart: number;
}

export interface DiffFormattingFoldRow {
  type: 'formatting-fold';
  foldId: string;
  hunkIndex: number;
  header: string;
  additions: number;
  deletions: number;
}

export interface DiffHunkHeaderRow {
  type: 'hunk';
  hunkIndex: number;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  formattingOnly?: boolean;
}

export type InlineDiffRow =
  | DiffFoldRow
  | DiffFormattingFoldRow
  | DiffHunkHeaderRow
  | ({ type: 'line' } & DiffContentLine);

export type SideBySideDiffRow =
  | DiffFoldRow
  | DiffFormattingFoldRow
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
  formattingOnly?: boolean;
}

export interface GitFileDiffModel {
  additions: number;
  deletions: number;
  formattingOnlyFile: boolean;
  hiddenFormattingHunkCount: number;
  hunks: DiffHunkMeta[];
  inlineRows: InlineDiffRow[];
  sideBySideRows: SideBySideDiffRow[];
}

export interface BuildDiffOptions {
  contextLines?: number;
  ignoreWhitespace?: boolean;
  /** GIT-R36: folds pure-formatting hunks and dims reformatted lines around real semantic edits. */
  filterFormattingNoise?: boolean;
  filePath?: string;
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

/* ---------------- GIT-R36: Token-Stream Semantic Diff & Formatting-Noise Analysis ---------------- */

export interface SemanticToken {
  kind: 'word' | 'string' | 'comment' | 'op' | 'punct' | 'line';
  raw: string;
  canonical: string;
  line: number;
  endLine: number;
  colStart: number;
  colEnd: number;
}

type SemanticProfile = 'js-like' | 'css' | 'brace' | 'indent' | 'markdown' | 'exact';

const JS_LIKE_EXTS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts']);
const JSX_EXTS = new Set(['tsx', 'jsx']);
const CSS_EXTS = new Set(['css', 'scss', 'less']);
const BRACE_SAFE_EXTS = new Set(['json', 'jsonc', 'rs', 'go', 'java', 'cs', 'sql', 'graphql', 'gql', 'proto']);
const GO_NON_SEMI_KEYWORDS = new Set([
  'case', 'chan', 'const', 'default', 'defer', 'else', 'for', 'func', 'go', 'goto',
  'if', 'import', 'interface', 'map', 'package', 'range', 'select', 'struct', 'switch', 'type', 'var',
]);
const INDENT_SENSITIVE_EXTS = new Set(['py', 'yml', 'yaml', 'sh', 'bash', 'zsh']);
const MARKDOWN_EXTS = new Set(['md', 'mdx']);
const ASI_RESTRICTED_WORDS = new Set(['return', 'throw', 'break', 'continue', 'yield']);
const ASI_HAZARD_STARTS = new Set(['(', '[', '`', '+', '-', '/', '.']);
const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'throw', 'case', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof', 'new', 'await', 'yield', 'else', 'do',
]);
const CONTROL_HEADER_KEYWORDS = new Set(['if', 'while', 'for', 'with', 'catch']);
const CSS_NO_SPACE_NEIGHBORS = new Set(['{', '}', ';', ',']);
const MULTI_CHAR_OPS = [
  '===', '!==', '>>>', '...', '=>', '<=', '>=', '==', '!=', '&&', '||', '??', '?.',
  '++', '--', '+=', '-=', '*=', '/=', '**', '<<', '>>', '::', '->',
];

function getSemanticProfile(ext: string): SemanticProfile {
  if (JS_LIKE_EXTS.has(ext)) return 'js-like';
  if (CSS_EXTS.has(ext)) return 'css';
  if (BRACE_SAFE_EXTS.has(ext)) return 'brace';
  if (INDENT_SENSITIVE_EXTS.has(ext)) return 'indent';
  if (MARKDOWN_EXTS.has(ext)) return 'markdown';
  return 'exact';
}

function tryScanJsRegexLiteral(text: string, slashIndex: number): number {
  let j = slashIndex + 1;
  let inCharClass = false;
  let closedAt = -1;
  while (j < text.length) {
    const c = text[j]!;
    if (c === '\n' || c === '\r') return -1;
    if (c === '\\') {
      if (j + 1 >= text.length || text[j + 1] === '\n' || text[j + 1] === '\r') return -1;
      j += 2;
      continue;
    }
    if (c === '[') {
      inCharClass = true;
      j++;
      continue;
    }
    if (c === ']' && inCharClass) {
      inCharClass = false;
      j++;
      continue;
    }
    if (c === '/' && !inCharClass) {
      closedAt = j;
      break;
    }
    j++;
  }
  if (closedAt <= slashIndex) return -1;
  let k = closedAt + 1;
  while (k < text.length && /[A-Za-z]/.test(text[k]!)) {
    if (!/[dgimsuvy]/.test(text[k]!)) return -1;
    k++;
  }
  if (k < text.length && /[0-9_$]/.test(text[k]!)) return -1;
  return k;
}

function normalizeJsStringValue(quote: string, inner: string): string {
  // Unescape quote-specific escapes (`\'`, `\"`, `` \` ``) while keeping `\n`, `\t`, `\\` intact
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\' && i + 1 < inner.length) {
      const next = inner[i + 1]!;
      if (next === quote && (next === "'" || next === '"' || next === '`')) {
        out += next;
        i++;
        continue;
      }
      out += inner[i]! + next;
      i++;
      continue;
    }
    out += inner[i]!;
  }
  return out;
}

function stripUnescapedLineTrailingSpace(line: string): string {
  let end = line.length;
  while (end > 0) {
    const ch = line[end - 1]!;
    if (ch !== ' ' && ch !== '\t') break;
    let backslashes = 0;
    while (end - 1 - backslashes > 0 && line[end - 2 - backslashes] === '\\') {
      backslashes++;
    }
    if (backslashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

const JSX_EXPR_PREFIX_KEYWORDS = new Set([
  'return',
  'default',
  'yield',
  'await',
  'throw',
  'case',
  'void',
  'typeof',
  'delete',
  'in',
  'of',
  'instanceof',
  'as',
  'satisfies',
]);

const JSX_EXPR_PREFIX_OPS = new Set([
  '=',
  '=>',
  '(',
  '[',
  '{',
  '?',
  ':',
  ',',
  '&&',
  '||',
  '??',
  '!',
  '+',
  '-',
  '~',
  ';',
]);

function cleanJsxLiteralText(rawText: string): string {
  const lines = rawText.split('\n');
  if (lines.length === 1) return lines[0]!;
  const cleaned: string[] = [];
  for (let k = 0; k < lines.length; k++) {
    let piece = lines[k]!;
    if (k > 0) piece = piece.replace(/^[ \t]+/, '');
    if (k < lines.length - 1) piece = piece.replace(/[ \t]+$/, '');
    if (piece.length > 0) cleaned.push(piece);
  }
  return cleaned.join(' ');
}

/** Verifies whether `<` at `ltIdx` starts a syntactically valid JSX opening tag (`<Tag ...>` / `<Tag ... />` / `<>`). */
function probeJsxOpenTag(text: string, ltIdx: number): { tagName: string } | null {
  if (text[ltIdx + 1] === '>') {
    return text.indexOf('</>', ltIdx + 2) >= 0 ? { tagName: '' } : null;
  }
  const tagMatch = /^([A-Za-z_$][\w$.:-]*)/.exec(text.slice(ltIdx + 1));
  if (!tagMatch) return null;
  const tagName = tagMatch[1]!;
  let k = ltIdx + 1 + tagName.length;
  let braceDepth = 0;

  while (k < text.length) {
    const c = text[k]!;
    if (c === '/' && text[k + 1] === '/') {
      const nl = text.indexOf('\n', k + 2);
      if (nl < 0) return null;
      k = nl + 1;
      continue;
    }
    if (c === '/' && text[k + 1] === '*') {
      const endCmt = text.indexOf('*/', k + 2);
      if (endCmt < 0) return null;
      k = endCmt + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      let q = k + 1;
      while (q < text.length) {
        // #1: JSX quoted attributes (`braceDepth === 0 && c !== '\`'`) follow HTML/JSX spec where `\` is literal (never escapes quotes)!
        if ((braceDepth > 0 || c === '`') && text[q] === '\\') {
          q += 2;
          continue;
        }
        // #1: JSX `JSXStringLiteral` (`title="line1\nline2"`) legally spans newlines inside `<Tag ...>` attributes!
        if (text[q] === c) break;
        q++;
      }
      if (q >= text.length) return null;
      k = q + 1;
      continue;
    }
    if (c === '{') {
      braceDepth++;
      k++;
      continue;
    }
    if (c === '}') {
      if (braceDepth <= 0) return null;
      braceDepth--;
      k++;
      continue;
    }
    if (braceDepth === 0) {
      if (c === '/' && text[k + 1] === '>') return { tagName };
      if (c === '>') {
        // Non-self-closing `<Tag ...>` must have a matching `</Tag` closing tag in the file (rejects TS `<T>(x: T) => ...`!)
        return text.indexOf(`</${tagName}`, k + 1) >= 0 ? { tagName } : null;
      }
      if (c === ',' || c === ';' || c === '(' || c === ')' || c === '[' || c === ']' || c === '<') {
        return null;
      }
    }
    k++;
  }
  return null;
}

/** Tokenizes source text into semantic tokens with exact 1-based line & 0-based column coordinates. */
export function lexSemanticTokens(text: string, filePath = ''): SemanticToken[] {
  const ext = detectExt(filePath);
  const profile = getSemanticProfile(ext);
  const normalized = text.replace(/\r\n/g, '\n');

  if (profile === 'exact' || profile === 'markdown' || profile === 'indent') {
    const lines = normalized.split('\n');
    const out: SemanticToken[] = [];
    for (let idx = 0; idx < lines.length; idx++) {
      const rawLine = lines[idx]!;
      let canonLine = rawLine;
      if (profile === 'indent') {
        canonLine = stripUnescapedLineTrailingSpace(rawLine);
      } else if (profile === 'markdown') {
        // Preserve 2+ trailing spaces (CommonMark hard line break) and backslash-escaped spaces while trimming a single unescaped space/tab
        const trimmedOne = stripUnescapedLineTrailingSpace(rawLine);
        canonLine = rawLine.length - trimmedOne.length >= 2 ? rawLine : trimmedOne;
      }
      out.push({
        kind: 'line',
        raw: rawLine,
        canonical: `line:${canonLine}`,
        line: idx + 1,
        endLine: idx + 1,
        colStart: 0,
        colEnd: rawLine.length,
      });
    }
    return out;
  }

  const mayContainJsx =
    profile === 'js-like' &&
    (JSX_EXTS.has(ext) ||
      ((ext === 'js' || ext === 'mjs' || ext === 'cjs') && (normalized.includes('</') || normalized.includes('/>'))));
  type LexJsxFrame =
    | { kind: 'openTag'; tag: string }
    | { kind: 'tag'; tag: string }
    | { kind: 'expr'; braceDepth: number }
    | { kind: 'closeTag'; tag: string };
  const lexJsxStack: LexJsxFrame[] = [];
  let jsxAmbiguous = false;

  const rawTokens: SemanticToken[] = [];
  const sqlComment = SQL_EXTS.has(ext);
  const parenConditionStack: boolean[] = [];
  let lastClosedParenWasControl = false;
  let lastNonComment: SemanticToken | undefined;
  let prevBeforeLastNonComment: SemanticToken | undefined;
  const pushRaw = (tok: SemanticToken) => {
    rawTokens.push(tok);
    if (tok.kind !== 'comment') {
      if (tok.raw === '(') {
        parenConditionStack.push(Boolean(lastNonComment?.kind === 'word' && CONTROL_HEADER_KEYWORDS.has(lastNonComment.raw)));
        lastClosedParenWasControl = false;
      } else if (tok.raw === ')') {
        lastClosedParenWasControl = parenConditionStack.pop() ?? false;
      } else {
        lastClosedParenWasControl = false;
      }
      prevBeforeLastNonComment = lastNonComment;
      lastNonComment = tok;
    }
  };
  let i = 0;
  let line = 1;
  let lineStartOffset = 0;

  while (i < normalized.length) {
    const ch = normalized[i]!;

    // #1: Inside JSX element children (`<Tag>...JSXText...</Tag>`), scan the entire JSX text node up to `<` or `{`
    // as literal JSX text rather than JS tokens (preserving `&copy;`, `[one,]`, `"Settings"`, `'hello'`, etc.)!
    const topJsxLex = mayContainJsx ? lexJsxStack.at(-1) : undefined;
    if (topJsxLex?.kind === 'tag' && ch !== '<' && ch !== '{') {
      let j = i;
      let endLine = line;
      let endLineOffset = lineStartOffset;
      let firstVisibleLine = 0;
      let firstVisibleCol = 0;
      let lastVisibleLine = 0;
      let lastVisibleColEnd = 0;
      let curLine = line;
      let curLineOffset = lineStartOffset;

      while (j < normalized.length && normalized[j] !== '<' && normalized[j] !== '{') {
        const jc = normalized[j]!;
        if (jc === '\n') {
          curLine++;
          endLine = curLine;
          curLineOffset = j + 1;
          endLineOffset = curLineOffset;
        } else if (jc !== ' ' && jc !== '\t' && jc !== '\r') {
          if (firstVisibleLine === 0) {
            firstVisibleLine = curLine;
            firstVisibleCol = j - curLineOffset;
          }
          lastVisibleLine = curLine;
          lastVisibleColEnd = j + 1 - curLineOffset;
        }
        j++;
      }

      const rawJsxText = normalized.slice(i, j);
      const inPreformatted = lexJsxStack.some(
        (f) => f.kind === 'tag' && (f.tag === 'pre' || f.tag === 'code' || f.tag === 'textarea'),
      );
      if (inPreformatted) {
        pushRaw({
          kind: 'string',
          raw: rawJsxText,
          canonical: `jsxraw:${rawJsxText}`,
          line,
          endLine,
          colStart: i - lineStartOffset,
          colEnd: endLine === line ? j - lineStartOffset : j - endLineOffset,
        });
      } else {
        const cleaned = cleanJsxLiteralText(rawJsxText);
        if (cleaned.length > 0) {
          pushRaw({
            kind: 'string',
            raw: rawJsxText,
            canonical: `jsxtxt:${cleaned}`,
            line: firstVisibleLine || line,
            endLine: lastVisibleLine || endLine,
            colStart: firstVisibleLine ? firstVisibleCol : i - lineStartOffset,
            colEnd: lastVisibleLine ? lastVisibleColEnd : endLine === line ? j - lineStartOffset : j - endLineOffset,
          });
        }
      }
      line = endLine;
      lineStartOffset = endLineOffset;
      i = j;
      continue;
    }
    if (ch === '\n') {
      line++;
      i++;
      lineStartOffset = i;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }

    const startLine = line;
    const colStart = i - lineStartOffset;
    const next = normalized[i + 1];

    // Single-line `//` or SQL `--` comment
    if ((ch === '/' && next === '/') || (sqlComment && ch === '-' && next === '-')) {
      const nl = normalized.indexOf('\n', i + 2);
      const end = nl < 0 ? normalized.length : nl;
      const raw = normalized.slice(i, end);
      pushRaw({
        kind: 'comment',
        raw,
        canonical: `cmt:${raw.trim()}`,
        line: startLine,
        endLine: startLine,
        colStart,
        colEnd: end - lineStartOffset,
      });
      i = end;
      continue;
    }

    // Block comment `/* ... */`
    if (ch === '/' && next === '*') {
      let j = i + 2;
      let endLine = startLine;
      let endLineOffset = lineStartOffset;
      while (j < normalized.length && !(normalized[j] === '*' && normalized[j + 1] === '/')) {
        if (normalized[j] === '\n') {
          endLine++;
          endLineOffset = j + 1;
        }
        j++;
      }
      const end = j < normalized.length ? j + 2 : normalized.length;
      const raw = normalized.slice(i, end);
      const canon = raw
        .split('\n')
        .map((s) => s.trim())
        .join('\n');
      pushRaw({
        kind: 'comment',
        raw,
        canonical: `bcmt:${canon}`,
        line: startLine,
        endLine,
        colStart,
        colEnd: endLine === startLine ? end - lineStartOffset : end - endLineOffset,
      });
      line = endLine;
      lineStartOffset = endLineOffset;
      i = end;
      continue;
    }

    // JS/TS RegExp literals (`/pattern/flags`): interior whitespace is always pattern-significant
    if (profile === 'js-like' && ch === '/' && topJsxLex?.kind !== 'openTag' && topJsxLex?.kind !== 'closeTag') {
      const canStartRegex = (() => {
        if (!lastNonComment) return true;
        if (lastNonComment.kind === 'word') return REGEX_PREFIX_KEYWORDS.has(lastNonComment.raw);
        if (lastNonComment.kind === 'string') return false;
        if (lastNonComment.raw === ')') return lastClosedParenWasControl;
        if (lastNonComment.raw === ']' || lastNonComment.raw === '++' || lastNonComment.raw === '--') return false;
        if (lastNonComment.raw === '!') {
          const prev = prevBeforeLastNonComment;
          const isPostfixNonNull = Boolean(
            prev &&
              ((prev.kind === 'word' && !REGEX_PREFIX_KEYWORDS.has(prev.raw)) ||
                prev.kind === 'string' ||
                prev.raw === ')' ||
                prev.raw === ']'),
          );
          return !isPostfixNonNull;
        }
        return true;
      })();
      if (canStartRegex) {
        const regexEnd = tryScanJsRegexLiteral(normalized, i);
        if (regexEnd > i) {
          const raw = normalized.slice(i, regexEnd);
          pushRaw({
            kind: 'string',
            raw,
            canonical: `re:${raw}`,
            line: startLine,
            endLine: startLine,
            colStart,
            colEnd: regexEnd - lineStartOffset,
          });
          i = regexEnd;
          continue;
        }
      }
    }

    // String / char / template literals (including multiline JSX attribute string literals #1!)
    if (ch === '"' || ch === "'" || ch === '`') {
      const inJsxAttrString = mayContainJsx && topJsxLex?.kind === 'openTag' && (ch === '"' || ch === "'");
      let j = i + 1;
      let endLine = startLine;
      let endLineOffset = lineStartOffset;
      let closed = false;
      while (j < normalized.length) {
        if (!inJsxAttrString && normalized[j] === '\\') {
          if (normalized[j + 1] === '\n') {
            endLine++;
            endLineOffset = j + 2;
          }
          j += 2;
          continue;
        }
        if (normalized[j] === '\n') {
          // Single/double quotes in JS cannot span an unescaped newline, EXCEPT JSX attribute strings (`<p title="a\nb">`)!
          if (profile === 'js-like' && ch !== '`' && !inJsxAttrString) {
            break;
          }
          endLine++;
          endLineOffset = j + 1;
        }
        if (normalized[j] === ch) {
          j++;
          closed = true;
          break;
        }
        j++;
      }
      if (!closed && profile === 'js-like' && ch !== '`') {
        if (inJsxAttrString) jsxAmbiguous = true;
        pushRaw({
          kind: 'punct',
          raw: ch,
          canonical: `p:${ch}`,
          line: startLine,
          endLine: startLine,
          colStart,
          colEnd: colStart + 1,
        });
        i++;
        continue;
      }
      const raw = normalized.slice(i, j);
      const inner = raw.length >= 2 && raw.endsWith(ch) ? raw.slice(1, -1) : raw.slice(1);
      // Only canonicalize single- vs double-quoted string literals (`'x'` <-> `"x"`); template literals (`\`x\``) are distinct AST nodes!
      const canonical = inJsxAttrString
        ? `str:${inner}`
        : profile === 'js-like' && (ch === '"' || ch === "'") && endLine === startLine
          ? `str:${normalizeJsStringValue(ch, inner)}`
          : `str:${ch}:${inner}`;
      pushRaw({
        kind: 'string',
        raw,
        canonical,
        line: startLine,
        endLine,
        colStart,
        colEnd: endLine === startLine ? j - lineStartOffset : j - endLineOffset,
      });
      line = endLine;
      lineStartOffset = endLineOffset;
      i = j;
      continue;
    }

    // Identifiers & numbers
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i + 1;
      while (j < normalized.length && /[A-Za-z0-9_$.]/.test(normalized[j]!)) {
        // Stop before `.` if this started as an identifier rather than a numeric literal
        if (normalized[j] === '.' && !/[0-9]/.test(ch)) break;
        j++;
      }
      const raw = normalized.slice(i, j);
      pushRaw({
        kind: 'word',
        raw,
        canonical: `w:${raw}`,
        line: startLine,
        endLine: startLine,
        colStart,
        colEnd: j - lineStartOffset,
      });
      i = j;
      continue;
    }

    // JSX tag delimiters (`<Tag`, `/>`, `>`, `</Tag>`, `{`, `}`) when `mayContainJsx` is active (#1)
    if (mayContainJsx) {
      if (topJsxLex?.kind === 'closeTag' && ch === '>') {
        const expectedCloseTag = topJsxLex.tag;
        lexJsxStack.pop();
        const matchingOpen = lexJsxStack.at(-1);
        if (matchingOpen?.kind === 'tag' && matchingOpen.tag === expectedCloseTag) {
          lexJsxStack.pop();
        } else {
          jsxAmbiguous = true;
        }
        pushRaw({
          kind: 'punct',
          raw: '>',
          canonical: 'p:>',
          line: startLine,
          endLine: startLine,
          colStart,
          colEnd: colStart + 1,
        });
        i++;
        continue;
      }
      if (topJsxLex?.kind === 'openTag') {
        if (ch === '/' && next === '>') {
          lexJsxStack.pop();
          pushRaw({
            kind: 'punct',
            raw: '/',
            canonical: 'p:/',
            line: startLine,
            endLine: startLine,
            colStart,
            colEnd: colStart + 1,
          });
          pushRaw({
            kind: 'punct',
            raw: '>',
            canonical: 'p:>',
            line: startLine,
            endLine: startLine,
            colStart: colStart + 1,
            colEnd: colStart + 2,
          });
          i += 2;
          continue;
        }
        if (ch === '>') {
          lexJsxStack[lexJsxStack.length - 1] = { kind: 'tag', tag: topJsxLex.tag };
          pushRaw({
            kind: 'punct',
            raw: '>',
            canonical: 'p:>',
            line: startLine,
            endLine: startLine,
            colStart,
            colEnd: colStart + 1,
          });
          i++;
          continue;
        }
        if (ch === '{') {
          lexJsxStack.push({ kind: 'expr', braceDepth: 1 });
        }
      } else if (ch === '<' && next !== '=' && next !== '<') {
        const closeTagMatch = /^\s*\/\s*([A-Za-z_$][\w$.:-]*)?\s*>/.exec(normalized.slice(i + 1));
        if (closeTagMatch) {
          lexJsxStack.push({ kind: 'closeTag', tag: closeTagMatch[1] ?? '' });
          pushRaw({
            kind: 'punct',
            raw: '<',
            canonical: 'p:<',
            line: startLine,
            endLine: startLine,
            colStart,
            colEnd: colStart + 1,
          });
          i++;
          continue;
        }
        const canOpenJsx =
          topJsxLex?.kind === 'tag' ||
          !lastNonComment ||
          JSX_EXPR_PREFIX_OPS.has(lastNonComment.raw) ||
          (lastNonComment.kind === 'word' && JSX_EXPR_PREFIX_KEYWORDS.has(lastNonComment.raw));
        if (canOpenJsx) {
          const probed = probeJsxOpenTag(normalized, i);
          if (probed) {
            lexJsxStack.push({ kind: 'openTag', tag: probed.tagName });
            pushRaw({
              kind: 'punct',
              raw: '<',
              canonical: 'p:<',
              line: startLine,
              endLine: startLine,
              colStart,
              colEnd: colStart + 1,
            });
            i++;
            continue;
          }
        }
      } else if (topJsxLex?.kind === 'tag' && ch === '{') {
        lexJsxStack.push({ kind: 'expr', braceDepth: 1 });
      } else if (topJsxLex?.kind === 'expr') {
        if (ch === '{') topJsxLex.braceDepth++;
        else if (ch === '}') {
          topJsxLex.braceDepth--;
          if (topJsxLex.braceDepth <= 0) lexJsxStack.pop();
        }
      }
    }

    // Multi-char operators
    const matchedOp = MULTI_CHAR_OPS.find((op) => normalized.startsWith(op, i));
    if (matchedOp) {
      pushRaw({
        kind: 'op',
        raw: matchedOp,
        canonical: `op:${matchedOp}`,
        line: startLine,
        endLine: startLine,
        colStart,
        colEnd: colStart + matchedOp.length,
      });
      i += matchedOp.length;
      continue;
    }

    // Single-char punctuation / operator
    pushRaw({
      kind: 'punct',
      raw: ch,
      canonical: `p:${ch}`,
      line: startLine,
      endLine: startLine,
      colStart,
      colEnd: colStart + 1,
    });
    i++;
  }

  if (mayContainJsx && (jsxAmbiguous || lexJsxStack.length > 0)) {
    // #1: If JSX tag structure could not be reliably balanced, mark every line as raw-exact so it exits formatting-only candidates!
    const exactLines = normalized.split('\n');
    return exactLines.map((rawLine, idx) => ({
      kind: 'line',
      raw: rawLine,
      canonical: `jsx-unreliable:${idx + 1}:${rawLine}`,
      line: idx + 1,
      endLine: idx + 1,
      colStart: 0,
      colEnd: rawLine.length,
    }));
  }

  if (profile === 'css') {
    const cssOut: SemanticToken[] = [];
    for (let idx = 0; idx < rawTokens.length; idx++) {
      const tok = rawTokens[idx]!;
      const prev = rawTokens[idx - 1];
      if (
        prev &&
        tok.kind !== 'comment' &&
        prev.kind !== 'comment' &&
        !CSS_NO_SPACE_NEIGHBORS.has(prev.raw) &&
        !CSS_NO_SPACE_NEIGHBORS.has(tok.raw) &&
        (tok.line > prev.endLine || tok.colStart > prev.colEnd)
      ) {
        cssOut.push({
          kind: 'punct',
          raw: ' ',
          canonical: 'ws',
          line: prev.endLine,
          endLine: prev.endLine,
          colStart: prev.colEnd,
          colEnd: tok.line === prev.endLine ? tok.colStart : prev.colEnd,
        });
      }
      cssOut.push(tok);
    }
    return cssOut;
  }

  if (ext === 'go') {
    // #1: Apply Go's lexical semicolon insertion rule (`switch option()\n{` inserts `;` after `)` -> `switch option(); true {`)!
    const goOut: SemanticToken[] = [];
    for (let idx = 0; idx < rawTokens.length; idx++) {
      const tok = rawTokens[idx]!;
      goOut.push(tok);
      if (tok.kind === 'comment') continue;
      let nextReal: SemanticToken | undefined;
      for (let k = idx + 1; k < rawTokens.length; k++) {
        if (rawTokens[k]!.kind !== 'comment') {
          nextReal = rawTokens[k];
          break;
        }
      }
      if (!nextReal || nextReal.line > tok.endLine) {
        const insertsSemi =
          tok.kind === 'string' ||
          tok.raw === '++' ||
          tok.raw === '--' ||
          tok.raw === ')' ||
          tok.raw === ']' ||
          tok.raw === '}' ||
          (tok.kind === 'word' && !GO_NON_SEMI_KEYWORDS.has(tok.raw));
        if (insertsSemi && nextReal?.raw !== ';') {
          goOut.push({
            kind: 'punct',
            raw: ';',
            canonical: 'p:;',
            line: tok.endLine,
            endLine: tok.endLine,
            colStart: tok.colEnd,
            colEnd: tok.colEnd,
          });
        }
      }
    }
    return goOut;
  }

  if (profile !== 'js-like' && ext !== 'jsonc') {
    return rawTokens;
  }

  // Normalize JS/TS/JSONC formatting-only punctuation (safe ASI semicolons, trailing commas, single-arg arrow parens)
  const filtered: SemanticToken[] = [];
  const parenStack: ('(' | 'control(' | '{' | '[')[] = [];
  let prevWasRestrictedAsi = false;
  let prevClosedControlHeader = false;
  let prevNonCommentRaw: SemanticToken | undefined;

  const nextNonComment = (fromIdx: number): SemanticToken | undefined => {
    for (let k = fromIdx; k < rawTokens.length; k++) {
      if (rawTokens[k]!.kind !== 'comment') return rawTokens[k];
    }
    return undefined;
  };

  for (let idx = 0; idx < rawTokens.length; idx++) {
    const tok = rawTokens[idx]!;

    // `(ident) =>` -> `ident =>` in JS/TS
    if (
      profile === 'js-like' &&
      tok.raw === '(' &&
      rawTokens[idx + 1]?.kind === 'word' &&
      rawTokens[idx + 2]?.raw === ')' &&
      rawTokens[idx + 3]?.raw === '=>'
    ) {
      prevWasRestrictedAsi = false;
      prevClosedControlHeader = false;
      filtered.push(rawTokens[idx + 1]!, rawTokens[idx + 3]!);
      prevNonCommentRaw = rawTokens[idx + 3]!;
      idx += 3;
      continue;
    }

    let closedParenKind: '(' | 'control(' | '{' | '[' | undefined;
    if (tok.raw === '(') {
      const isControl =
        Boolean(prevNonCommentRaw?.kind === 'word' && CONTROL_HEADER_KEYWORDS.has(prevNonCommentRaw.raw));
      parenStack.push(isControl ? 'control(' : '(');
    } else if (tok.raw === '{' || tok.raw === '[') {
      parenStack.push(tok.raw);
    } else if (tok.raw === ')' || tok.raw === '}' || tok.raw === ']') {
      closedParenKind = parenStack.pop();
    }

    // Trailing comma before `)`, `]`, or `}` — EXCEPT JS sparse array elisions (`[,]`, `[a,,]`)
    if (tok.raw === ',') {
      const nxt = nextNonComment(idx + 1);
      if (nxt && (nxt.raw === ')' || nxt.raw === ']' || nxt.raw === '}')) {
        const isSparseArrayHole =
          nxt.raw === ']' && (!prevNonCommentRaw || prevNonCommentRaw.raw === '[' || prevNonCommentRaw.raw === ',');
        if (!isSparseArrayHole) {
          prevClosedControlHeader = false;
          prevNonCommentRaw = tok;
          continue;
        }
      }
    }

    // Optional statement-ending semicolon — NEVER drop an EmptyStatement (`if (x);`, `while (x);`, `else;`, `{ ; }`, `;;`)
    const topParen = parenStack.at(-1);
    if (profile === 'js-like' && tok.raw === ';' && topParen !== '(' && topParen !== 'control(') {
      const isEmptyStatement =
        !prevNonCommentRaw ||
        prevClosedControlHeader ||
        prevNonCommentRaw.raw === ';' ||
        prevNonCommentRaw.raw === '{' ||
        prevNonCommentRaw.raw === ':' ||
        (prevNonCommentRaw.kind === 'word' && (prevNonCommentRaw.raw === 'else' || prevNonCommentRaw.raw === 'do'));
      if (!isEmptyStatement) {
        if (prevWasRestrictedAsi) {
          prevWasRestrictedAsi = false;
          prevClosedControlHeader = false;
          prevNonCommentRaw = tok;
          continue;
        }
        const nxt = nextNonComment(idx + 1);
        if (!nxt || nxt.raw === '}' || (nxt.line > tok.endLine && !ASI_HAZARD_STARTS.has(nxt.raw[0]!))) {
          prevClosedControlHeader = false;
          prevNonCommentRaw = tok;
          continue;
        }
      }
    }

    // ECMAScript `[no LineTerminator here]` before postfix `++` / `--` and after `async`
    let emittedTok = tok;
    if (profile === 'js-like') {
      if (tok.raw === '++' || tok.raw === '--') {
        const canBePostfix =
          Boolean(
            prevNonCommentRaw &&
              tok.line === prevNonCommentRaw.endLine &&
              ((prevNonCommentRaw.kind === 'word' &&
                !REGEX_PREFIX_KEYWORDS.has(prevNonCommentRaw.raw) &&
                !CONTROL_HEADER_KEYWORDS.has(prevNonCommentRaw.raw)) ||
                prevNonCommentRaw.raw === ')' ||
                prevNonCommentRaw.raw === ']'),
          );
        emittedTok = {
          ...tok,
          canonical: canBePostfix ? `op:post${tok.raw}` : `op:pre${tok.raw}`,
        };
      } else if (
        prevNonCommentRaw?.kind === 'word' &&
        prevNonCommentRaw.raw === 'async' &&
        tok.line > prevNonCommentRaw.endLine
      ) {
        filtered.push({
          kind: 'punct',
          raw: '\n',
          canonical: 'asi:async-nl',
          line: prevNonCommentRaw.endLine,
          endLine: tok.line,
          colStart: prevNonCommentRaw.colEnd,
          colEnd: tok.colStart,
        });
      }
    }

    if (tok.kind !== 'comment') {
      prevWasRestrictedAsi = false;
      prevClosedControlHeader = tok.raw === ')' && closedParenKind === 'control(';
      prevNonCommentRaw = tok;
    }
    filtered.push(emittedTok);

    // Restricted JS productions (`return`, `throw`, `break`, `continue`, `yield`) where a newline acts as `;`
    if (profile === 'js-like' && tok.kind === 'word' && ASI_RESTRICTED_WORDS.has(tok.raw)) {
      const nxt = nextNonComment(idx + 1);
      if (!nxt || nxt.raw === ';' || nxt.raw === '}' || nxt.line > tok.endLine) {
        filtered.push({
          kind: 'punct',
          raw: ';',
          canonical: 'asi:end',
          line: tok.endLine,
          endLine: tok.endLine,
          colStart: tok.colEnd,
          colEnd: tok.colEnd,
        });
        prevWasRestrictedAsi = nxt?.raw === ';';
      }
    }
  }

  return filtered;
}

interface SemanticDiffAnalysis {
  isFormattingOnly: boolean;
  oldChangedLines: Set<number>;
  newChangedLines: Set<number>;
  oldColsByLine: Map<number, [number, number][]>;
  newColsByLine: Map<number, [number, number][]>;
}

const MAX_SEMANTIC_CHARS = 262_144;
const MAX_SEMANTIC_TOKENS = 16_000;

function tokensCanonicallyMatch(left: readonly SemanticToken[], right: readonly SemanticToken[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i]!.canonical !== right[i]!.canonical) return false;
  }
  return true;
}

const SHELL_EXTS = new Set(['sh', 'bash', 'zsh']);
const YAML_EXTS = new Set(['yaml', 'yml']);
const YAML_BLOCK_SCALAR_RE = /(?:^|[:?,-](?:[ \t]+(?:&[^\s]+|![^\s]*))*[ \t]*)[|>][0-9+-]*[ \t]*(?:#.*)?$/m;

function hasYamlMultilineOrWhitespaceLineHazard(text: string): boolean {
  if (YAML_BLOCK_SCALAR_RE.test(text) || hasMultilineQuotedLiteral(text, '#')) return true;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let prevWasScalarOpener = false;
  let prevIndent = -1;
  for (const rawLine of lines) {
    if (/^[ \t]+$/.test(rawLine)) return true; // Whitespace-only line inside YAML multiline/block scalar alters folded newlines
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    if (prevWasScalarOpener && indent > prevIndent && !/^(?:-[ \t]|[^:#\s][^:#]*:[ \t]|[^:#\s][^:#]*:$)/.test(trimmed)) {
      return true;
    }
    // Detect `key:` or `key: &anchor` / `key: !tag` or plain scalar line that may continue onto subsequent indented lines
    prevWasScalarOpener = true;
    prevIndent = indent;
  }
  return false;
}

function hasMultilineQuotedLiteral(text: string, allowCommentsChar: '#' | null): boolean {
  let quote: "'" | '"' | '`' | null = null;
  let atWordStart = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote === null) {
      if (allowCommentsChar === '#' && ch === '#' && atWordStart) {
        const nl = text.indexOf('\n', i + 1);
        if (nl < 0) break;
        i = nl;
        atWordStart = true;
        continue;
      }
      if (ch === '\\') {
        i++;
        atWordStart = false;
        continue;
      }
      if (ch === "'" || ch === '"' || (allowCommentsChar === '#' && ch === '`')) {
        quote = ch;
        atWordStart = false;
        continue;
      }
      atWordStart = ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t' || ch === ';' || ch === '|' || ch === '&' || ch === '(';
    } else {
      if (ch === '\n' || ch === '\r') return true;
      if (quote === "'") {
        if (ch === "'") quote = null;
      } else {
        if (ch === '\\') {
          if (text[i + 1] === '\n' || text[i + 1] === '\r') return true;
          i++;
          continue;
        }
        if (ch === quote) quote = null;
      }
    }
  }
  return false;
}

function isSafeForFormattingClassification(oldText: string, newText: string, filePath: string): boolean {
  const ext = detectExt(filePath);
  const profile = getSemanticProfile(ext);
  if (profile === 'exact') return false;
  if (profile === 'indent') {
    if (/('''|"""|<<-?\s*['"]?[A-Za-z_])/.test(oldText) || /('''|"""|<<-?\s*['"]?[A-Za-z_])/.test(newText)) {
      return false;
    }
    if (YAML_EXTS.has(ext)) {
      if (hasYamlMultilineOrWhitespaceLineHazard(oldText) || hasYamlMultilineOrWhitespaceLineHazard(newText)) {
        return false;
      }
    }
    if (SHELL_EXTS.has(ext)) {
      if (hasMultilineQuotedLiteral(oldText, '#') || hasMultilineQuotedLiteral(newText, '#')) {
        return false;
      }
    }
  }
  return true;
}

function analyzeSemanticDiff(oldText: string, newText: string, filePath: string): SemanticDiffAnalysis | null {
  if (oldText === newText) {
    return {
      isFormattingOnly: false,
      oldChangedLines: new Set(),
      newChangedLines: new Set(),
      oldColsByLine: new Map(),
      newColsByLine: new Map(),
    };
  }
  if (oldText.length + newText.length > MAX_SEMANTIC_CHARS) return null;
  if (!isSafeForFormattingClassification(oldText, newText, filePath)) return null;

  const oldTokens = lexSemanticTokens(oldText, filePath);
  const newTokens = lexSemanticTokens(newText, filePath);
  if (tokensCanonicallyMatch(oldTokens, newTokens)) {
    return {
      isFormattingOnly: true,
      oldChangedLines: new Set(),
      newChangedLines: new Set(),
      oldColsByLine: new Map(),
      newColsByLine: new Map(),
    };
  }
  if (oldTokens.length + newTokens.length > MAX_SEMANTIC_TOKENS) return null;

  const parts = diffArrays(oldTokens, newTokens, {
    comparator: (left, right) => left.canonical === right.canonical,
    maxEditLength: MAX_DIFF_EDIT_LENGTH,
  });
  if (!parts) return null;

  const oldChangedLines = new Set<number>();
  const newChangedLines = new Set<number>();
  const oldColsByLine = new Map<number, [number, number][]>();
  const newColsByLine = new Map<number, [number, number][]>();

  const recordToken = (
    tok: SemanticToken,
    lineSet: Set<number>,
    colMap: Map<number, [number, number][]>,
  ) => {
    for (let ln = tok.line; ln <= tok.endLine; ln++) {
      lineSet.add(ln);
    }
    if (tok.line === tok.endLine && tok.colEnd > tok.colStart) {
      let arr = colMap.get(tok.line);
      if (!arr) {
        arr = [];
        colMap.set(tok.line, arr);
      }
      arr.push([tok.colStart, tok.colEnd]);
    }
  };

  for (const part of parts) {
    if (part.removed) {
      for (const tok of part.value) recordToken(tok, oldChangedLines, oldColsByLine);
    } else if (part.added) {
      for (const tok of part.value) recordToken(tok, newChangedLines, newColsByLine);
    }
  }

  return {
    isFormattingOnly: oldChangedLines.size === 0 && newChangedLines.size === 0,
    oldChangedLines,
    newChangedLines,
    oldColsByLine,
    newColsByLine,
  };
}

/** GIT-R36: returns true in O(N) when `oldText` and `newText` differ solely in formatting/whitespace/style tokens. */
export function isFormattingOnlyChange(oldText: string, newText: string, filePath = ''): boolean {
  if (oldText === newText) return false;
  if (oldText.length + newText.length > MAX_SEMANTIC_CHARS) return false;
  if (!isSafeForFormattingClassification(oldText, newText, filePath)) return false;
  const oldTokens = lexSemanticTokens(oldText, filePath);
  const newTokens = lexSemanticTokens(newText, filePath);
  return tokensCanonicallyMatch(oldTokens, newTokens);
}

function buildSpansFromRanges(lineText: string, ranges: [number, number][] | undefined): WordSpan[] | undefined {
  if (!ranges || ranges.length === 0 || !lineText) return undefined;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: WordSpan[] = [];
  let cursor = 0;
  for (const [rawStart, rawEnd] of sorted) {
    const start = Math.max(cursor, Math.min(lineText.length, rawStart));
    const end = Math.max(start, Math.min(lineText.length, rawEnd));
    if (start > cursor) {
      out.push({ text: lineText.slice(cursor, start), changed: false });
    }
    if (end > start) {
      out.push({ text: lineText.slice(start, end), changed: true });
    }
    cursor = end;
  }
  if (cursor < lineText.length) {
    out.push({ text: lineText.slice(cursor), changed: false });
  }
  return out;
}

const MAX_DIFF_EDIT_LENGTH = 1200;
const MAX_WORD_DIFF_BLOCK_PAIRS = 120;
const MAX_WORD_DIFF_TOTAL_PAIRS = 250;

interface StructuredHunkLike {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

function splitRawPatchLines(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text.length === 0) return { lines: [], trailingNewline: false };
  const trailingNewline = text.endsWith('\n');
  const parts = text.split('\n');
  if (trailingNewline) parts.pop();
  return { lines: parts, trailingNewline };
}

function computeStructuredHunks(
  oldText: string,
  newText: string,
  options: { context: number; ignoreWhitespace: boolean },
): StructuredHunkLike[] {
  const patch = structuredPatch('a', 'b', oldText, newText, '', '', {
    context: options.context,
    ignoreWhitespace: options.ignoreWhitespace,
    maxEditLength: MAX_DIFF_EDIT_LENGTH,
  });
  if (patch) return patch.hunks;

  // Fast O(N) prefix/suffix fallback when Myers edit distance exceeds interactive budget — preserves exact `\r` bytes
  const oldSplit = splitRawPatchLines(oldText);
  const newSplit = splitRawPatchLines(newText);
  const oldAll = oldSplit.lines;
  const newAll = newSplit.lines;
  const oldTrailingNl = oldText.length === 0 || oldSplit.trailingNewline;
  const newTrailingNl = newText.length === 0 || newSplit.trailingNewline;
  const eqLine = (a: string, b: string) => (options.ignoreWhitespace ? a.trim() === b.trim() : a === b);

  let prefixLen = 0;
  const minLen = Math.min(oldAll.length, newAll.length);
  while (prefixLen < minLen && eqLine(oldAll[prefixLen]!, newAll[prefixLen]!)) {
    if (
      !options.ignoreWhitespace &&
      prefixLen === oldAll.length - 1 &&
      prefixLen === newAll.length - 1 &&
      oldTrailingNl !== newTrailingNl
    ) {
      break;
    }
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < oldAll.length - prefixLen &&
    suffixLen < newAll.length - prefixLen &&
    eqLine(oldAll[oldAll.length - 1 - suffixLen]!, newAll[newAll.length - 1 - suffixLen]!)
  ) {
    if (!options.ignoreWhitespace && suffixLen === 0 && oldTrailingNl !== newTrailingNl) {
      break;
    }
    suffixLen++;
  }

  if (prefixLen === oldAll.length && prefixLen === newAll.length && (options.ignoreWhitespace || oldTrailingNl === newTrailingNl)) {
    return [];
  }

  const ctxBefore = Math.min(options.context, prefixLen);
  const ctxAfter = Math.min(options.context, suffixLen);
  const oldChangeEnd = oldAll.length - suffixLen;
  const newChangeEnd = newAll.length - suffixLen;
  const lines: string[] = [];

  for (let k = prefixLen - ctxBefore; k < prefixLen; k++) {
    lines.push(` ${oldAll[k]!}`);
  }
  for (let k = prefixLen; k < oldChangeEnd; k++) {
    lines.push(`-${oldAll[k]!}`);
    if (k === oldAll.length - 1 && !oldTrailingNl) {
      lines.push('\\ No newline at end of file');
    }
  }
  for (let k = prefixLen; k < newChangeEnd; k++) {
    lines.push(`+${newAll[k]!}`);
    if (k === newAll.length - 1 && !newTrailingNl) {
      lines.push('\\ No newline at end of file');
    }
  }
  for (let k = newChangeEnd; k < newChangeEnd + ctxAfter; k++) {
    lines.push(` ${newAll[k]!}`);
    if (k === newAll.length - 1 && !newTrailingNl) {
      lines.push('\\ No newline at end of file');
    }
  }

  const oldCount = ctxBefore + (oldChangeEnd - prefixLen) + ctxAfter;
  const newCount = ctxBefore + (newChangeEnd - prefixLen) + ctxAfter;
  return [
    {
      oldStart: oldCount === 0 && oldAll.length === 0 ? 0 : prefixLen - ctxBefore + 1,
      oldLines: oldCount,
      newStart: newCount === 0 && newAll.length === 0 ? 0 : prefixLen - ctxBefore + 1,
      newLines: newCount,
      lines,
    },
  ];
}

/** GIT-R21, R22, R36: constructs Inline & Side-by-Side rows, word-level spans, context folds, and formatting-noise filtering. */
export function buildDiffModel(oldText: string, newText: string, options: BuildDiffOptions = {}): GitFileDiffModel {
  const contextLines = options.contextLines ?? 3;
  const ignoreWhitespace = options.ignoreWhitespace ?? false;
  const filterFormattingNoise = options.filterFormattingNoise ?? false;
  const filePath = options.filePath ?? '';
  const expandedFolds = options.expandedFolds ?? {};

  const oldAll = splitContentLines(oldText);
  const newAll = splitContentLines(newText);

  const rawHunks = computeStructuredHunks(oldText, newText, {
    context: contextLines,
    ignoreWhitespace,
  });

  const semantic = filterFormattingNoise ? analyzeSemanticDiff(oldText, newText, filePath) : null;

  const inlineRows: InlineDiffRow[] = [];
  const sideBySideRows: SideBySideDiffRow[] = [];
  const hunks: DiffHunkMeta[] = [];
  let additions = 0;
  let deletions = 0;
  let hiddenFormattingHunkCount = 0;
  let remainingWordPairs = MAX_WORD_DIFF_TOTAL_PAIRS;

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

  if (rawHunks.length === 0) {
    return {
      additions: 0,
      deletions: 0,
      formattingOnlyFile: Boolean(semantic?.isFormattingOnly),
      hiddenFormattingHunkCount: 0,
      hunks: [],
      inlineRows: [],
      sideBySideRows: [],
    };
  }

  let prevOldEnd = 0;
  let prevNewEnd = 0;

  for (let hunkIndex = 0; hunkIndex < rawHunks.length; hunkIndex++) {
    const h = rawHunks[hunkIndex]!;
    if (h.oldLines > 0 && h.oldStart > prevOldEnd + 1) {
      emitGap(`fold-before-${hunkIndex}`, prevOldEnd + 1, h.oldStart - 1, prevNewEnd + 1);
    } else if (h.oldLines === 0 && h.newLines > 0 && h.newStart > prevNewEnd + 1 && oldAll.length >= h.oldStart + 1) {
      emitGap(`fold-before-${hunkIndex}`, prevOldEnd + 1, h.oldStart, prevNewEnd + 1);
    }

    const header = `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
    let curOld = h.oldStart;
    let curNew = h.newStart;
    let hunkAdds = 0;
    let hunkDels = 0;
    let hunkHasSemanticChange = !semantic;

    const parsed: DiffContentLine[] = [];
    for (let rawIdx = 0; rawIdx < h.lines.length; rawIdx++) {
      const raw = h.lines[rawIdx]!;
      if (raw.startsWith('\\')) {
        const last = parsed.at(-1);
        if (last) last.noNewline = true;
        continue;
      }
      const prefix = raw[0];
      const text = raw.slice(1).replace(/\r$/, '');
      if (prefix === '-') {
        const lineNo = curOld++;
        deletions++;
        hunkDels++;
        const isNoise = semantic ? !semantic.oldChangedLines.has(lineNo) : false;
        if (!isNoise) hunkHasSemanticChange = true;
        parsed.push({
          kind: 'del',
          hunkIndex,
          rawLineIndex: rawIdx,
          oldLine: lineNo,
          newLine: null,
          text,
          ...(isNoise ? { formattingNoise: true } : {}),
        });
      } else if (prefix === '+') {
        const lineNo = curNew++;
        additions++;
        hunkAdds++;
        const isNoise = semantic ? !semantic.newChangedLines.has(lineNo) : false;
        if (!isNoise) hunkHasSemanticChange = true;
        parsed.push({
          kind: 'add',
          hunkIndex,
          rawLineIndex: rawIdx,
          oldLine: null,
          newLine: lineNo,
          text,
          ...(isNoise ? { formattingNoise: true } : {}),
        });
      } else {
        parsed.push({ kind: 'context', hunkIndex, rawLineIndex: rawIdx, oldLine: curOld++, newLine: curNew++, text });
      }
    }

    const hunkFormattingOnly = Boolean(semantic && !hunkHasSemanticChange);
    const fmtFoldId = `fmt-hunk-${hunkIndex}`;
    const isFmtFoldExpanded = Boolean(expandedFolds[fmtFoldId]);

    hunks.push({
      hunkIndex,
      header,
      oldStart: h.oldStart,
      oldLines: h.oldLines,
      newStart: h.newStart,
      newLines: h.newLines,
      additions: hunkAdds,
      deletions: hunkDels,
      formattingOnly: hunkFormattingOnly,
    });

    if (hunkFormattingOnly && !isFmtFoldExpanded) {
      hiddenFormattingHunkCount++;
      const fmtFold: DiffFormattingFoldRow = {
        type: 'formatting-fold',
        foldId: fmtFoldId,
        hunkIndex,
        header,
        additions: hunkAdds,
        deletions: hunkDels,
      };
      inlineRows.push(fmtFold);
      sideBySideRows.push(fmtFold);
    } else {
      const headerRow: DiffHunkHeaderRow = {
        type: 'hunk',
        hunkIndex,
        header,
        oldStart: h.oldStart,
        oldLines: h.oldLines,
        newStart: h.newStart,
        newLines: h.newLines,
        formattingOnly: hunkFormattingOnly,
      };
      inlineRows.push(headerRow);
      sideBySideRows.push(headerRow);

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

        if (semantic) {
          for (const d of dels) {
            if (!d.formattingNoise && d.oldLine !== null) {
              d.wordSpans = buildSpansFromRanges(d.text, semantic.oldColsByLine.get(d.oldLine));
            }
          }
          for (const a of adds) {
            if (!a.formattingNoise && a.newLine !== null) {
              a.wordSpans = buildSpansFromRanges(a.text, semantic.newColsByLine.get(a.newLine));
            }
          }
        } else {
          const pairCount = Math.min(dels.length, adds.length);
          if (pairCount <= MAX_WORD_DIFF_BLOCK_PAIRS && remainingWordPairs > 0) {
            const limit = Math.min(pairCount, remainingWordPairs);
            for (let k = 0; k < limit; k++) {
              remainingWordPairs--;
              const pairSpans = computeWordPair(dels[k]!.text, adds[k]!.text);
              if (pairSpans) {
                dels[k]!.wordSpans = pairSpans.oldSpans;
                adds[k]!.wordSpans = pairSpans.newSpans;
              }
            }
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
    }

    prevOldEnd = h.oldLines === 0 ? h.oldStart : h.oldStart + h.oldLines - 1;
    prevNewEnd = h.newLines === 0 ? h.newStart : h.newStart + h.newLines - 1;
  }

  if (prevOldEnd < oldAll.length && prevNewEnd < newAll.length) {
    emitGap('fold-after-end', prevOldEnd + 1, oldAll.length, prevNewEnd + 1);
  }

  return {
    additions,
    deletions,
    formattingOnlyFile: Boolean(semantic?.isFormattingOnly),
    hiddenFormattingHunkCount,
    hunks,
    inlineRows,
    sideBySideRows,
  };
}

export type PatchApplyTarget = 'stage' | 'unstage' | 'discard';

/** GIT-R24: builds an exact standalone unified patch for a single hunk without carrying unselected prior hunk offsets. */
export function buildHunkPatch(input: {
  oldPath: string;
  newPath: string;
  oldText: string;
  newText: string;
  hunkIndex: number;
  contextLines?: number;
  ignoreWhitespace?: boolean;
  target?: PatchApplyTarget;
  status?: GitFileStatus;
  oldMode?: string | null;
  newMode?: string | null;
}): string | null {
  const context = input.contextLines ?? 3;
  const visibleHunks = computeStructuredHunks(input.oldText, input.newText, {
    context,
    ignoreWhitespace: Boolean(input.ignoreWhitespace),
  });
  const vh = visibleHunks[input.hunkIndex];
  if (!vh) return null;
  const selectedOldLines = new Set<number>();
  const selectedNewLines = new Set<number>();
  let curOld = vh.oldStart;
  let curNew = vh.newStart;
  for (const raw of vh.lines) {
    if (raw.startsWith('\\')) continue;
    if (raw.startsWith('-')) selectedOldLines.add(curOld++);
    else if (raw.startsWith('+')) selectedNewLines.add(curNew++);
    else {
      curOld++;
      curNew++;
    }
  }
  return buildSelectedLinesPatch({
    oldPath: input.oldPath,
    newPath: input.newPath,
    oldText: input.oldText,
    newText: input.newText,
    selectedOldLines,
    selectedNewLines,
    target: input.target ?? 'stage',
    contextLines: context,
    status: input.status,
    oldMode: input.oldMode,
    newMode: input.newMode,
  });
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
  status?: GitFileStatus;
  oldMode?: string | null;
  newMode?: string | null;
}): string | null {
  if (input.selectedOldLines.size === 0 && input.selectedNewLines.size === 0) return null;
  const rawHunks = computeStructuredHunks(input.oldText, input.newText, {
    context: input.contextLines ?? 3,
    ignoreWhitespace: false,
  });
  if (rawHunks.length === 0) return null;

  const isForward = input.target === 'stage';
  const renderedHunks: string[] = [];
  let cumDelta = 0;
  let totalOldCount = 0;
  let totalNewCount = 0;

  for (const h of rawHunks) {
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
      for (let d = 0; d < subDels.length; d++) outEntries.push(subDels[d]!);
      for (let a = 0; a < subAdds.length; a++) outEntries.push(subAdds[a]!);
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

    renderedHunks.push(`@@ -${outOldStart},${outOldLines} +${outNewStart},${outNewLines} @@`);
    for (let k = 0; k < outLines.length; k++) renderedHunks.push(outLines[k]!);
  }

  if (renderedHunks.length === 0) return null;

  const canCreate = input.status === 'A' || input.status === 'U';
  const canDelete = input.status === 'D';
  const isNewFile = canCreate && input.oldText.length === 0 && totalOldCount === 0;
  const isDeletedFile = canDelete && input.newText.length === 0 && totalNewCount === 0;
  const quotedOld = formatGitPatchPath('a/', input.oldPath);
  const quotedNew = formatGitPatchPath('b/', input.newPath);
  const oldHeader = isNewFile ? '--- /dev/null' : `--- ${quotedOld}`;
  const newHeader = isDeletedFile ? '+++ /dev/null' : `+++ ${quotedNew}`;
  const extendedHeaders: string[] = [];
  if (isNewFile && input.newMode && input.newMode !== '000000' && input.newMode !== '100644') {
    extendedHeaders.push(`diff --git ${quotedOld} ${quotedNew}`, `new file mode ${input.newMode}`);
  } else if (isDeletedFile && input.oldMode && input.oldMode !== '000000' && input.oldMode !== '100644') {
    extendedHeaders.push(`diff --git ${quotedOld} ${quotedNew}`, `deleted file mode ${input.oldMode}`);
  }

  const finalLines: string[] = [...extendedHeaders, oldHeader, newHeader];
  for (let k = 0; k < renderedHunks.length; k++) finalLines.push(renderedHunks[k]!);
  finalLines.push('');
  return finalLines.join('\n');
}

const utf8PatchEncoder = new TextEncoder();
const utf8PatchDecoder = new TextDecoder('utf-8', { fatal: true });

/** Formats `a/<relPath>` or `b/<relPath>` using Git C-style quoting whenever control chars, quotes or backslashes appear. */
export function formatGitPatchPath(prefix: 'a/' | 'b/', relPath: string): string {
  const full = `${prefix}${relPath}`;
  if (!/[\x00-\x1f\x7f"\\]/.test(full)) return full;
  let escaped = '';
  for (const ch of full) {
    const code = ch.codePointAt(0)!;
    if (ch === '\\') escaped += '\\\\';
    else if (ch === '"') escaped += '\\"';
    else if (ch === '\t') escaped += '\\t';
    else if (ch === '\n') escaped += '\\n';
    else if (ch === '\r') escaped += '\\r';
    else if (code === 0x07) escaped += '\\a';
    else if (code === 0x08) escaped += '\\b';
    else if (code === 0x0b) escaped += '\\v';
    else if (code === 0x0c) escaped += '\\f';
    else if (code < 0x20 || code === 0x7f) {
      const utf8Bytes = utf8PatchEncoder.encode(ch);
      for (const b of utf8Bytes) escaped += `\\${b.toString(8).padStart(3, '0')}`;
    } else {
      escaped += ch;
    }
  }
  return `"${escaped}"`;
}

/** Parses the path portion of a `--- ` or `+++ ` unified diff header (`'/dev/null'`, unquoted `a/...`, or C-quoted `"a/..."`). */
export function parseGitPatchHeaderPath(rawAfterPrefix: string): { devNull: true } | { devNull: false; relPath: string } | null {
  const raw = rawAfterPrefix.replace(/\r$/, '');
  if (raw === '/dev/null' || raw.startsWith('/dev/null\t')) return { devNull: true };
  let fullPath: string;
  if (raw.startsWith('"')) {
    const bytes: number[] = [];
    let closed = false;
    let i = 1;
    while (i < raw.length) {
      const cpVal = raw.codePointAt(i)!;
      const ch = String.fromCodePoint(cpVal);
      if (ch === '"') {
        const rest = raw.slice(i + 1);
        if (rest !== '' && !rest.startsWith('\t')) return null;
        closed = true;
        break;
      }
      if (ch === '\\') {
        if (i + 1 >= raw.length) return null;
        const escCp = raw.codePointAt(i + 1)!;
        const esc = String.fromCodePoint(escCp);
        if (esc >= '0' && esc <= '7') {
          let oct = esc;
          let adv = 2;
          while (adv < 4 && i + adv < raw.length && raw[i + adv]! >= '0' && raw[i + adv]! <= '7') {
            oct += raw[i + adv]!;
            adv++;
          }
          bytes.push(parseInt(oct, 8) & 0xff);
          i += adv;
          continue;
        }
        if (esc === '\\') bytes.push(0x5c);
        else if (esc === '"') bytes.push(0x22);
        else if (esc === 't') bytes.push(0x09);
        else if (esc === 'n') bytes.push(0x0a);
        else if (esc === 'r') bytes.push(0x0d);
        else if (esc === 'a') bytes.push(0x07);
        else if (esc === 'b') bytes.push(0x08);
        else if (esc === 'v') bytes.push(0x0b);
        else if (esc === 'f') bytes.push(0x0c);
        else {
          for (const b of utf8PatchEncoder.encode(esc)) bytes.push(b);
        }
        i += 1 + esc.length;
        continue;
      }
      for (const b of utf8PatchEncoder.encode(ch)) bytes.push(b);
      i += ch.length;
    }
    if (!closed) return null;
    try {
      fullPath = utf8PatchDecoder.decode(new Uint8Array(bytes));
    } catch {
      return null;
    }
  } else {
    const tabIdx = raw.indexOf('\t');
    fullPath = tabIdx >= 0 ? raw.slice(0, tabIdx) : raw;
  }
  if (fullPath.startsWith('a/') || fullPath.startsWith('b/')) {
    return { devNull: false, relPath: fullPath.slice(2) };
  }
  return null;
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
