import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePatch } from 'diff';
import {
  buildDiffModel,
  buildHunkPatch,
  buildSelectedLinesPatch,
  isFormattingOnlyChange,
  tokenizeCodeLine,
} from '../src/core/git-diff';

describe('Git M2 diff model: inline & side-by-side alignment, word diff, context folding and syntax tokenizer', () => {
  it('pairs modified blocks in side-by-side mode and computes word-level spans on replaced lines', () => {
    const oldText = ['const count = 1;', 'const label = "old";', 'return count;'].join('\n') + '\n';
    const newText = ['const count = 2;', 'const label = "new";', 'const extra = true;', 'return count;'].join('\n') + '\n';

    const model = buildDiffModel(oldText, newText, { contextLines: 3 });
    assert.equal(model.additions, 3);
    assert.equal(model.deletions, 2);
    assert.equal(model.hunks.length, 1);

    const sbsContent = model.sideBySideRows.filter((r) => r.type === 'pair');
    // 2 paired modification rows + 1 right-only addition row + 1 shared context row = 4 pair rows
    assert.equal(sbsContent.length, 4);
    assert.equal(sbsContent[0]?.left?.oldLine, 1);
    assert.equal(sbsContent[0]?.right?.newLine, 1);
    assert.ok(sbsContent[0]?.left?.wordSpans?.some((s) => s.changed && s.text.includes('1')));
    assert.ok(sbsContent[0]?.right?.wordSpans?.some((s) => s.changed && s.text.includes('2')));

    // Unpaired extra addition has null left side and populated right side
    assert.equal(sbsContent[2]?.left, null);
    assert.equal(sbsContent[2]?.right?.newLine, 3);
  });

  it('folds long unchanged context and expands by step or all without losing line numbers', () => {
    const baseLines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const nextLines = [...baseLines];
    nextLines[1] = 'line 2 edited';
    nextLines[38] = 'line 39 edited';

    const collapsed = buildDiffModel(baseLines.join('\n') + '\n', nextLines.join('\n') + '\n', { contextLines: 2 });
    const folds = collapsed.inlineRows.filter((r) => r.type === 'fold');
    assert.equal(folds.length, 1, 'middle unchanged gap should fold');
    const fold = folds[0]!;
    assert.ok(fold.hiddenCount > 25);

    const stepExpanded = buildDiffModel(baseLines.join('\n') + '\n', nextLines.join('\n') + '\n', {
      contextLines: 2,
      expandedFolds: { [fold.foldId]: 20 },
    });
    const stepFold = stepExpanded.inlineRows.find((r) => r.type === 'fold' && r.foldId === fold.foldId);
    assert.ok(stepFold && stepFold.type === 'fold');
    assert.equal(stepFold.hiddenCount, fold.hiddenCount - 20);

    const fullExpanded = buildDiffModel(baseLines.join('\n') + '\n', nextLines.join('\n') + '\n', {
      contextLines: 2,
      expandedFolds: { [fold.foldId]: 'all' },
    });
    assert.equal(fullExpanded.inlineRows.filter((r) => r.type === 'fold').length, 0);
  });

  it('supports ignoreWhitespace option and pure-addition / pure-deletion / identical edge cases', () => {
    const oldWs = 'function run() {\n  return 42;\n}\n';
    const newWs = 'function run() {\n    return 42;\n}\n';
    assert.equal(buildDiffModel(oldWs, newWs, { ignoreWhitespace: false }).hunks.length, 1);
    assert.equal(buildDiffModel(oldWs, newWs, { ignoreWhitespace: true }).hunks.length, 0);

    const added = buildDiffModel('', 'a\nb\n');
    assert.equal(added.additions, 2);
    assert.equal(added.deletions, 0);

    const deleted = buildDiffModel('a\nb\n', '');
    assert.equal(deleted.additions, 0);
    assert.equal(deleted.deletions, 2);
  });

  it('tokenizes common languages into lightweight syntax classes while preserving exact text', () => {
    const sample = 'export async function fetchUser(id: UserId): Promise<number> { // comment "str"';
    const tokens = tokenizeCodeLine(sample, 'src/user.ts');
    assert.equal(tokens.map((t) => t.text).join(''), sample);
    assert.ok(tokens.some((t) => t.kind === 'keyword' && t.text === 'export'));
    assert.ok(tokens.some((t) => t.kind === 'type' && t.text === 'Promise'));
    assert.ok(tokens.some((t) => t.kind === 'comment' && t.text.startsWith('//')));

    const pySample = 'def compute_total(count=10): # inline note';
    const pyTokens = tokenizeCodeLine(pySample, 'calc.py');
    assert.equal(pyTokens.map((t) => t.text).join(''), pySample);
    assert.ok(pyTokens.some((t) => t.kind === 'keyword' && t.text === 'def'));
    assert.ok(pyTokens.some((t) => t.kind === 'number' && t.text === '10'));
    assert.ok(pyTokens.some((t) => t.kind === 'comment' && t.text.startsWith('#')));
  });

  it('M3: builds valid single-hunk unified patches from multi-hunk diffs', () => {
    const oldLines = Array.from({ length: 20 }, (_, i) => `row-${i + 1}`);
    const newLines = [...oldLines];
    newLines[1] = 'row-2-modified';
    newLines[18] = 'row-19-modified';
    const oldText = oldLines.join('\n') + '\n';
    const newText = newLines.join('\n') + '\n';

    const hunk0 = buildHunkPatch({ oldPath: 'src/a.ts', newPath: 'src/a.ts', oldText, newText, hunkIndex: 0 });
    const hunk1 = buildHunkPatch({ oldPath: 'src/a.ts', newPath: 'src/a.ts', oldText, newText, hunkIndex: 1 });
    assert.ok(hunk0 && hunk1);
    const parsed0 = parsePatch(hunk0);
    const parsed1 = parsePatch(hunk1);
    assert.equal(parsed0[0]?.hunks.length, 1);
    assert.equal(parsed1[0]?.hunks.length, 1);
    assert.ok(hunk0.includes('-row-2\n+row-2-modified'));
    assert.ok(!hunk0.includes('row-19-modified'));
    assert.ok(hunk1.includes('-row-19\n+row-19-modified'));
    assert.ok(!hunk1.includes('row-2-modified'));
  });

  it('M3: builds forward (stage) and reverse (unstage/discard) patches for selected lines and preserves no-newline markers', () => {
    const oldText = ['keep-1', 'del-2', 'del-3', 'keep-4'].join('\n') + '\n';
    const newText = ['keep-1', 'add-2', 'add-3', 'add-4', 'keep-4'].join('\n') + '\n';

    // Forward stage: select only del-2 (oldLine 2) and add-3 (newLine 3)
    const stagePatch = buildSelectedLinesPatch({
      oldPath: 'f.ts',
      newPath: 'f.ts',
      oldText,
      newText,
      selectedOldLines: new Set([2]),
      selectedNewLines: new Set([3]),
      target: 'stage',
    });
    assert.ok(stagePatch);
    // Unselected del-3 becomes context ' del-3'; unselected add-2 and add-4 are omitted
    assert.match(stagePatch, /-del-2/);
    assert.match(stagePatch, /\n del-3\n/);
    assert.match(stagePatch, /\+add-3/);
    assert.doesNotMatch(stagePatch, /\+add-2/);
    assert.doesNotMatch(stagePatch, /\+add-4/);

    // Reverse unstage: select only add-3 (newLine 3) to unstage while keeping add-2, add-4 staged
    const unstagePatch = buildSelectedLinesPatch({
      oldPath: 'f.ts',
      newPath: 'f.ts',
      oldText,
      newText,
      selectedOldLines: new Set(),
      selectedNewLines: new Set([3]),
      target: 'unstage',
    });
    assert.ok(unstagePatch);
    // Unselected + lines become context ' add-2', ' add-4'; unselected - lines are omitted
    assert.match(unstagePatch, /\n add-2\n\+add-3\n add-4\n/);
    assert.doesNotMatch(unstagePatch, /del-2/);

    // No newline at end of file preserved
    const noNlPatch = buildHunkPatch({
      oldPath: 'tail.txt',
      newPath: 'tail.txt',
      oldText: 'first\nlast-old',
      newText: 'first\nlast-new',
      hunkIndex: 0,
    });
    assert.ok(noNlPatch);
    assert.match(noNlPatch, /\\ No newline at end of file/);
  });

  it('M3-V2 (GIT-R36): detects pure formatting noise (wrapping, quotes, trailing commas, semicolons, arrow parens) vs real semantic edits', () => {
    const colleagueFormattedOld = [
      "import { runTask, TaskConfig } from './runner'",
      '',
      'export function execute(items: string[]) {',
      "  const cfg: TaskConfig = { mode: 'strict', retries: 3, tags: ['a', 'b'] }",
      '  return items.map(item => runTask(item, cfg))',
      '}',
    ].join('\n') + '\n';

    const myPrettierSavedNew = [
      'import {',
      '  runTask,',
      '  TaskConfig,',
      '} from "./runner";',
      '',
      'export function execute(items: string[]) {',
      '  const cfg: TaskConfig = {',
      '    mode: "strict",',
      '    retries: 3,',
      '    tags: ["a", "b"],',
      '  };',
      '  return items.map((item) =>',
      '    runTask(item, cfg),',
      '  );',
      '}',
    ].join('\n') + '\n';

    assert.equal(isFormattingOnlyChange(colleagueFormattedOld, myPrettierSavedNew, 'src/service.ts'), true);

    const foldedModel = buildDiffModel(colleagueFormattedOld, myPrettierSavedNew, {
      filePath: 'src/service.ts',
      filterFormattingNoise: true,
    });
    assert.equal(foldedModel.formattingOnlyFile, true);
    assert.ok(foldedModel.inlineRows.some((r) => r.type === 'formatting-fold'));
    // Expanding the formatting fold reveals the underlying lines on demand
    const expandedModel = buildDiffModel(colleagueFormattedOld, myPrettierSavedNew, {
      filePath: 'src/service.ts',
      filterFormattingNoise: true,
      expandedFolds: { 'fmt-hunk-0': 'all' },
    });
    assert.equal(expandedModel.inlineRows.some((r) => r.type === 'formatting-fold'), false);

    // Mixed hunk: 15 lines of Prettier reformatting hiding ONE real change (`retries: 3` -> `retries: 5`)!
    const mixedNew = myPrettierSavedNew.replace('retries: 3,', 'retries: 5,');
    assert.equal(isFormattingOnlyChange(colleagueFormattedOld, mixedNew, 'src/service.ts'), false);

    const mixedModel = buildDiffModel(colleagueFormattedOld, mixedNew, {
      filePath: 'src/service.ts',
      filterFormattingNoise: true,
    });
    assert.equal(mixedModel.formattingOnlyFile, false);
    const addLines = mixedModel.inlineRows.filter((r) => r.type === 'line' && r.kind === 'add');
    const semanticAddLines = addLines.filter((r) => r.type === 'line' && !r.formattingNoise);
    const dimmedAddLines = addLines.filter((r) => r.type === 'line' && r.formattingNoise);

    assert.equal(semanticAddLines.length, 1, 'only the single line with `retries: 5` should remain un-dimmed');
    assert.ok(dimmedAddLines.length >= 6, 'all pure-reformat lines around it must be marked formattingNoise');
    if (semanticAddLines[0]?.type === 'line') {
      assert.match(semanticAddLines[0].text, /retries:\s*5/);
      const changedTokens = (semanticAddLines[0].wordSpans ?? []).filter((s) => s.changed).map((s) => s.text.trim());
      assert.deepEqual(changedTokens, ['5'], 'only `5` (not the trailing comma or indentation) should be highlighted');
    }

    // String interior spaces/semicolons and Python indentation changes are NEVER falsely dismissed as formatting noise!
    assert.equal(
      isFormattingOnlyChange('const msg = "hello world";\n', 'const msg = "hello  world";\n', 'src/a.ts'),
      false,
      'whitespace inside string literal is semantic',
    );
    assert.equal(
      isFormattingOnlyChange('if ok:\n    run()\n    done()\n', 'if ok:\n    run()\ndone()\n', 'script.py'),
      false,
      'Python indentation change alters control flow and must never be treated as formatting noise',
    );
    assert.equal(
      isFormattingOnlyChange("var c = 'a'\n", 'var c = "a"\n', 'main.go'),
      false,
      'Go rune literal vs string literal must remain semantically distinct',
    );

    // Underlying patch generation remains 100% byte-exact regardless of formatting filter
    const exactPatch = buildHunkPatch({
      oldPath: 'src/service.ts',
      newPath: 'src/service.ts',
      oldText: colleagueFormattedOld,
      newText: mixedNew,
      hunkIndex: 0,
    });
    assert.ok(exactPatch);
    assert.match(exactPatch, /\+\s+retries: 5,/);
  });

  it('R-01: never classifies CSS combinator spacing or JS ASI newline changes as formatting-only', () => {
    // CSS compound selector `.a.b` vs descendant combinator `.a .b` changes matched DOM elements
    assert.equal(
      isFormattingOnlyChange('.a.b { color: red; }\n', '.a .b { color: red; }\n', 'src/view.css'),
      false,
      'CSS `.a.b` -> `.a .b` changes selector semantics and must not be marked formatting-only',
    );
    assert.equal(
      isFormattingOnlyChange('.btn:hover { opacity: 1; }\n', '.btn :hover { opacity: 1; }\n', 'src/view.scss'),
      false,
      'CSS pseudo-class attached vs descendant must not be marked formatting-only',
    );
    // Pure indentation / multi-line wrapping in CSS still counts as formatting-only
    assert.equal(
      isFormattingOnlyChange('.a.b { color: red; margin: 0; }\n', '.a.b {\n  color: red;\n  margin: 0;\n}\n', 'src/view.css'),
      true,
    );

    // JS ASI restricted production: `return\na` returns undefined, whereas `return a` returns `a`
    assert.equal(
      isFormattingOnlyChange('function f() {\n  return\n  a();\n}\n', 'function f() {\n  return a();\n}\n', 'src/f.ts'),
      false,
      'JS `return\\na()` vs `return a()` alters return value and must not be formatting-only',
    );
    // JS ASI hazard before `[`: removing semicolon changes two statements into property access
    assert.equal(
      isFormattingOnlyChange('const a = b;\n[1, 2].forEach(run);\n', 'const a = b\n[1, 2].forEach(run)\n', 'src/f.ts'),
      false,
      'JS semicolon removal before leading `[` alters evaluation and must not be formatting-only',
    );
  });

  it('R-02: buildHunkPatch with ignoreWhitespace targets the displayed hunk rather than hidden leading whitespace hunks', () => {
    const base = Array.from({ length: 24 }, (_, i) => `  const v${i + 1} = ${i + 1};`);
    const next = [...base];
    // Leading pure-indentation hunk at line 2
    next[1] = '    const v2 = 2;';
    // Real logic hunk at line 22
    next[21] = '  const v22 = 999;';
    const oldText = base.join('\n') + '\n';
    const newText = next.join('\n') + '\n';

    const wsFiltered = buildDiffModel(oldText, newText, { ignoreWhitespace: true });
    assert.equal(wsFiltered.hunks.length, 1, 'leading indentation hunk is hidden when ignoreWhitespace is true');
    assert.ok(wsFiltered.hunks[0]!.oldStart >= 18);

    const patch = buildHunkPatch({
      oldPath: 'src/calc.ts',
      newPath: 'src/calc.ts',
      oldText,
      newText,
      hunkIndex: 0,
      ignoreWhitespace: true,
    } as Parameters<typeof buildHunkPatch>[0] & { ignoreWhitespace?: boolean });
    assert.ok(patch);
    assert.match(patch, /\+  const v22 = 999;/, 'hunk 0 in ignoreWhitespace view must patch line 22');
    assert.doesNotMatch(patch, /const v2 = 2;/, 'must not patch the hidden indentation hunk at line 2');
  });

  it('R-08: isFormattingOnlyChange runs in linear O(N) time without Myers diffArrays blowup on large rewritten files', () => {
    // Keep combined length under MAX_SEMANTIC_CHARS (262,144) so it exercises the full token comparison path!
    const oldBig = Array.from({ length: 1600 }, (_, i) => `export const item_${i} = { id: ${i}, label: "old_${i}", active: true };`).join('\n') + '\n';
    const newBig = Array.from({ length: 1600 }, (_, i) => `export const renamed_${i} = { id: ${i + 1}, label: "new_${i}", active: false };`).join('\n') + '\n';
    assert.ok(oldBig.length + newBig.length < 262_144);
    const t0 = performance.now();
    const res = isFormattingOnlyChange(oldBig, newBig, 'src/huge.test.ts');
    const elapsedMs = performance.now() - t0;
    assert.equal(res, false);
    assert.ok(elapsedMs < 200, `expected < 200ms linear check, took ${elapsedMs.toFixed(1)}ms`);
  });

  it('R-09: buildHunkPatch and buildSelectedLinesPatch keep a/ and b/ headers for tracked empty files', () => {
    const addFirstLineToTrackedEmpty = buildHunkPatch({
      oldPath: 'src/init.py',
      newPath: 'src/init.py',
      oldText: '',
      newText: 'x = 1\n',
      hunkIndex: 0,
      status: 'M',
    } as Parameters<typeof buildHunkPatch>[0] & { status?: string });
    assert.ok(addFirstLineToTrackedEmpty);
    assert.match(addFirstLineToTrackedEmpty, /^--- a\/src\/init\.py\n\+\+\+ b\/src\/init\.py\n@@ -0,0 \+1,1 @@/);

    const clearTrackedFile = buildHunkPatch({
      oldPath: 'src/init.py',
      newPath: 'src/init.py',
      oldText: 'x = 1\n',
      newText: '',
      hunkIndex: 0,
      status: 'M',
    } as Parameters<typeof buildHunkPatch>[0] & { status?: string });
    assert.ok(clearTrackedFile);
    assert.match(clearTrackedFile, /^--- a\/src\/init\.py\n\+\+\+ b\/src\/init\.py\n@@ -1,1 \+0,0 @@/);
  });

  it('G03 & G13: buildHunkPatch computes standalone hunk coordinates without prior hunk drift and emits 100755 mode header', () => {
    const repeatedBlock = ['function block() {', '  const a = 1;', '  const target = 0;', '  const b = 2;', '}'];
    const filler = Array.from({ length: 15 }, (_, i) => `const spacer_${i} = ${i};`);
    const oldLines = ['// top', ...filler, ...repeatedBlock, ...filler, ...repeatedBlock];
    // Hunk 0 inserts 10 lines at top; Hunk 1 modifies `target = 0` inside the FIRST repeated block (around line 19)
    const inserted10 = Array.from({ length: 10 }, (_, i) => `// extra_${i}`);
    const modBlock = ['function block() {', '  const a = 1;', '  const target = 99;', '  const b = 2;', '}'];
    const newLines = ['// top', ...inserted10, ...filler, ...modBlock, ...filler, ...repeatedBlock];

    const hunk1Stage = buildHunkPatch({
      oldPath: 'src/dup.ts',
      newPath: 'src/dup.ts',
      oldText: oldLines.join('\n') + '\n',
      newText: newLines.join('\n') + '\n',
      hunkIndex: 1,
      target: 'stage',
      status: 'M',
    });
    assert.ok(hunk1Stage);
    const parsed = parsePatch(hunk1Stage);
    assert.equal(parsed[0]?.hunks.length, 1);
    assert.equal(
      parsed[0]?.hunks[0]?.oldStart,
      parsed[0]?.hunks[0]?.newStart,
      'standalone forward hunk patch must not carry +10 newStart offset from unselected hunk 0',
    );

    const execNewPatch = buildHunkPatch({
      oldPath: 'scripts/run.sh',
      newPath: 'scripts/run.sh',
      oldText: '',
      newText: '#!/usr/bin/env bash\necho ok\n',
      hunkIndex: 0,
      target: 'stage',
      status: 'U',
      newMode: '100755',
    } as Parameters<typeof buildHunkPatch>[0] & { newMode?: string | null });
    assert.ok(execNewPatch);
    assert.match(execNewPatch, /^diff --git a\/scripts\/run\.sh b\/scripts\/run\.sh\nnew file mode 100755\n--- \/dev\/null/);
  });

  it('G04: excludes regex interior spaces, HTML/JSX text boundary spaces, and Markdown hard line breaks from formatting-only', () => {
    assert.equal(
      isFormattingOnlyChange('const re = /a b/g;\n', 'const re = /a  b/g;\n', 'src/re.js'),
      false,
      'JS regex space change alters pattern semantics',
    );
    assert.equal(
      isFormattingOnlyChange('return /foo bar/.test(s);\n', 'return /foo  bar/.test(s);\n', 'src/re.ts'),
      false,
      'JS regex after return keyword must preserve interior spaces',
    );
    assert.equal(
      isFormattingOnlyChange('<div><span>a</span> <span>b</span></div>\n', '<div><span>a</span><span>b</span></div>\n', 'src/view.html'),
      false,
      'HTML inter-element space alters rendered layout',
    );
    assert.equal(
      isFormattingOnlyChange('export const V = () => <p>hello </p>;\n', 'export const V = () => <p>hello</p>;\n', 'src/view.tsx'),
      false,
      'JSX trailing text space before closing tag alters rendered text',
    );
    assert.equal(
      isFormattingOnlyChange('First line  \nSecond line\n', 'First line\nSecond line\n', 'README.md'),
      false,
      'Markdown trailing two-space hard break must not be discarded as formatting noise',
    );
  });

  it('G14: buildDiffModel completes quickly on 4,000 completely rewritten lines without stalling renderer', () => {
    const oldBig = Array.from({ length: 4000 }, (_, i) => `old_line_${i}_content`).join('\n') + '\n';
    const newBig = Array.from({ length: 4000 }, (_, i) => `new_line_${i}_content`).join('\n') + '\n';
    const t0 = performance.now();
    const model = buildDiffModel(oldBig, newBig, { filePath: 'src/large.ts' });
    const elapsedMs = performance.now() - t0;
    assert.equal(model.deletions, 4000);
    assert.equal(model.additions, 4000);
    assert.ok(elapsedMs < 600, `expected < 600ms on 4,000 rewritten lines, took ${elapsedMs.toFixed(1)}ms`);
  });

  it('R3-P1-1 & P2-6 & P2-2: preserves JS sparse array holes, unifies analyzeSemanticDiff guards, budgets filterFormattingNoise on 4,000 lines, and keeps -text CRLF in fallback patches', () => {
    // P1-1a: `[].length` (0) vs `[,].length` (1) is an array hole, NEVER a trailing comma
    assert.equal(isFormattingOnlyChange('export const n = [].length;\n', 'export const n = [,].length;\n', 'src/arr.js'), false);
    assert.equal(isFormattingOnlyChange('export const a = [1,];\n', 'export const a = [1,,];\n', 'src/arr.ts'), false);
    assert.equal(isFormattingOnlyChange('export const a = [1, 2];\n', 'export const a = [1, 2,];\n', 'src/arr.ts'), true);

    // P1-1c: Python multiline string trailing spaces must ALSO report `formattingOnlyFile: false` in `buildDiffModel`
    const pyOld = 'msg = """hello  \nworld"""\n';
    const pyNew = 'msg = """hello\nworld"""\n';
    assert.equal(isFormattingOnlyChange(pyOld, pyNew, 'app.py'), false);
    const pyModel = buildDiffModel(pyOld, pyNew, { filePath: 'app.py', filterFormattingNoise: true });
    assert.equal(pyModel.formattingOnlyFile, false, 'detail view must agree with sidebar conservative check');

    // P2-6: 4,000 rewritten TypeScript lines WITH `filterFormattingNoise: true` stays fast (< 250ms)
    const oldTs = Array.from({ length: 4000 }, (_, i) => `export const oldVal_${i} = compute(${i}, "alpha_${i}");`).join('\n') + '\n';
    const newTs = Array.from({ length: 4000 }, (_, i) => `export const newVal_${i} = transform(${i + 1}, "beta_${i}");`).join('\n') + '\n';
    const t0 = performance.now();
    const bigFiltered = buildDiffModel(oldTs, newTs, { filePath: 'src/big.ts', filterFormattingNoise: true });
    const elapsed = performance.now() - t0;
    assert.equal(bigFiltered.formattingOnlyFile, false);
    assert.ok(elapsed < 600, `expected < 600ms with filterFormattingNoise on 4,000 TS lines, took ${elapsed.toFixed(1)}ms`);

    // P2-2: 1,400-line CRLF new file (`> 1200` fallback hunk) retains `\r\n` on every added line
    const crlf1400 = Array.from({ length: 1400 }, (_, i) => `row_${i}=value_${i}`).join('\r\n') + '\r\n';
    const crlfPatch = buildHunkPatch({
      oldPath: 'data/raw.dat',
      newPath: 'data/raw.dat',
      oldText: '',
      newText: crlf1400,
      hunkIndex: 0,
      target: 'stage',
      status: 'U',
    });
    assert.ok(crlfPatch);
    const crlfMatches = crlfPatch.match(/\+row_\d+=value_\d+\r\n/g) ?? [];
    assert.equal(crlfMatches.length, 1400, 'all 1,400 added lines in fallback hunk must preserve CRLF');
  });

  it('R4-#1 & #9: rejects "use strict" template-literal swap, control-flow empty semicolons, and JSX <pre> whitespace from formatting-only, and C-quotes TAB/LF patch headers', () => {
    // #1a: Directive prologue `"use strict"` -> `` `use strict` `` disables strict mode semantics!
    const strictOld = 'export function check() {\n  "use strict";\n  return (function () { return typeof this; })();\n}\n';
    const strictNew = 'export function check() {\n  `use strict`;\n  return (function () { return typeof this; })();\n}\n';
    assert.equal(isFormattingOnlyChange(strictOld, strictNew, 'src/strict.js'), false);
    assert.equal(buildDiffModel(strictOld, strictNew, { filePath: 'src/strict.js', filterFormattingNoise: true }).formattingOnlyFile, false);

    // #1b: Removing empty-statement semicolon after `if (...)` / `while (...)` / `for (...)` / `else` changes control flow!
    const emptySemiOld = 'export function count(ok: boolean) {\n  let n = 0;\n  if (ok);\n    n += 1;\n  return n;\n}\n';
    const emptySemiNew = 'export function count(ok: boolean) {\n  let n = 0;\n  if (ok)\n    n += 1;\n  return n;\n}\n';
    assert.equal(isFormattingOnlyChange(emptySemiOld, emptySemiNew, 'src/cond.ts'), false);
    assert.equal(buildDiffModel(emptySemiOld, emptySemiNew, { filePath: 'src/cond.ts', filterFormattingNoise: true }).formattingOnlyFile, false);

    // #1c: Adding spaces inside JSX `<pre>` (or between words in JSX text children) alters visible rendered text!
    const jsxPreOld = 'export const View = () => <pre>alpha beta</pre>;\n';
    const jsxPreNew = 'export const View = () => <pre>alpha   beta</pre>;\n';
    assert.equal(isFormattingOnlyChange(jsxPreOld, jsxPreNew, 'src/View.tsx'), false);
    assert.equal(buildDiffModel(jsxPreOld, jsxPreNew, { filePath: 'src/View.tsx', filterFormattingNoise: true }).formattingOnlyFile, false);

    // #9: Patch headers for filenames containing TAB or LF must use Git C-style quoting
    const tabPatch = buildHunkPatch({
      oldPath: 'src/a\tb.ts',
      newPath: 'src/a\tb.ts',
      oldText: 'export const x = 1;\n',
      newText: 'export const x = 2;\n',
      hunkIndex: 0,
      target: 'stage',
      status: 'M',
    });
    assert.ok(tabPatch);
    assert.match(tabPatch, /^--- "a\/src\/a\\tb\.ts"\n\+\+\+ "b\/src\/a\\tb\.ts"\n/);

    const lfPatch = buildHunkPatch({
      oldPath: 'src/line\nname.ts',
      newPath: 'src/line\nname.ts',
      oldText: 'export const y = 1;\n',
      newText: 'export const y = 2;\n',
      hunkIndex: 0,
      target: 'stage',
      status: 'M',
    });
    assert.ok(lfPatch);
    assert.match(lfPatch, /^--- "a\/src\/line\\nname\.ts"\n\+\+\+ "b\/src\/line\\nname\.ts"\n/);
  });

  it('R5-#1 & #13: excludes JS ++/-- newline ASI shift, nested JSX <pre> spaces, and shell escaped trailing spaces from formatting-only, and preserves emoji+TAB patch paths', () => {
    // #1a: `a++\nb` ([2, 2]) vs `a\n++b` ([1, 3]) changes runtime result due to No-LineTerminator-Here before postfix `++`
    const incOld = 'export function counter() {\n  let a = 1, b = 2;\n  a++\n  b\n  return [a, b];\n}\n';
    const incNew = 'export function counter() {\n  let a = 1, b = 2;\n  a\n  ++b\n  return [a, b];\n}\n';
    assert.equal(isFormattingOnlyChange(incOld, incNew, 'src/counter.js'), false);
    assert.equal(buildDiffModel(incOld, incNew, { filePath: 'src/counter.js', filterFormattingNoise: true }).formattingOnlyFile, false);

    // #1b: Nested JSX inside `{ ok ? <pre>...</pre> : null }` alters rendered text when space changes
    const nestedJsxOld = 'export const View = ({ ok }: { ok: boolean }) => <div>{ok ? <pre>a  b</pre> : null}</div>;\n';
    const nestedJsxNew = 'export const View = ({ ok }: { ok: boolean }) => <div>{ok ? <pre>a b</pre> : null}</div>;\n';
    assert.equal(isFormattingOnlyChange(nestedJsxOld, nestedJsxNew, 'src/View.tsx'), false);
    assert.equal(buildDiffModel(nestedJsxOld, nestedJsxNew, { filePath: 'src/View.tsx', filterFormattingNoise: true }).formattingOnlyFile, false);

    // #1c: Shell backslash-escaped trailing space (`echo a \ ` vs `echo a \`) alters line continuation & argument value
    const shOld = '#!/bin/sh\nprintf "%s" a\\ \necho next\n';
    const shNew = '#!/bin/sh\nprintf "%s" a\\\necho next\n';
    assert.equal(isFormattingOnlyChange(shOld, shNew, 'scripts/run.sh'), false);
    assert.equal(buildDiffModel(shOld, shNew, { filePath: 'scripts/run.sh', filterFormattingNoise: true }).formattingOnlyFile, false);

    // #13: Filename containing surrogate-pair emoji AND TAB round-trips cleanly without U+FFFD
    const emojiTabPath = 'src/🚀\tnote.ts';
    const emojiPatch = buildHunkPatch({
      oldPath: emojiTabPath,
      newPath: emojiTabPath,
      oldText: 'export const v = 1;\n',
      newText: 'export const v = 2;\n',
      hunkIndex: 0,
      target: 'stage',
      status: 'M',
    });
    assert.ok(emojiPatch);
    assert.equal(emojiPatch.includes('\uFFFD'), false, '#13: patch header must not contain replacement character');
  });

  it('R6-#1: excludes JSX cross-line word-joining newline removal, YAML literal block trailing spaces, and shell multiline quoted trailing spaces from formatting-only', () => {
    // 1) JSX: removing newline between `Hello,` and `world` removes the rendered space (`"Hello, world"` -> `"Hello,world"`)
    const jsxCrossLineOld = 'export const Greet = () => (\n  <div>\n    Hello,\n    world\n  </div>\n);\n';
    const jsxCrossLineNew = 'export const Greet = () => (\n  <div>Hello,world</div>\n);\n';
    assert.equal(isFormattingOnlyChange(jsxCrossLineOld, jsxCrossLineNew, 'src/Greet.tsx'), false);
    assert.equal(
      buildDiffModel(jsxCrossLineOld, jsxCrossLineNew, { filePath: 'src/Greet.tsx', filterFormattingNoise: true }).formattingOnlyFile,
      false,
    );

    // 2) YAML literal block (`|`) and folded block (`>`) trailing/interior spaces change parsed scalar string
    const yamlBlockOld = 'title: app\ndescription: |\n  first line   \n  second line\n';
    const yamlBlockNew = 'title: app\ndescription: |\n  first line\n  second line\n';
    assert.equal(isFormattingOnlyChange(yamlBlockOld, yamlBlockNew, 'config/app.yaml'), false);
    assert.equal(
      buildDiffModel(yamlBlockOld, yamlBlockNew, { filePath: 'config/app.yaml', filterFormattingNoise: true }).formattingOnlyFile,
      false,
    );

    // 3) Shell multiline double-quoted and single-quoted trailing spaces change command output
    const shMultilineDqOld = '#!/bin/sh\nmsg="hello   \nworld"\nprintf "%s" "$msg"\n';
    const shMultilineDqNew = '#!/bin/sh\nmsg="hello\nworld"\nprintf "%s" "$msg"\n';
    assert.equal(isFormattingOnlyChange(shMultilineDqOld, shMultilineDqNew, 'scripts/deploy.sh'), false);
    assert.equal(
      buildDiffModel(shMultilineDqOld, shMultilineDqNew, { filePath: 'scripts/deploy.sh', filterFormattingNoise: true }).formattingOnlyFile,
      false,
    );

    const shMultilineSqOld = "#!/bin/sh\nmsg='alpha  \nbeta'\nprintf '%s' \"$msg\"\n";
    const shMultilineSqNew = "#!/bin/sh\nmsg='alpha\nbeta'\nprintf '%s' \"$msg\"\n";
    assert.equal(isFormattingOnlyChange(shMultilineSqOld, shMultilineSqNew, 'scripts/deploy.sh'), false);
    assert.equal(
      buildDiffModel(shMultilineSqOld, shMultilineSqNew, { filePath: 'scripts/deploy.sh', filterFormattingNoise: true }).formattingOnlyFile,
      false,
    );
  });

  it('R7-#1: excludes JSX visible child quote swap, YAML anchored multiline trailing spaces, and Go ASI newline before `{` from formatting-only', () => {
    // 1) JSX child text `'hello'` -> `"hello"` changes visible rendered text in React (whereas JSX attribute quotes remain formatting-only)
    const jsxChildQuoteOld = "export const QuoteView = () => <div>'hello'</div>;\n";
    const jsxChildQuoteNew = 'export const QuoteView = () => <div>"hello"</div>;\n';
    assert.equal(isFormattingOnlyChange(jsxChildQuoteOld, jsxChildQuoteNew, 'src/QuoteView.tsx'), false);
    assert.equal(
      buildDiffModel(jsxChildQuoteOld, jsxChildQuoteNew, { filePath: 'src/QuoteView.tsx', filterFormattingNoise: true }).formattingOnlyFile,
      false,
    );
    assert.equal(
      isFormattingOnlyChange(
        "export const AttrView = () => <div title='hello'>same</div>;\n",
        'export const AttrView = () => <div title="hello">same</div>;\n',
        'src/AttrView.tsx',
      ),
      true,
      'JSX attribute single-to-double quote change remains formatting-only',
    );

    // 2) YAML anchored multiline block/flow value adding trailing spaces changes parsed string
    const yamlAnchorBlockOld = 'defaults: &base |\n  line1\n  line2\n';
    const yamlAnchorBlockNew = 'defaults: &base |\n  line1   \n  line2\n';
    assert.equal(isFormattingOnlyChange(yamlAnchorBlockOld, yamlAnchorBlockNew, 'config/settings.yaml'), false);
    assert.equal(
      buildDiffModel(yamlAnchorBlockOld, yamlAnchorBlockNew, { filePath: 'config/settings.yaml', filterFormattingNoise: true })
        .formattingOnlyFile,
      false,
    );

    const yamlAnchorFlowOld = 'summary: &sum\n  hello\n\n  world\n';
    const yamlAnchorFlowNew = 'summary: &sum\n  hello\n    \n  world\n';
    assert.equal(isFormattingOnlyChange(yamlAnchorFlowOld, yamlAnchorFlowNew, 'config/settings.yml'), false);
    assert.equal(
      buildDiffModel(yamlAnchorFlowOld, yamlAnchorFlowNew, { filePath: 'config/settings.yml', filterFormattingNoise: true })
        .formattingOnlyFile,
      false,
    );

    // 3) Go ASI: newline between `switch option()` and `{` inserts `;` (`switch option(); true {`), flipping output from `off` to `on`!
    const goOld = [
      'package main',
      'import "fmt"',
      'func option() bool { return false }',
      'func main() {',
      '\tswitch option() {',
      '\tcase false:',
      '\t\tfmt.Println("off")',
      '\tdefault:',
      '\t\tfmt.Println("on")',
      '\t}',
      '}',
    ].join('\n') + '\n';
    const goNew = goOld.replace('\tswitch option() {', '\tswitch option()\n\t{');
    assert.equal(isFormattingOnlyChange(goOld, goNew, 'cmd/main.go'), false);
    assert.equal(
      buildDiffModel(goOld, goNew, { filePath: 'cmd/main.go', filterFormattingNoise: true }).formattingOnlyFile,
      false,
    );
  });

  it('R8-#1: excludes JSX visible text entity semicolon (`&copy;`), punctuation (`[one,]`), and `export default <p>` quotes from formatting-only while keeping JSX `{...}` expression formatting', () => {
    // 1) Deleting `;` from `&copy;` in JSX text changes React rendered text from `©` to `&copy`
    const entityOld = 'export const Footer = () => <footer>&copy; 2026</footer>;\n';
    const entityNew = 'export const Footer = () => <footer>&copy 2026</footer>;\n';
    assert.equal(isFormattingOnlyChange(entityOld, entityNew, 'src/Footer.tsx'), false);
    const entityModel = buildDiffModel(entityOld, entityNew, { filePath: 'src/Footer.tsx', filterFormattingNoise: true });
    assert.equal(entityModel.formattingOnlyFile, false);
    assert.equal(entityModel.hunks.every((h) => !h.formattingOnly), true);

    // 2) Deleting `,` from `[one,]` in JSX text changes visible rendered text from `[one,]` to `[one]`
    const commaOld = 'export const ListHint = () => <span>[one,]</span>;\n';
    const commaNew = 'export const ListHint = () => <span>[one]</span>;\n';
    assert.equal(isFormattingOnlyChange(commaOld, commaNew, 'src/ListHint.tsx'), false);
    const commaModel = buildDiffModel(commaOld, commaNew, { filePath: 'src/ListHint.tsx', filterFormattingNoise: true });
    assert.equal(commaModel.formattingOnlyFile, false);
    assert.equal(commaModel.hunks.every((h) => !h.formattingOnly), true);

    // 3) `export default <p>Open "Settings"</p>` -> `'Settings'` changes visible quotes in React output
    const exportDefaultOld = 'export default <p>Open "Settings"</p>;\n';
    const exportDefaultNew = "export default <p>Open 'Settings'</p>;\n";
    assert.equal(isFormattingOnlyChange(exportDefaultOld, exportDefaultNew, 'src/Prompt.tsx'), false);
    const exportDefaultModel = buildDiffModel(exportDefaultOld, exportDefaultNew, {
      filePath: 'src/Prompt.tsx',
      filterFormattingNoise: true,
    });
    assert.equal(exportDefaultModel.formattingOnlyFile, false);
    assert.equal(exportDefaultModel.hunks.every((h) => !h.formattingOnly), true);

    // 4) Normal JS expression inside JSX `{...}` and JSX attribute quotes still classify as formatting-only
    const jsExprOld = "export default <p title='hint'>{[one,]}</p>;\n";
    const jsExprNew = 'export default <p title="hint">{[one]}</p>\n';
    assert.equal(isFormattingOnlyChange(jsExprOld, jsExprNew, 'src/ExprOk.tsx'), true);
  });

  it('R9-#1: excludes JSX child text edits (`[end,]`->`[end]`, `&copy;`->`&copy`) inside elements with multiline string attributes and rejects unparsed/ambiguous JSX', () => {
    // 1) Multiline double-quoted `title` attribute + `[end,]` -> `[end]` in JSX child text
    const mlCommaOld = 'export const Settings = () => (\n  <p title="first line\nsecond line">[end,]</p>\n);\n';
    const mlCommaNew = 'export const Settings = () => (\n  <p title="first line\nsecond line">[end]</p>\n);\n';
    assert.equal(isFormattingOnlyChange(mlCommaOld, mlCommaNew, 'src/Settings.tsx'), false);
    const mlCommaModel = buildDiffModel(mlCommaOld, mlCommaNew, { filePath: 'src/Settings.tsx', filterFormattingNoise: true });
    assert.equal(mlCommaModel.formattingOnlyFile, false);
    assert.equal(mlCommaModel.hunks.every((h) => !h.formattingOnly), true);

    // 2) Multiline attribute + `&copy;` -> `&copy` in JSX child text
    const mlEntityOld = 'export default (\n  <p\n    title="line A\nline B"\n  >\n    Copyright &copy;\n  </p>\n);\n';
    const mlEntityNew = 'export default (\n  <p\n    title="line A\nline B"\n  >\n    Copyright &copy\n  </p>\n);\n';
    assert.equal(isFormattingOnlyChange(mlEntityOld, mlEntityNew, 'src/Copyright.tsx'), false);
    const mlEntityModel = buildDiffModel(mlEntityOld, mlEntityNew, {
      filePath: 'src/Copyright.tsx',
      filterFormattingNoise: true,
    });
    assert.equal(mlEntityModel.formattingOnlyFile, false);
    assert.equal(mlEntityModel.hunks.every((h) => !h.formattingOnly), true);

    // 3) Ambiguous / unrecognised JSX structure must exit formatting-only candidates rather than stripping visible text
    const unclosedJsxOld = 'export const Broken = () => <Widget prop="a\nb">[end,]</Other>;\n';
    const unclosedJsxNew = 'export const Broken = () => <Widget prop="a\nb">[end]</Other>;\n';
    assert.equal(isFormattingOnlyChange(unclosedJsxOld, unclosedJsxNew, 'src/Broken.tsx'), false);
  });

  it('R10-#1: treats backslash inside JSX quoted attributes literally (no JS string escape) so `<input path="C:\\" defaultValue="Code: [end,]" />` is never formatting-only', () => {
    const jsxBackslashOld = 'export const Field = () => <input data-dir="C:\\" defaultValue="Code: [end,]" />;\n';
    const jsxBackslashNew = 'export const Field = () => <input data-dir="C:\\" defaultValue="Code: [end]" />;\n';
    assert.equal(isFormattingOnlyChange(jsxBackslashOld, jsxBackslashNew, 'src/Field.tsx'), false);
    const model = buildDiffModel(jsxBackslashOld, jsxBackslashNew, { filePath: 'src/Field.tsx', filterFormattingNoise: true });
    assert.equal(model.formattingOnlyFile, false);
    assert.equal(model.hunks.every((h) => !h.formattingOnly), true);

    // Ordinary JSX attribute delimiter quote reformatting (`"` <-> `'`) with identical value remains formatting-only
    const jsxQuoteOld = 'export const Field = () => <input data-dir="C:\\" placeholder="hello" />;\n';
    const jsxQuoteNew = "export const Field = () => <input data-dir='C:\\' placeholder='hello' />;\n";
    assert.equal(isFormattingOnlyChange(jsxQuoteOld, jsxQuoteNew, 'src/Field.tsx'), true);
  });
});
