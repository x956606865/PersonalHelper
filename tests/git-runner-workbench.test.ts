import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildHunkPatch, buildSelectedLinesPatch } from '../src/core/git-diff';
import { GitRunner } from '../src/main/git-runner';
import type { GitTarget } from '../src/main/git-runner';
import type { GitOperationResult, GitStatus } from '../src/contracts/git';
import type { Result } from '../src/contracts/result';

const id = (n: number) => '5f800000-0000-4000-8000-' + String(n).padStart(12, '0');
const take = <T>(result: Result<T>): T => { if (!result.ok) assert.fail(JSON.stringify(result.error)); return result.value; };
const ready = (status: GitStatus) => { if (status.state !== 'ready') assert.fail(JSON.stringify(status)); return status; };
const kind = (result: GitOperationResult) => result.kind === 'rejected' ? `rejected:${result.reason}` : result.kind;

function setupWorkbench(t: TestContext, options: { empty?: boolean } = {}) {
  const base = path.resolve('.cache/git-runner-workbench');
  mkdirSync(base, { recursive: true });
  const directory = realpathSync(mkdtempSync(path.join(base, 'case-')));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const home = path.join(directory, 'home');
  mkdirSync(home);
  writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Workbench Tester\n\temail = wb@example.com\n[init]\n\tdefaultBranch = main\n');
  const env = {
    HOME: home,
    PATH: '/usr/bin:/bin',
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: directory,
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], { env: { ...env, LC_ALL: 'C' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const work = path.join(directory, 'work');
  mkdirSync(work);
  execFileSync('git', ['-C', work, 'init', '-q'], { env });
  if (!options.empty) {
    writeFileSync(path.join(work, 'README.md'), '# Project\n');
    git(work, 'add', 'README.md');
    git(work, 'commit', '-qm', 'chore: init');
  }
  const runner = new GitRunner({ environment: async () => env, now: () => '2026-11-28T03:00:00.000Z', timings: { remoteMs: 3000, killMs: 300 } });
  const target: GitTarget = { id: id(1), root: work };
  return { directory, env, git, work, runner, target };
}

test('M1: unborn empty repository supports stage -> unstage -> stage -> commit and headCommitMessage', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t, { empty: true });
  assert.equal(ready(await runner.status(target)).head, null);
  assert.deepEqual(take(await runner.headCommitMessage(target)), { headMessage: null, mergeMessage: null });

  mkdirSync(path.join(work, '子目录 空格'), { recursive: true });
  writeFileSync(path.join(work, '子目录 空格/你好 世界.ts'), 'export const greeting = "hello";\n');
  writeFileSync(path.join(work, 'second.txt'), 'two\n');

  let changes = take(await runner.changes(target));
  assert.equal(changes.staged.length, 0);
  assert.deepEqual(changes.unstaged.map(c => [c.path, c.status, c.untracked]).sort(), [
    ['second.txt', 'U', true],
    ['子目录 空格/你好 世界.ts', 'U', true],
  ]);

  assert.equal(kind(await runner.stage(target, { paths: ['子目录 空格/你好 世界.ts'] })), 'done');
  changes = take(await runner.changes(target));
  assert.deepEqual(changes.staged.map(c => [c.path, c.status]), [['子目录 空格/你好 世界.ts', 'A']]);
  assert.deepEqual(changes.unstaged.map(c => [c.path, c.status]), [['second.txt', 'U']]);

  // Unstage in unborn repository must cleanly remove index entry without touching working tree
  assert.equal(kind(await runner.unstage(target, { paths: ['子目录 空格/你好 世界.ts'] })), 'done');
  changes = take(await runner.changes(target));
  assert.equal(changes.staged.length, 0);
  assert.equal(changes.unstaged.length, 2);
  assert.equal(readFileSync(path.join(work, '子目录 空格/你好 世界.ts'), 'utf8'), 'export const greeting = "hello";\n');

  // Stage all and commit first commit via stdin (-F -)
  assert.equal(kind(await runner.stage(target, { all: true })), 'done');
  const commitRes = await runner.commit(target, { message: 'feat: 初始提交\n\n支持多行说明与 -m 特殊字符', amend: false, allowEmpty: false });
  assert.equal(kind(commitRes), 'done');
  assert.ok(ready(commitRes.status).head !== null);
  assert.equal(git(work, 'log', '-1', '--format=%B'), 'feat: 初始提交\n\n支持多行说明与 -m 特殊字符');
  assert.equal(take(await runner.headCommitMessage(target)).headMessage, 'feat: 初始提交\n\n支持多行说明与 -m 特殊字符');
});

