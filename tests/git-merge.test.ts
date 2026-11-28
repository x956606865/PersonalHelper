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
});
