import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyManualResultEdit,
  composeConflictResult,
  countRemainingConflicts,
  evaluateThreeWayStashText,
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

  it('R4-#2, #12 & #13: preserves Markdown Setext underline with trailing spaces, keeps untouched CRLF on manual edit, and handles 135,000-line conflicts without RangeError', () => {
    // #2: Markdown `ours` has `Guide`, `=======   ` (7 equals + 3 spaces), and 3 body lines
    const mdOurs = ['Guide', '=======   ', 'Body line 1', 'Body line 2', 'Body line 3'].join('\n') + '\n';
    const mdTheirs = ['Guide', '-------', 'Incoming line'].join('\n') + '\n';
    const mdWt = `<<<<<<< HEAD\n${mdOurs}=======\n${mdTheirs}>>>>>>> feature\n`;
    const mdDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'Guide\n',
      oursText: mdOurs,
      theirsText: mdTheirs,
      worktreeText: mdWt,
    });
    assert.equal(
      composeConflictResult(mdDoc, { 0: { choice: 'current' } }),
      mdOurs,
      '#2: trailing-space ======= underline must never truncate Markdown body',
    );

    // #13: Mixed/CRLF conflict block where user selects `current` (`KEEP\r\nOLD\r\n`) and manually edits ONLY line 2 in `<textarea>` (`KEEP\nNEW\n`)
    const crlfBlockWt = 'header-lf\n<<<<<<< HEAD\r\nKEEP\r\nOLD\r\n=======\r\nTHEIRS\r\n>>>>>>> branch\r\nfooter-lf\n';
    const crlfDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'header-lf\nKEEP\r\nBASE\r\nfooter-lf\n',
      oursText: 'header-lf\nKEEP\r\nOLD\r\nfooter-lf\n',
      theirsText: 'header-lf\nTHEIRS\r\nfooter-lf\n',
      worktreeText: crlfBlockWt,
    });
    const initialChoices = { 0: { choice: 'current' as const } };
    // HTML <textarea> normalizes CRLF -> LF in `editedText`
    const edited = applyManualResultEdit(crlfDoc, initialChoices, 'header-lf\nKEEP\nNEW\nfooter-lf\n');
    assert.equal(
      composeConflictResult(edited.doc, edited.decisions),
      'header-lf\nKEEP\r\nNEW\r\nfooter-lf\n',
      '#13: untouched line `KEEP` in manually edited block must retain its original CRLF',
    );

    // #12: 135,000-line context (~270 KB, well within 1 MiB) must not throw `RangeError: Maximum call stack size exceeded`
    const hugeCtx = 'a\n'.repeat(135_000);
    const hugeOurs = `${hugeCtx}ours-tail\n`;
    const hugeTheirs = `${hugeCtx}theirs-tail\n`;
    const hugeWt = `${hugeCtx}<<<<<<< HEAD\nours-tail\n=======\ntheirs-tail\n>>>>>>> feat\n`;
    const hugeDoc = parseConflictDocument({
      code: 'UU',
      baseText: `${hugeCtx}base-tail\n`,
      oursText: hugeOurs,
      theirsText: hugeTheirs,
      worktreeText: hugeWt,
    });
    const hugeComposed = composeConflictResult(hugeDoc, { 0: { choice: 'current' } });
    assert.equal(hugeComposed.length, hugeOurs.length, '#12: 135,000-line conflict must compose without stack overflow');
    assert.equal(hugeComposed, hugeOurs);
  });

  it('R5-#2, #3, #15 & #19: preserves shared tutorial conflict blocks, disambiguates duplicate ======= and 2-way |||||||, keeps shifted middle CRLF on paste, and allows resolved Markdown =======', () => {
    // #2: Shared Markdown tutorial code block with literal conflict markers in all 3 stages + real conflict at EOF
    const tutorialBlock = [
      '# Conflict Tutorial',
      '```text',
      '<<<<<<< HEAD',
      'tutorial-left',
      '=======',
      'tutorial-right',
      '>>>>>>> branch',
      '```',
    ].join('\n');
    const tutBase = `${tutorialBlock}\nstatus: base\n`;
    const tutOurs = `${tutorialBlock}\nstatus: current\n`;
    const tutTheirs = `${tutorialBlock}\nstatus: incoming\n`;
    const tutWt = `${tutorialBlock}\n<<<<<<< HEAD\nstatus: current\n=======\nstatus: incoming\n>>>>>>> side\n`;
    const tutDoc = parseConflictDocument({
      code: 'UU',
      baseText: tutBase,
      oursText: tutOurs,
      theirsText: tutTheirs,
      worktreeText: tutWt,
    });
    assert.equal(tutDoc.conflicts.length, 1, '#2: shared tutorial block must not be parsed as a conflict');
    assert.equal(
      composeConflictResult(tutDoc, { 0: { choice: 'current' } }),
      tutOurs,
      '#2: choosing current must preserve the shared tutorial block byte-for-byte',
    );

    // #3a: Real conflict where `ours` contains exact `=======` Markdown underline AND `Intro` appears in `theirs`
    const dupEqOurs = ['Guide', '=======', 'Intro', 'Current body'].join('\n') + '\n';
    const dupEqTheirs = ['Intro', 'Incoming body'].join('\n') + '\n';
    const dupEqWt = `<<<<<<< HEAD\n${dupEqOurs}=======\n${dupEqTheirs}>>>>>>> side\n`;
    const dupEqDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'Guide\n',
      oursText: dupEqOurs,
      theirsText: dupEqTheirs,
      worktreeText: dupEqWt,
    });
    assert.equal(composeConflictResult(dupEqDoc, { 0: { choice: 'current' } }), dupEqOurs, '#3a: repeated ======= heading must not truncate ours');

    // #3b: 2-way merge (`merge` style, NOT diff3) where `ours` contains `|||||||` (7 pipes)
    const pipesOurs = ['Guide', '|||||||', 'Body after seven pipes'].join('\n') + '\n';
    const pipesTheirs = ['Guide', 'Incoming paragraph'].join('\n') + '\n';
    const pipesWt = `<<<<<<< HEAD\n${pipesOurs}=======\n${pipesTheirs}>>>>>>> side\n`;
    const pipesDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'Guide\n',
      oursText: pipesOurs,
      theirsText: pipesTheirs,
      worktreeText: pipesWt,
    });
    assert.equal(
      composeConflictResult(pipesDoc, { 0: { choice: 'current' } }),
      pipesOurs,
      '#3b: 7 pipes inside 2-way ours must not be mistaken for diff3 base marker',
    );

    // #15: Multi-line paste changing first & last lines and inserting `Y` before middle `KEEP\r\n`
    const shiftWt = '<<<<<<< HEAD\nFIRST_OLD\nKEEP\r\nLAST_OLD\n=======\nOTHER\n>>>>>>> side\n';
    const shiftDoc = parseConflictDocument({
      code: 'UU',
      baseText: 'BASE\n',
      oursText: 'FIRST_OLD\nKEEP\r\nLAST_OLD\n',
      theirsText: 'OTHER\n',
      worktreeText: shiftWt,
    });
    const shiftEdited = applyManualResultEdit(
      shiftDoc,
      { 0: { choice: 'current' } },
      'FIRST_NEW\nY\nKEEP\nLAST_NEW\n',
    );
    assert.equal(
      composeConflictResult(shiftEdited.doc, shiftEdited.decisions),
      'FIRST_NEW\nY\nKEEP\r\nLAST_NEW\n',
      '#15: middle retained line KEEP must keep CRLF while inserted line Y gets LF',
    );

    // #19: Valid resolved Markdown with `=======` Setext heading must NOT trigger unresolved marker warning
    assert.equal(hasConflictMarkers('Guide\n=======\nParagraph\n'), false, '#19: standalone ======= heading is not a conflict marker');
    assert.equal(hasConflictMarkers('<<<<<<< HEAD\nGuide\n=======\nOther\n>>>>>>> side\n'), true);
  });

  it('R6-#2, #9 & #10: preserves tutorial block after auto-merged one-sided header edit, parses 4,800 conflicts in < 200ms, and preserves CRLF across >2,400-line middle paste', () => {
    // #2: Incoming side auto-merged header at top + shared tutorial conflict markers in middle + 1 real conflict at EOF
    const tutorial = [
      '```markdown',
      '<<<<<<< HEAD',
      'keep-left',
      '=======',
      'keep-right',
      '>>>>>>> topic',
      '```',
    ].join('\n');
    const baseText = `# Old Table Header\n\n${tutorial}\n\nResult: base\n`;
    const oursText = `# Old Table Header\n\n${tutorial}\n\nResult: ours\n`;
    const theirsText = `# Auto-Merged Incoming Header\n\n${tutorial}\n\nResult: theirs\n`;
    const worktreeText =
      `# Auto-Merged Incoming Header\n\n${tutorial}\n\n` +
      '<<<<<<< HEAD\nResult: ours\n=======\nResult: theirs\n>>>>>>> feature\n';
    const doc2 = parseConflictDocument({
      code: 'UU',
      baseText,
      oursText,
      theirsText,
      worktreeText,
    });
    assert.equal(doc2.unparsedConflict, false, '#2: must parse cleanly');
    assert.equal(doc2.conflicts.length, 1, '#2: shared tutorial block must not become a second conflict after auto-merged header');
    assert.equal(
      composeConflictResult(doc2, { 0: { choice: 'current' } }),
      `# Auto-Merged Incoming Header\n\n${tutorial}\n\nResult: ours\n`,
      '#2: both auto-merged header and shared tutorial markers must survive byte-for-byte',
    );

    // #9: 4,800 dispersed conflict blocks (~660 KB) must parse synchronously in O(N) (< 200ms, not 4,391ms!)
    const baseParts: string[] = [];
    const oursParts: string[] = [];
    const theirsParts: string[] = [];
    const wtParts: string[] = [];
    for (let k = 0; k < 4800; k++) {
      const ctx = `section_${k}_context_line_alpha_bravo_charlie`;
      baseParts.push(ctx, `val=${k}:base`);
      oursParts.push(ctx, `val=${k}:ours`);
      theirsParts.push(ctx, `val=${k}:theirs`);
      wtParts.push(ctx, '<<<<<<< HEAD', `val=${k}:ours`, '=======', `val=${k}:theirs`, '>>>>>>> side');
    }
    const bigBase = baseParts.join('\n') + '\n';
    const bigOurs = oursParts.join('\n') + '\n';
    const bigTheirs = theirsParts.join('\n') + '\n';
    const bigWt = wtParts.join('\n') + '\n';
    const t0 = performance.now();
    const doc4800 = parseConflictDocument({
      code: 'UU',
      baseText: bigBase,
      oursText: bigOurs,
      theirsText: bigTheirs,
      worktreeText: bigWt,
    });
    const elapsedMs = performance.now() - t0;
    assert.equal(doc4800.conflicts.length, 4800, '#9: all 4,800 conflicts must be parsed');
    assert.ok(elapsedMs < 200, `#9: expected 4,800 conflicts to parse in < 200ms, took ${elapsedMs.toFixed(1)}ms`);

    // #10: 1,222-line CRLF conflict (~9.9 KB) where paste modifies first & last lines and inserts 1 line (`oldMid + newMid > 2400`)
    const midLines = Array.from({ length: 1220 }, (_, idx) => `keep_row_${idx}_payload`);
    const crlfOursLines = ['FIRST_ORIG', ...midLines, 'LAST_ORIG'];
    const crlfOurs = crlfOursLines.join('\r\n') + '\r\n';
    const crlfWt = `<<<<<<< HEAD\r\n${crlfOurs}=======\r\nOTHER\r\n>>>>>>> side\r\n`;
    const doc10 = parseConflictDocument({
      code: 'UU',
      baseText: 'BASE\r\n',
      oursText: crlfOurs,
      theirsText: 'OTHER\r\n',
      worktreeText: crlfWt,
    });
    // Simulate <textarea> paste normalizing newlines to LF while changing first & last lines and inserting `INSERTED_TOP`
    const pastedText = ['FIRST_EDITED', 'INSERTED_TOP', ...midLines, 'LAST_EDITED'].join('\n') + '\n';
    const afterPaste = applyManualResultEdit(doc10, { 0: { choice: 'current' } }, pastedText);
    const saved = composeConflictResult(afterPaste.doc, afterPaste.decisions);
    assert.equal(
      saved.includes('keep_row_600_payload\r\n'),
      true,
      '#10: untouched middle line 600 must retain CRLF even when oldMid + newMid > 2400',
    );
  });

  it('R7-#2 & #11: preserves one-sided newly added conflict-marker tutorial byte-for-byte, and scopes baseLines to exact conflicted line despite header/footer edits', () => {
    // #2: `ours` newly adds a complete Markdown conflict-marker tutorial (not in `base` or `theirs`) + real conflict at EOF
    const addedTutorial = [
      '## How to resolve conflicts',
      '<<<<<<< HEAD',
      'left-example',
      '=======',
      'right-example',
      '>>>>>>> feature',
    ].join('\n');
    const base2 = '# Doc\n\nTail: base\n';
    const ours2 = `# Doc\n\n${addedTutorial}\n\nTail: ours\n`;
    const theirs2 = '# Doc\n\nTail: theirs\n';
    const wt2 = `# Doc\n\n${addedTutorial}\n\n<<<<<<< HEAD\nTail: ours\n=======\nTail: theirs\n>>>>>>> side\n`;
    const doc2 = parseConflictDocument({
      code: 'UU',
      baseText: base2,
      oursText: ours2,
      theirsText: theirs2,
      worktreeText: wt2,
    });
    assert.equal(doc2.unparsedConflict, false, '#2: must parse cleanly');
    assert.equal(doc2.conflicts.length, 1, '#2: one-sided added tutorial must not be parsed as a second conflict');
    assert.equal(
      composeConflictResult(doc2, { 0: { choice: 'current' } }),
      ours2,
      '#2: choosing current must match git merge-file --ours -p byte-for-byte (preserving tutorial markers & right half)',
    );

    // #11: 9-line 3-way merge where ours edits line 1 + line 5 and theirs edits line 5 + line 9
    const base9 = ['L1-base', 'L2', 'L3', 'L4', 'L5-base', 'L6', 'L7', 'L8', 'L9-base'].join('\n') + '\n';
    const ours9 = ['L1-ours', 'L2', 'L3', 'L4', 'L5-ours', 'L6', 'L7', 'L8', 'L9-base'].join('\n') + '\n';
    const theirs9 = ['L1-base', 'L2', 'L3', 'L4', 'L5-theirs', 'L6', 'L7', 'L8', 'L9-theirs'].join('\n') + '\n';
    const wt9 = [
      'L1-ours',
      'L2',
      'L3',
      'L4',
      '<<<<<<< HEAD',
      'L5-ours',
      '=======',
      'L5-theirs',
      '>>>>>>> side',
      'L6',
      'L7',
      'L8',
      'L9-theirs',
    ].join('\n') + '\n';
    const doc11 = parseConflictDocument({
      code: 'UU',
      baseText: base9,
      oursText: ours9,
      theirsText: theirs9,
      worktreeText: wt9,
    });
    assert.equal(doc11.conflicts.length, 1);
    assert.deepEqual(
      doc11.conflicts[0]!.baseLines,
      ['L5-base'],
      '#11: ancestor panel must show only line 5 (`L5-base`), not the entire 9-line file',
    );
    assert.equal(
      composeConflictResult(doc11, { 0: { choice: 'current' } }),
      ['L1-ours', 'L2', 'L3', 'L4', 'L5-ours', 'L6', 'L7', 'L8', 'L9-theirs'].join('\n') + '\n',
      '#11: composed result must keep both L1-ours header and L9-theirs footer',
    );
  });

  it('R8-#2 & #10: preserves 48-byte shared conflict-marker tutorial after manual first-conflict edit and 520-line one-sided auto-merge, and keeps repeated blank/`}` lines in Base preview', () => {
    // 48-byte shared conflict-marker tutorial (`10 + 10 + 8 + 10 + 10 = 48` bytes)
    const tutorial48 = '<<<<<<< A\nleft-dem!\n=======\nright-dem\n>>>>>>> B\n';
    assert.equal(Buffer.byteLength(tutorial48, 'utf8'), 48);

    // #2a: Two real conflicts with identical 48B tutorial in the middle; user manually resolved the 1st conflict in worktree
    const base2a = `TOP: base\nMID\n${tutorial48}END: base\n`;
    const ours2a = `TOP: ours\nMID\n${tutorial48}END: ours\n`;
    const theirs2a = `TOP: theirs\nMID\n${tutorial48}END: theirs\n`;
    const wtAfterManualFirst = `TOP: manual-merged-choice\nMID\n${tutorial48}<<<<<<< HEAD\nEND: ours\n=======\nEND: theirs\n>>>>>>> incoming\n`;

    const doc2a = parseConflictDocument({
      code: 'UU',
      baseText: base2a,
      oursText: ours2a,
      theirsText: theirs2a,
      worktreeText: wtAfterManualFirst,
    });
    assert.equal(doc2a.unparsedConflict, false, '#2a: must align remaining conflict cleanly');
    assert.equal(doc2a.conflicts.length, 1, '#2a: middle 48B tutorial must NEVER be parsed as a conflict');
    const saved2a = composeConflictResult(doc2a, { 0: { choice: 'current' } });
    const expected2a = `TOP: manual-merged-choice\nMID\n${tutorial48}END: ours\n`;
    assert.equal(saved2a, expected2a, '#2a: must preserve manual first block + full 48B tutorial + resolved second conflict');

    // #2b: 520-line one-sided auto-merged edit (> old 512 limit) + 48B shared tutorial + real conflict at bottom
    const baseHeader520 = Array.from({ length: 520 }, (_, i) => `row_${i}=base`).join('\n');
    const oursHeader520 = Array.from({ length: 520 }, (_, i) => `row_${i}=ours`).join('\n');
    const base2b = `${baseHeader520}\n${tutorial48}TAIL=base\n`;
    const ours2b = `${oursHeader520}\n${tutorial48}TAIL=ours\n`;
    const theirs2b = `${baseHeader520}\n${tutorial48}TAIL=theirs\n`;
    const wt2b = `${oursHeader520}\n${tutorial48}<<<<<<< HEAD\nTAIL=ours\n=======\nTAIL=theirs\n>>>>>>> incoming\n`;

    const doc2b = parseConflictDocument({
      code: 'UU',
      baseText: base2b,
      oursText: ours2b,
      theirsText: theirs2b,
      worktreeText: wt2b,
    });
    assert.equal(doc2b.unparsedConflict, false, '#2b: >512-line one-sided hunk must not break stage alignment');
    assert.equal(doc2b.conflicts.length, 1, '#2b: shared 48B tutorial after 520-line hunk must stay clean');
    assert.equal(
      composeConflictResult(doc2b, { 0: { choice: 'current' } }),
      ours2b,
      '#2b: composed output must preserve full 520 lines + 48B tutorial + TAIL=ours',
    );

    // #10a: Config conflict containing an empty line inside base conflict block when line right after conflict is ALSO empty
    const base10Cfg = ['[section]', 'a=1', 'b=1', '', 'extra=2', '', 'keep=true'].join('\n') + '\n';
    const ours10Cfg = ['[section]', 'a=ours', '', 'keep=true'].join('\n') + '\n';
    const theirs10Cfg = ['[section]', 'a=theirs', '', 'keep=true'].join('\n') + '\n';
    const wt10Cfg = ['[section]', '<<<<<<< HEAD', 'a=ours', '=======', 'a=theirs', '>>>>>>> side', '', 'keep=true'].join('\n') + '\n';
    const doc10Cfg = parseConflictDocument({
      code: 'UU',
      baseText: base10Cfg,
      oursText: ours10Cfg,
      theirsText: theirs10Cfg,
      worktreeText: wt10Cfg,
    });
    assert.deepEqual(
      doc10Cfg.conflicts[0]!.baseLines,
      ['a=1', 'b=1', '', 'extra=2'],
      '#10a: Base panel must show all 4 diff3 base lines including empty line and extra=2',
    );
    assert.equal(composeConflictResult(doc10Cfg, { 0: { choice: 'current' } }), ours10Cfg);

    // #10b: Code conflict containing `}` inside base conflict block when line right after conflict is ALSO `}`
    const base10Code = ['function run() {', '  if (old) {', '    step1()', '  }', '  fallback()', '}'].join('\n') + '\n';
    const ours10Code = ['function run() {', '  modernOurs()', '}'].join('\n') + '\n';
    const theirs10Code = ['function run() {', '  modernTheirs()', '}'].join('\n') + '\n';
    const wt10Code = [
      'function run() {',
      '<<<<<<< HEAD',
      '  modernOurs()',
      '=======',
      '  modernTheirs()',
      '>>>>>>> side',
      '}',
    ].join('\n') + '\n';
    const doc10Code = parseConflictDocument({
      code: 'UU',
      baseText: base10Code,
      oursText: ours10Code,
      theirsText: theirs10Code,
      worktreeText: wt10Code,
    });
    assert.deepEqual(
      doc10Code.conflicts[0]!.baseLines,
      ['  if (old) {', '    step1()', '  }', '  fallback()'],
      '#10b: Base panel must show all 4 diff3 base lines including `}` and `fallback()`',
    );
    assert.equal(composeConflictResult(doc10Code, { 0: { choice: 'current' } }), ours10Code);
  });

  it('R9-#6: parses 12,000-line and 24,000-line merges (one side editing every 3rd line, other side editing last line) in linear time (< 200ms) with byte-exact output', () => {
    const runLargeEvery3rdBench = (totalLines: number) => {
      const baseArr: string[] = [];
      const oursArr: string[] = [];
      const theirsArr: string[] = [];
      const wtArr: string[] = [];
      for (let i = 0; i < totalLines - 1; i++) {
        const bLine = `line_${i}=base`;
        const oLine = i % 3 === 1 ? `line_${i}=ours_mod` : bLine;
        baseArr.push(bLine);
        oursArr.push(oLine);
        theirsArr.push(bLine);
        wtArr.push(oLine);
      }
      baseArr.push('last=base');
      oursArr.push('last=ours');
      theirsArr.push('last=theirs');
      wtArr.push('<<<<<<< HEAD', 'last=ours', '=======', 'last=theirs', '>>>>>>> side');

      const baseStr = baseArr.join('\n') + '\n';
      const oursStr = oursArr.join('\n') + '\n';
      const theirsStr = theirsArr.join('\n') + '\n';
      const wtStr = wtArr.join('\n') + '\n';

      const t0 = performance.now();
      const doc = parseConflictDocument({
        code: 'UU',
        baseText: baseStr,
        oursText: oursStr,
        theirsText: theirsStr,
        worktreeText: wtStr,
      });
      const elapsedMs = performance.now() - t0;
      assert.equal(doc.conflicts.length, 1);
      assert.equal(composeConflictResult(doc, { 0: { choice: 'current' } }), oursStr);
      return elapsedMs;
    };

    const ms12k = runLargeEvery3rdBench(12_000);
    const ms24k = runLargeEvery3rdBench(24_000);
    assert.ok(ms12k < 150, `#6: expected 12,000-line parse < 150ms, took ${ms12k.toFixed(1)}ms`);
    assert.ok(ms24k < 250, `#6: expected 24,000-line parse < 250ms, took ${ms24k.toFixed(1)}ms`);
  });

  it('R10-#8: preserves all 4 diff3 base lines on a 4,200-line file with 42 prefix edits and repeated closing braces', () => {
    const basePrefix: string[] = [];
    const oursPrefix: string[] = [];
    const theirsPrefix: string[] = [];
    for (let i = 0; i < 4200; i++) {
      const b = `  const item_${i} = ${i};`;
      const o = i % 100 === 5 ? `  const item_${i} = ${i} + 1;` : b;
      basePrefix.push(b);
      oursPrefix.push(o);
      theirsPrefix.push(b);
    }
    const baseStr = ['function run() {', ...basePrefix, '  if (old) {', '    step1()', '  }', '  fallback()', '}'].join('\n') + '\n';
    const oursStr = ['function run() {', ...oursPrefix, '  modernOurs()', '}'].join('\n') + '\n';
    const theirsStr = ['function run() {', ...theirsPrefix, '  modernTheirs()', '}'].join('\n') + '\n';
    const wtStr = [
      'function run() {',
      ...oursPrefix,
      '<<<<<<< HEAD',
      '  modernOurs()',
      '=======',
      '  modernTheirs()',
      '>>>>>>> side',
      '}',
    ].join('\n') + '\n';

    const doc = parseConflictDocument({
      code: 'UU',
      baseText: baseStr,
      oursText: oursStr,
      theirsText: theirsStr,
      worktreeText: wtStr,
    });
    assert.equal(doc.conflicts.length, 1);
    assert.deepEqual(
      doc.conflicts[0]!.baseLines,
      ['  if (old) {', '    step1()', '  }', '  fallback()'],
      '#8: 4,200-line file with 42 edits must still align all 4 diff3 base lines',
    );
    assert.equal(composeConflictResult(doc, { 0: { choice: 'current' } }), oursStr);
  });

  it('GIT-R38: evaluateThreeWayStashText detects absorbed patches across later edits, isolates remaining hunks, and flags conflicts', () => {
    const base = ['line1', 'line2=old', 'line3', 'line4=old', 'line5', 'line6=v1'].join('\n') + '\n';

    // 1) Exact snapshot match -> synced
    const stashFull = ['line1', 'line2=new', 'line3', 'line4=new', 'line5', 'line6=v1'].join('\n') + '\n';
    assert.deepEqual(evaluateThreeWayStashText(base, stashFull, stashFull), {
      state: 'synced',
      effectiveText: stashFull,
    });

    // 2) Stash changes already absorbed in current worktree AND line6 evolved later (`v1` -> `v2`) -> STILL synced!
    const curEvolved = ['line1', 'line2=new', 'line3', 'line4=new', 'line5', 'line6=v2-newer-commit'].join('\n') + '\n';
    assert.deepEqual(evaluateThreeWayStashText(base, curEvolved, stashFull), {
      state: 'synced',
      effectiveText: curEvolved,
    });

    // 3) Repeated `}` / blank lines with inserted function already absorbed while bottom function evolved later -> STILL synced!
    const braceBase = ['function a() {', '}', '', 'function b() {', '  return 1;', '}'].join('\n') + '\n';
    const braceStash = ['function a() {', '}', '', 'function added() {', '  return 42;', '}', '', 'function b() {', '  return 1;', '}'].join('\n') + '\n';
    const braceCur = ['function a() {', '}', '', 'function added() {', '  return 42;', '}', '', 'function b() {', '  return 999;', '}'].join('\n') + '\n';
    assert.deepEqual(evaluateThreeWayStashText(braceBase, braceCur, braceStash), {
      state: 'synced',
      effectiveText: braceCur,
    });

    // 4) Partial hunk applied: line2 is already `line2=new`, line6 evolved to `v2`, ONLY line4 (`line4=new`) is unapplied!
    const curPartial = ['line1', 'line2=new', 'line3', 'line4=old', 'line5', 'line6=v2'].join('\n') + '\n';
    const expectedMerged = ['line1', 'line2=new', 'line3', 'line4=new', 'line5', 'line6=v2'].join('\n') + '\n';
    assert.deepEqual(evaluateThreeWayStashText(base, curPartial, stashFull), {
      state: 'pending',
      effectiveText: expectedMerged,
    });

    // 5) Conflicting edit at same line (`line2=different` vs `line2=new`), while preserving unrelated `line6=v2`
    const curConflict = ['line1', 'line2=different', 'line3', 'line4=new', 'line5', 'line6=v2'].join('\n') + '\n';
    const expectedConflictTarget = ['line1', 'line2=new', 'line3', 'line4=new', 'line5', 'line6=v2'].join('\n') + '\n';
    assert.deepEqual(evaluateThreeWayStashText(base, curConflict, stashFull), {
      state: 'conflict',
      effectiveText: expectedConflictTarget,
    });

    // 6) Adjacent line evolved (`L3 -> L3_cur`) right next to absorbed `L2_stash` is recognized as synced, while differing `L2_other` conflicts
    const adjBase = 'L1\nL2\nL3\nL4\n';
    const adjCurAbsorbed = 'L1\nL2_stash\nL3_cur\nL4\n';
    const adjStash = 'L1\nL2_stash\nL3\nL4\n';
    assert.deepEqual(evaluateThreeWayStashText(adjBase, adjCurAbsorbed, adjStash), {
      state: 'synced',
      effectiveText: adjCurAbsorbed,
    });
    assert.deepEqual(evaluateThreeWayStashText(adjBase, 'L1\nL2_other\nL3_cur\nL4\n', adjStash), {
      state: 'conflict',
      effectiveText: 'L1\nL2_stash\nL3_cur\nL4\n',
    });

    // 7) Trailing newline & CRLF fidelity
    assert.equal(evaluateThreeWayStashText('hello\n', 'hello\n', 'hello').state, 'pending');
    assert.equal(evaluateThreeWayStashText('hello\n', 'hello', 'hello').state, 'synced');

    // 8) Review #1: Incomplete replacement where old line `FEATURE=off` remains alongside `FEATURE=on` MUST NOT be synced
    assert.equal(
      evaluateThreeWayStashText(
        'FEATURE=off\n',
        'FEATURE=on\nFEATURE=off\n',
        'FEATURE=on\n',
      ).state,
      'conflict',
      '#1a: keeping FEATURE=off after inserting FEATURE=on is not synced',
    );
    assert.equal(
      evaluateThreeWayStashText(
        'FEATURE=off\nOTHER=1\n',
        'FEATURE=on\nFEATURE=off\nOTHER=2\n',
        'FEATURE=on\nOTHER=1\n',
      ).state,
      'conflict',
      '#1b: keeping FEATURE=off with adjacent OTHER=2 edit must not be treated as absorbed',
    );
    assert.equal(
      evaluateThreeWayStashText(
        'HEAD=1\nFEATURE=off\n',
        'HEAD=2\nFEATURE=off\nFEATURE=on\n',
        'HEAD=1\nFEATURE=on\n',
      ).state,
      'conflict',
      '#1c: keeping FEATURE=off before FEATURE=on with leading edit must not be synced',
    );

    // 9) Review #5: Stash edits middle line while BOTH upper and lower neighbors changed in worktree
    assert.deepEqual(
      evaluateThreeWayStashText(
        'TOP=1\nFEATURE=off\nBOT=1\n',
        'TOP=2\nFEATURE=on\nBOT=2\n',
        'TOP=1\nFEATURE=on\nBOT=1\n',
      ),
      {
        state: 'synced',
        effectiveText: 'TOP=2\nFEATURE=on\nBOT=2\n',
      },
      '#5a: absorbed middle edit surrounded by both top and bottom edits is synced with both neighbors preserved',
    );
    assert.deepEqual(
      evaluateThreeWayStashText(
        'TOP=1\nFEATURE=off\nBOT=1\n',
        'TOP=2\nFEATURE=custom\nBOT=2\n',
        'TOP=1\nFEATURE=on\nBOT=1\n',
      ),
      {
        state: 'conflict',
        effectiveText: 'TOP=2\nFEATURE=on\nBOT=2\n',
      },
      '#5b: conflicting middle edit surrounded by top and bottom edits preserves both TOP=2 and BOT=2 in effectiveText',
    );
  });
});