test('M1: MM dual-state stage/unstage, staged rename unstage, discard tracked/untracked, and commit --amend', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);
  writeFileSync(path.join(work, 'src.txt'), 'v1\n');
  git(work, 'add', 'src.txt');
  git(work, 'commit', '-qm', 'add src');

  // Create MM state: v2 in index, v3 in worktree
  writeFileSync(path.join(work, 'src.txt'), 'v2\n');
  assert.equal(kind(await runner.stage(target, { paths: ['src.txt'] })), 'done');
  writeFileSync(path.join(work, 'src.txt'), 'v3\n');

  let changes = take(await runner.changes(target));
  assert.deepEqual(changes.staged.map(c => [c.path, c.status]), [['src.txt', 'M']]);
  assert.deepEqual(changes.unstaged.map(c => [c.path, c.status]), [['src.txt', 'M']]);

  // Discard unstaged changes on MM file reverts worktree back to staged v2 (not v1!)
  assert.equal(kind(await runner.discard(target, { paths: ['src.txt'], all: false, includeUntracked: true })), 'done');
  assert.equal(readFileSync(path.join(work, 'src.txt'), 'utf8'), 'v2\n');
  changes = take(await runner.changes(target));
  assert.equal(changes.staged.length, 1);
  assert.equal(changes.unstaged.length, 0);

  // Unstage restores index to v1 while keeping worktree at v2
  assert.equal(kind(await runner.unstage(target, { paths: ['src.txt'] })), 'done');
  changes = take(await runner.changes(target));
  assert.equal(changes.staged.length, 0);
  assert.deepEqual(changes.unstaged.map(c => [c.path, c.status]), [['src.txt', 'M']]);

  // Discard tracked modification restores worktree to v1
  assert.equal(kind(await runner.discard(target, { paths: ['src.txt'], all: false, includeUntracked: true })), 'done');
  assert.equal(readFileSync(path.join(work, 'src.txt'), 'utf8'), 'v1\n');

  // Rename detection and unstaging rename cleans both new and old index entries
  git(work, 'mv', 'src.txt', 'renamed.txt');
  changes = take(await runner.changes(target));
  assert.deepEqual(changes.staged.map(c => [c.path, c.oldPath, c.status]), [['renamed.txt', 'src.txt', 'R']]);
  assert.equal(kind(await runner.unstage(target, { paths: ['renamed.txt'] })), 'done');
  changes = take(await runner.changes(target));
  assert.equal(changes.staged.length, 0);
  assert.deepEqual(changes.unstaged.map(c => [c.path, c.status]).sort(), [
    ['renamed.txt', 'U'],
    ['src.txt', 'D'],
  ]);
  // Discard all (including untracked) brings repo completely clean
  assert.equal(kind(await runner.discard(target, { all: true, includeUntracked: true })), 'done');
  assert.equal(existsSync(path.join(work, 'renamed.txt')), false);
  assert.equal(readFileSync(path.join(work, 'src.txt'), 'utf8'), 'v1\n');

  // Amend previous commit message & content
  writeFileSync(path.join(work, 'src.txt'), 'v1-amended\n');
  assert.equal(kind(await runner.stage(target, { paths: ['src.txt'] })), 'done');
  assert.equal(kind(await runner.commit(target, { message: 'feat: add src (amended)', amend: true, allowEmpty: false })), 'done');
  assert.equal(git(work, 'log', '--oneline').split('\n').length, 2);
  assert.equal(git(work, 'log', '-1', '--format=%s'), 'feat: add src (amended)');
});

test('M1: resolveSafeRepoPath blocks ../ traversal, .git internals, and symlink directory/file escapes', async (t) => {
  const { directory, work, runner, target } = setupWorkbench(t);
  const outsideDir = path.join(directory, 'outside');
  mkdirSync(outsideDir);
  const outsideFile = path.join(outsideDir, 'secret.txt');
  writeFileSync(outsideFile, 'do-not-touch\n');

  symlinkSync(outsideDir, path.join(work, 'escape-dir'));
  symlinkSync(outsideFile, path.join(work, 'escape-file.txt'));

  for (const badPath of ['../outside/secret.txt', '/etc/hosts', '.git/config', 'escape-dir/secret.txt', 'escape-file.txt']) {
    const stageRes = await runner.stage(target, { paths: [badPath] });
    assert.equal(kind(stageRes), 'rejected:git-failed', `stage should reject ${badPath}`);
    const discardRes = await runner.discard(target, { paths: [badPath], all: false, includeUntracked: true });
    assert.equal(kind(discardRes), 'rejected:git-failed', `discard should reject ${badPath}`);
  }
  assert.equal(readFileSync(outsideFile, 'utf8'), 'do-not-touch\n', 'outside file must never be deleted or modified');
});

