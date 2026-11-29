/**
 * GIT-R35: Browser-safe `.gitignore`-style matcher for app-only Local Ignore rules.
 * Rules never touch `.gitignore`, `.git/info/exclude`, or git index flags.
 */

export interface CompiledIgnoreRule {
  raw: string;
  negated: boolean;
  dirOnly: boolean;
  entryRegex: RegExp;
}

export interface LocalIgnoreOptions {
  ignoreCase?: boolean;
}

export interface LocalIgnoreMatcher {
  readonly rules: readonly CompiledIgnoreRule[];
  readonly ignoreCase?: boolean;
}

const POSIX_CHAR_CLASSES: Readonly<Record<string, string>> = {
  alnum: '0-9A-Za-z',
  alpha: 'A-Za-z',
  ascii: '\\x00-\\x2E\\x30-\\x7F',
  blank: ' \\t',
  cntrl: '\\x00-\\x1F\\x7F',
  digit: '0-9',
  graph: '\\x21-\\x2E\\x30-\\x7E',
  lower: 'a-z',
  print: '\\x20-\\x2E\\x30-\\x7E',
  punct: '\\x21-\\x2E\\x3A-\\x40\\x5B-\\x60\\x7B-\\x7E',
  space: ' \\t\\r\\n\\v\\f',
  upper: 'A-Z',
  word: '0-9A-Za-z_',
  xdigit: '0-9A-Fa-f',
};

const utf8Encoder = new TextEncoder();

function toUtf8ByteString(text: string): string {
  const bytes = utf8Encoder.encode(text);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?|+()[\]{}]/.test(ch) ? `\\${ch}` : ch;
}

function escapeCharClassItem(ch: string): string {
  return ch === '\\' || ch === ']' || ch === '-' || ch === '^' ? `\\${ch}` : ch;
}

function isAsciiLetter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function toAsciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}

function expandCharClassSingle(ch: string, ignoreCase: boolean): string {
  if (ignoreCase && isAsciiLetter(ch)) {
    return ch.toLowerCase() + ch.toUpperCase();
  }
  return escapeCharClassItem(ch);
}

function expandCharClassRange(startCh: string, endCh: string, ignoreCase: boolean): string {
  const sCode = startCh.charCodeAt(0);
  const eCode = endCh.charCodeAt(0);
  if (!ignoreCase) {
    return `${escapeCharClassItem(startCh)}-${escapeCharClassItem(endCh)}`;
  }
  // #5: Under Git's ASCII-only `WM_CASEFOLD`, fold only ASCII `A-Z` <-> `a-z` inside bracket ranges without touching non-ASCII chars!
  let expanded = `${escapeCharClassItem(startCh)}-${escapeCharClassItem(endCh)}`;
  for (let code = Math.max(0x41, sCode); code <= Math.min(0x5a, eCode); code++) {
    expanded += String.fromCharCode(code + 32);
  }
  for (let code = Math.max(0x61, sCode); code <= Math.min(0x7a, eCode); code++) {
    expanded += String.fromCharCode(code - 32);
  }
  return expanded;
}

function tryParseBracketClass(
  glob: string,
  startIdx: number,
  ignoreCase = false,
): { regex: string; nextIdx: number } | null {
  let j = startIdx + 1;
  if (j >= glob.length) return null;
  let negated = false;
  if (glob[j] === '!' || glob[j] === '^') {
    negated = true;
    j++;
  }
  let body = '';
  if (j < glob.length && glob[j] === ']') {
    body += '\\]';
    j++;
  }
  while (j < glob.length && glob[j] !== ']') {
    if (glob.startsWith('[:', j)) {
      const endPosix = glob.indexOf(':]', j + 2);
      if (endPosix > j + 2) {
        const posixName = glob.slice(j + 2, endPosix);
        const mapped =
          ignoreCase && (posixName === 'lower' || posixName === 'upper')
            ? 'A-Za-z'
            : POSIX_CHAR_CLASSES[posixName];
        if (!mapped) return null;
        body += mapped;
        j = endPosix + 2;
        continue;
      }
    }
    const c = glob[j]!;
    if (c === '/') return null;
    if (c === '\\' && j + 1 < glob.length) {
      if (glob[j + 1] === '/') return null;
      body += expandCharClassSingle(glob[j + 1]!, ignoreCase);
      j += 2;
      continue;
    }
    if (j + 2 < glob.length && glob[j + 1] === '-' && glob[j + 2] !== ']' && glob[j + 2] !== '/') {
      const startCh = c;
      let endCh = glob[j + 2]!;
      let step = 3;
      if (endCh === '\\' && j + 3 < glob.length) {
        endCh = glob[j + 3]!;
        step = 4;
      }
      if (startCh.charCodeAt(0) <= endCh.charCodeAt(0)) {
        body += expandCharClassRange(startCh, endCh, ignoreCase);
        j += step;
        continue;
      }
    }
    body += expandCharClassSingle(c, ignoreCase);
    j++;
  }
  if (j >= glob.length || glob[j] !== ']' || body.length === 0) return null;
  return {
    regex: negated ? `[^/${body}]` : `(?!\\/)[${body}]`,
    nextIdx: j + 1,
  };
}

