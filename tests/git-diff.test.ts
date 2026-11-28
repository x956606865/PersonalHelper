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
});