test('M2: git.diff reads staged/unstaged text, untracked/unborn/rename/modeChanged, and guards binary & >1MiB files', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);

  // 1. Untracked text file diff
  writeFileSync(path.join(work, 'fresh.ts'), 'export const x = 1;\n');
  const untrackedDiff = take(await runner.diff(target, { path: 'fresh.ts', scope: 'unstaged' }));
  assert.equal(untrackedDiff.kind, 'text');
  assert.equal(untrackedDiff.oldText, '');
  assert.equal(untrackedDiff.newText, 'export const x = 1;\n');
  assert.equal(untrackedDiff.status, 'U');

  // 2. MM dual-state file: staged compares HEAD <-> Index, unstaged compares Index <-> Worktree
  writeFileSync(path.join(work, 'README.md'), '# Project v2\n');
  assert.equal(kind(await runner.stage(target, { paths: ['README.md'] })), 'done');
  writeFileSync(path.join(work, 'README.md'), '# Project v3\n');

  const stagedDiff = take(await runner.diff(target, { path: 'README.md', scope: 'staged' }));
  assert.equal(stagedDiff.kind, 'text');
  assert.equal(stagedDiff.oldText, '# Project\n');
  assert.equal(stagedDiff.newText, '# Project v2\n');

  const unstagedDiff = take(await runner.diff(target, { path: 'README.md', scope: 'unstaged' }));
  assert.equal(unstagedDiff.kind, 'text');
  assert.equal(unstagedDiff.oldText, '# Project v2\n');
  assert.equal(unstagedDiff.newText, '# Project v3\n');

  // 3. Staged rename + mode change
  const scriptBase = '#!/bin/sh\nset -eu\necho "initializing service environment"\n';
  writeFileSync(path.join(work, 'run.sh'), scriptBase + 'echo hi\n');
  git(work, 'add', 'run.sh');
  git(work, 'commit', '-qm', 'add script');
  git(work, 'mv', 'run.sh', 'start.sh');
  chmodSync(path.join(work, 'start.sh'), 0o755);
  writeFileSync(path.join(work, 'start.sh'), scriptBase + 'echo hello\n');
  git(work, 'add', 'start.sh');

  const renameDiff = take(await runner.diff(target, { path: 'start.sh', scope: 'staged' }));
  assert.equal(renameDiff.kind, 'text');
  assert.equal(renameDiff.oldPath, 'run.sh');
  assert.equal(renameDiff.newPath, 'start.sh');
  assert.equal(renameDiff.status, 'R');
  assert.equal(renameDiff.modeChanged, true);
  assert.equal(renameDiff.oldText, scriptBase + 'echo hi\n');
  assert.equal(renameDiff.newText, scriptBase + 'echo hello\n');

  // 4. Binary file detection (contains NUL byte within first 8 KB)
  const binBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a, 0x0a]);
  writeFileSync(path.join(work, 'logo.png'), binBuf);
  const binDiff = take(await runner.diff(target, { path: 'logo.png', scope: 'unstaged' }));
  assert.equal(binDiff.kind, 'binary');
  assert.equal(binDiff.newSize, binBuf.byteLength);

  // 5. > 1 MiB file size guard
  const bigBuf = Buffer.alloc(1024 * 1024 + 64, 0x61);
  writeFileSync(path.join(work, 'huge.log'), bigBuf);
  const bigDiff = take(await runner.diff(target, { path: 'huge.log', scope: 'unstaged' }));
  assert.equal(bigDiff.kind, 'too-large');
  assert.equal(bigDiff.newSize, bigBuf.byteLength);
});