function globBodyToRegexSource(glob: string, ignoreCase = false): string {
  let out = '';
  let i = 0;
  const emitLiteral = (ch: string): string =>
    ignoreCase && isAsciiLetter(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : escapeRegexChar(ch);

  while (i < glob.length) {
    // #7: Align `**` cross-directory matching strictly with Git `wildmatch` (`/**/`, leading `**/`, trailing `/**`, or bare `**`);
    // consecutive asterisks adjacent to non-slash characters (e.g. `sub**/`) act as single-segment `[^/]*`!
    if (glob === '**') {
      out += '.*';
      i += 2;
      continue;
    }
    if (glob.startsWith('/**/', i)) {
      out += '(?:/|/.+/)';
      i += 4;
      continue;
    }
    if (i === 0 && glob.startsWith('**/')) {
      out += '(?:.+/)?';
      i += 3;
      continue;
    }
    if (glob.startsWith('/**', i) && i + 3 === glob.length) {
      out += '/.+';
      i += 3;
      continue;
    }
    const ch = glob[i]!;
    if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '\\' && i + 1 < glob.length) {
      out += emitLiteral(glob[i + 1]!);
      i++;
    } else if (ch === '[') {
      const parsedClass = tryParseBracketClass(glob, i, ignoreCase);
      if (parsedClass) {
        out += parsedClass.regex;
        i = parsedClass.nextIdx;
        continue;
      }
      out += '\\[';
    } else {
      out += emitLiteral(ch);
    }
    i++;
  }
  return out;
}

function stripUnescapedTrailingWhitespace(line: string): string {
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

function compileSingleLine(rawLine: string, ignoreCase = false): CompiledIgnoreRule | null {
  let line = rawLine.replace(/\r$/, '');
  // Trim only unescaped trailing spaces and tabs
  line = stripUnescapedTrailingWhitespace(line);
  if (!line || line.startsWith('#')) return null;

  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
    line = line.slice(1);
  }

  let body = line.replace(/^\/+/, '');
  const anchored = line.startsWith('/') || body.slice(0, -1).includes('/');
  const dirOnly = body.endsWith('/');
  if (dirOnly) body = body.replace(/\/+$/, '');
  if (!body) return null;

  const core = globBodyToRegexSource(toUtf8ByteString(body), ignoreCase);
  const pattern = anchored ? `^${core}$` : `^(?:.+/)?${core}$`;

  return {
    raw: line,
    negated,
    dirOnly,
    // #5 & #7: Match UTF-8 path bytes directly without JS `'i'` Unicode folding so `?`, `[...]`, and case folding match Git `wildmatch`!
    entryRegex: new RegExp(pattern),
  };
}

export function compileLocalIgnoreRules(rulesText: string, options?: LocalIgnoreOptions): LocalIgnoreMatcher {
  const ignoreCase = Boolean(options?.ignoreCase);
  if (!rulesText.trim()) return { rules: [], ignoreCase };
  const rules: CompiledIgnoreRule[] = [];
  for (const line of rulesText.split('\n')) {
    const compiled = compileSingleLine(line, ignoreCase);
    if (compiled) rules.push(compiled);
  }
  return { rules, ignoreCase };
}

