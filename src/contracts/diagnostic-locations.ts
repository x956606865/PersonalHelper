// Compiler diagnostics and stack frames, including TypeScript's plain (line,column) form.
export function* diagnosticLocations(text: string) {
  // TypeScript prints unquoted paths (including spaces) at the start of a diagnostic.
  const tsc = /^\s*((.+?)(?::(\d+):(\d+)|\((\d+),\s*(\d+)\)))(?:\s+-|:)\s+(?:error|warning) TS\d+:/u.exec(text);
  let matchedEnd = 0;
  if (tsc) {
    const token = tsc[1]!, file = tsc[2]!;
    const line = Number(tsc[3] ?? tsc[5]), column = Number(tsc[4] ?? tsc[6]);
    const start = text.indexOf(token);
    yield { token, start, hasColumn:true, location: { file, line, column } };
    matchedEnd = start + token.length;
  }
  const diagnostic = /(?:^|[\s(\[>`])((?:"([^"\n]+)"|'([^'\n]+)'|([^\s"'():,<>\[\]`]+?))(?::(\d+)(?::(\d+))?|\((\d+),\s*(\d+)\)))(?=$|[\s:,)\]])/g;
  for (const match of text.matchAll(diagnostic)) {
    const token = match[1]!;
    const start = match.index + match[0].length - token.length;
    if (start < matchedEnd) continue;
    const file = match[2] ?? match[3] ?? match[4]!;
    const location = { file, line: Number(match[5] ?? match[7]), column: Number(match[6] ?? match[8] ?? 1) };
    yield { token, start, hasColumn:!!(match[6] || match[8]), location };
  }
}