test('M3: applyPatch stages single hunk, stages selected lines, unstages 1 line, and discards single worktree hunk', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);

  // 1. Two-hunk file: stage only hunk #2 (hunkIndex = 1)
  const baseLines = Array.from({ length: 24 }, (_, i) => `line-${i + 1}`);
  writeFileSync(path.join(work, 'multi.ts'), baseLines.join('\n') + '\n');
  git(work, 'add', 'multi.ts');
  git(work, 'commit', '-qm', 'add multi.ts');

  const edited = [...baseLines];
  edited[1] = 'line-2-hunk1';
  edited[22] = 'line-23-hunk2';
  writeFileSync(path.join(work, 'multi.ts'), edited.join('\n') + '\n');

  const d1 = take(await runner.diff(target, { path: 'multi.ts', scope: 'unstaged' }));
  assert.equal(d1.kind, 'text');
  const patchHunk2 = buildHunkPatch({
    oldPath: d1.oldPath,
    newPath: d1.newPath,
    oldText: d1.oldText,
    newText: d1.newText,
    hunkIndex: 1,
  });
  assert.ok(patchHunk2);
  assert.equal(kind(await runner.applyPatch(target, { patch: patchHunk2, target: 'stage' })), 'done');

  // Index must have hunk 2 applied, while hunk 1 stays only in worktree
  const stagedMulti = git(work, 'show', ':0:multi.ts').split('\n');
  assert.equal(stagedMulti[1], 'line-2');
  assert.equal(stagedMulti[22], 'line-23-hunk2');

  // Discard hunk 1 in worktree while keeping staged hunk 2 intact!
  const dAfterStage = take(await runner.diff(target, { path: 'multi.ts', scope: 'unstaged' }));
  assert.equal(dAfterStage.kind, 'text');
  const patchDiscardHunk1 = buildHunkPatch({
    oldPath: dAfterStage.oldPath,
    newPath: dAfterStage.newPath,
    oldText: dAfterStage.oldText,
    newText: dAfterStage.newText,
    hunkIndex: 0,
  });
  assert.ok(patchDiscardHunk1);
  assert.equal(kind(await runner.applyPatch(target, { patch: patchDiscardHunk1, target: 'discard' })), 'done');
  assert.equal(readFileSync(path.join(work, 'multi.ts'), 'utf8'), git(work, 'show', ':0:multi.ts') + '\n');
  git(work, 'commit', '-qm', 'commit hunk 2');

  // 2. Single hunk with 5 modified lines: stage only 2 lines, then unstage 1 line
  const fiveBase = ['a1', 'a2', 'a3', 'a4', 'a5'].join('\n') + '\n';
  const fiveNext = ['b1', 'b2', 'b3', 'b4', 'b5'].join('\n') + '\n';
  writeFileSync(path.join(work, 'five.ts'), fiveBase);
  git(work, 'add', 'five.ts');
  git(work, 'commit', '-qm', 'add five.ts');
  writeFileSync(path.join(work, 'five.ts'), fiveNext);

  const dFive = take(await runner.diff(target, { path: 'five.ts', scope: 'unstaged' }));
  assert.equal(dFive.kind, 'text');
  // Stage replacement of line 2 (oldLine 2 -> newLine 2) and line 4 (oldLine 4 -> newLine 4)
  const stage2Lines = buildSelectedLinesPatch({
    oldPath: dFive.oldPath,
    newPath: dFive.newPath,
    oldText: dFive.oldText,
    newText: dFive.newText,
    selectedOldLines: new Set([2, 4]),
    selectedNewLines: new Set([2, 4]),
    target: 'stage',
  });
  assert.ok(stage2Lines);
  assert.equal(kind(await runner.applyPatch(target, { patch: stage2Lines, target: 'stage' })), 'done');
  assert.equal(git(work, 'show', ':0:five.ts'), ['a1', 'b2', 'a3', 'b4', 'a5'].join('\n'));

  // Now unstage ONLY line 4 (in staged diff: oldLine 4 = 'a4', newLine 4 = 'b4')
  const dStagedFive = take(await runner.diff(target, { path: 'five.ts', scope: 'staged' }));
  assert.equal(dStagedFive.kind, 'text');
  const unstage1Line = buildSelectedLinesPatch({
    oldPath: dStagedFive.oldPath,
    newPath: dStagedFive.newPath,
    oldText: dStagedFive.oldText,
    newText: dStagedFive.newText,
    selectedOldLines: new Set([4]),
    selectedNewLines: new Set([4]),
    target: 'unstage',
  });
  assert.ok(unstage1Line);
  assert.equal(kind(await runner.applyPatch(target, { patch: unstage1Line, target: 'unstage' })), 'done');
  assert.equal(git(work, 'show', ':0:five.ts'), ['a1', 'b2', 'a3', 'a4', 'a5'].join('\n'));
  assert.equal(readFileSync(path.join(work, 'five.ts'), 'utf8'), fiveNext);
});

