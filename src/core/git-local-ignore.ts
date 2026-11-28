/**
 * GIT-R35: Browser-safe `.gitignore`-style matcher for app-only Local Ignore rules.
 * Rules never touch `.gitignore`, `.git/info/exclude`, or git index flags.
 */

export interface CompiledIgnoreRule {
  raw: string;
  negated: boolean;
  regex: RegExp;
}

export interface LocalIgnoreMatcher {
  readonly rules: readonly CompiledIgnoreRule[];
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.|+()[\]{}]/.test(ch) ? `\\${ch}` : ch;
}

function globBodyToRegexSource(glob: string): string {
  let out = '';
  let i = 0;
  while (i < glob.length) {
    if (glob.startsWith('/**/', i)) {
      out += '(?:/|/.+/)';
      i += 4;
      continue;
    }
    if (glob.startsWith('**/', i)) {
      out += '(?:.+/)?';
      i += 3;
      continue;
    }
    if (glob.startsWith('/**', i) && i + 3 === glob.length) {
      out += '(?:/.*)?';
      i += 3;
      continue;
    }
    if (glob.startsWith('**', i)) {
      out += '.*';
      i += 2;
      continue;
    }
    const ch = glob[i]!;
    if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '\\' && i + 1 < glob.length) {
      out += escapeRegexChar(glob[i + 1]!);
      i++;
    } else {
      out += escapeRegexChar(ch);
    }
    i++;
  }
  return out;
}

function compileSingleLine(rawLine: string): CompiledIgnoreRule | null {
  let line = rawLine.replace(/\r$/, '');
  // Trim unescaped trailing spaces
  line = line.replace(/(?<!\\)\s+$/, '');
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

  const core = globBodyToRegexSource(body);
  const pattern = anchored
    ? dirOnly
      ? `^${core}(?:/.*)?$`
      : `^${core}(?:/.*)?$`
    : `^(?:.+/)?${core}(?:/.*)?$`;

  return {
    raw: rawLine.trim(),
    negated,
    regex: new RegExp(pattern),
  };
}

export function compileLocalIgnoreRules(rulesText: string): LocalIgnoreMatcher {
  if (!rulesText.trim()) return { rules: [] };
  const rules: CompiledIgnoreRule[] = [];
  for (const line of rulesText.split('\n')) {
    const compiled = compileSingleLine(line);
    if (compiled) rules.push(compiled);
  }
  return { rules };
}

export function isPathLocallyIgnored(relPath: string, matcher: LocalIgnoreMatcher): boolean {
  if (matcher.rules.length === 0) return false;
  const clean = relPath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!clean) return false;
  let ignored = false;
  for (const rule of matcher.rules) {
    if (rule.regex.test(clean)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

export function filterLocallyIgnoredPaths(paths: readonly string[], rulesText: string): Set<string> {
  const matcher = compileLocalIgnoreRules(rulesText);
  const result = new Set<string>();
  if (matcher.rules.length === 0) return result;
  for (const p of paths) {
    if (isPathLocallyIgnored(p, matcher)) result.add(p);
  }
  return result;
}

function normalizeTargetRule(targetPath: string): { rule: string; probePath: string } {
  const trimmed = targetPath.trim().replace(/^\/+/, '');
  const isDir = trimmed.endsWith('/');
  const clean = trimmed.replace(/\/+$/, '');
  return {
    rule: isDir ? `${clean}/` : clean,
    probePath: isDir ? `${clean}/__probe__` : clean,
  };
}

export function addPathToIgnoreRules(rulesText: string, targetPath: string): string {
  const { rule, probePath } = normalizeTargetRule(targetPath);
  if (!rule) return rulesText;

  // Remove any explicit negation line (`!path` or `!/path`) for this target first
  const lines = rulesText.split(/\r?\n/);
  const filtered = lines.filter((ln) => {
    const t = ln.trim();
    return t !== `!${rule}` && t !== `!/${rule}` && t !== `!${probePath}` && t !== `!/${probePath}`;
  });
  const cleanedText = filtered.join('\n');

  if (isPathLocallyIgnored(probePath, compileLocalIgnoreRules(cleanedText))) {
    return cleanedText;
  }

  const base = cleanedText.replace(/\s+$/, '');
  return base ? `${base}\n${rule}\n` : `${rule}\n`;
}

export function removePathFromIgnoreRules(rulesText: string, targetPath: string): string {
  const { rule, probePath } = normalizeTargetRule(targetPath);
  if (!rule) return rulesText;

  const lines = rulesText.split(/\r?\n/);
  const filtered = lines.filter((ln) => {
    const t = ln.trim();
    return t !== rule && t !== `/${rule}` && t !== probePath && t !== `/${probePath}`;
  });
  let nextText = filtered.join('\n').replace(/\s+$/, '');
  if (nextText) nextText += '\n';

  // If a broader wildcard (e.g. `*.sh`) still matches this path, append an explicit `!path` negation!
  if (isPathLocallyIgnored(probePath, compileLocalIgnoreRules(nextText))) {
    const base = nextText.replace(/\s+$/, '');
    nextText = base ? `${base}\n!${rule}\n` : `!${rule}\n`;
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