function evaluateSingleEntry(entryPath: string, isDir: boolean, matcher: LocalIgnoreMatcher): boolean {
  const byteEntry = toUtf8ByteString(entryPath);
  let ignored = false;
  for (const rule of matcher.rules) {
    if (rule.dirOnly && !isDir) continue;
    if (rule.entryRegex.test(byteEntry)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

export function isPathLocallyIgnored(relPath: string, matcher: LocalIgnoreMatcher): boolean {
  if (matcher.rules.length === 0) return false;
  const trimmedLead = relPath.replace(/^\/+/, '');
  const explicitDir = trimmedLead.endsWith('/');
  const clean = trimmedLead.replace(/\/+$/, '');
  if (!clean) return false;

  // #9: Native Git directory-traversal semantics — if any parent directory is excluded (and not re-included itself),
  // Git never descends into it, so child `!negation` rules cannot re-include files inside that excluded directory!
  const segments = clean.split('/');
  let prefix = '';
  for (let i = 0; i < segments.length - 1; i++) {
    prefix = prefix ? `${prefix}/${segments[i]!}` : segments[i]!;
    if (evaluateSingleEntry(prefix, true, matcher)) {
      return true;
    }
  }
  return evaluateSingleEntry(clean, explicitDir, matcher);
}

export function filterLocallyIgnoredPaths(
  paths: readonly string[],
  rulesText: string,
  options?: LocalIgnoreOptions,
): Set<string> {
  const matcher = compileLocalIgnoreRules(rulesText, options);
  const result = new Set<string>();
  if (matcher.rules.length === 0) return result;
  for (const p of paths) {
    if (isPathLocallyIgnored(p, matcher)) result.add(p);
  }
  return result;
}

export function canRepresentInLocalIgnore(targetPath: string): boolean {
  return Boolean(targetPath) && !/[\r\n]/.test(targetPath);
}

function normalizeRuleLineForCompare(line: string, ignoreCase = false): string {
  const trimmed = line.replace(/\r$/, '').replace(/^[ \t]+/, '');
  return ignoreCase ? toAsciiLower(trimmed) : trimmed;
}

function normalizeTargetRule(targetPath: string): {
  anchoredRule: string;
  legacyRule: string;
  probePath: string;
} {
  if (/[\r\n]/.test(targetPath)) {
    throw new Error('文件名包含换行符，无法表示为本地忽略规则。');
  }
  const sanitized = targetPath.replace(/^\/+/, '');
  const isDir = sanitized.endsWith('/');
  const clean = sanitized.replace(/\/+$/, '');
  if (!clean) return { anchoredRule: '', legacyRule: '', probePath: '' };
  const escaped = clean
    .replace(/[\\*?[\]]/g, '\\$&')
    .replace(/[ \t]+$/, (m) => m.replace(/[ \t]/g, '\\$&'));
  return {
    anchoredRule: isDir ? `/${escaped}/` : `/${escaped}`,
    legacyRule: isDir ? `${clean}/` : clean,
    probePath: isDir ? `${clean}/__probe__` : clean,
  };
}

export function addPathToIgnoreRules(
  rulesText: string,
  targetPath: string,
  options?: LocalIgnoreOptions,
): string {
  const { anchoredRule, legacyRule, probePath } = normalizeTargetRule(targetPath);
  if (!anchoredRule) return rulesText;

  const ignoreCase = Boolean(options?.ignoreCase);
  const normCmp = (s: string) => (ignoreCase ? toAsciiLower(s) : s);
  const cleanTarget = targetPath.replace(/^\/+/, '').replace(/\/+$/, '');
  const hasSlash = cleanTarget.includes('/');
  const hasGlobMeta = /[\\*?[\]]/.test(cleanTarget);
  const candidates = new Set<string>([normCmp(`!${anchoredRule}`)]);
  if (!hasGlobMeta) {
    candidates.add(normCmp(`!/${legacyRule}`));
    candidates.add(normCmp(`!/${probePath}`));
  }
  if (hasSlash) {
    candidates.add(normCmp(`!${anchoredRule.slice(1)}`));
    if (!hasGlobMeta) {
      candidates.add(normCmp(`!${legacyRule}`));
      candidates.add(normCmp(`!${probePath}`));
    }
  }
  const lines = rulesText.split(/\r?\n/);
  const filtered = lines.filter((ln) => !candidates.has(normalizeRuleLineForCompare(ln, ignoreCase)));
  const cleanedText = filtered.join('\n');

  if (isPathLocallyIgnored(probePath, compileLocalIgnoreRules(cleanedText, options))) {
    return cleanedText;
  }

  const base = cleanedText.replace(/(?:\r?\n)+$/, '');
  return base ? `${base}\n${anchoredRule}\n` : `${anchoredRule}\n`;
}

export function removePathFromIgnoreRules(
  rulesText: string,
  targetPath: string,
  options?: LocalIgnoreOptions,
): string {
  const { anchoredRule, legacyRule, probePath } = normalizeTargetRule(targetPath);
  if (!anchoredRule) return rulesText;

  const ignoreCase = Boolean(options?.ignoreCase);
  const normCmp = (s: string) => (ignoreCase ? toAsciiLower(s) : s);
  const cleanTarget = targetPath.replace(/^\/+/, '').replace(/\/+$/, '');
  const hasSlash = cleanTarget.includes('/');
  const hasGlobMeta = /[\\*?[\]]/.test(cleanTarget);
  const candidates = new Set<string>([normCmp(anchoredRule)]);
  // Never delete unescaped `/cache*.json` when `targetPath` is literal `cache*.json` (#14)!
  if (!hasGlobMeta) {
    candidates.add(normCmp(`/${legacyRule}`));
    candidates.add(normCmp(`/${probePath}`));
  }
  // Only delete un-prefixed rule lines when they contain `/` (root-anchored); keep unanchored basename rules (`.env.local`) intact!
  if (hasSlash) {
    candidates.add(normCmp(anchoredRule.slice(1)));
    if (!hasGlobMeta) {
      candidates.add(normCmp(legacyRule));
      candidates.add(normCmp(probePath));
    }
  }
  const lines = rulesText.split(/\r?\n/);
  const filtered = lines.filter((ln) => !candidates.has(normalizeRuleLineForCompare(ln, ignoreCase)));
  let nextText = filtered.join('\n').replace(/(?:\r?\n)+$/, '');
  if (nextText) nextText += '\n';

  // #9: If any ancestor directory is itself excluded (e.g. `/private/`), re-include that directory and ignore its
  // immediate children (`!/private/` + `/private/*`) first so the leaf `!/private/key.env` negation takes effect!
  const targetSegments = cleanTarget.split('/');
  let ancPrefix = '';
  for (let i = 0; i < targetSegments.length - 1; i++) {
    ancPrefix = ancPrefix ? `${ancPrefix}/${targetSegments[i]!}` : targetSegments[i]!;
    if (isPathLocallyIgnored(`${ancPrefix}/`, compileLocalIgnoreRules(nextText, options))) {
      const escapedAnc = ancPrefix
        .replace(/[\\*?[\]]/g, '\\$&')
        .replace(/[ \t]+$/, (m) => m.replace(/[ \t]/g, '\\$&'));
      const base = nextText.replace(/(?:\r?\n)+$/, '');
      const unignoreDirBlock = `!/${escapedAnc}/\n/${escapedAnc}/*`;
      nextText = base ? `${base}\n${unignoreDirBlock}\n` : `${unignoreDirBlock}\n`;
    }
  }

  // If a broader rule (e.g. `*.sh`, `/private/*`, or unanchored `.env.local`) still matches this path, append an anchored `!/escaped` negation
  if (isPathLocallyIgnored(probePath, compileLocalIgnoreRules(nextText, options))) {
    const base = nextText.replace(/(?:\r?\n)+$/, '');
    nextText = base ? `${base}\n!${anchoredRule}\n` : `!${anchoredRule}\n`;
  }
  return nextText;
}

/**
 * Checks whether a Git rejection message (such as `dirty` overwrite errors during pull/checkout/cherry-pick)
 * explicitly names any locally-ignored paths so the UI can break them through to the top alert section.
 */
export function extractMentionedPathsFromGitMessage(message: string, candidatePaths: readonly string[]): string[] {
  if (!message || candidatePaths.length === 0) return [];
  const hits: string[] = [];
  for (const p of candidatePaths) {
    if (p && message.includes(p)) {
      hits.push(p);
    }
  }
  return hits;
}