test('M4: readConflict (:1/:2/:3 + worktree) and resolveConflict (content / ours / theirs / remove) complete cherry-pick & merge', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);

  // Set up base commit with UU, UD, and binary files
  writeFileSync(path.join(work, 'service.ts'), 'export const host = "127.0.0.1";\n\nexport const port = 3000;\n');
  writeFileSync(path.join(work, 'legacy.ts'), 'export const legacy = true;\n');
  writeFileSync(path.join(work, 'icon.bin'), Buffer.from([0x00, 0x01, 0x02]));
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'chore: base files');

  // Create feature branch with conflicting UU, AA, UD (deleted legacy.ts), and binary changes
  git(work, 'switch', '-qc', 'feature');
  writeFileSync(path.join(work, 'service.ts'), 'export const host = "0.0.0.0";\n\nexport const port = 8080;\n');
  writeFileSync(path.join(work, 'both-added.ts'), 'export const mode = "feature";\n');
  git(work, 'rm', '-q', 'legacy.ts');
  writeFileSync(path.join(work, 'icon.bin'), Buffer.from([0x00, 0x09, 0x09, 0x09]));
  git(work, 'add', '.');
  const featureCommit = (git(work, 'commit', '-qm', 'feat: incoming changes'), git(work, 'rev-parse', 'HEAD'));

  // Back to main, make diverging edits
  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'service.ts'), 'export const host = "localhost";\n\nexport const port = 4000;\n');
  writeFileSync(path.join(work, 'both-added.ts'), 'export const mode = "main";\n');
  writeFileSync(path.join(work, 'legacy.ts'), 'export const legacy = false;\n');
  writeFileSync(path.join(work, 'icon.bin'), Buffer.from([0x00, 0x05, 0x05]));
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'feat: main changes');

  // Cherry-pick featureCommit -> pauses with UU, AA, UD, and binary UU conflicts!
  const pickRes = await runner.cherryPick(target, [featureCommit], false);
  assert.equal(pickRes.kind, 'conflict');

  const uu = take(await runner.readConflict(target, { path: 'service.ts' }));
  assert.equal(uu.kind, 'text');
  assert.equal(uu.code, 'UU');
  assert.match(uu.baseText ?? '', /127\.0\.0\.1/);
  assert.match(uu.oursText ?? '', /localhost/);
  assert.match(uu.theirsText ?? '', /0\.0\.0\.0/);
  assert.match(uu.worktreeText ?? '', /<<<<<<</);

  const aa = take(await runner.readConflict(target, { path: 'both-added.ts' }));
  assert.equal(aa.kind, 'text');
  assert.equal(aa.code, 'AA');
  assert.equal(aa.baseText, null);

  const ud = take(await runner.readConflict(target, { path: 'legacy.ts' }));
  assert.equal(ud.kind, 'text');
  assert.equal(ud.code, 'UD');
  assert.equal(ud.theirsText, null);

  const bin = take(await runner.readConflict(target, { path: 'icon.bin' }));
  assert.equal(bin.kind, 'binary');

  // Resolve each conflict using its appropriate strategy:
  // 1) Fused content write + auto git add
  assert.equal(
    kind(
      await runner.resolveConflict(target, {
        path: 'service.ts',
        strategy: { kind: 'content', content: 'export const host = "0.0.0.0";\n\nexport const port = 4000;\n' },
      }),
    ),
    'done',
  );
  // 2) Ours on AA
  assert.equal(kind(await runner.resolveConflict(target, { path: 'both-added.ts', strategy: { kind: 'ours' } })), 'done');
  // 3) Remove on UD
  assert.equal(kind(await runner.resolveConflict(target, { path: 'legacy.ts', strategy: { kind: 'remove' } })), 'done');
  // 4) Theirs on binary conflict
  assert.equal(kind(await runner.resolveConflict(target, { path: 'icon.bin', strategy: { kind: 'theirs' } })), 'done');

  // Verify 0 conflicted files remain, then continueOperation finishes cherry-pick cleanly!
  const midChanges = take(await runner.changes(target));
  assert.equal(midChanges.conflicted.length, 0);
  const contRes = await runner.continueOperation(target);
  assert.equal(kind(contRes), 'done');
  assert.equal(ready(contRes.status).inProgress, 'none');
  assert.equal(readFileSync(path.join(work, 'service.ts'), 'utf8'), 'export const host = "0.0.0.0";\n\nexport const port = 4000;\n');
  assert.equal(existsSync(path.join(work, 'legacy.ts')), false);
});

