import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyManualResultEdit,
  composeConflictResult,
  countRemainingConflicts,
  hasConflictMarkers,
  parseConflictDocument,
} from '../src/core/git-merge';
import type { ConflictBlockDecision } from '../src/core/git-merge';

describe('Git M4 3-way merge parser, 4-state decisions, manual block preservation and marker detection', () => {
  const baseText = [
    'import { config } from "./config";',
    '',
    'export function greet(name: string) {',
    '  return "Hello, " + name;',
    '}',
    '',
    'export const timeout = 1000;',
  ].join('\n') + '\n';

  const worktreeText = [
    'import { config } from "./config";',
    '',
    'export function greet(name: string) {',
    '<<<<<<< HEAD',
    '  return `Hi, ${name}!`;',
    '=======',
    '  return `Welcome, ${name}`;',
    '>>>>>>> feature/welcome',
    '}',
    '',
    '<<<<<<< HEAD',
    'export const timeout = 3000;',
    '||||||| merged common ancestors',
    'export const timeout = 1000;',
    '=======',
    'export const timeout = 5000;',
    '>>>>>>> feature/welcome',
  ].join('\n') + '\n';

  it('parses standard 2-way and diff3 conflict blocks, aligns base lines, and supports all 4 choices', () => {
    const doc = parseConflictDocument({
      code: 'UU',
      baseText,
      oursText: null,
      theirsText: null,
      worktreeText,
    });
    assert.equal(doc.conflicts.length, 2);
    assert.deepEqual(doc.conflicts[0]?.oursLines, ['  return `Hi, ${name}!`;']);
    assert.deepEqual(doc.conflicts[0]?.theirsLines, ['  return `Welcome, ${name}`;']);
    assert.deepEqual(doc.conflicts[0]?.baseLines, ['  return "Hello, " + name;']);
    assert.deepEqual(doc.conflicts[1]?.baseLines, ['export const timeout = 1000;']);

    const decisions: Record<number, ConflictBlockDecision> = {};
    assert.equal(countRemainingConflicts(doc, decisions), 2);
    assert.equal(hasConflictMarkers(composeConflictResult(doc, decisions)), true);

    decisions[0] = { choice: 'both-current-first' };
    decisions[1] = { choice: 'incoming' };
    assert.equal(countRemainingConflicts(doc, decisions), 0);

    const resolved = composeConflictResult(doc, decisions);
    assert.equal(hasConflictMarkers(resolved), false);
    assert.match(resolved, /return `Hi, \$\{name\}!`;\n  return `Welcome, \$\{name\}`;/);
    assert.match(resolved, /export const timeout = 5000;/);

    decisions[0] = { choice: 'both-incoming-first' };
    decisions[1] = { choice: 'current' };
    const swapped = composeConflictResult(doc, decisions);
    assert.match(swapped, /return `Welcome, \$\{name\}`;\n  return `Hi, \$\{name\}!`;/);
    assert.match(swapped, /export const timeout = 3000;/);
  });

  it('preserves manual edits in block 0 when clicking quick choice buttons on block 1', () => {
    const doc = parseConflictDocument({
      code: 'UU',
      baseText,
      oursText: null,
      theirsText: null,
      worktreeText,
    });
    let decisions: Record<number, ConflictBlockDecision> = {
      0: { choice: 'current' },
      1: { choice: 'unresolved' },
    };
    const beforeEdit = composeConflictResult(doc, decisions);
    const manuallyFused = beforeEdit.replace(
      '  return `Hi, ${name}!`;',
      '  return `Hi & Welcome, ${name}!`;',
    );
    const updated = applyManualResultEdit(doc, decisions, manuallyFused);
    decisions = updated.decisions;
    assert.equal(decisions[0]?.choice, 'manual');
    assert.equal(countRemainingConflicts(updated.doc, decisions), 1);

    // Clicking 'incoming' on conflict block 1 must NOT overwrite block 0's manual fusion
    decisions = { ...decisions, 1: { choice: 'incoming' } };
    assert.equal(countRemainingConflicts(updated.doc, decisions), 0);
    const finalResult = composeConflictResult(updated.doc, decisions);
    assert.match(finalResult, /Hi & Welcome, \$\{name\}!/);
    assert.match(finalResult, /export const timeout = 5000;/);
  });

  it('handles AA (no base) and UD / DU (modify-delete) conflict documents cleanly', () => {
    const aaDoc = parseConflictDocument({
      code: 'AA',
      baseText: null,
      oursText: 'const v = "ours";\n',
      theirsText: 'const v = "theirs";\n',
      worktreeText: '<<<<<<< HEAD\nconst v = "ours";\n=======\nconst v = "theirs";\n>>>>>>> topic\n',
    });
    assert.equal(aaDoc.conflicts.length, 1);
    assert.deepEqual(aaDoc.conflicts[0]?.baseLines, []);

    const udDoc = parseConflictDocument({
      code: 'UD',
      baseText: 'old\n',
      oursText: 'modified-by-ours\n',
      theirsText: null,
      worktreeText: 'modified-by-ours\n',
    });
    assert.equal(udDoc.isModifyDelete, true);
    assert.equal(udDoc.conflicts.length, 1);
    assert.equal(
      composeConflictResult(udDoc, { 0: { choice: 'current' } }),
      'modified-by-ours\n',
    );
  });

  it('G15, G16, G17 & G18: preserves CRLF, parses custom conflict-marker-size, flags unparsed conflicts, and bounds manual edits', () => {
    // G15: CRLF line endings preserved on clean context and resolved blocks
    const crlfWt = [
      'const header = 1;',
      '<<<<<<< HEAD',
      'const mode = "ours";',
      '=======',
      'const mode = "theirs";',
      '>>>>>>> branch',
      'const footer = 2;',
    ].join('\r\n') + '\r\n';
    const crlfDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'const header = 1;\r\nconst mode = "base";\r\nconst footer = 2;\r\n',
      oursText: 'const header = 1;\r\nconst mode = "ours";\r\nconst footer = 2;\r\n',
      theirsText: 'const header = 1;\r\nconst mode = "theirs";\r\nconst footer = 2;\r\n',
      worktreeText: crlfWt,
    });
    assert.equal(
      composeConflictResult(crlfDoc, { 0: { choice: 'current' } }),
      'const header = 1;\r\nconst mode = "ours";\r\nconst footer = 2;\r\n',
    );

    // G16: custom `conflict-marker-size=5` (`<<<<<`, `=====`, `>>>>>`)
    const marker5Wt = 'top\n<<<<< HEAD\nours-5\n=====\ntheirs-5\n>>>>> topic\nbottom\n';
    assert.equal(hasConflictMarkers(marker5Wt), true);
    const marker5Doc = parseConflictDocument({
      code: 'UU',
      baseText: 'top\nbase-5\nbottom\n',
      oursText: 'top\nours-5\nbottom\n',
      theirsText: 'top\ntheirs-5\nbottom\n',
      worktreeText: marker5Wt,
    });
    assert.equal(marker5Doc.conflicts.length, 1);
    assert.equal(composeConflictResult(marker5Doc, { 0: { choice: 'incoming' } }), 'top\ntheirs-5\nbottom\n');

    // G17: `-merge` attribute leaves worktree without markers while stages 2 & 3 remain unmerged
    const noMarkerDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'v0\n',
      oursText: 'v-ours\n',
      theirsText: 'v-theirs\n',
      worktreeText: 'v-ours\n',
    });
    assert.equal((noMarkerDoc as { unparsedConflict?: boolean }).unparsedConflict, true);
    assert.equal(countRemainingConflicts(noMarkerDoc, {}), 1, 'unparsed UU conflict must never report 0 remaining conflicts');

    // G18: manual edit spanning conflict #0 + middle clean context must NOT swallow untouched conflict #1
    const twoBlockWt = [
      '<<<<<<< HEAD',
      'c1-ours',
      '=======',
      'c1-theirs',
      '>>>>>>> topic',
      'ctx-mid',
      '<<<<<<< HEAD',
      'c2-ours',
      '=======',
      'c2-theirs',
      '>>>>>>> topic',
    ].join('\n') + '\n';
    const twoDoc = parseConflictDocument({
      code: 'UU',
      baseText: null,
      oursText: null,
      theirsText: null,
      worktreeText: twoBlockWt,
    });
    const initDec: Record<number, ConflictBlockDecision> = {
      0: { choice: 'current' },
      1: { choice: 'current' },
    };
    // Composed is `c1-ours\nctx-mid\nc2-ours\n`. Replace `c1-ours\nctx-mid` while leaving `c2-ours` untouched:
    const afterManual = applyManualResultEdit(twoDoc, initDec, 'c1-manual\nctx-edited\nc2-ours\n');
    const switchedSecond = { ...afterManual.decisions, 1: { choice: 'incoming' as const } };
    assert.equal(
      composeConflictResult(afterManual.doc, switchedSecond),
      'c1-manual\nctx-edited\nc2-theirs\n',
      'switching conflict #1 to incoming must not duplicate c2-ours',
    );
  });

  it('R3-P2-3: preserves mixed LF/CRLF line endings outside conflicts and omits extra EOF newline when chosen side has none', () => {
    const mixedWt =
      'lf-header\n' +
      'crlf-second\r\n' +
      '<<<<<<< HEAD\r\n' +
      'ours-body\r\n' +
      '=======\r\n' +
      'theirs-body\r\n' +
      '>>>>>>> branch\r\n' +
      'lf-footer\n';
    const mixedDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'lf-header\ncrlf-second\r\nbase-body\r\nlf-footer\n',
      oursText: 'lf-header\ncrlf-second\r\nours-body\r\nlf-footer\n',
      theirsText: 'lf-header\ncrlf-second\r\ntheirs-body\r\nlf-footer\n',
      worktreeText: mixedWt,
    });
    assert.equal(
      composeConflictResult(mixedDoc, { 0: { choice: 'current' } }),
      'lf-header\ncrlf-second\r\nours-body\r\nlf-footer\n',
      'LF lines outside conflict must not be converted to CRLF',
    );

    // Both sides lack trailing newline at EOF while Git conflict marker ends with `\n`
    const noNlDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'top\nbase-end',
      oursText: 'top\nours-end',
      theirsText: 'top\ntheirs-end',
      worktreeText: 'top\n<<<<<<< HEAD\nours-end\n=======\ntheirs-end\n>>>>>>> branch\n',
    });
    assert.equal(
      composeConflictResult(noNlDoc, { 0: { choice: 'current' } }),
      'top\nours-end',
      'must not append trailing LF when oursText had no trailing newline',
    );
    assert.equal(
      composeConflictResult(noNlDoc, { 0: { choice: 'incoming' } }),
      'top\ntheirs-end',
      'must not append trailing LF when theirsText had no trailing newline',
    );

    // Modify-delete (`UD`) where surviving oursText has no trailing newline
    const udNoNl = parseConflictDocument({
      code: 'UD',
      baseText: 'old',
      oursText: 'ours-without-nl',
      theirsText: null,
      worktreeText: 'ours-without-nl',
    });
    assert.equal(composeConflictResult(udNoNl, { 0: { choice: 'current' } }), 'ours-without-nl');
  });
});
