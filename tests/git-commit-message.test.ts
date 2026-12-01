import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCommitMessagePrompt,
  compactUnifiedDiffForPrompt,
  isNoisyDiffPath,
  sanitizeGeneratedCommitMessage,
} from '../src/core/git-commit-message';

test('isNoisyDiffPath identifies lockfiles, source maps, and minified bundles', () => {
  assert.equal(isNoisyDiffPath('pnpm-lock.yaml'), true);
  assert.equal(isNoisyDiffPath('web/package-lock.json'), true);
  assert.equal(isNoisyDiffPath('dist/vendor.min.js'), true);
  assert.equal(isNoisyDiffPath('dist/app.js.map'), true);
  assert.equal(isNoisyDiffPath('src/main/git-runner.ts'), false);
});

test('compactUnifiedDiffForPrompt omits lockfile hunks while preserving source hunks and truncating oversized files', () => {
  const longLines = Array.from({ length: 130 }, (_, i) => `+export const line${i} = ${i};`).join('\n');
  const rawDiff = [
    'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml',
    'index 1111111..2222222 100644',
    '--- a/pnpm-lock.yaml',
    '+++ b/pnpm-lock.yaml',
    '@@ -1,3 +1,500 @@',
    '+lockfileVersion: 9.0',
    '+packages: ...',
    'diff --git a/src/main/pm2.ts b/src/main/pm2.ts',
    'index 3333333..4444444 100644',
    '--- a/src/main/pm2.ts',
    '+++ b/src/main/pm2.ts',
    '@@ -10,2 +10,132 @@',
    longLines,
    'diff --git a/src/contracts/git.ts b/src/contracts/git.ts',
    'index 5555555..6666666 100644',
    '--- a/src/contracts/git.ts',
    '+++ b/src/contracts/git.ts',
    '@@ -1,2 +1,3 @@',
    '+export type CommitHint = string;',
  ].join('\n');

  const compacted = compactUnifiedDiffForPrompt(rawDiff, { maxLinesPerFile: 40, maxTotalChars: 8000 });
  assert.match(compacted, /pnpm-lock\.yaml/);
  assert.doesNotMatch(compacted, /lockfileVersion: 9\.0/, 'omits noisy lockfile hunk body');
  assert.match(compacted, /\[lockfile\/generated diff omitted\]/);
  assert.match(compacted, /export const line0 = 0;/);
  assert.match(compacted, /truncated \d+ lines/, 'truncates oversized single-file diff');
  assert.match(compacted, /export type CommitHint = string;/, 'preserves subsequent file diffs');
});

test('buildCommitMessagePrompt enforces English Conventional Commits and incorporates userHint', () => {
  const { systemPrompt, text } = buildCommitMessagePrompt(
    {
      branch: 'feat/git-ai-commit',
      amend: false,
      headMessage: null,
      recentSubjects: ['feat(terminal): add Git rollback panel', 'fix(git): align index-only stash sync'],
      nameStatus: 'M\tsrc/main/terminal-pm2.ts',
      numstat: '12\t2\tsrc/main/terminal-pm2.ts',
      diffExcerpt: 'diff --git a/src/main/terminal-pm2.ts b/src/main/terminal-pm2.ts\n+if (isSameLogFile(outPath, errPath)) ...',
    },
    '修一下pm2合并日志文件重复显示两遍的问题',
  );

  assert.match(systemPrompt, /English/);
  assert.match(systemPrompt, /Conventional Commits/);
  assert.match(text, /feat\/git-ai-commit/);
  assert.match(text, /修一下pm2合并日志文件重复显示两遍的问题/);
  assert.match(text, /isSameLogFile/);
});

test('sanitizeGeneratedCommitMessage strips accidental markdown code fences while keeping subject and bullets', () => {
  const fenced = '```text\nfix(pm2): deduplicate combined stdout and stderr log file\n\n- Check resolved path and inode before concatenating channels\n```';
  assert.equal(
    sanitizeGeneratedCommitMessage(fenced),
    'fix(pm2): deduplicate combined stdout and stderr log file\n\n- Check resolved path and inode before concatenating channels',
  );
  assert.equal(
    sanitizeGeneratedCommitMessage('feat(git): add AI commit message generator\n'),
    'feat(git): add AI commit message generator',
  );
});