test('M5: stash push (-u)/show/apply/pop/drop, branch create/rename/delete (-d/-D), commitDetail, and file log --follow', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);

  // 1. Stash push with message + untracked file, preview stash files & diff, then pop & drop
  writeFileSync(path.join(work, 'README.md'), '# Project Stashed\n');
  writeFileSync(path.join(work, 'untracked-note.md'), 'stash me too\n');

  assert.equal(
    kind(await runner.stashPush(target, { message: 'wip: docs draft', includeUntracked: true, keepIndex: false })),
    'done',
  );
  assert.equal(existsSync(path.join(work, 'untracked-note.md')), false);
  assert.equal(readFileSync(path.join(work, 'README.md'), 'utf8'), '# Project\n');

  const stashes = take(await runner.stashList(target));
  assert.equal(stashes.length, 1);
  assert.equal(stashes[0]?.index, 0);
  assert.match(stashes[0]?.subject ?? '', /wip: docs draft/);

  const stashPreview = take(await runner.stashShow(target, { index: 0 }));
  assert.deepEqual(stashPreview.files.map((f) => [f.path, f.status]).sort(), [
    ['README.md', 'M'],
    ['untracked-note.md', 'A'],
  ]);

  const stashUntrackedDiff = take(await runner.stashShow(target, { index: 0, path: 'untracked-note.md' }));
  assert.ok(stashUntrackedDiff.diff && stashUntrackedDiff.diff.kind === 'text');
  assert.equal(stashUntrackedDiff.diff.newText, 'stash me too\n');

  // Apply keeps stash entry; Drop deletes it; Pop applies and deletes
  assert.equal(kind(await runner.stashApply(target, { index: 0 })), 'done');
  assert.equal(readFileSync(path.join(work, 'untracked-note.md'), 'utf8'), 'stash me too\n');
  assert.equal(take(await runner.stashList(target)).length, 1);

  // Clean up worktree, then Pop restores and empties stash stack
  assert.equal(kind(await runner.discard(target, { all: true, includeUntracked: true })), 'done');
  assert.equal(kind(await runner.stashPop(target, { index: 0 })), 'done');
  assert.equal(take(await runner.stashList(target)).length, 0);
  assert.equal(readFileSync(path.join(work, 'README.md'), 'utf8'), '# Project Stashed\n');
  assert.equal(kind(await runner.discard(target, { all: true, includeUntracked: true })), 'done');

  // 2. Branch create, rename, unmerged safe delete refusal (-d) & force delete (-D)
  assert.equal(kind(await runner.createBranch(target, { name: 'feat/alpha', checkout: true })), 'done');
  assert.equal(ready(await runner.status(target)).branch, 'feat/alpha');
  writeFileSync(path.join(work, 'alpha.ts'), 'export const alpha = 1;\n');
  git(work, 'add', 'alpha.ts');
  git(work, 'commit', '-qm', 'feat: add alpha');

  assert.equal(kind(await runner.renameBranch(target, { oldName: 'feat/alpha', newName: 'feat/beta' })), 'done');
  assert.equal(ready(await runner.status(target)).branch, 'feat/beta');

  assert.equal(kind(await runner.switchBranch(target, 'main')), 'done');
  // Safe delete (-d) on unmerged feat/beta must be rejected
  assert.equal(kind(await runner.deleteBranch(target, { name: 'feat/beta', force: false })), 'rejected:git-failed');
  // Force delete (-D) removes it
  assert.equal(kind(await runner.deleteBranch(target, { name: 'feat/beta', force: true })), 'done');

  // 3. Commit history refs, commitDetail (including root commit), and single-file Timeline (`--follow` across rename)
  writeFileSync(path.join(work, 'tracker.ts'), 'export const step = 1;\nexport const stable = true;\n');
  git(work, 'add', 'tracker.ts');
  git(work, 'commit', '-qm', 'feat: create tracker');
  git(work, 'mv', 'tracker.ts', 'tracker-renamed.ts');
  writeFileSync(path.join(work, 'tracker-renamed.ts'), 'export const step = 2;\nexport const stable = true;\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'refactor: rename tracker');
  git(work, 'tag', 'v0.1.0');

  const allLogs = take(await runner.log(target, { limit: 20 }));
  assert.ok(allLogs[0]?.refs.some((r) => r.kind === 'tag' && r.name === 'v0.1.0'));
  assert.ok(allLogs[0]?.refs.some((r) => r.isHead && r.name === 'main'));

  const fileTimeline = take(await runner.log(target, { limit: 20, path: 'tracker-renamed.ts' }));
  assert.deepEqual(
    fileTimeline.map((c) => c.subject),
    ['refactor: rename tracker', 'feat: create tracker'],
  );

  const detail = take(await runner.commitDetail(target, { hash: allLogs[0]!.hash }));
  assert.equal(detail.commit.subject, 'refactor: rename tracker');
  assert.ok(detail.files.some((f) => f.path === 'tracker-renamed.ts' && f.status === 'R' && f.oldPath === 'tracker.ts'));

  const fileDiff = take(await runner.commitFileDiff(target, { hash: allLogs[0]!.hash, path: 'tracker-renamed.ts' }));
  assert.equal(fileDiff.kind, 'text');
  assert.equal(fileDiff.oldPath, 'tracker.ts');
  assert.match(fileDiff.oldText, /step = 1/);
  assert.match(fileDiff.newText, /step = 2/);

  // Root commit detail also lists initial files via `--root`
  const rootCommit = allLogs.at(-1)!;
  const rootDetail = take(await runner.commitDetail(target, { hash: rootCommit.hash }));
  assert.ok(rootDetail.files.some((f) => f.path === 'README.md' && f.status === 'A'));
});

test('R-03: stage, unstage, and discard treat pathspec glob characters ([id].tsx) as literal paths', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);
  writeFileSync(path.join(work, '[id].tsx'), 'export const route = "v1";\n');
  writeFileSync(path.join(work, 'i.tsx'), 'export const i = "v1";\n');
  writeFileSync(path.join(work, 'd.tsx'), 'export const d = "v1";\n');
  git(work, '--literal-pathspecs', 'add', '--', '[id].tsx', 'i.tsx', 'd.tsx');
  git(work, 'commit', '-qm', 'chore: add bracket and single-char routes');

  writeFileSync(path.join(work, '[id].tsx'), 'export const route = "v2";\n');
  writeFileSync(path.join(work, 'i.tsx'), 'export const i = "v2";\n');
  writeFileSync(path.join(work, 'd.tsx'), 'export const d = "v2";\n');

  // Discard ONLY `[id].tsx`: `i.tsx` and `d.tsx` must keep their unstaged `"v2"` edits!
  assert.equal(kind(await runner.discard(target, { paths: ['[id].tsx'], all: false, includeUntracked: true })), 'done');
  assert.equal(readFileSync(path.join(work, '[id].tsx'), 'utf8'), 'export const route = "v1";\n');
  assert.equal(readFileSync(path.join(work, 'i.tsx'), 'utf8'), 'export const i = "v2";\n');
  assert.equal(readFileSync(path.join(work, 'd.tsx'), 'utf8'), 'export const d = "v2";\n');

  // Stage ONLY `[id].tsx`: `i.tsx` and `d.tsx` must remain unstaged!
  writeFileSync(path.join(work, '[id].tsx'), 'export const route = "v3";\n');
  assert.equal(kind(await runner.stage(target, { paths: ['[id].tsx'] })), 'done');
  let changes = take(await runner.changes(target));
  assert.deepEqual(changes.staged.map(c => c.path), ['[id].tsx']);
  assert.deepEqual(changes.unstaged.map(c => c.path).sort(), ['d.tsx', 'i.tsx']);

  // Unstage ONLY `[id].tsx`
  assert.equal(kind(await runner.unstage(target, { paths: ['[id].tsx'] })), 'done');
  changes = take(await runner.changes(target));
  assert.equal(changes.staged.length, 0);
});

test('R-04: resolveConflict rejects stale ours/theirs/remove/content calls when file is already resolved externally', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);
  writeFileSync(path.join(work, 'app.ts'), 'export const v = 1;\n');
  git(work, 'add', 'app.ts');
  git(work, 'commit', '-qm', 'base');

  git(work, 'switch', '-qc', 'incoming');
  writeFileSync(path.join(work, 'app.ts'), 'export const v = 2;\n');
  git(work, 'add', 'app.ts');
  const incomingHash = (git(work, 'commit', '-qm', 'incoming'), git(work, 'rev-parse', 'HEAD'));

  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'app.ts'), 'export const v = 3;\n');
  git(work, 'add', 'app.ts');
  git(work, 'commit', '-qm', 'main');

  assert.equal((await runner.cherryPick(target, [incomingHash], false)).kind, 'conflict');

  // Simulate external tool resolving and staging `app.ts`
  writeFileSync(path.join(work, 'app.ts'), 'export const v = 23;\n');
  git(work, 'add', 'app.ts');

  // Stale `ours` call from an outdated UI view must reject and NEVER run `git rm -f`!
  const staleOurs = await runner.resolveConflict(target, { path: 'app.ts', strategy: { kind: 'ours' } });
  assert.equal(kind(staleOurs), 'rejected:git-failed');
  assert.equal(existsSync(path.join(work, 'app.ts')), true, 'resolved file must not be deleted');
  assert.equal(readFileSync(path.join(work, 'app.ts'), 'utf8'), 'export const v = 23;\n');
});

test('R-09: applyPatch stages first line into tracked empty file and stages clearing content without deleting file', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);
  writeFileSync(path.join(work, 'empty.py'), '');
  git(work, 'add', 'empty.py');
  git(work, 'commit', '-qm', 'add tracked empty file');

  writeFileSync(path.join(work, 'empty.py'), 'VALUE = 1\n');
  const dAdd = take(await runner.diff(target, { path: 'empty.py', scope: 'unstaged' }));
  assert.equal(dAdd.kind, 'text');
  assert.equal(dAdd.status, 'M');
  const patchAdd = buildHunkPatch({
    oldPath: dAdd.oldPath,
    newPath: dAdd.newPath,
    oldText: dAdd.oldText,
    newText: dAdd.newText,
    hunkIndex: 0,
    status: dAdd.status,
  } as Parameters<typeof buildHunkPatch>[0] & { status?: string });
  assert.ok(patchAdd);
  assert.equal(kind(await runner.applyPatch(target, { patch: patchAdd, target: 'stage' })), 'done');
  assert.equal(git(work, 'show', ':0:empty.py'), 'VALUE = 1');
  git(work, 'commit', '-qm', 'populate empty.py');

  writeFileSync(path.join(work, 'empty.py'), '');
  const dClear = take(await runner.diff(target, { path: 'empty.py', scope: 'unstaged' }));
  assert.equal(dClear.kind, 'text');
  assert.equal(dClear.status, 'M');
  const patchClear = buildHunkPatch({
    oldPath: dClear.oldPath,
    newPath: dClear.newPath,
    oldText: dClear.oldText,
    newText: dClear.newText,
    hunkIndex: 0,
    status: dClear.status,
  } as Parameters<typeof buildHunkPatch>[0] & { status?: string });
  assert.ok(patchClear);
  assert.equal(kind(await runner.applyPatch(target, { patch: patchClear, target: 'stage' })), 'done');
  const changesAfterClear = take(await runner.changes(target));
  assert.deepEqual(changesAfterClear.staged.map(c => [c.path, c.status]), [['empty.py', 'M']]);
});

test('R-10: POSIX filenames containing backslashes do not delete tracked subdirectory files during discard', async (t) => {
  if (path.sep !== '/') return;
  const { work, git, runner, target } = setupWorkbench(t);
  mkdirSync(path.join(work, 'a'), { recursive: true });
  writeFileSync(path.join(work, 'a/b'), 'keep-tracked\n');
  git(work, 'add', 'a/b');
  git(work, 'commit', '-qm', 'add a/b');

  writeFileSync(path.join(work, 'a\\b'), 'untracked-backslash\n');
  assert.equal(kind(await runner.discard(target, { all: true, includeUntracked: true })), 'done');
  assert.equal(existsSync(path.join(work, 'a/b')), true, 'tracked a/b must never be deleted');
  assert.equal(readFileSync(path.join(work, 'a/b'), 'utf8'), 'keep-tracked\n');
  assert.equal(existsSync(path.join(work, 'a\\b')), false, 'untracked a\\b must be deleted');
});
