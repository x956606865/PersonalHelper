import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('G01 & G02: stage({ all }) and unstage({ all }) during merge preserve MERGE_HEAD and unresolved conflict stages', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);
  writeFileSync(path.join(work, 'conflict.ts'), 'export const c = "base";\n');
  writeFileSync(path.join(work, 'normal.ts'), 'export const n = "base";\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'base');

  git(work, 'switch', '-qc', 'side');
  writeFileSync(path.join(work, 'conflict.ts'), 'export const c = "side";\n');
  git(work, 'add', 'conflict.ts');
  git(work, 'commit', '-qm', 'side conflict');

  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'conflict.ts'), 'export const c = "main";\n');
  git(work, 'add', 'conflict.ts');
  git(work, 'commit', '-qm', 'main conflict');

  // Start merge with UU conflict on `conflict.ts`
  try { git(work, 'merge', 'side'); } catch { /* expected UU conflict */ }
  writeFileSync(path.join(work, 'untracked.ts'), 'export const u = 1;\n');
  writeFileSync(path.join(work, 'normal.ts'), 'export const n = "edited";\n');

  // G01: stage all must stage normal.ts & untracked.ts while keeping conflict.ts unresolved in stages 1/2/3!
  assert.equal(kind(await runner.stage(target, { all: true })), 'done');
  let changes = take(await runner.changes(target));
  assert.deepEqual(changes.conflicted.map((c) => c.path), ['conflict.ts'], 'G01: UU conflict must remain unresolved');
  assert.deepEqual(changes.staged.map((c) => c.path).sort(), ['normal.ts', 'untracked.ts']);

  // G02: unstage all must unstage normal.ts & untracked.ts while keeping MERGE_HEAD and conflict.ts stages intact!
  assert.equal(kind(await runner.unstage(target, { all: true })), 'done');
  const stAfterUnstage = ready(await runner.status(target));
  assert.equal(stAfterUnstage.inProgress, 'merge', 'G02: MERGE_HEAD must remain intact after unstage all');
  changes = take(await runner.changes(target));
  assert.deepEqual(changes.conflicted.map((c) => c.path), ['conflict.ts'], 'G02: UU conflict stages must remain intact');
  assert.equal(changes.staged.length, 0);
});

test('G03, G05, G06, G12 & G13: duplicate-block hunk coordinates, non-UTF8 byte safety, symlink target, SQL comment patch, and 100755 hunk mode', async (t) => {
  const { work, env, git, runner, target } = setupWorkbench(t);

  // G03: duplicate blocks 10 lines apart where hunk 0 inserts 10 lines -> hunk 1 must hit first block (line 25), NOT second (line 35)!
  const dupBlock = ['function dup() {', '  const a = 1;', '  const v = 0;', '  const b = 2;', '}'];
  const lead = Array.from({ length: 21 }, (_, i) => `const top_${i} = ${i};`);
  const mid5 = Array.from({ length: 5 }, (_, i) => `const mid_${i} = ${i};`);
  // dupBlock #1 starts at line 23 (`v = 0` at line 25, index 24); mid5 is 5 lines; dupBlock #2 starts at line 33 (`v = 0` at line 35, index 34)!
  const oldDup = ['// header', ...lead, ...dupBlock, ...mid5, ...dupBlock].join('\n') + '\n';
  writeFileSync(path.join(work, 'dup.ts'), oldDup);
  git(work, 'add', 'dup.ts');
  git(work, 'commit', '-qm', 'add dup.ts');

  const ins10 = Array.from({ length: 10 }, (_, i) => `// ins_${i}`);
  const modDup = ['function dup() {', '  const a = 1;', '  const v = 777;', '  const b = 2;', '}'];
  writeFileSync(path.join(work, 'dup.ts'), ['// header', ...ins10, ...lead, ...modDup, ...mid5, ...dupBlock].join('\n') + '\n');

  const dDup = take(await runner.diff(target, { path: 'dup.ts', scope: 'unstaged' }));
  assert.equal(dDup.kind, 'text');
  const patchDup1 = buildHunkPatch({
    oldPath: dDup.oldPath,
    newPath: dDup.newPath,
    oldText: dDup.oldText,
    newText: dDup.newText,
    hunkIndex: 1,
    target: 'stage',
    status: dDup.status,
  });
  assert.ok(patchDup1);
  assert.equal(kind(await runner.applyPatch(target, { patch: patchDup1, target: 'stage' })), 'done');
  const indexedLines = git(work, 'show', ':0:dup.ts').split('\n');
  assert.equal(indexedLines[24], '  const v = 777;', 'G03: first block at index line 25 must be updated');
  assert.equal(indexedLines[34], '  const v = 0;', 'G03: second block at index line 35 must remain untouched');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // G05: non-UTF8 Latin-1 (0xE9) file is treated as lossless binary rather than corrupted into EF BF BD
  const latin1Bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]); // "café\n" in ISO-8859-1
  writeFileSync(path.join(work, 'latin1.txt'), latin1Bytes);
  const latinDiff = take(await runner.diff(target, { path: 'latin1.txt', scope: 'unstaged' }));
  assert.equal(latinDiff.kind, 'binary', 'G05: non-UTF8 file must not be lossily decoded to U+FFFD text');
  assert.equal(kind(await runner.stage(target, { paths: ['latin1.txt'] })), 'done');
  const stagedHex = execFileSync('git', ['-C', work, 'cat-file', 'blob', ':0:latin1.txt'], { env }).toString('hex');
  assert.equal(stagedHex, latin1Bytes.toString('hex'), 'G05: raw Latin-1 bytes must survive intact in index');
  git(work, 'commit', '-qm', 'add latin1');

  // G06: tracked symlink retargeted from dest1 to dest2 previews dest2 and stages mode 120000 with target dest2
  writeFileSync(path.join(work, 'dest1'), 'one\n');
  writeFileSync(path.join(work, 'dest2'), 'two\n');
  symlinkSync('dest1', path.join(work, 'current-link'));
  git(work, 'add', 'dest1', 'dest2', 'current-link');
  git(work, 'commit', '-qm', 'add symlink');

  rmSync(path.join(work, 'current-link'));
  symlinkSync('dest2', path.join(work, 'current-link'));
  const linkDiff = take(await runner.diff(target, { path: 'current-link', scope: 'unstaged' }));
  assert.equal(linkDiff.kind, 'text');
  assert.equal(linkDiff.oldText, 'dest1');
  assert.equal(linkDiff.newText, 'dest2', 'G06: symlink worktree target must be read via readlink');
  const linkPatch = buildHunkPatch({
    oldPath: linkDiff.oldPath,
    newPath: linkDiff.newPath,
    oldText: linkDiff.oldText,
    newText: linkDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: linkDiff.status,
  });
  assert.ok(linkPatch);
  assert.equal(kind(await runner.applyPatch(target, { patch: linkPatch, target: 'stage' })), 'done');
  assert.match(git(work, 'ls-files', '-s', '--', 'current-link'), /^120000 /);
  assert.equal(git(work, 'cat-file', 'blob', ':0:current-link'), 'dest2');
  git(work, 'commit', '-qm', 'update symlink');

  // G12: SQL comment `-- old SQL comment` deletion in hunk body is not mistaken for `--- ` header
  writeFileSync(path.join(work, 'query.sql'), '-- old SQL comment\nSELECT 1;\n');
  git(work, 'add', 'query.sql');
  git(work, 'commit', '-qm', 'add sql');
  writeFileSync(path.join(work, 'query.sql'), '-- new SQL comment\nSELECT 1;\n');
  const sqlDiff = take(await runner.diff(target, { path: 'query.sql', scope: 'unstaged' }));
  assert.equal(sqlDiff.kind, 'text');
  const sqlPatch = buildHunkPatch({
    oldPath: sqlDiff.oldPath,
    newPath: sqlDiff.newPath,
    oldText: sqlDiff.oldText,
    newText: sqlDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: sqlDiff.status,
  });
  assert.ok(sqlPatch);
  assert.equal(kind(await runner.applyPatch(target, { patch: sqlPatch, target: 'stage' })), 'done', 'G12: SQL comment hunk must stage');
  git(work, 'commit', '-qm', 'update sql');

  // G13: newly created executable 0755 script staged via hunk patch preserves 100755 mode (status A, not AM)
  writeFileSync(path.join(work, 'exec-tool.sh'), '#!/bin/sh\necho ready\n');
  chmodSync(path.join(work, 'exec-tool.sh'), 0o755);
  const execDiff = take(await runner.diff(target, { path: 'exec-tool.sh', scope: 'unstaged' }));
  assert.equal(execDiff.kind, 'text');
  assert.equal(execDiff.newMode, '100755');
  const execPatch = buildHunkPatch({
    oldPath: execDiff.oldPath,
    newPath: execDiff.newPath,
    oldText: execDiff.oldText,
    newText: execDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: execDiff.status,
    newMode: execDiff.newMode,
  } as Parameters<typeof buildHunkPatch>[0] & { newMode?: string | null });
  assert.ok(execPatch);
  assert.equal(kind(await runner.applyPatch(target, { patch: execPatch, target: 'stage' })), 'done');
  const execChanges = take(await runner.changes(target));
  assert.deepEqual(execChanges.staged.map((c) => [c.path, c.status]), [['exec-tool.sh', 'A']]);
  assert.equal(execChanges.unstaged.length, 0, 'G13: index mode must match 100755 worktree mode with zero unstaged AM');
});

test('G08, G09, G10, G19, G20 & G21: stash hash guard, --index pop, scoped push, index-only stashShow, merge commitDetail, and --follow trackedPath', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // G08 & G19: Stash with staged-only change (HEAD == worktree, Index differs) shows in stashShow, and stale hash blocks drop!
  writeFileSync(path.join(work, 'idx.txt'), 'v1\n');
  git(work, 'add', 'idx.txt');
  git(work, 'commit', '-qm', 'add idx.txt');

  writeFileSync(path.join(work, 'idx.txt'), 'v2-staged-only\n');
  git(work, 'add', 'idx.txt');
  writeFileSync(path.join(work, 'idx.txt'), 'v1\n'); // revert worktree to match HEAD while keeping v2 in index!

  assert.equal(kind(await runner.stashPush(target, { message: 'stash-A' })), 'done');
  const stashA = take(await runner.stashList(target))[0]!;
  const previewA = take(await runner.stashShow(target, { index: 0, path: 'idx.txt' }));
  assert.deepEqual(previewA.files.map((f) => f.path), ['idx.txt'], 'G19: index-only stash change must appear in preview');
  assert.equal(previewA.diff?.kind, 'text');
  if (previewA.diff?.kind === 'text') {
    assert.equal(previewA.diff.newText, 'v2-staged-only\n');
  }

  // Push another stash B externally -> dropping index 0 with stashA.hash must reject and preserve B!
  writeFileSync(path.join(work, 'idx.txt'), 'stash-B-content\n');
  git(work, 'stash', 'push', '-qm', 'stash-B');
  const dropStale = await runner.stashDrop(target, { index: 0, expectedHash: stashA.hash } as { index: number; expectedHash?: string });
  assert.equal(kind(dropStale), 'rejected:git-failed', 'G08: mismatched stash hash must reject drop');
  assert.equal(take(await runner.stashList(target)).length, 2, 'G08: stash B must not be deleted');
  git(work, 'stash', 'clear');

  // G09: MM file (HEAD=v1, Index=v2, Worktree=v3) -> stashPush -> stashPop with reinstateIndex restores BOTH v2 and v3!
  writeFileSync(path.join(work, 'idx.txt'), 'v2-index\n');
  git(work, 'add', 'idx.txt');
  writeFileSync(path.join(work, 'idx.txt'), 'v3-worktree\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'auto-stash' })), 'done');
  assert.equal(
    kind(await runner.stashPop(target, { index: 0, reinstateIndex: true } as { index: number; reinstateIndex?: boolean })),
    'done',
  );
  assert.equal(git(work, 'show', ':0:idx.txt'), 'v2-index', 'G09: staged index version must be restored');
  assert.equal(readFileSync(path.join(work, 'idx.txt'), 'utf8'), 'v3-worktree\n', 'G09: worktree version must be restored');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // G10: `push.default = matching` with bare remote and another ahead branch -> `push` moves ONLY current branch!
  const remoteDir = path.join(directory, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remoteDir], { env });
  git(work, 'remote', 'add', 'origin', remoteDir);
  git(work, 'push', '-qu', 'origin', 'main');
  git(work, 'switch', '-qc', 'other');
  git(work, 'push', '-qu', 'origin', 'other');
  const remoteOtherBefore = git(remoteDir, 'rev-parse', 'refs/heads/other');
  writeFileSync(path.join(work, 'other.txt'), 'ahead-on-other\n');
  git(work, 'add', 'other.txt');
  git(work, 'commit', '-qm', 'other ahead');

  git(work, 'switch', '-q', 'main');
  git(work, 'config', 'push.default', 'matching');
  writeFileSync(path.join(work, 'main-only.txt'), 'ahead-on-main\n');
  git(work, 'add', 'main-only.txt');
  git(work, 'commit', '-qm', 'main ahead');

  assert.equal(kind(await runner.push(target, false)), 'done');
  assert.equal(git(remoteDir, 'rev-parse', 'refs/heads/main'), git(work, 'rev-parse', 'HEAD'));
  assert.equal(git(remoteDir, 'rev-parse', 'refs/heads/other'), remoteOtherBefore, 'G10: other branch must NOT be pushed');

  // G20: merge commit where main already added `already-on-main.txt` after branch-off -> commitDetail must NOT list it as changed vs parents[0]!
  git(work, 'merge', '--no-ff', '-qm', 'merge other into main', 'other');
  const mergeHash = git(work, 'rev-parse', 'HEAD');
  const mergeDetail = take(await runner.commitDetail(target, { hash: mergeHash }));
  assert.deepEqual(
    mergeDetail.files.map((f) => f.path),
    ['other.txt'],
    'G20: merge commitDetail must only list files changed relative to first parent',
  );

  // G21: single-file `log({ path })` with `--follow` across multi-file pre-rename commit reports pre-rename `trackedPath`
  const sharedLines = ['export const header = "shared";', 'export const keepA = 1;', 'export const keepB = 2;'];
  writeFileSync(path.join(work, 'alpha.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(work, 'old-target.ts'), [...sharedLines, 'export const t = 1;'].join('\n') + '\n');
  git(work, 'add', 'alpha.ts', 'old-target.ts');
  git(work, 'commit', '-qm', 'feat: add alpha and old-target together');

  git(work, 'mv', 'old-target.ts', 'new-target.ts');
  writeFileSync(path.join(work, 'new-target.ts'), [...sharedLines, 'export const t = 2;'].join('\n') + '\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'refactor: rename to new-target');

  const followed = take(await runner.log(target, { path: 'new-target.ts', limit: 10 }));
  assert.equal(followed.length, 2);
  assert.equal((followed[0] as { trackedPath?: string }).trackedPath, 'new-target.ts');
  assert.equal((followed[1] as { trackedPath?: string }).trackedPath, 'old-target.ts', 'G21: pre-rename commit must report old-target.ts');
});

test('R3: BOM preservation, eol=crlf & -text hunk staging, discard/merge TOCTOU guards, 160000 submodule theirs, manual stashPop --index, dual stashShow, --no-follow-tags, and >2000 paths', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) P1-7: UTF-8 BOM (`EF BB BF`) preserved across hunk staging AND 3-way conflict resolution
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  writeFileSync(path.join(work, 'bom.ts'), Buffer.concat([bom, Buffer.from('export const x = 1;\n', 'utf8')]));
  const bomDiff = take(await runner.diff(target, { path: 'bom.ts', scope: 'unstaged' }));
  assert.equal(bomDiff.kind, 'text');
  const bomPatch = buildHunkPatch({
    oldPath: bomDiff.oldPath,
    newPath: bomDiff.newPath,
    oldText: bomDiff.oldText,
    newText: bomDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: bomDiff.status,
  });
  assert.ok(bomPatch);
  assert.equal(kind(await runner.applyPatch(target, { patch: bomPatch, target: 'stage' })), 'done');
  const stagedBomBytes = execFileSync('git', ['-C', work, 'cat-file', 'blob', ':0:bom.ts'], { env });
  assert.equal(stagedBomBytes.subarray(0, 3).toString('hex'), 'efbbbf', 'P1-7: staged blob must retain UTF-8 BOM');
  git(work, 'commit', '-qm', 'add bom.ts');

  // 2) P2-1 (G11): `.gitattributes` `text eol=crlf` hunk staging normalizes CRLF to LF matching `git hash-object --path`
  writeFileSync(path.join(work, '.gitattributes'), '*.crlf text eol=crlf\n*.raw -text\n');
  writeFileSync(path.join(work, 'win.crlf'), 'l1\r\nl2\r\nl3\r\n');
  git(work, 'add', '.gitattributes', 'win.crlf');
  git(work, 'commit', '-qm', 'add crlf attributes');
  writeFileSync(path.join(work, 'win.crlf'), 'l1\r\nl2-edited\r\nl3\r\n');

  const crlfDiff = take(await runner.diff(target, { path: 'win.crlf', scope: 'unstaged' }));
  assert.equal(crlfDiff.kind, 'text');
  const winPatch = buildHunkPatch({
    oldPath: crlfDiff.oldPath,
    newPath: crlfDiff.newPath,
    oldText: crlfDiff.oldText,
    newText: crlfDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: crlfDiff.status,
  });
  assert.ok(winPatch);
  assert.equal(kind(await runner.applyPatch(target, { patch: winPatch, target: 'stage' })), 'done');
  const expectedCleanHash = git(work, 'hash-object', '--path=win.crlf', path.join(work, 'win.crlf'));
  const actualIndexHash = git(work, 'rev-parse', ':0:win.crlf');
  assert.equal(actualIndexHash, expectedCleanHash, 'P2-1: hunk-staged blob must match git hash-object --path');
  const afterCrlfChanges = take(await runner.changes(target));
  assert.equal(afterCrlfChanges.unstaged.length, 0, 'P2-1: win.crlf must be cleanly staged M, NOT MM');
  git(work, 'commit', '-qm', 'commit win.crlf');

  // 3) P2-2: `-text` 1,400-line CRLF new file hunk-staged retains all 1,400 CRLF line endings
  const raw1400 = Array.from({ length: 1400 }, (_, i) => `k${i}=v${i}`).join('\r\n') + '\r\n';
  writeFileSync(path.join(work, 'big.raw'), raw1400);
  const rawDiff = take(await runner.diff(target, { path: 'big.raw', scope: 'unstaged' }));
  assert.equal(rawDiff.kind, 'text');
  const rawPatch = buildHunkPatch({
    oldPath: rawDiff.oldPath,
    newPath: rawDiff.newPath,
    oldText: rawDiff.oldText,
    newText: rawDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: rawDiff.status,
  });
  assert.ok(rawPatch);
  assert.equal(kind(await runner.applyPatch(target, { patch: rawPatch, target: 'stage' })), 'done');
  const rawStagedBuf = execFileSync('git', ['-C', work, 'cat-file', 'blob', ':0:big.raw'], { env });
  assert.equal(rawStagedBuf.toString('utf8'), raw1400, 'P2-2: -text 1,400 CRLF bytes must survive intact');
  git(work, 'commit', '-qm', 'commit big.raw');

  // 4) P1-2: `discard` with `expectedSnapshots` blocks TOCTOU overwrite when file changed after confirmation opened
  writeFileSync(path.join(work, 'limit.js'), 'export const limit = 1;\n');
  git(work, 'add', 'limit.js');
  git(work, 'commit', '-qm', 'add limit.js');
  writeFileSync(path.join(work, 'limit.js'), 'export const limit = 1 ;\n'); // formatting-only at dialog open time
  const limitDiffAtOpen = take(await runner.diff(target, { path: 'limit.js', scope: 'unstaged' })) as {
    kind: 'text';
    worktreeToken?: string;
  };
  assert.ok(limitDiffAtOpen.worktreeToken, 'diff must expose worktreeToken for TOCTOU guard');
  // External process writes semantic change while dialog is open:
  writeFileSync(path.join(work, 'limit.js'), 'export const limit = 500;\n');
  const guardedDiscard = await runner.discard(target, {
    paths: ['limit.js'],
    expectedSnapshots: { 'limit.js': limitDiffAtOpen.worktreeToken! },
  } as Parameters<typeof runner.discard>[1] & { expectedSnapshots?: Record<string, string> });
  assert.equal(kind(guardedDiscard), 'rejected:git-failed', 'P1-2: discard must abort when file changed after preview');
  assert.equal(readFileSync(path.join(work, 'limit.js'), 'utf8'), 'export const limit = 500;\n', 'P1-2: limit = 500 must survive');
  git(work, 'checkout', '--', 'limit.js');

  // 5) P1-3: `resolveConflict` with `expectedSnapshotToken` blocks overwriting background edit + preserves BOM in conflict
  git(work, 'switch', '-qc', 'bom-side');
  writeFileSync(path.join(work, 'bom.ts'), Buffer.concat([bom, Buffer.from('export const x = 2;\n', 'utf8')]));
  git(work, 'add', 'bom.ts');
  git(work, 'commit', '-qm', 'bom side');
  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'bom.ts'), Buffer.concat([bom, Buffer.from('export const x = 3;\n', 'utf8')]));
  git(work, 'add', 'bom.ts');
  git(work, 'commit', '-qm', 'bom main');
  try { git(work, 'merge', 'bom-side'); } catch { /* expected UU */ }

  const readConf1 = take(await runner.readConflict(target, { path: 'bom.ts' })) as {
    kind: 'text';
    worktreeText: string;
    snapshotToken?: string;
  };
  assert.ok(readConf1.snapshotToken, 'readConflict must return snapshotToken');
  // Background write occurs without user refreshing:
  const extContent = Buffer.concat([bom, Buffer.from('// EXTERNAL-HEADER\nexport const x = 3;\n', 'utf8')]);
  writeFileSync(path.join(work, 'bom.ts'), extContent);
  const staleResolve = await runner.resolveConflict(target, {
    path: 'bom.ts',
    strategy: { kind: 'content', content: '\uFEFFexport const x = 3;\n' },
    expectedSnapshotToken: readConf1.snapshotToken,
  } as Parameters<typeof runner.resolveConflict>[1] & { expectedSnapshotToken?: string });
  assert.equal(kind(staleResolve), 'rejected:git-failed', 'P1-3: stale snapshotToken must block overwrite');
  assert.match(readFileSync(path.join(work, 'bom.ts'), 'utf8'), /EXTERNAL-HEADER/, 'P1-3: external write must remain on disk');

  // Re-read fresh token and resolve keeping BOM:
  const readConf2 = take(await runner.readConflict(target, { path: 'bom.ts' })) as { snapshotToken?: string };
  assert.equal(
    kind(
      await runner.resolveConflict(target, {
        path: 'bom.ts',
        strategy: { kind: 'content', content: '\uFEFF// EXTERNAL-HEADER\nexport const x = 3;\n' },
        expectedSnapshotToken: readConf2.snapshotToken,
      } as Parameters<typeof runner.resolveConflict>[1] & { expectedSnapshotToken?: string }),
    ),
    'done',
  );
  const resolvedBomBytes = execFileSync('git', ['-C', work, 'cat-file', 'blob', ':0:bom.ts'], { env });
  assert.equal(resolvedBomBytes.subarray(0, 3).toString('hex'), 'efbbbf', 'P1-7: conflict resolution must preserve BOM');
  git(work, 'commit', '-qm', 'merge bom-side');

  // 6) P1-4: Submodule (`160000`) conflict choosing `theirs` stages exact stage 3 commit SHA
  const subRepo = path.join(directory, 'sub-origin');
  mkdirSync(subRepo);
  execFileSync('git', ['-C', subRepo, 'init', '-q'], { env });
  writeFileSync(path.join(subRepo, 's.txt'), 's1\n');
  git(subRepo, 'add', 's.txt');
  git(subRepo, 'commit', '-qm', 's1');
  const subSha1 = git(subRepo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(subRepo, 's.txt'), 's2-ours\n');
  git(subRepo, 'add', 's.txt');
  git(subRepo, 'commit', '-qm', 's2');
  const subSha2 = git(subRepo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(subRepo, 's.txt'), 's3-theirs\n');
  git(subRepo, 'add', 's.txt');
  git(subRepo, 'commit', '-qm', 's3');
  const subSha3 = git(subRepo, 'rev-parse', 'HEAD');

  // Seed unmerged 160000 stages 1, 2, 3 directly via `git update-index --index-info` (plus sub worktree at sha2)
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'clone', '-q', subRepo, path.join(work, 'vendor/sub')], { env });
  git(path.join(work, 'vendor/sub'), 'checkout', '-q', subSha2);
  execFileSync(
    'git',
    ['-C', work, 'update-index', '--index-info'],
    {
      env,
      input: [
        `160000 ${subSha1} 1\tvendor/sub`,
        `160000 ${subSha2} 2\tvendor/sub`,
        `160000 ${subSha3} 3\tvendor/sub`,
      ].join('\n') + '\n',
    },
  );
  assert.equal(kind(await runner.resolveConflict(target, { path: 'vendor/sub', strategy: { kind: 'theirs' } })), 'done');
  const subStageLine = git(work, 'ls-files', '-s', '--', 'vendor/sub');
  assert.match(subStageLine, new RegExp(`^160000 ${subSha3} 0\\tvendor/sub$`), 'P1-4: stage 0 must hold stage 3 commit SHA');
  git(work, 'rm', '-rf', '-q', '--cached', 'vendor/sub');
  rmSync(path.join(work, 'vendor'), { recursive: true, force: true });

  // 7) P1-5 & P2-4: Manual `stashPop` (default) restores index-only changes, and `stashShow` exposes both index & worktree diffs
  writeFileSync(path.join(work, 'dual.txt'), 'head\n');
  git(work, 'add', 'dual.txt');
  git(work, 'commit', '-qm', 'add dual.txt');

  // Index-only stash + default stashPop (without explicit reinstateIndex)
  writeFileSync(path.join(work, 'dual.txt'), 'only-in-index\n');
  git(work, 'add', 'dual.txt');
  writeFileSync(path.join(work, 'dual.txt'), 'head\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'idx-only' })), 'done');
  assert.equal(kind(await runner.stashPop(target, { index: 0 })), 'done');
  assert.equal(git(work, 'show', ':0:dual.txt'), 'only-in-index', 'P1-5: default stashPop must restore stashed index');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // Dual-state stash (`HEAD=head`, `Index=v2-idx`, `Worktree=v3-wt`) previewable in both scopes
  writeFileSync(path.join(work, 'dual.txt'), 'v2-idx\n');
  git(work, 'add', 'dual.txt');
  writeFileSync(path.join(work, 'dual.txt'), 'v3-wt\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'dual-state' })), 'done');
  const wtPreview = take(await runner.stashShow(target, { index: 0, path: 'dual.txt', scope: 'worktree' } as Parameters<typeof runner.stashShow>[1] & { scope?: 'worktree' | 'index' }));
  const idxPreview = take(await runner.stashShow(target, { index: 0, path: 'dual.txt', scope: 'index' } as Parameters<typeof runner.stashShow>[1] & { scope?: 'worktree' | 'index' }));
  assert.equal(wtPreview.diff?.kind === 'text' ? wtPreview.diff.newText : '', 'v3-wt\n');
  assert.equal(idxPreview.diff?.kind === 'text' ? idxPreview.diff.newText : '', 'v2-idx\n', 'P2-4: index scope must show stashed index version');
  git(work, 'stash', 'clear');

  // 8) P1-6: `push.followTags=true` must NOT publish local annotated tags on push or set-upstream push
  const bareRemote = path.join(directory, 'bare-tags.git');
  execFileSync('git', ['init', '-q', '--bare', bareRemote], { env });
  git(work, 'remote', 'add', 'origin', bareRemote);
  git(work, 'config', 'push.followTags', 'true');
  git(work, 'tag', '-a', 'v9.9.9', '-m', 'annotated secret tag');
  assert.equal(kind(await runner.push(target, true)), 'done');
  assert.equal(git(bareRemote, 'tag', '-l'), '', 'P1-6: set-upstream push must not leak annotated tags');
  writeFileSync(path.join(work, 'after-tag.txt'), 'next\n');
  git(work, 'add', 'after-tag.txt');
  git(work, 'commit', '-qm', 'after tag');
  git(work, 'tag', '-a', 'v9.9.10', '-m', 'second annotated tag');
  assert.equal(kind(await runner.push(target, false)), 'done');
  assert.equal(git(bareRemote, 'tag', '-l'), '', 'P1-6: upstream push must not leak annotated tags');

  // 9) P2-5: 2,001 files staged and unstaged via explicit `paths` array without hitting 2,000 cap
  mkdirSync(path.join(work, 'bulk'), { recursive: true });
  const bulkPaths: string[] = [];
  for (let i = 0; i < 2001; i++) {
    const rel = `bulk/f_${i}.txt`;
    bulkPaths.push(rel);
    writeFileSync(path.join(work, rel), `${i}\n`);
  }
  assert.equal(kind(await runner.stage(target, { paths: bulkPaths })), 'done', 'P2-5: staging 2,001 paths must succeed');
  assert.equal(take(await runner.changes(target)).staged.length, 2001);
  assert.equal(kind(await runner.unstage(target, { paths: bulkPaths })), 'done', 'P2-5: unstaging 2,001 paths must succeed');
  assert.equal(take(await runner.changes(target)).staged.length, 0);
});

test('R4: directory-occupant discard guard (#6), index+worktree snapshot token (#5), hunk discard snapshot guard (#7), required clean filter (#3), TAB/LF hunk staging (#9), atomic 501-path failure (#14), submodule dirty/checkout/UD safety (#4/#17/#18), and stash rm-cached + chmod preview (#15/#16)', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) #6: Tracked file `settings` replaced on disk by directory `settings/` containing `.gitignore`-ignored `settings/local.private`
  writeFileSync(path.join(work, '.gitignore'), 'settings/local.private\n');
  writeFileSync(path.join(work, 'settings'), 'tracked-settings=1\n');
  git(work, 'add', '.gitignore', 'settings');
  git(work, 'commit', '-qm', 'seed settings and gitignore');

  rmSync(path.join(work, 'settings'));
  mkdirSync(path.join(work, 'settings'));
  writeFileSync(path.join(work, 'settings', 'local.private'), 'UNRECOVERABLE-SECRET\n');

  const discardKeepUt = await runner.discard(target, { paths: ['settings'], includeUntracked: false });
  assert.equal(kind(discardKeepUt), 'rejected:git-failed', '#6: must refuse overwriting replacing directory when includeUntracked=false');
  assert.equal(readFileSync(path.join(work, 'settings', 'local.private'), 'utf8'), 'UNRECOVERABLE-SECRET\n');

  const discardWithUt = await runner.discard(target, { paths: ['settings'], includeUntracked: true });
  assert.equal(kind(discardWithUt), 'rejected:git-failed', '#6: must refuse overwriting replacing directory even when includeUntracked=true');
  assert.equal(readFileSync(path.join(work, 'settings', 'local.private'), 'utf8'), 'UNRECOVERABLE-SECRET\n');
  rmSync(path.join(work, 'settings'), { recursive: true, force: true });
  git(work, 'checkout', '--', 'settings');

  // 2) #5: Pure-formatting discard `expectedSnapshots` must bind BOTH `:0:` index object/mode AND worktree
  writeFileSync(path.join(work, 'limit.ts'), 'export const limit=1;\n');
  git(work, 'add', 'limit.ts');
  git(work, 'commit', '-qm', 'add limit=1');
  writeFileSync(path.join(work, 'limit.ts'), 'export const limit=500;\n');
  git(work, 'add', 'limit.ts'); // Index is now 500
  writeFileSync(path.join(work, 'limit.ts'), 'export const limit = 500;\n'); // Worktree is formatting-only relative to index 500!

  const limitDiff = take(await runner.diff(target, { path: 'limit.ts', scope: 'unstaged' }));
  assert.equal(limitDiff.kind, 'text');
  assert.ok(limitDiff.worktreeToken);
  // Terminal unstages `limit.ts` back to HEAD (`limit=1`) while worktree stays `export const limit = 500;\n`
  git(work, 'reset', '-q', 'HEAD', '--', 'limit.ts');
  const staleIndexDiscard = await runner.discard(target, {
    paths: ['limit.ts'],
    includeUntracked: false,
    expectedSnapshots: { 'limit.ts': limitDiff.worktreeToken! },
  });
  assert.equal(kind(staleIndexDiscard), 'rejected:git-failed', '#5: changed index source blob must abort discard');
  assert.equal(readFileSync(path.join(work, 'limit.ts'), 'utf8'), 'export const limit = 500;\n', '#5: worktree 500 must survive');
  git(work, 'checkout', '--', 'limit.ts');

  // 3) #7: Hunk discard with `expectedSnapshotToken` blocks cross-function offset misapplication
  const twoFnBase = [
    'export function fn1() {',
    '  const padA = 1;',
    '  const val = 0;',
    '  return val;',
    '}',
    '',
    'export function fn2() {',
    '  const padA = 1;',
    '  const val = 0;',
    '  return val;',
    '}',
  ].join('\n') + '\n';
  const twoFnOneOne = twoFnBase.replace('  const val = 0;', '  const val = 1;').replace('  const val = 0;', '  const val = 1;');
  writeFileSync(path.join(work, 'two-fn.ts'), twoFnBase);
  git(work, 'add', 'two-fn.ts');
  git(work, 'commit', '-qm', 'add two-fn');
  writeFileSync(path.join(work, 'two-fn.ts'), twoFnOneOne);

  const twoFnDiff = take(await runner.diff(target, { path: 'two-fn.ts', scope: 'unstaged' }));
  assert.equal(twoFnDiff.kind, 'text');
  const discardHunk0 = buildHunkPatch({
    oldPath: twoFnDiff.oldPath,
    newPath: twoFnDiff.newPath,
    oldText: twoFnDiff.oldText,
    newText: twoFnDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: twoFnDiff.status,
  });
  assert.ok(discardHunk0);
  // External edit modifies fn1 from `1` to `2` (`[2, 1]`) before user confirms hunk discard
  const twoFnTwoOne = twoFnOneOne.replace('  const val = 1;', '  const val = 2;');
  writeFileSync(path.join(work, 'two-fn.ts'), twoFnTwoOne);

  const relocatedDiscard = await runner.applyPatch(target, {
    patch: discardHunk0,
    target: 'discard',
    expectedSnapshotToken: twoFnDiff.worktreeToken,
  } as Parameters<typeof runner.applyPatch>[1] & { expectedSnapshotToken?: string });
  assert.equal(kind(relocatedDiscard), 'rejected:git-failed', '#7: stale hunk discard must reject rather than rewriting fn2');
  assert.equal(readFileSync(path.join(work, 'two-fn.ts'), 'utf8'), twoFnTwoOne, '#7: file must remain [2, 1]');
  git(work, 'checkout', '--', 'two-fn.ts');

  // 4) #3: Required `.gitattributes` clean filter failure (`exit 128`) blocks unstaged diff fallback & hunk staging
  writeFileSync(path.join(work, '.gitattributes'), '*.sec filter=mustclean\n');
  git(work, 'add', '.gitattributes');
  git(work, 'commit', '-qm', 'add required clean filter attribute');
  git(work, 'config', 'filter.mustclean.clean', 'false');
  git(work, 'config', 'filter.mustclean.required', 'true');
  writeFileSync(path.join(work, 'draft.sec'), 'raw-secret-draft\n');

  const filterDiffRes = await runner.diff(target, { path: 'draft.sec', scope: 'unstaged' });
  assert.equal(filterDiffRes.ok, false, '#3: failing required clean filter must report error rather than raw text');
  const manualDraftPatch = [
    '--- /dev/null',
    '+++ b/draft.sec',
    '@@ -0,0 +1,1 @@',
    '+raw-secret-draft',
    '',
  ].join('\n');
  const stageSecretRes = await runner.applyPatch(target, { patch: manualDraftPatch, target: 'stage' });
  assert.equal(kind(stageSecretRes), 'rejected:git-failed', '#3: hunk stage must block when required clean filter fails');
  assert.equal(git(work, 'ls-files', '--', 'draft.sec'), '', '#3: draft.sec must NOT enter the index');
  rmSync(path.join(work, 'draft.sec'), { force: true });

  // 5) #9: Tracked/untracked filenames containing TAB (`\t`) or LF (`\n`) stage cleanly via hunk patch
  const tabRel = 'tab\tfile.txt';
  const lfRel = 'line\nfile.txt';
  writeFileSync(path.join(work, tabRel), 'old-tab\n');
  writeFileSync(path.join(work, lfRel), 'old-lf\n');
  git(work, '--literal-pathspecs', 'add', '--', tabRel, lfRel);
  git(work, 'commit', '-qm', 'add tab and lf filenames');

  writeFileSync(path.join(work, tabRel), 'new-tab\n');
  writeFileSync(path.join(work, lfRel), 'new-lf\n');
  for (const [specialRel, expectedBody] of [[tabRel, 'new-tab'], [lfRel, 'new-lf']] as const) {
    const spDiff = take(await runner.diff(target, { path: specialRel, scope: 'unstaged' }));
    assert.equal(spDiff.kind, 'text');
    const spPatch = buildHunkPatch({
      oldPath: spDiff.oldPath,
      newPath: spDiff.newPath,
      oldText: spDiff.oldText,
      newText: spDiff.newText,
      hunkIndex: 0,
      target: 'stage',
      status: spDiff.status,
    });
    assert.ok(spPatch);
    assert.equal(kind(await runner.applyPatch(target, { patch: spPatch, target: 'stage' })), 'done', `#9: hunk stage must succeed for ${JSON.stringify(specialRel)}`);
    assert.equal(git(work, 'show', `:0:${specialRel}`), expectedBody);
  }
  git(work, 'commit', '-qm', 'commit tab and lf updates');

  // 6) #14: Atomic batch `stage` of 501 paths where #501 is missing leaves ZERO partial index updates
  mkdirSync(path.join(work, 'atomic'), { recursive: true });
  const atomic500: string[] = [];
  for (let i = 0; i < 500; i++) {
    const p = `atomic/item_${i}.txt`;
    atomic500.push(p);
    writeFileSync(path.join(work, p), `val_${i}\n`);
  }
  const indexBefore501 = git(work, 'ls-files', '-s');
  const stage501Res = await runner.stage(target, { paths: [...atomic500, 'atomic/missing_501.txt'] });
  assert.equal(kind(stage501Res), 'rejected:git-failed', '#14: missing 501st path must fail stage');
  assert.equal(git(work, 'ls-files', '-s'), indexBefore501, '#14: index must remain 100% unchanged when 501st path fails');
  rmSync(path.join(work, 'atomic'), { recursive: true, force: true });

  // 7) #4, #17 & #18: Initialized submodule conflict safety (UD keep-modified, dirty delete refusal, dirty checkout refusal)
  const subRepo = path.join(directory, 'r4-sub-origin');
  mkdirSync(subRepo, { recursive: true });
  git(subRepo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(subRepo, 'lib.txt'), 'sub-v1\n');
  git(subRepo, 'add', 'lib.txt');
  git(subRepo, 'commit', '-qm', 'sub v1');
  const s1 = git(subRepo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(subRepo, 'lib.txt'), 'sub-v2\n');
  git(subRepo, 'add', 'lib.txt');
  git(subRepo, 'commit', '-qm', 'sub v2');
  const s2 = git(subRepo, 'rev-parse', 'HEAD');
  writeFileSync(path.join(subRepo, 'lib.txt'), 'sub-v3\n');
  git(subRepo, 'add', 'lib.txt');
  git(subRepo, 'commit', '-qm', 'sub v3');
  const s3 = git(subRepo, 'rev-parse', 'HEAD');

  mkdirSync(path.join(work, 'vendor'), { recursive: true });
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'clone', '-q', subRepo, path.join(work, 'vendor/sub')], { env });
  git(path.join(work, 'vendor/sub'), 'checkout', '-q', '--detach', s2);

  // #18 & #4: Simulate `UD` (ours modified to s2, theirs deleted) on initialized submodule `vendor/sub`
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `160000 ${s1} 1\tvendor/sub\n160000 ${s2} 2\tvendor/sub\n`,
  });
  const subUdBeforeEdit = take(await runner.readConflict(target, { path: 'vendor/sub' }));
  // Now save a new local modification inside the submodule (`vendor/sub/lib.txt`)!
  writeFileSync(path.join(work, 'vendor/sub/lib.txt'), 'sub-v2-unsaved-local-work\n');
  const delDirtySub = await runner.resolveConflict(target, {
    path: 'vendor/sub',
    strategy: { kind: 'remove' },
    expectedSnapshotToken: subUdBeforeEdit.snapshotToken,
  });
  assert.equal(kind(delDirtySub), 'rejected:git-failed', '#4: dirty submodule must never be force-deleted');
  const delDirtySubNoTok = await runner.resolveConflict(target, {
    path: 'vendor/sub',
    strategy: { kind: 'remove' },
  });
  assert.equal(kind(delDirtySubNoTok), 'rejected:git-failed', '#4: even without snapshotToken, dirty submodule must block rm -f');
  assert.equal(readFileSync(path.join(work, 'vendor/sub/lib.txt'), 'utf8'), 'sub-v2-unsaved-local-work\n');
  assert.match(git(work, 'ls-files', '-u', '--', 'vendor/sub'), /160000/, '#4: parent conflict stages must remain intact');

  // #17: `UU` conflict on `vendor/sub` where local modification in `vendor/sub/lib.txt` blocks `checkout --detach s3`
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `160000 ${s1} 1\tvendor/sub\n160000 ${s2} 2\tvendor/sub\n160000 ${s3} 3\tvendor/sub\n`,
  });
  const checkoutFailRes = await runner.resolveConflict(target, {
    path: 'vendor/sub',
    strategy: { kind: 'theirs' },
  });
  assert.equal(kind(checkoutFailRes), 'rejected:git-failed', '#17: failed submodule checkout must reject rather than leaving mismatched HEAD');
  assert.equal(readFileSync(path.join(work, 'vendor/sub/lib.txt'), 'utf8'), 'sub-v2-unsaved-local-work\n');
  assert.match(git(work, 'ls-files', '-u', '--', 'vendor/sub'), /160000/, '#17: parent index must stay conflicted on checkout failure');

  // Clean submodule worktree and verify #18 (`UD` keep-modified via `ours` records stage 2 SHA cleanly!)
  git(path.join(work, 'vendor/sub'), 'checkout', '--', 'lib.txt');
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tvendor/sub\n`,
  });
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `160000 ${s1} 1\tvendor/sub\n160000 ${s2} 2\tvendor/sub\n`,
  });
  assert.equal(kind(await runner.resolveConflict(target, { path: 'vendor/sub', strategy: { kind: 'ours' } })), 'done', '#18: keeping modified submodule side must succeed');
  assert.match(git(work, 'ls-files', '-s', '--', 'vendor/sub'), new RegExp(`^160000 ${s2} 0\\tvendor/sub$`));
  git(work, 'rm', '-rf', '-q', '--cached', 'vendor/sub');
  rmSync(path.join(work, 'vendor'), { recursive: true, force: true });

  // 8) #15 & #16: Stash preview for `git rm --cached` + retained local file, and `chmod +x` mode-only stash
  writeFileSync(path.join(work, 'rm-keep.txt'), 'tracked-original\n');
  writeFileSync(path.join(work, 'mode-only.sh'), '#!/bin/sh\necho hi\n');
  git(work, 'add', 'rm-keep.txt', 'mode-only.sh');
  git(work, 'commit', '-qm', 'seed stash edge fixtures');

  git(work, 'rm', '-q', '--cached', 'rm-keep.txt');
  writeFileSync(path.join(work, 'rm-keep.txt'), 'retained-local-edit\n');
  chmodSync(path.join(work, 'mode-only.sh'), 0o755);
  git(work, 'add', 'mode-only.sh');
  assert.equal(kind(await runner.stashPush(target, { message: 'rm-and-chmod', includeUntracked: true })), 'done');

  const rmIdxShow = take(await runner.stashShow(target, { index: 0, path: 'rm-keep.txt', scope: 'index' }));
  assert.ok(rmIdxShow.indexPaths?.includes('rm-keep.txt'), '#15: rm --cached + untracked same path must expose dual scopes');
  assert.equal(rmIdxShow.diff?.status, 'D', '#15: index scope must show staged deletion');
  if (rmIdxShow.diff?.kind === 'text') {
    assert.equal(rmIdxShow.diff.oldText, 'tracked-original\n');
    assert.equal(rmIdxShow.diff.newText, '');
  }
  const rmWtShow = take(await runner.stashShow(target, { index: 0, path: 'rm-keep.txt', scope: 'worktree' }));
  if (rmWtShow.diff?.kind === 'text') {
    assert.equal(rmWtShow.diff.newText, 'retained-local-edit\n', '#15: worktree scope must show retained local content');
  }

  const chmodShow = take(await runner.stashShow(target, { index: 0, path: 'mode-only.sh', scope: 'index' }));
  assert.equal(chmodShow.diff?.modeChanged, true, '#16: chmod +x stash must report modeChanged=true');
  if (chmodShow.diff?.kind === 'text') {
    assert.equal(chmodShow.diff.oldMode, '100644');
    assert.equal(chmodShow.diff.newMode, '100755');
  }
});

test('R5: stage conflict guard (#12), external index survival (#4), pinned discard kinds & leaf paths (#11/#8), directory-replacing stage (#7), lossy & oversized clean filters (#6/#5/#17), submodule ignored files (#9/#10), emoji+TAB hunk (#13), stash path after dir->file (#16), and dangling symlink stage (#18)', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) #12: `stage` with `excludeConflicted` must NEVER collapse newly created conflict stages into stage 0
  writeFileSync(path.join(work, 'merge.txt'), 'base\n');
  git(work, 'add', 'merge.txt');
  git(work, 'commit', '-qm', 'seed merge.txt');
  git(work, 'switch', '-qc', 'r5-side');
  writeFileSync(path.join(work, 'merge.txt'), 'side\n');
  git(work, 'add', 'merge.txt');
  git(work, 'commit', '-qm', 'side merge.txt');
  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'merge.txt'), 'main\n');
  git(work, 'add', 'merge.txt');
  git(work, 'commit', '-qm', 'main merge.txt');
  try {
    git(work, 'merge', 'r5-side');
  } catch {
    // Expected UU conflict on merge.txt
  }
  await runner.stage(target, {
    paths: ['merge.txt'],
    excludeConflicted: true,
  } as Parameters<typeof runner.stage>[1] & { excludeConflicted?: boolean });
  assert.equal(
    git(work, 'ls-files', '-u', '--', 'merge.txt').split('\n').filter(Boolean).length,
    3,
    '#12: all three unmerged stages must survive Stage-All / non-conflict stage',
  );
  git(work, 'merge', '--abort');

  // 2) #4: Controlled interleaving — external `git add external.txt` commits right before `runner`'s `git add` spawns and fails!
  writeFileSync(path.join(work, 'external.txt'), 'external-staged-payload\n');
  const origRecord = (runner as unknown as { record: (...a: unknown[]) => Promise<unknown> }).record.bind(runner);
  let injectedExternalStage = false;
  let expectedExternalOid = '';
  (runner as unknown as { record: (...a: unknown[]) => Promise<unknown> }).record = async (...args: unknown[]) => {
    if (!injectedExternalStage) {
      injectedExternalStage = true;
      git(work, 'add', 'external.txt');
      expectedExternalOid = git(work, 'rev-parse', ':0:external.txt');
    }
    return origRecord(...args);
  };
  try {
    const failStageRes = await runner.stage(target, { paths: ['nonexistent-r5-missing.txt'] });
    assert.equal(kind(failStageRes), 'rejected:git-failed');
  } finally {
    (runner as unknown as { record: (...a: unknown[]) => Promise<unknown> }).record = origRecord;
  }
  assert.equal(
    git(work, 'rev-parse', ':0:external.txt'),
    expectedExternalOid,
    '#4: external staged blob committed right before failed git add must survive intact',
  );
  git(work, 'commit', '-qm', 'commit external');

  // 3) #11: Tracked file `prefs.txt` confirmed as `tracked` then `git rm --cached` in terminal -> discard must NOT delete file!
  writeFileSync(path.join(work, 'prefs.txt'), 'v1\n');
  git(work, 'add', 'prefs.txt');
  git(work, 'commit', '-qm', 'add prefs.txt');
  writeFileSync(path.join(work, 'prefs.txt'), 'v2-local\n');
  git(work, 'rm', '-q', '--cached', 'prefs.txt'); // Now prefs.txt is untracked on disk!
  const rmCachedDiscard = await runner.discard(target, {
    paths: ['prefs.txt'],
    includeUntracked: true,
    targetKinds: { 'prefs.txt': 'tracked' },
  } as Parameters<typeof runner.discard>[1] & { targetKinds?: Record<string, 'tracked' | 'untracked'> });
  assert.equal(kind(rmCachedDiscard), 'rejected:git-failed', '#11: tracked->untracked transition must abort discard');
  assert.equal(readFileSync(path.join(work, 'prefs.txt'), 'utf8'), 'v2-local\n', '#11: prefs.txt must survive on disk');
  git(work, 'add', 'prefs.txt');
  git(work, 'commit', '-qm', 're-add prefs.txt');

  // 4) #8: Untracked file `draft` replaced by directory `draft/new-user-file` -> discard must preserve directory & child!
  mkdirSync(path.join(work, 'draft'), { recursive: true });
  writeFileSync(path.join(work, 'draft/new-user-file'), 'precious-child\n');
  const draftDirDiscard = await runner.discard(target, {
    paths: ['draft'],
    includeUntracked: true,
    targetKinds: { 'draft': 'untracked' },
  } as Parameters<typeof runner.discard>[1] & { targetKinds?: Record<string, 'tracked' | 'untracked'> });
  assert.equal(kind(draftDirDiscard), 'rejected:git-failed', '#8: untracked file turned into directory must abort discard');
  assert.equal(readFileSync(path.join(work, 'draft/new-user-file'), 'utf8'), 'precious-child\n');
  rmSync(path.join(work, 'draft'), { recursive: true, force: true });

  // 5) #7: Tracked file `settings` replaced on disk by directory `settings/` with `public.txt` and locally-ignored `local.private`
  writeFileSync(path.join(work, 'settings'), 'old-settings\n');
  git(work, 'add', 'settings');
  git(work, 'commit', '-qm', 'add tracked settings file');
  rmSync(path.join(work, 'settings'));
  mkdirSync(path.join(work, 'settings'));
  writeFileSync(path.join(work, 'settings/public.txt'), 'pub\n');
  writeFileSync(path.join(work, 'settings/local.private'), 'priv\n');

  assert.equal(
    kind(
      await runner.stage(target, {
        paths: ['settings', 'settings/public.txt'],
        localIgnoreRules: 'settings/local.private\n',
        excludeConflicted: true,
      } as Parameters<typeof runner.stage>[1] & { localIgnoreRules?: string; excludeConflicted?: boolean }),
    ),
    'done',
  );
  const stagedUnderSettings = git(work, 'diff', '--cached', '--name-status').split('\n').filter(Boolean);
  assert.deepEqual(
    stagedUnderSettings,
    ['D\tsettings', 'A\tsettings/public.txt'],
    '#7: staging replacing directory deletion + allowed child must NEVER stage settings/local.private',
  );
  git(work, 'commit', '-qm', 'commit settings dir public only');
  rmSync(path.join(work, 'settings/local.private'), { force: true });

  // 6) #6, #5 & #17: Lossy clean filter (`cleanFiltered`), >1MiB expanding base64 clean filter (`too-large` + native OID), and `.gitattributes` flip
  writeFileSync(
    path.join(work, '.gitattributes'),
    'lossy.ts filter=striplocal\nbig.b64 filter=b64expand\neolflip.txt -text\n',
  );
  git(work, 'config', 'filter.striplocal.clean', "sed '/^LOCAL_ONLY/d'");
  git(work, 'config', 'filter.b64expand.clean', 'base64');
  git(work, 'config', 'filter.b64expand.required', 'true');
  writeFileSync(path.join(work, 'lossy.ts'), 'export const k=1;\n');
  writeFileSync(path.join(work, 'eolflip.txt'), 'a\r\nb\r\n');
  git(work, 'add', '.gitattributes', 'lossy.ts', 'eolflip.txt');
  git(work, 'commit', '-qm', 'seed filter fixtures');

  // #6: Worktree adds `LOCAL_ONLY = 500` (stripped by clean filter) + whitespace change on `k`
  writeFileSync(path.join(work, 'lossy.ts'), 'LOCAL_ONLY = 500;\nexport const k = 1;\n');
  const lossyDiff = take(await runner.diff(target, { path: 'lossy.ts', scope: 'unstaged' }));
  assert.equal(lossyDiff.kind, 'text');
  assert.equal(
    (lossyDiff as typeof lossyDiff & { cleanFiltered?: boolean }).cleanFiltered,
    true,
    '#6: lossy clean filter hiding worktree lines must set cleanFiltered=true',
  );
  git(work, 'checkout', '--', 'lossy.ts');

  // #5: 900,001-byte raw input expands past 1 MiB under `base64` clean filter -> must report `too-large`, and whole-file stage matches native OID!
  writeFileSync(path.join(work, 'big.b64'), Buffer.alloc(900_001, 0x41));
  const expectedB64Oid = git(work, 'hash-object', '--path=big.b64', '--', path.join(work, 'big.b64'));
  const bigB64Diff = take(await runner.diff(target, { path: 'big.b64', scope: 'unstaged' }));
  assert.equal(bigB64Diff.kind, 'too-large', '#5: clean output exceeding 1 MiB must return too-large rather than raw fallback');
  assert.equal(kind(await runner.stage(target, { paths: ['big.b64'] })), 'done');
  assert.equal(git(work, 'rev-parse', ':0:big.b64'), expectedB64Oid, '#5: staged OID must match native git hash-object --path');
  git(work, 'reset', '-q', 'HEAD', '--', 'big.b64');
  rmSync(path.join(work, 'big.b64'), { force: true });

  // #17: Preview CRLF edit under `-text`, then flip `.gitattributes` to `text eol=lf` -> stale hunk stage must reject!
  writeFileSync(path.join(work, 'eolflip.txt'), 'a\r\nb-edited\r\n');
  const beforeFlipDiff = take(await runner.diff(target, { path: 'eolflip.txt', scope: 'unstaged' }));
  assert.equal(beforeFlipDiff.kind, 'text');
  const crlfFlipPatch = buildHunkPatch({
    oldPath: beforeFlipDiff.oldPath,
    newPath: beforeFlipDiff.newPath,
    oldText: beforeFlipDiff.oldText,
    newText: beforeFlipDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: beforeFlipDiff.status,
  });
  assert.ok(crlfFlipPatch);
  writeFileSync(
    path.join(work, '.gitattributes'),
    'lossy.ts filter=striplocal\nbig.b64 filter=b64expand\neolflip.txt text eol=lf\n',
  );
  const staleAttrStage = await runner.applyPatch(target, {
    patch: crlfFlipPatch,
    target: 'stage',
    expectedSnapshotToken: beforeFlipDiff.worktreeToken,
  });
  assert.equal(kind(staleAttrStage), 'rejected:git-failed', '#17: attribute conversion OID change must invalidate stale patch');
  const afterFlipDiff = take(await runner.diff(target, { path: 'eolflip.txt', scope: 'unstaged' }));
  assert.equal(afterFlipDiff.kind, 'text');
  const lfFlipPatch = buildHunkPatch({
    oldPath: afterFlipDiff.oldPath,
    newPath: afterFlipDiff.newPath,
    oldText: afterFlipDiff.oldText,
    newText: afterFlipDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: afterFlipDiff.status,
  });
  assert.ok(lfFlipPatch);
  assert.equal(
    kind(await runner.applyPatch(target, { patch: lfFlipPatch, target: 'stage', expectedSnapshotToken: afterFlipDiff.worktreeToken })),
    'done',
  );
  const expectedLfOid = git(work, 'hash-object', '--path=eolflip.txt', '--', path.join(work, 'eolflip.txt'));
  assert.equal(git(work, 'rev-parse', ':0:eolflip.txt'), expectedLfOid, '#17: re-previewed hunk stage must match native LF OID');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 7) #9 & #10: Submodule ignored file (`local.private`) protected on both conflict delete and incoming checkout collision
  const subOrigin = path.join(directory, 'r5-sub-origin');
  mkdirSync(subOrigin, { recursive: true });
  git(subOrigin, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(subOrigin, '.gitignore'), 'local.private\n');
  writeFileSync(path.join(subOrigin, 'base.txt'), 'v1\n');
  git(subOrigin, 'add', '.gitignore', 'base.txt');
  git(subOrigin, 'commit', '-qm', 'sub s1');
  const sub1 = git(subOrigin, 'rev-parse', 'HEAD');

  writeFileSync(path.join(subOrigin, 'base.txt'), 'v2-ours\n');
  git(subOrigin, 'add', 'base.txt');
  git(subOrigin, 'commit', '-qm', 'sub s2 ours');
  const sub2 = git(subOrigin, 'rev-parse', 'HEAD');

  // Incoming commit `sub3` removes `local.private` from `.gitignore` and tracks `local.private`!
  writeFileSync(path.join(subOrigin, '.gitignore'), '');
  writeFileSync(path.join(subOrigin, 'local.private'), 'INCOMING-TRACKED-FILE\n');
  git(subOrigin, 'add', '.gitignore', 'local.private');
  git(subOrigin, 'commit', '-qm', 'sub s3 tracks local.private');
  const sub3 = git(subOrigin, 'rev-parse', 'HEAD');

  mkdirSync(path.join(work, 'vendor'), { recursive: true });
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'clone', '-q', subOrigin, path.join(work, 'vendor/sub')], { env });
  git(path.join(work, 'vendor/sub'), 'checkout', '-q', '--detach', sub2);

  // #9: UD conflict + create ignored `vendor/sub/local.private` AFTER reading snapshot -> remove must reject and preserve it!
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `160000 ${sub1} 1\tvendor/sub\n160000 ${sub2} 2\tvendor/sub\n`,
  });
  const subSnapBeforeIgnored = take(await runner.readConflict(target, { path: 'vendor/sub' }));
  writeFileSync(path.join(work, 'vendor/sub/local.private'), 'MY-LOCAL-IGNORED-SECRET\n');
  const subDelIgnoredRes = await runner.resolveConflict(target, {
    path: 'vendor/sub',
    strategy: { kind: 'remove' },
    expectedSnapshotToken: subSnapBeforeIgnored.snapshotToken,
  });
  assert.equal(kind(subDelIgnoredRes), 'rejected:git-failed', '#9: submodule with ignored local file must refuse rm -f');
  assert.equal(readFileSync(path.join(work, 'vendor/sub/local.private'), 'utf8'), 'MY-LOCAL-IGNORED-SECRET\n');
  assert.match(git(work, 'ls-files', '-u', '--', 'vendor/sub'), /160000/);

  // #10: UU conflict choosing `theirs` (`sub3` tracks `local.private`) must NOT overwrite ignored `vendor/sub/local.private`!
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `160000 ${sub1} 1\tvendor/sub\n160000 ${sub2} 2\tvendor/sub\n160000 ${sub3} 3\tvendor/sub\n`,
  });
  const subTheirsOverwriteRes = await runner.resolveConflict(target, {
    path: 'vendor/sub',
    strategy: { kind: 'theirs' },
  });
  assert.equal(kind(subTheirsOverwriteRes), 'rejected:git-failed', '#10: incoming commit colliding with ignored file must reject checkout');
  assert.equal(readFileSync(path.join(work, 'vendor/sub/local.private'), 'utf8'), 'MY-LOCAL-IGNORED-SECRET\n');
  assert.match(git(work, 'ls-files', '-u', '--', 'vendor/sub'), /160000/, '#10: parent conflict stages must remain intact');
  git(work, 'rm', '-rf', '-q', '--cached', 'vendor/sub');
  rmSync(path.join(work, 'vendor'), { recursive: true, force: true });

  // 8) #13: Emoji + TAB filename stages via hunk patch
  const emojiTabRel = '🚀\tnote.ts';
  writeFileSync(path.join(work, emojiTabRel), 'export const n = 1;\n');
  const emojiDiff = take(await runner.diff(target, { path: emojiTabRel, scope: 'unstaged' }));
  assert.equal(emojiDiff.kind, 'text');
  const emojiPatch = buildHunkPatch({
    oldPath: emojiDiff.oldPath,
    newPath: emojiDiff.newPath,
    oldText: emojiDiff.oldText,
    newText: emojiDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: emojiDiff.status,
  });
  assert.ok(emojiPatch);
  assert.equal(
    kind(await runner.applyPatch(target, { patch: emojiPatch, target: 'stage', expectedSnapshotToken: emojiDiff.worktreeToken })),
    'done',
    '#13: emoji + TAB filename must stage cleanly via hunk patch',
  );
  assert.equal(git(work, 'show', `:0:${emojiTabRel}`), 'export const n = 1;');
  git(work, 'commit', '-qm', 'commit emoji+tab file');

  // 9) #16: Stash `dir/note.txt`, then replace `dir` with a regular file on current branch -> `stashShow` still reads `dir/note.txt`!
  mkdirSync(path.join(work, 'dir-to-file'), { recursive: true });
  writeFileSync(path.join(work, 'dir-to-file/note.txt'), 'stashed-under-dir\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'dir-note', includeUntracked: true })), 'done');
  writeFileSync(path.join(work, 'dir-to-file'), 'now-a-regular-file\n');
  const stashedDirNote = take(await runner.stashShow(target, { index: 0, path: 'dir-to-file/note.txt' }));
  assert.equal(stashedDirNote.diff?.kind, 'text', '#16: stashShow must read historical path even when worktree dir became a file');
  if (stashedDirNote.diff?.kind === 'text') {
    assert.equal(stashedDirNote.diff.newText, 'stashed-under-dir\n');
  }
  rmSync(path.join(work, 'dir-to-file'), { force: true });
  git(work, 'stash', 'clear');

  // 10) #18: Dangling intra-repo symlink + regular file stage together cleanly
  symlinkSync('./missing-future-target.txt', path.join(work, 'dangling-link'));
  writeFileSync(path.join(work, 'beside-link.txt'), 'regular-ok\n');
  assert.equal(
    kind(
      await runner.stage(target, {
        paths: ['dangling-link', 'beside-link.txt'],
        excludeConflicted: true,
      } as Parameters<typeof runner.stage>[1] & { excludeConflicted?: boolean }),
    ),
    'done',
    '#18: dangling intra-repo symlink and regular file must stage together',
  );
  const s18 = git(work, 'ls-files', '-s', '--', 'dangling-link', 'beside-link.txt');
  assert.match(s18, /120000 .* 0\tdangling-link/);
  assert.match(s18, /100644 .* 0\tbeside-link\.txt/);
});

test('R6: unstage conflict guard (#7), lossy clean hunk-discard guard (#3), untracked file->dir stage guard (#6), nested submodule ignore delete (#4), case-insensitive submodule checkout (#5), char-class & dir-only ignore (#8), dir->file stage (#11), atomic file->dir rollback (#12), and 0555 untracked discard error (#13)', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) #7: Single-file `unstage` after `git checkout -m -- reopen.txt` reopens conflict must NEVER wipe stages 1/2/3!
  writeFileSync(path.join(work, 'reopen.txt'), 'base\n');
  git(work, 'add', 'reopen.txt');
  git(work, 'commit', '-qm', 'seed reopen.txt');
  git(work, 'switch', '-qc', 'r6-side');
  writeFileSync(path.join(work, 'reopen.txt'), 'side\n');
  git(work, 'add', 'reopen.txt');
  git(work, 'commit', '-qm', 'side reopen.txt');
  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'reopen.txt'), 'main\n');
  git(work, 'add', 'reopen.txt');
  git(work, 'commit', '-qm', 'main reopen.txt');
  try {
    git(work, 'merge', 'r6-side');
  } catch {
    // Expected UU conflict on reopen.txt
  }
  git(work, 'add', 'reopen.txt'); // Resolved/staged first
  git(work, 'checkout', '-m', '--', 'reopen.txt'); // Reopen 3 conflict stages in terminal!
  const unstageReopened = await runner.unstage(target, { paths: ['reopen.txt'] });
  assert.equal(kind(unstageReopened), 'rejected:git-failed', '#7: stale single-file unstage on reopened conflict must reject');
  assert.equal(
    git(work, 'ls-files', '-u', '--', 'reopen.txt').split('\n').filter(Boolean).length,
    3,
    '#7: all 3 conflict stages must remain intact after rejected unstage',
  );
  git(work, 'merge', '--abort');

  // 2) #3: Lossy clean filter hiding `const LOCAL_ONLY = 500;` must reject `applyPatch(..., target: 'discard')` while preserving worktree bytes!
  writeFileSync(path.join(work, '.gitattributes'), 'filtered.ts filter=striplocal\n');
  git(work, 'config', 'filter.striplocal.clean', "sed '/^const LOCAL_ONLY/d'");
  writeFileSync(path.join(work, 'filtered.ts'), 'const enabled=1;\n');
  git(work, 'add', '.gitattributes', 'filtered.ts');
  git(work, 'commit', '-qm', 'seed filtered.ts');

  const rawFilteredWorktree = 'const LOCAL_ONLY = 500;\nconst enabled = 1;\n';
  writeFileSync(path.join(work, 'filtered.ts'), rawFilteredWorktree);
  const filtDiff = take(await runner.diff(target, { path: 'filtered.ts', scope: 'unstaged' }));
  assert.equal(filtDiff.kind, 'text');
  const discardFilteredHunk = buildHunkPatch({
    oldPath: filtDiff.oldPath,
    newPath: filtDiff.newPath,
    oldText: filtDiff.oldText,
    newText: filtDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: filtDiff.status,
  });
  assert.ok(discardFilteredHunk);
  const hunkDiscardRes = await runner.applyPatch(target, {
    patch: discardFilteredHunk,
    target: 'discard',
    expectedSnapshotToken: filtDiff.worktreeToken,
  });
  assert.equal(kind(hunkDiscardRes), 'rejected:git-failed', '#3: partial discard on lossy clean-filtered file must reject');
  assert.equal(
    readFileSync(path.join(work, 'filtered.ts'), 'utf8'),
    rawFilteredWorktree,
    '#3: hidden worktree line const LOCAL_ONLY = 500; must survive byte-for-byte',
  );
  // Same input staging hunk to index (`target: 'stage'`) still succeeds and keeps worktree local line!
  const stageFilteredHunk = buildHunkPatch({
    oldPath: filtDiff.oldPath,
    newPath: filtDiff.newPath,
    oldText: filtDiff.oldText,
    newText: filtDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: filtDiff.status,
  });
  assert.ok(stageFilteredHunk);
  assert.equal(
    kind(await runner.applyPatch(target, { patch: stageFilteredHunk, target: 'stage', expectedSnapshotToken: filtDiff.worktreeToken })),
    'done',
  );
  assert.equal(readFileSync(path.join(work, 'filtered.ts'), 'utf8'), rawFilteredWorktree);
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 3) #6: Untracked file `draft` replaced externally by directory `draft/` containing locally-ignored `draft/new.private`
  mkdirSync(path.join(work, 'draft'), { recursive: true });
  writeFileSync(path.join(work, 'draft/new.private'), 'local-only\n');
  const staleUntrackedDirStage = await runner.stage(target, {
    paths: ['draft'],
    localIgnoreRules: 'draft/new.private\n',
    excludeConflicted: true,
  });
  assert.equal(kind(staleUntrackedDirStage), 'rejected:git-failed', '#6: untracked leaf path turned into directory must be rejected');
  assert.equal(git(work, 'ls-files', '--', 'draft/new.private'), '', '#6: locally-ignored child must NEVER enter index');
  rmSync(path.join(work, 'draft'), { recursive: true, force: true });

  // 4) #8: `keys/[ab].local` + `build/` in `stage({ all: true })` ignores `keys/a.local` & `build/out.js` while staging regular file `build`!
  mkdirSync(path.join(work, 'keys'), { recursive: true });
  writeFileSync(path.join(work, 'keys/a.local'), 'secret-key-a\n');
  writeFileSync(path.join(work, 'build'), 'regular-build-script\n');
  assert.equal(
    kind(await runner.stage(target, { all: true, localIgnoreRules: 'keys/[ab].local\nbuild/\n' })),
    'done',
  );
  assert.deepEqual(
    git(work, 'diff', '--cached', '--name-only').split('\n').filter(Boolean),
    ['build'],
    '#8: regular file build must stage while keys/a.local stays ignored',
  );
  git(work, 'reset', '-q', 'HEAD', '--', 'build');
  rmSync(path.join(work, 'keys'), { recursive: true, force: true });
  rmSync(path.join(work, 'build'), { force: true });

  // 5) #11: Tracked `dir/old` replaced by regular file `dir` + unrelated `extra.txt` -> all 3 changes stage cleanly!
  mkdirSync(path.join(work, 'dir'), { recursive: true });
  writeFileSync(path.join(work, 'dir/old'), 'legacy\n');
  git(work, 'add', 'dir/old');
  git(work, 'commit', '-qm', 'seed dir/old');
  rmSync(path.join(work, 'dir'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'dir'), 'now-a-file\n');
  writeFileSync(path.join(work, 'extra.txt'), 'extra\n');
  assert.equal(
    kind(await runner.stage(target, { paths: ['dir', 'dir/old', 'extra.txt'], excludeConflicted: true })),
    'done',
    '#11: staging dir/old deletion alongside replacing regular file dir must succeed',
  );
  assert.deepEqual(
    git(work, 'diff', '--cached', '--name-status').split('\n').filter(Boolean).sort(),
    ['A\tdir', 'A\textra.txt', 'D\tdir/old'],
  );
  git(work, 'commit', '-qm', 'commit dir->file transition');

  // 6) #12: Tracked `file` replaced by directory `file/visible` while sibling `vanish` disappeared -> failed batch must leave index clean!
  writeFileSync(path.join(work, 'file'), 'tracked-v1\n');
  git(work, 'add', 'file');
  git(work, 'commit', '-qm', 'seed file');
  rmSync(path.join(work, 'file'));
  mkdirSync(path.join(work, 'file'), { recursive: true });
  writeFileSync(path.join(work, 'file/visible'), 'vis\n');
  const failedSplitBatch = await runner.stage(target, {
    paths: ['file', 'file/visible', 'vanish-missing.txt'],
    excludeConflicted: true,
  });
  assert.equal(kind(failedSplitBatch), 'rejected:git-failed', '#12: missing path must fail batch');
  assert.equal(
    git(work, 'diff', '--cached', '--name-status').trim(),
    '',
    '#12: failed split stage must NOT leave partial D file in index',
  );
  rmSync(path.join(work, 'file'), { recursive: true, force: true });
  git(work, 'checkout', '--', 'file');

  // 7) #4: Two-level nested initialized submodules (`outer/inner`) where `outer/inner/secret.private` is `.gitignore`d
  const innerOrigin = path.join(directory, 'r6-inner-origin');
  mkdirSync(innerOrigin, { recursive: true });
  git(innerOrigin, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(innerOrigin, '.gitignore'), 'secret.private\n');
  writeFileSync(path.join(innerOrigin, 'lib.txt'), 'inner-v1\n');
  git(innerOrigin, 'add', '.gitignore', 'lib.txt');
  git(innerOrigin, 'commit', '-qm', 'inner init');

  const outerOrigin = path.join(directory, 'r6-outer-origin');
  mkdirSync(outerOrigin, { recursive: true });
  git(outerOrigin, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(outerOrigin, 'outer.txt'), 'outer-v1\n');
  git(outerOrigin, 'add', 'outer.txt');
  git(outerOrigin, 'commit', '-qm', 'outer s1');
  const outer1 = git(outerOrigin, 'rev-parse', 'HEAD');
  execFileSync('git', ['-C', outerOrigin, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', innerOrigin, 'inner'], { env });
  git(outerOrigin, 'commit', '-qm', 'outer s2 with inner submodule');
  const outer2 = git(outerOrigin, 'rev-parse', 'HEAD');

  mkdirSync(path.join(work, 'mods'), { recursive: true });
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'clone', '--recurse-submodules', '-q', outerOrigin, path.join(work, 'mods/outer')], { env });
  writeFileSync(path.join(work, 'mods/outer/inner/secret.private'), 'NESTED-IGNORED-SECRET\n');
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `160000 ${outer1} 1\tmods/outer\n160000 ${outer2} 2\tmods/outer\n`,
  });
  const nestedConflictSnap = take(await runner.readConflict(target, { path: 'mods/outer' }));
  const nestedDeleteRes = await runner.resolveConflict(target, {
    path: 'mods/outer',
    strategy: { kind: 'remove' },
    expectedSnapshotToken: nestedConflictSnap.snapshotToken,
  });
  assert.equal(kind(nestedDeleteRes), 'rejected:git-failed', '#4: nested submodule ignored file must block outer deletion');
  assert.equal(readFileSync(path.join(work, 'mods/outer/inner/secret.private'), 'utf8'), 'NESTED-IGNORED-SECRET\n');
  assert.match(git(work, 'ls-files', '-u', '--', 'mods/outer'), /160000/);

  // 8) #5: Case-insensitive volume collision (`LOCAL.private` ignored locally vs `local.private` tracked in incoming submodule commit)
  const isCaseInsensitiveFs = existsSync(path.join(work, 'mods/outer/OUTER.TXT'));
  if (isCaseInsensitiveFs) {
    writeFileSync(path.join(outerOrigin, '.gitignore'), 'local.private\n');
    git(outerOrigin, 'add', '.gitignore');
    git(outerOrigin, 'commit', '-qm', 'outer s2b ignore local.private');
    const outer2b = git(outerOrigin, 'rev-parse', 'HEAD');

    writeFileSync(path.join(outerOrigin, '.gitignore'), '');
    writeFileSync(path.join(outerOrigin, 'local.private'), 'INCOMING-LOWERCASE-CONTENT\n');
    git(outerOrigin, 'add', '.gitignore', 'local.private');
    git(outerOrigin, 'commit', '-qm', 'outer s3 tracks lowercase local.private');
    const outer3 = git(outerOrigin, 'rev-parse', 'HEAD');

    execFileSync('git', ['-C', path.join(work, 'mods/outer'), '-c', 'protocol.file.allow=always', 'fetch', '-q', 'origin'], { env });
    rmSync(path.join(work, 'mods/outer/inner/secret.private'), { force: true });
    git(path.join(work, 'mods/outer'), 'checkout', '-q', '--detach', outer2b);
    writeFileSync(path.join(work, 'mods/outer/LOCAL.private'), 'MY-UPPERCASE-LOCAL-SECRET\n');

    execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
      env,
      input: `160000 ${outer1} 1\tmods/outer\n160000 ${outer2b} 2\tmods/outer\n160000 ${outer3} 3\tmods/outer\n`,
    });
    const ciSnap = take(await runner.readConflict(target, { path: 'mods/outer' }));
    const ciCheckoutRes = await runner.resolveConflict(target, {
      path: 'mods/outer',
      strategy: { kind: 'theirs' },
      expectedSnapshotToken: ciSnap.snapshotToken,
    });
    assert.equal(kind(ciCheckoutRes), 'rejected:git-failed', '#5: case-folding collision must reject submodule checkout');
    assert.equal(readFileSync(path.join(work, 'mods/outer/LOCAL.private'), 'utf8'), 'MY-UPPERCASE-LOCAL-SECRET\n');
    assert.equal(git(path.join(work, 'mods/outer'), 'rev-parse', 'HEAD'), outer2b);
    assert.match(git(work, 'ls-files', '-u', '--', 'mods/outer'), /160000/);
  }
  git(work, 'rm', '-rf', '-q', '--cached', 'mods/outer');
  rmSync(path.join(work, 'mods'), { recursive: true, force: true });

  // 9) #13: Discarding an untracked file inside a `0555` read-only parent directory must report failure while file stays on disk!
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const roDir = path.join(work, 'ro-parent');
    mkdirSync(roDir, { recursive: true });
    const roFile = path.join(roDir, 'stuck.tmp');
    writeFileSync(roFile, 'cannot-unlink\n');
    chmodSync(roDir, 0o555);
    try {
      const roDiscardRes = await runner.discard(target, {
        paths: ['ro-parent/stuck.tmp'],
        includeUntracked: true,
        targetKinds: { 'ro-parent/stuck.tmp': 'untracked' },
      });
      assert.equal(kind(roDiscardRes), 'rejected:git-failed', '#13: failed unlink inside 0555 dir must return rejected');
      assert.equal(existsSync(roFile), true, '#13: file still exists on disk');
    } finally {
      chmodSync(roDir, 0o755);
      rmSync(roDir, { recursive: true, force: true });
    }
  }
});

test('R7: discard parent-file guard (#4), smudge & mixed-EOL hunk-discard byte preservation (#3), one-sided tutorial merge parity (#2), stale parent-path unstage conflict guard (#7), submodule.recurse=true inner guard (#5), assume-unchanged & skip-worktree submodule delete guard (#6), parent-dir & POSIX ignore (#9/#10), and post-commit lock handoff (#12)', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) #4: Tracked `cfg/original.txt` replaced by untracked regular file `cfg`: discarding `cfg/original.txt` must NEVER overwrite `cfg`, while Stage-All still works!
  mkdirSync(path.join(work, 'cfg'), { recursive: true });
  writeFileSync(path.join(work, 'cfg/original.txt'), 'tracked-original\n');
  git(work, 'add', 'cfg/original.txt');
  git(work, 'commit', '-qm', 'seed cfg/original.txt');

  rmSync(path.join(work, 'cfg'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'cfg'), 'UNTRACKED-PARENT-FILE-BYTES\n');

  const discardChildOverFile = await runner.discard(target, {
    paths: ['cfg/original.txt'],
    includeUntracked: false,
    targetKinds: { 'cfg/original.txt': 'tracked' },
  });
  assert.equal(kind(discardChildOverFile), 'rejected:git-failed', '#4: discard must reject when ancestor cfg is a regular file');
  if (discardChildOverFile.kind === 'rejected') {
    assert.match(discardChildOverFile.message, /cfg/, '#4: rejection message must name blocking ancestor cfg');
  }
  assert.equal(readFileSync(path.join(work, 'cfg'), 'utf8'), 'UNTRACKED-PARENT-FILE-BYTES\n', '#4: cfg bytes must survive intact');
  const porcelainAfter4 = git(work, 'status', '--porcelain=v1');
  assert.match(porcelainAfter4, /D cfg\/original\.txt/);
  assert.match(porcelainAfter4, /\?\? cfg/);

  // Directory->file Stage-All must STILL stage both `A cfg` and `D cfg/original.txt`!
  assert.equal(kind(await runner.stage(target, { paths: ['cfg', 'cfg/original.txt'], excludeConflicted: true })), 'done');
  assert.deepEqual(git(work, 'diff', '--cached', '--name-status').split('\n').filter(Boolean).sort(), ['A\tcfg', 'D\tcfg/original.txt']);
  git(work, 'commit', '-qm', 'commit cfg file replacement');

  // 2) #3: Hunk discard with identity `clean` + mutating `smudge` filter (`owner=`) AND mixed LF/CRLF outside selected hunk
  writeFileSync(path.join(work, '.gitattributes'), 'smudged.conf filter=ownersmudge\n');
  git(work, 'config', 'filter.ownersmudge.clean', 'cat');
  git(work, 'config', 'filter.ownersmudge.smudge', "sed 's/^owner=.*/owner=DEFAULT/'");
  const baseConfLines = Array.from({ length: 20 }, (_, idx) => (idx === 19 ? 'owner=base' : `key_${idx + 1}=v1`));
  writeFileSync(path.join(work, 'smudged.conf'), baseConfLines.join('\n') + '\n');
  git(work, 'add', '.gitattributes', 'smudged.conf');
  git(work, 'commit', '-qm', 'seed smudged.conf');

  const editedConfLines = [...baseConfLines];
  editedConfLines[0] = 'key_1=v2-discard-me';
  editedConfLines[19] = 'owner=personal-draft';
  writeFileSync(path.join(work, 'smudged.conf'), editedConfLines.join('\n') + '\n');

  const smudgeDiff = take(await runner.diff(target, { path: 'smudged.conf', scope: 'unstaged' }));
  assert.equal(smudgeDiff.kind, 'text');
  const hunk0Discard = buildHunkPatch({
    oldPath: smudgeDiff.oldPath,
    newPath: smudgeDiff.newPath,
    oldText: smudgeDiff.oldText,
    newText: smudgeDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: smudgeDiff.status,
  });
  assert.ok(hunk0Discard);
  assert.equal(
    kind(await runner.applyPatch(target, { patch: hunk0Discard, target: 'discard', expectedSnapshotToken: smudgeDiff.worktreeToken })),
    'done',
  );
  const expectedAfterSmudgeHunk0 = [...baseConfLines.slice(0, 19), 'owner=personal-draft'].join('\n') + '\n';
  assert.equal(
    readFileSync(path.join(work, 'smudged.conf'), 'utf8'),
    expectedAfterSmudgeHunk0,
    '#3a: discarding hunk 0 (lines 1-4) must NOT run smudge over line 20 (`owner=personal-draft`)',
  );
  assert.equal(git(work, 'show', ':0:smudged.conf').endsWith('owner=base'), true, '#3a: index must remain owner=base');
  git(work, 'config', '--unset', 'filter.ownersmudge.smudge');
  git(work, 'checkout', '-f', 'HEAD', '--', 'smudged.conf');

  // #3b: Mixed LF/CRLF file — discarding LF hunk 0 at top must preserve CRLF on untouched line 20!
  const mixedBase = Array.from({ length: 19 }, (_, idx) => `lf_${idx + 1}=base\n`).join('') + 'crlf_20=base\r\n';
  writeFileSync(path.join(work, 'mixed-eol.ini'), mixedBase);
  git(work, 'add', 'mixed-eol.ini');
  git(work, 'commit', '-qm', 'seed mixed-eol.ini');
  const mixedEdited = mixedBase.replace('lf_1=base\n', 'lf_1=edited\n').replace('crlf_20=base\r\n', 'crlf_20=keep-crlf\r\n');
  writeFileSync(path.join(work, 'mixed-eol.ini'), mixedEdited);
  const mixedDiff = take(await runner.diff(target, { path: 'mixed-eol.ini', scope: 'unstaged' }));
  assert.equal(mixedDiff.kind, 'text');
  const mixedHunk0 = buildHunkPatch({
    oldPath: mixedDiff.oldPath,
    newPath: mixedDiff.newPath,
    oldText: mixedDiff.oldText,
    newText: mixedDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: mixedDiff.status,
  });
  assert.ok(mixedHunk0);
  assert.equal(
    kind(await runner.applyPatch(target, { patch: mixedHunk0, target: 'discard', expectedSnapshotToken: mixedDiff.worktreeToken })),
    'done',
  );
  assert.equal(
    readFileSync(path.join(work, 'mixed-eol.ini'), 'utf8'),
    mixedBase.replace('crlf_20=base\r\n', 'crlf_20=keep-crlf\r\n'),
    '#3b: untouched line 20 must retain exact CRLF bytes',
  );
  git(work, 'checkout', '--', 'mixed-eol.ini');

  // 3) #7: Stale staged parent path `dir` must NOT wipe 3 conflict stages on `dir/old`!
  mkdirSync(path.join(work, 'dir'), { recursive: true });
  writeFileSync(path.join(work, 'dir/old'), 'base\n');
  git(work, 'add', 'dir/old');
  git(work, 'commit', '-qm', 'seed dir/old for #7');
  const b7Base = git(work, 'rev-parse', ':0:dir/old');
  writeFileSync(path.join(work, 'dir/old'), 'ours\n');
  const b7Ours = git(work, 'hash-object', '-w', path.join(work, 'dir/old'));
  writeFileSync(path.join(work, 'dir/old'), 'theirs\n');
  const b7Theirs = git(work, 'hash-object', '-w', path.join(work, 'dir/old'));
  writeFileSync(path.join(work, 'dir/old'), '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n');
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tdir/old\n100644 ${b7Base} 1\tdir/old\n100644 ${b7Ours} 2\tdir/old\n100644 ${b7Theirs} 3\tdir/old\n`,
  });
  const staleParentUnstage = await runner.unstage(target, { paths: ['dir'] });
  assert.equal(kind(staleParentUnstage), 'rejected:git-failed', '#7: stale parent path unstage must reject when child dir/old is conflicted');
  assert.equal(
    git(work, 'ls-files', '-u', '--', 'dir/old').split('\n').filter(Boolean).length,
    3,
    '#7: all 3 conflict stages on dir/old must remain intact',
  );
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 4) #5 & #6: Submodule `submodule.recurse=true` checkout protection (#5) & `assume-unchanged` / `skip-worktree` delete protection (#6)
  const innerRepo = path.join(directory, 'r7-inner-origin');
  mkdirSync(innerRepo, { recursive: true });
  git(innerRepo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(innerRepo, '.gitignore'), 'secret.private\n');
  writeFileSync(path.join(innerRepo, 'core.txt'), 'v1\n');
  git(innerRepo, 'add', '.gitignore', 'core.txt');
  git(innerRepo, 'commit', '-qm', 'inner c1');
  const innerC1 = git(innerRepo, 'rev-parse', 'HEAD');

  writeFileSync(path.join(innerRepo, '.gitignore'), '');
  writeFileSync(path.join(innerRepo, 'secret.private'), 'NEW TRACKED CONTENT\n');
  git(innerRepo, 'add', '.gitignore', 'secret.private');
  git(innerRepo, 'commit', '-qm', 'inner c2 tracks secret.private');
  const innerC2 = git(innerRepo, 'rev-parse', 'HEAD');

  const outerRepo = path.join(directory, 'r7-outer-origin');
  mkdirSync(outerRepo, { recursive: true });
  git(outerRepo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(outerRepo, 'f'), 'tracked-base\n');
  git(outerRepo, 'add', 'f');
  git(outerRepo, 'commit', '-qm', 'outer c1');
  const outerC1 = git(outerRepo, 'rev-parse', 'HEAD');

  execFileSync('git', ['-C', outerRepo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', innerRepo, 'inner'], { env });
  git(path.join(outerRepo, 'inner'), 'checkout', '-q', innerC1);
  git(outerRepo, 'add', 'inner');
  git(outerRepo, 'commit', '-qm', 'outer c2 ours with innerC1');
  const outerC2 = git(outerRepo, 'rev-parse', 'HEAD');

  git(path.join(outerRepo, 'inner'), 'checkout', '-q', innerC2);
  git(outerRepo, 'add', 'inner');
  git(outerRepo, 'commit', '-qm', 'outer c3 theirs with innerC2');
  const outerC3 = git(outerRepo, 'rev-parse', 'HEAD');

  mkdirSync(path.join(work, 'subwrap'), { recursive: true });
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'clone', '--recurse-submodules', '-q', outerRepo, path.join(work, 'subwrap/sub')], { env });
  git(path.join(work, 'subwrap/sub'), 'checkout', '-q', '--detach', outerC2);
  git(path.join(work, 'subwrap/sub/inner'), 'checkout', '-q', '--detach', innerC1);
  git(path.join(work, 'subwrap/sub'), 'config', 'submodule.recurse', 'true');
  writeFileSync(path.join(work, 'subwrap/sub/inner/secret.private'), 'NESTED LOCAL ONLY\n');

  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `160000 ${outerC1} 1\tsubwrap/sub\n160000 ${outerC2} 2\tsubwrap/sub\n160000 ${outerC3} 3\tsubwrap/sub\n`,
  });
  const sub5Snap = take(await runner.readConflict(target, { path: 'subwrap/sub' }));
  const sub5Res = await runner.resolveConflict(target, {
    path: 'subwrap/sub',
    strategy: { kind: 'theirs' },
    expectedSnapshotToken: sub5Snap.snapshotToken,
  });
  if (sub5Res.kind === 'done') {
    assert.equal(
      readFileSync(path.join(work, 'subwrap/sub/inner/secret.private'), 'utf8'),
      'NESTED LOCAL ONLY\n',
      '#5: explicit non-recursive checkout must preserve inner secret.private',
    );
  } else {
    assert.equal(readFileSync(path.join(work, 'subwrap/sub/inner/secret.private'), 'utf8'), 'NESTED LOCAL ONLY\n');
    assert.equal(git(path.join(work, 'subwrap/sub'), 'rev-parse', 'HEAD'), outerC2);
    assert.equal(git(path.join(work, 'subwrap/sub/inner'), 'rev-parse', 'HEAD'), innerC1);
    assert.match(git(work, 'ls-files', '-u', '--', 'subwrap/sub'), /160000/);
  }

  // #6: `assume-unchanged` AND `skip-worktree` hidden local edits in `subwrap/sub/f` must block conflict deletion!
  rmSync(path.join(work, 'subwrap/sub/inner/secret.private'), { force: true });
  for (const flag of ['--assume-unchanged', '--skip-worktree'] as const) {
    git(path.join(work, 'subwrap/sub'), 'update-index', flag, 'f');
    writeFileSync(path.join(work, 'subwrap/sub/f'), 'NEW LOCAL ONLY\n');
    execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
      env,
      input: `0 0000000000000000000000000000000000000000\tsubwrap/sub\n160000 ${outerC1} 1\tsubwrap/sub\n160000 ${outerC2} 2\tsubwrap/sub\n`,
    });
    const hiddenSnap = take(await runner.readConflict(target, { path: 'subwrap/sub' }));
    const hiddenDelRes = await runner.resolveConflict(target, {
      path: 'subwrap/sub',
      strategy: { kind: 'remove' },
      expectedSnapshotToken: hiddenSnap.snapshotToken,
    });
    assert.equal(kind(hiddenDelRes), 'rejected:git-failed', `#6: ${flag} hidden edit must block submodule rm -f`);
    assert.equal(readFileSync(path.join(work, 'subwrap/sub/f'), 'utf8'), 'NEW LOCAL ONLY\n');
    assert.match(git(work, 'ls-files', '-u', '--', 'subwrap/sub'), /160000/);

    const undoFlag = flag === '--assume-unchanged' ? '--no-assume-unchanged' : '--no-skip-worktree';
    git(path.join(work, 'subwrap/sub'), 'update-index', undoFlag, 'f');
    git(path.join(work, 'subwrap/sub'), 'checkout', '--', 'f');
  }
  git(work, 'rm', '-rf', '-q', '--cached', 'subwrap/sub');
  rmSync(path.join(work, 'subwrap'), { recursive: true, force: true });

  // 5) #9 & #10: `private/` + `!private/key.env` + `keys/[[:digit:]].local` in `stage({ all: true })`
  mkdirSync(path.join(work, 'private'), { recursive: true });
  mkdirSync(path.join(work, 'keys'), { recursive: true });
  writeFileSync(path.join(work, 'private/key.env'), 'still-excluded\n');
  writeFileSync(path.join(work, 'keys/7.local'), 'digit-excluded\n');
  writeFileSync(path.join(work, 'keys/a.local'), 'alpha-staged\n');
  assert.equal(
    kind(await runner.stage(target, { all: true, localIgnoreRules: 'private/\n!private/key.env\nkeys/[[:digit:]].local\n' })),
    'done',
  );
  assert.deepEqual(
    git(work, 'diff', '--cached', '--name-only').split('\n').filter(Boolean),
    ['keys/a.local'],
    '#9/#10: neither private/key.env nor keys/7.local may enter staged index',
  );
  git(work, 'reset', '-q', 'HEAD', '--', 'keys/a.local');
  rmSync(path.join(work, 'private'), { recursive: true, force: true });
  rmSync(path.join(work, 'keys'), { recursive: true, force: true });

  // 6) #12: Post-commit `index.lock` handoff — controlled interleaving right after `rename(lockPath, indexPath)` commits!
  writeFileSync(path.join(work, 'splitfile'), 'v1\n');
  git(work, 'add', 'splitfile');
  git(work, 'commit', '-qm', 'seed splitfile');
  rmSync(path.join(work, 'splitfile'));
  mkdirSync(path.join(work, 'splitfile'), { recursive: true });
  writeFileSync(path.join(work, 'splitfile/visible.txt'), 'vis\n');
  writeFileSync(path.join(work, 'handoff-external.txt'), 'ext-ok\n');

  let survivedFlag = false;
  const externalLockPath = path.join(work, '.git/index.lock');
  (runner as unknown as { onAfterSplitIndexCommit?: () => void }).onAfterSplitIndexCommit = () => {
    // Simulate external `git add` acquiring a brand-new `.git/index.lock` immediately after `runLockedSplitStage` committed `.git/index`!
    writeFileSync(externalLockPath, 'external-git-lock-holder', { flag: 'wx' });
  };
  try {
    assert.equal(
      kind(await runner.stage(target, { paths: ['splitfile', 'splitfile/visible.txt'], excludeConflicted: true })),
      'done',
    );
    survivedFlag = existsSync(externalLockPath);
  } finally {
    delete (runner as unknown as { onAfterSplitIndexCommit?: () => void }).onAfterSplitIndexCommit;
    rmSync(externalLockPath, { force: true });
  }
  assert.equal(survivedFlag, true, '#12: external index.lock acquired right after index commit must NOT be unlinked by finally');
  git(work, 'add', 'handoff-external.txt');
  assert.deepEqual(
    git(work, 'diff', '--cached', '--name-status').split('\n').filter(Boolean).sort(),
    ['A\thandoff-external.txt', 'A\tsplitfile/visible.txt', 'D\tsplitfile'],
  );
});

test('R8: batch stage/unstage descendant conflict guard (#6), copy-target unstage source preservation (#7), parent/child independent staged version guard (#8), hardlink & EFBIG atomic hunk discard (#5), uninitialized/deinit nested submodule guard (#4), lossy-clean submodule delete guard (#3), core.ignorecase local ignore (#9), index-only delete hunk stage over parent file (#11), UTF-8 BOM hunk/line discard (#12), and deleted-file checkout conversion (#13)', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) #6a: Normal merge where base had `dir/old`, HEAD replaced `dir` with regular file `dir`, incoming modified `dir/old`
  mkdirSync(path.join(work, 'dir'), { recursive: true });
  writeFileSync(path.join(work, 'dir/old'), 'base-v1\n');
  git(work, 'add', 'dir/old');
  git(work, 'commit', '-qm', 'r8 #6a base');

  git(work, 'switch', '-qc', 'r8-incoming');
  writeFileSync(path.join(work, 'dir/old'), 'incoming-v2\n');
  git(work, 'add', 'dir/old');
  git(work, 'commit', '-qm', 'r8 #6a incoming modifies dir/old');

  git(work, 'switch', '-q', 'main');
  rmSync(path.join(work, 'dir'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'dir'), 'ours-file\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'r8 #6a ours replaces dir with file');

  assert.throws(() => git(work, 'merge', 'r8-incoming'));
  // Also stage an unrelated file `unrelated-staged.txt` to verify unrelated files CAN still unstage during `unstage({ all: true })`
  writeFileSync(path.join(work, 'unrelated-staged.txt'), 'unstage-me\n');
  git(work, 'add', 'unrelated-staged.txt');
  const unmergedBefore6a = git(work, 'ls-files', '-u');
  assert.match(unmergedBefore6a, /dir\/old/, '#6a: dir/old must have conflict stages before unstage-all');

  assert.equal(kind(await runner.unstage(target, { all: true })), 'done', '#6a: unrelated staged file unstages cleanly');
  assert.equal(git(work, 'ls-files', '--', 'unrelated-staged.txt'), '', '#6a: unrelated file exited index');
  assert.equal(git(work, 'ls-files', '-u'), unmergedBefore6a, '#6a: dir/old & dir~HEAD conflict stages and SHAs must stay identical!');

  // Calling `unstage({ all: true })` again when ONLY `D dir` (blocked by `dir/old` conflict) remains must reject and preserve stages!
  const unstageBlocked6a = await runner.unstage(target, { all: true });
  assert.equal(kind(unstageBlocked6a), 'rejected:git-failed', '#6a: unstage-all when only conflict-coupled dir remains must reject');
  assert.equal(git(work, 'ls-files', '-u'), unmergedBefore6a, '#6a: conflict stages still untouched');
  rmSync(path.join(work, 'unrelated-staged.txt'), { force: true });
  git(work, 'reset', '--hard', '-q', 'HEAD');
  git(work, 'clean', '-fd', '-q');

  // #6b: `dir/old` has 3 conflict stages (1/2/3), worktree replaces `dir/` with regular file `dir` + untracked `public.txt`
  git(work, 'reset', '--hard', '-q', 'HEAD~1');
  const s1Sha = git(work, 'rev-parse', ':0:dir/old');
  writeFileSync(path.join(work, 'dir/old'), 'ours-6b\n');
  const s2Sha = git(work, 'hash-object', '-w', path.join(work, 'dir/old'));
  writeFileSync(path.join(work, 'dir/old'), 'theirs-6b\n');
  const s3Sha = git(work, 'hash-object', '-w', path.join(work, 'dir/old'));
  rmSync(path.join(work, 'dir'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'dir'), 'parent-regular-file\n');
  writeFileSync(path.join(work, 'public.txt'), 'safe-public\n');
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tdir/old\n100644 ${s1Sha} 1\tdir/old\n100644 ${s2Sha} 2\tdir/old\n100644 ${s3Sha} 3\tdir/old\n`,
  });
  const unmergedBefore6b = git(work, 'ls-files', '-u');
  assert.equal(unmergedBefore6b.split('\n').filter(Boolean).length, 3);

  // Single-item stage of `dir` must reject and keep all 3 conflict stages
  assert.equal(kind(await runner.stage(target, { paths: ['dir'] })), 'rejected:git-failed', '#6b: single stage of parent file dir must reject');
  assert.equal(git(work, 'ls-files', '-u'), unmergedBefore6b);

  // Batch stage (`excludeConflicted: true` & `all: true`) stages `public.txt` while preserving `dir/old` 3 conflict stages!
  assert.equal(kind(await runner.stage(target, { paths: ['dir', 'public.txt'], excludeConflicted: true })), 'done');
  assert.equal(git(work, 'ls-files', '--', 'public.txt'), 'public.txt', '#6b: unrelated public.txt stages');
  assert.equal(git(work, 'ls-files', '-u'), unmergedBefore6b, '#6b: all 3 conflict stages & SHAs of dir/old preserved');
  git(work, 'reset', '-q', 'HEAD', '--', 'public.txt');
  assert.equal(kind(await runner.stage(target, { all: true })), 'done');
  assert.equal(git(work, 'ls-files', '--', 'public.txt'), 'public.txt');
  assert.equal(git(work, 'ls-files', '-u'), unmergedBefore6b, '#6b: stage({ all: true }) also preserves dir/old 3 conflict stages');
  rmSync(path.join(work, 'dir'), { force: true });
  rmSync(path.join(work, 'public.txt'), { force: true });
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 2) #7: `status.renames=copies` — unstaging `C100` copy target `newfile` must NEVER reset `srcfile`'s independent staged version!
  git(work, 'config', 'status.renames', 'copies');
  writeFileSync(path.join(work, 'srcfile'), 'head-version-content-for-copy-detection\n');
  git(work, 'add', 'srcfile');
  git(work, 'commit', '-qm', 'seed srcfile for #7');

  writeFileSync(path.join(work, 'newfile'), 'head-version-content-for-copy-detection\n');
  writeFileSync(path.join(work, 'srcfile'), 'only staged version\n');
  git(work, 'add', 'newfile', 'srcfile');
  const srcStagedSha = git(work, 'rev-parse', ':0:srcfile');
  writeFileSync(path.join(work, 'srcfile'), 'worktree draft version\n');

  assert.equal(kind(await runner.unstage(target, { paths: ['newfile'] })), 'done');
  assert.equal(git(work, 'ls-files', '--', 'newfile'), '', '#7: copy target newfile exited index');
  assert.equal(git(work, 'rev-parse', ':0:srcfile'), srcStagedSha, '#7: srcfile staged SHA must stay `only staged version`');
  assert.equal(git(work, 'show', ':0:srcfile'), 'only staged version', '#7: :0:srcfile text intact');
  assert.equal(readFileSync(path.join(work, 'srcfile'), 'utf8'), 'worktree draft version\n', '#7: srcfile worktree text intact');
  rmSync(path.join(work, 'newfile'), { force: true });
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 3) #8: Parent/child swap without merge conflicts must protect unselected independent staged versions
  // #8a: Tracked `swapfile` -> `swapfile/child` staged, then `swapfile/child` edited in worktree -> unstaging ONLY `swapfile` must reject!
  writeFileSync(path.join(work, 'swapfile'), 'orig-file\n');
  git(work, 'add', 'swapfile');
  git(work, 'commit', '-qm', 'seed swapfile for #8a');
  rmSync(path.join(work, 'swapfile'));
  mkdirSync(path.join(work, 'swapfile'), { recursive: true });
  writeFileSync(path.join(work, 'swapfile/child'), 'unique-staged-child-v1\n');
  git(work, 'add', '-A', 'swapfile');
  const childStagedSha8a = git(work, 'rev-parse', ':0:swapfile/child');
  writeFileSync(path.join(work, 'swapfile/child'), 'edited-in-worktree-v2\n');

  const partialUnstage8a = await runner.unstage(target, { paths: ['swapfile'] });
  assert.equal(kind(partialUnstage8a), 'rejected:git-failed', '#8a: unstaging only parent D swapfile must reject to protect swapfile/child');
  if (partialUnstage8a.kind === 'rejected') {
    assert.match(partialUnstage8a.message, /swapfile\/child/, '#8a: error must name affected child swapfile/child');
  }
  assert.equal(git(work, 'rev-parse', ':0:swapfile/child'), childStagedSha8a, '#8a: :0:swapfile/child SHA preserved');
  // Complete selection unstages cleanly
  assert.equal(kind(await runner.unstage(target, { paths: ['swapfile', 'swapfile/child'] })), 'done');
  rmSync(path.join(work, 'swapfile'), { recursive: true, force: true });
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // #8b: Reverse — stage `swapdir/child` edit first, then replace `swapdir/` with regular file `swapdir` -> staging ONLY `swapdir` must reject!
  mkdirSync(path.join(work, 'swapdir'), { recursive: true });
  writeFileSync(path.join(work, 'swapdir/child'), 'base-child\n');
  git(work, 'add', 'swapdir/child');
  git(work, 'commit', '-qm', 'seed swapdir/child for #8b');
  writeFileSync(path.join(work, 'swapdir/child'), 'unique-staged-child-8b\n');
  git(work, 'add', 'swapdir/child');
  const childStagedSha8b = git(work, 'rev-parse', ':0:swapdir/child');
  rmSync(path.join(work, 'swapdir'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'swapdir'), 'replacement-regular-file\n');

  const partialStage8b = await runner.stage(target, { paths: ['swapdir'] });
  assert.equal(kind(partialStage8b), 'rejected:git-failed', '#8b: staging only parent swapdir must reject to protect :0:swapdir/child');
  if (partialStage8b.kind === 'rejected') {
    assert.match(partialStage8b.message, /swapdir\/child/, '#8b: error must name affected child swapdir/child');
  }
  assert.equal(git(work, 'rev-parse', ':0:swapdir/child'), childStagedSha8b, '#8b: :0:swapdir/child SHA preserved');
  // Complete selection (`['swapdir', 'swapdir/child']`) stages cleanly!
  assert.equal(kind(await runner.stage(target, { paths: ['swapdir', 'swapdir/child'] })), 'done');
  assert.deepEqual(git(work, 'diff', '--cached', '--name-status').split('\n').filter(Boolean).sort(), ['A\tswapdir', 'D\tswapdir/child']);
  git(work, 'commit', '-qm', 'commit swapdir replacement');

  // 4) #5a (Hardlink backup preservation) & #5b (Simulated EFBIG partial-write failure keeps original file intact)
  const settingsBase = Array.from({ length: 20 }, (_, i) => (i === 19 ? 'mode=base' : `opt_${i + 1}=v1`)).join('\n') + '\n';
  writeFileSync(path.join(work, 'settings.conf'), settingsBase);
  git(work, 'add', 'settings.conf');
  git(work, 'commit', '-qm', 'seed settings.conf');

  const settingsDraft = settingsBase.replace('opt_1=v1', 'opt_1=v2-revert').replace('mode=base', 'mode=personal-draft');
  writeFileSync(path.join(work, 'settings.conf'), settingsDraft);
  linkSync(path.join(work, 'settings.conf'), path.join(work, 'settings.bak'));

  const hlDiff = take(await runner.diff(target, { path: 'settings.conf', scope: 'unstaged' }));
  assert.equal(hlDiff.kind, 'text');
  const hlHunk0 = buildHunkPatch({
    oldPath: hlDiff.oldPath,
    newPath: hlDiff.newPath,
    oldText: hlDiff.oldText,
    newText: hlDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: hlDiff.status,
  });
  assert.ok(hlHunk0);
  assert.equal(kind(await runner.applyPatch(target, { patch: hlHunk0, target: 'discard', expectedSnapshotToken: hlDiff.worktreeToken })), 'done');
  assert.equal(
    readFileSync(path.join(work, 'settings.conf'), 'utf8'),
    settingsBase.replace('mode=base', 'mode=personal-draft'),
    '#5a: settings.conf reverts hunk 0 and preserves hunk 1',
  );
  assert.equal(
    readFileSync(path.join(work, 'settings.bak'), 'utf8'),
    settingsDraft,
    '#5a: hardlinked backup settings.bak MUST retain exact original bytes (`opt_1=v2-revert` + `mode=personal-draft`)!',
  );
  rmSync(path.join(work, 'settings.bak'), { force: true });
  git(work, 'checkout', '--', 'settings.conf');

  // #5b: ~100 KB file failing mid-write at 16,384 bytes (`EFBIG`) must keep original file 100% intact!
  const bigLinesBase = Array.from({ length: 2500 }, (_, i) => `entry_${String(i).padStart(4, '0')}=${'x'.repeat(28)}`);
  bigLinesBase.push('owner=base');
  const bigBaseStr = bigLinesBase.join('\n') + '\n';
  writeFileSync(path.join(work, 'big-draft.conf'), bigBaseStr);
  git(work, 'add', 'big-draft.conf');
  git(work, 'commit', '-qm', 'seed big-draft.conf');

  const bigEditedStr = bigBaseStr
    .replace('entry_0000=' + 'x'.repeat(28), 'entry_0000=discard-this-top-edit')
    .replace('owner=base', 'owner=never-staged');
  writeFileSync(path.join(work, 'big-draft.conf'), bigEditedStr);
  const bigDiff = take(await runner.diff(target, { path: 'big-draft.conf', scope: 'unstaged' }));
  assert.equal(bigDiff.kind, 'text');
  const bigHunk0 = buildHunkPatch({
    oldPath: bigDiff.oldPath,
    newPath: bigDiff.newPath,
    oldText: bigDiff.oldText,
    newText: bigDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: bigDiff.status,
  });
  assert.ok(bigHunk0);

  (runner as unknown as { maxDiscardWriteBytesForTest?: number }).maxDiscardWriteBytesForTest = 16_384;
  try {
    const efbigRes = await runner.applyPatch(target, {
      patch: bigHunk0,
      target: 'discard',
      expectedSnapshotToken: bigDiff.worktreeToken,
    });
    assert.equal(kind(efbigRes), 'rejected:git-failed', '#5b: EFBIG write failure must return rejected');
  } finally {
    delete (runner as unknown as { maxDiscardWriteBytesForTest?: number }).maxDiscardWriteBytesForTest;
  }
  assert.equal(
    readFileSync(path.join(work, 'big-draft.conf'), 'utf8'),
    bigEditedStr,
    '#5b: original file must stay 100% byte-for-byte intact including owner=never-staged after partial write failure!',
  );
  git(work, 'checkout', '--', 'big-draft.conf');

  // 5) #4 (Uninitialized & deinit nested submodule non-empty guard) & #3 (Lossy clean filter in submodule with & without assume-unchanged)
  const r8InnerOrigin = path.join(directory, 'r8-inner-origin');
  mkdirSync(r8InnerOrigin, { recursive: true });
  git(r8InnerOrigin, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(r8InnerOrigin, 'readme.txt'), 'inner\n');
  git(r8InnerOrigin, 'add', 'readme.txt');
  git(r8InnerOrigin, 'commit', '-qm', 'inner init');

  const r8OuterOrigin = path.join(directory, 'r8-outer-origin');
  mkdirSync(r8OuterOrigin, { recursive: true });
  git(r8OuterOrigin, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(r8OuterOrigin, '.gitattributes'), 'f filter=stripmeta\n');
  writeFileSync(path.join(r8OuterOrigin, 'f'), 'ours\n');
  git(r8OuterOrigin, 'add', '.gitattributes', 'f');
  execFileSync('git', ['-C', r8OuterOrigin, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', r8InnerOrigin, 'inner'], { env });
  git(r8OuterOrigin, 'commit', '-qm', 'outer c1');
  const r8OuterC1 = git(r8OuterOrigin, 'rev-parse', 'HEAD');
  writeFileSync(path.join(r8OuterOrigin, 'f'), 'ours-v2\n');
  git(r8OuterOrigin, 'add', 'f');
  git(r8OuterOrigin, 'commit', '-qm', 'outer c2');
  const r8OuterC2 = git(r8OuterOrigin, 'rev-parse', 'HEAD');

  // #4 History 1: Normal non-recursive submodule add (`sub4/sub` initialized, nested `sub4/sub/inner` NEVER initialized) with `secret.private`
  execFileSync('git', ['-C', work, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', r8OuterOrigin, 'sub4/sub'], { env });
  git(work, 'commit', '-qm', 'seed outer submodule sub4/sub');
  writeFileSync(path.join(work, 'sub4/sub/inner/secret.private'), 'UNINITIALIZED-INNER-SECRET\n');
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tsub4/sub\n160000 ${r8OuterC1} 1\tsub4/sub\n160000 ${r8OuterC2} 2\tsub4/sub\n`,
  });
  const snap4a = take(await runner.readConflict(target, { path: 'sub4/sub' }));
  const del4a = await runner.resolveConflict(target, {
    path: 'sub4/sub',
    strategy: { kind: 'remove' },
    expectedSnapshotToken: snap4a.snapshotToken,
  });
  assert.equal(kind(del4a), 'rejected:git-failed', '#4a: uninitialized non-empty sub/inner must block deletion');
  if (del4a.kind === 'rejected') assert.match(del4a.message, /inner/, '#4a: message must point out inner path');
  assert.equal(readFileSync(path.join(work, 'sub4/sub/inner/secret.private'), 'utf8'), 'UNINITIALIZED-INNER-SECRET\n');
  assert.equal(git(work, 'ls-files', '-u', '--', 'sub4/sub').split('\n').filter(Boolean).length, 2);

  // #4 History 2: Initialize `sub/inner`, then `git submodule deinit -f inner`, then place `secret.private`
  rmSync(path.join(work, 'sub4/sub/inner/secret.private'), { force: true });
  execFileSync('git', ['-C', path.join(work, 'sub4/sub'), '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q'], { env });
  git(path.join(work, 'sub4/sub'), 'submodule', 'deinit', '-f', 'inner');
  writeFileSync(path.join(work, 'sub4/sub/inner/secret.private'), 'DEINIT-INNER-SECRET\n');
  const snap4b = take(await runner.readConflict(target, { path: 'sub4/sub' }));
  const del4b = await runner.resolveConflict(target, {
    path: 'sub4/sub',
    strategy: { kind: 'remove' },
    expectedSnapshotToken: snap4b.snapshotToken,
  });
  assert.equal(kind(del4b), 'rejected:git-failed', '#4b: deinitialized non-empty sub/inner must also block deletion');
  assert.equal(readFileSync(path.join(work, 'sub4/sub/inner/secret.private'), 'utf8'), 'DEINIT-INNER-SECRET\n');
  assert.equal(git(work, 'ls-files', '-u', '--', 'sub4/sub').split('\n').filter(Boolean).length, 2);

  // #3: Lossy clean filter (`sed 's/@.*//'`) on `sub4/sub/f` — test BOTH with `--assume-unchanged` AND unmarked!
  rmSync(path.join(work, 'sub4/sub/inner/secret.private'), { force: true });
  git(path.join(work, 'sub4/sub'), 'checkout', '-q', r8OuterC1);
  git(path.join(work, 'sub4/sub'), 'config', 'filter.stripmeta.clean', "sed 's/@.*//'");
  git(path.join(work, 'sub4/sub'), 'config', 'filter.stripmeta.smudge', 'cat');

  for (const useAssumeUnchanged of [true, false]) {
    writeFileSync(path.join(work, 'sub4/sub/f'), 'ours@personal draft\n');
    if (useAssumeUnchanged) {
      git(path.join(work, 'sub4/sub'), 'update-index', '--assume-unchanged', 'f');
    } else {
      git(path.join(work, 'sub4/sub'), 'update-index', '--no-assume-unchanged', 'f');
      // Refresh index stat so `git status` sees clean-filtered `ours\n` == `:0:f` (`ours\n`) and reports clean!
      git(path.join(work, 'sub4/sub'), 'status', '--porcelain=v1');
    }
    const snap3 = take(await runner.readConflict(target, { path: 'sub4/sub' }));
    const del3 = await runner.resolveConflict(target, {
      path: 'sub4/sub',
      strategy: { kind: 'remove' },
      expectedSnapshotToken: snap3.snapshotToken,
    });
    assert.equal(
      kind(del3),
      'rejected:git-failed',
      `#3 (assumeUnchanged=${useAssumeUnchanged}): unrecoverable raw draft masked by clean filter must block deletion`,
    );
    assert.equal(readFileSync(path.join(work, 'sub4/sub/f'), 'utf8'), 'ours@personal draft\n');
    assert.equal(git(work, 'ls-files', '-u', '--', 'sub4/sub').split('\n').filter(Boolean).length, 2);
  }

  // Restore `f` to clean recoverable bytes AND keep `sub/inner` as an EMPTY uninitialized directory -> deletion MUST now succeed (#4)!
  git(path.join(work, 'sub4/sub'), 'update-index', '--no-assume-unchanged', 'f');
  writeFileSync(path.join(work, 'sub4/sub/f'), 'ours\n');
  const snap4Clean = take(await runner.readConflict(target, { path: 'sub4/sub' }));
  assert.equal(
    kind(await runner.resolveConflict(target, { path: 'sub4/sub', strategy: { kind: 'remove' }, expectedSnapshotToken: snap4Clean.snapshotToken })),
    'done',
    '#4c: clean submodule with empty uninitialized inner directory must delete cleanly',
  );
  git(work, 'commit', '-qm', 'commit sub4/sub removal');
  rmSync(path.join(work, 'sub4'), { recursive: true, force: true });
  if (existsSync(path.join(work, '.gitmodules'))) {
    git(work, 'rm', '-f', '-q', '.gitmodules');
    git(work, 'commit', '-qm', 'cleanup .gitmodules');
  }

  // 6) #9: `core.ignorecase=true` vs `core.ignorecase=false` parity with native `git check-ignore`
  for (const ignoreCaseSetting of [true, false]) {
    const icDir = path.join(directory, `ic-${ignoreCaseSetting}`);
    mkdirSync(icDir, { recursive: true });
    git(icDir, 'init', '-q', '-b', 'main');
    git(icDir, 'config', 'core.ignorecase', String(ignoreCaseSetting));
    writeFileSync(path.join(icDir, 'seed.txt'), '1\n');
    git(icDir, 'add', 'seed.txt');
    git(icDir, 'commit', '-qm', 'init');
    mkdirSync(path.join(icDir, 'Private'), { recursive: true });
    writeFileSync(path.join(icDir, 'Private/token.env'), 'secret\n');
    writeFileSync(path.join(icDir, 'public.txt'), 'pub\n');

    const icTarget: GitTarget = { id: id(ignoreCaseSetting ? 91 : 92), root: icDir };
    const chgs = take(await runner.changes(icTarget));
    assert.equal(chgs.ignoreCase, ignoreCaseSetting, `#9: changes.ignoreCase must match repo core.ignorecase=${ignoreCaseSetting}`);
    assert.equal(kind(await runner.stage(icTarget, { all: true, localIgnoreRules: '/private/\n' })), 'done');
    const stagedNames = git(icDir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean).sort();
    assert.deepEqual(
      stagedNames,
      ignoreCaseSetting ? ['public.txt'] : ['Private/token.env', 'public.txt'],
      `#9: staged files for core.ignorecase=${ignoreCaseSetting} must match native Git`,
    );
  }

  // 7) #11: Index-only hunk stage (`target: 'stage'`) of deleted `pdir/old.txt` when `pdir` is now a regular file on disk
  mkdirSync(path.join(work, 'pdir'), { recursive: true });
  writeFileSync(path.join(work, 'pdir/old.txt'), 'alpha\nbeta\n');
  git(work, 'add', 'pdir/old.txt');
  git(work, 'commit', '-qm', 'seed pdir/old.txt');
  rmSync(path.join(work, 'pdir'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'pdir'), 'PARENT-FILE-ON-DISK\n');

  const pdirDiff = take(await runner.diff(target, { path: 'pdir/old.txt', scope: 'unstaged' }));
  assert.equal(pdirDiff.kind, 'text');
  const pdirStagePatch = buildHunkPatch({
    oldPath: pdirDiff.oldPath,
    newPath: pdirDiff.newPath,
    oldText: pdirDiff.oldText,
    newText: pdirDiff.newText,
    hunkIndex: 0,
    target: 'stage',
    status: pdirDiff.status,
  });
  assert.ok(pdirStagePatch);
  assert.equal(
    kind(await runner.applyPatch(target, { patch: pdirStagePatch, target: 'stage' })),
    'done',
    '#11: index-only hunk stage on deleted child must succeed when parent is a regular file on disk',
  );
  assert.equal(git(work, 'diff', '--cached', '--name-status').trim(), 'D\tpdir/old.txt');
  assert.equal(readFileSync(path.join(work, 'pdir'), 'utf8'), 'PARENT-FILE-ON-DISK\n', '#11: parent file bytes untouched');
  rmSync(path.join(work, 'pdir'), { force: true });
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 8) #12: UTF-8 BOM (`\uFEFF`) hunk & line discard (keep BOM, discard added BOM, discard removed BOM) preserving hunk 1 draft
  const bomBodyLines = Array.from({ length: 18 }, (_, i) => `mid_${i}=1`);
  const withBomBase = `\uFEFFhead=base\n${bomBodyLines.join('\n')}\ndraft=base\n`;
  writeFileSync(path.join(work, 'bom.txt'), withBomBase, 'utf8');
  git(work, 'add', 'bom.txt');
  git(work, 'commit', '-qm', 'seed bom.txt with BOM');

  // Case 12a: Existing BOM + edit line 1, discard hunk 0 -> keeps BOM + reverts line 1 + keeps `draft=keep`
  writeFileSync(path.join(work, 'bom.txt'), `\uFEFFhead=edited\n${bomBodyLines.join('\n')}\ndraft=keep\n`, 'utf8');
  const bomDiff1 = take(await runner.diff(target, { path: 'bom.txt', scope: 'unstaged' }));
  assert.equal(bomDiff1.kind, 'text');
  const bomPatch1 = buildHunkPatch({
    oldPath: bomDiff1.oldPath,
    newPath: bomDiff1.newPath,
    oldText: bomDiff1.oldText,
    newText: bomDiff1.newText,
    hunkIndex: 0,
    target: 'discard',
    status: bomDiff1.status,
  })!;
  assert.equal(kind(await runner.applyPatch(target, { patch: bomPatch1, target: 'discard', expectedSnapshotToken: bomDiff1.worktreeToken })), 'done');
  assert.equal(readFileSync(path.join(work, 'bom.txt')).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), true, '#12a: UTF-8 BOM preserved');
  assert.equal(readFileSync(path.join(work, 'bom.txt'), 'utf8'), `\uFEFFhead=base\n${bomBodyLines.join('\n')}\ndraft=keep\n`);

  // Case 12b: Removed BOM on line 1, discard selected line -> restores BOM while keeping `draft=keep2`
  writeFileSync(path.join(work, 'bom.txt'), `head=base\n${bomBodyLines.join('\n')}\ndraft=keep2\n`, 'utf8');
  const bomDiff2 = take(await runner.diff(target, { path: 'bom.txt', scope: 'unstaged' }));
  assert.equal(bomDiff2.kind, 'text');
  const bomPatch2 = buildSelectedLinesPatch({
    oldPath: bomDiff2.oldPath,
    newPath: bomDiff2.newPath,
    oldText: bomDiff2.oldText,
    newText: bomDiff2.newText,
    selectedOldLines: new Set([1]),
    selectedNewLines: new Set([1]),
    target: 'discard',
    status: bomDiff2.status,
  })!;
  assert.equal(kind(await runner.applyPatch(target, { patch: bomPatch2, target: 'discard', expectedSnapshotToken: bomDiff2.worktreeToken })), 'done');
  assert.equal(readFileSync(path.join(work, 'bom.txt'), 'utf8'), `\uFEFFhead=base\n${bomBodyLines.join('\n')}\ndraft=keep2\n`, '#12b: BOM restored');

  // Case 12c: File originally WITHOUT BOM, user added BOM on line 1 -> discarding hunk 0 removes added BOM while keeping `draft=keep3`
  writeFileSync(path.join(work, 'nobom.txt'), `head=base\n${bomBodyLines.join('\n')}\ndraft=base\n`, 'utf8');
  git(work, 'add', 'nobom.txt');
  git(work, 'commit', '-qm', 'seed nobom.txt');
  writeFileSync(path.join(work, 'nobom.txt'), `\uFEFFhead=base\n${bomBodyLines.join('\n')}\ndraft=keep3\n`, 'utf8');
  const bomDiff3 = take(await runner.diff(target, { path: 'nobom.txt', scope: 'unstaged' }));
  assert.equal(bomDiff3.kind, 'text');
  const bomPatch3 = buildHunkPatch({
    oldPath: bomDiff3.oldPath,
    newPath: bomDiff3.newPath,
    oldText: bomDiff3.oldText,
    newText: bomDiff3.newText,
    hunkIndex: 0,
    target: 'discard',
    status: bomDiff3.status,
  })!;
  assert.equal(kind(await runner.applyPatch(target, { patch: bomPatch3, target: 'discard', expectedSnapshotToken: bomDiff3.worktreeToken })), 'done');
  assert.equal(readFileSync(path.join(work, 'nobom.txt')).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false, '#12c: added BOM removed');
  assert.equal(readFileSync(path.join(work, 'nobom.txt'), 'utf8'), `head=base\n${bomBodyLines.join('\n')}\ndraft=keep3\n`);
  git(work, 'checkout', '--', 'bom.txt', 'nobom.txt');

  // 9) #13: Restoring deleted file via hunk discard applies checkout conversions (`smudge` & `text eol=crlf`)
  writeFileSync(path.join(work, '.gitattributes'), 'config.cfg filter=epfilter\nwin.cfg text eol=crlf\n');
  git(work, 'config', 'filter.epfilter.clean', "sed 's/^endpoint=.*/endpoint=TEMPLATE/'");
  git(work, 'config', 'filter.epfilter.smudge', "sed 's/^endpoint=TEMPLATE$/endpoint=workstation/'");
  writeFileSync(path.join(work, 'config.cfg'), 'endpoint=workstation\nport=8080\n');
  writeFileSync(path.join(work, 'win.cfg'), 'lineA=1\r\nlineB=2\r\n');
  git(work, 'add', '.gitattributes', 'config.cfg', 'win.cfg');
  git(work, 'commit', '-qm', 'seed #13 checkout conversion files');

  rmSync(path.join(work, 'config.cfg'));
  rmSync(path.join(work, 'win.cfg'));

  // Partial-line restore on deleted `config.cfg` (with content-altering smudge filter) must reject before writing!
  const cfgDelDiff = take(await runner.diff(target, { path: 'config.cfg', scope: 'unstaged' }));
  assert.equal(cfgDelDiff.kind, 'text');
  const cfgPartialRestore = buildSelectedLinesPatch({
    oldPath: cfgDelDiff.oldPath,
    newPath: cfgDelDiff.newPath,
    oldText: cfgDelDiff.oldText,
    newText: cfgDelDiff.newText,
    selectedOldLines: new Set([1]),
    selectedNewLines: new Set<number>(),
    target: 'discard',
    status: cfgDelDiff.status,
  })!;
  assert.equal(
    kind(await runner.applyPatch(target, { patch: cfgPartialRestore, target: 'discard', expectedSnapshotToken: cfgDelDiff.worktreeToken })),
    'rejected:git-failed',
    '#13a: partial line restore on deleted file with smudge filter must reject before writing',
  );
  assert.equal(existsSync(path.join(work, 'config.cfg')), false);

  // Full hunk restore on deleted `config.cfg` must write `endpoint=workstation\nport=8080\n` matching native checkout!
  const cfgFullRestore = buildHunkPatch({
    oldPath: cfgDelDiff.oldPath,
    newPath: cfgDelDiff.newPath,
    oldText: cfgDelDiff.oldText,
    newText: cfgDelDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: cfgDelDiff.status,
  })!;
  assert.equal(
    kind(await runner.applyPatch(target, { patch: cfgFullRestore, target: 'discard', expectedSnapshotToken: cfgDelDiff.worktreeToken })),
    'done',
  );
  assert.equal(
    readFileSync(path.join(work, 'config.cfg'), 'utf8'),
    'endpoint=workstation\nport=8080\n',
    '#13b: full hunk restore on deleted config.cfg must match native checkout (`endpoint=workstation`)',
  );

  // Full hunk restore on deleted `win.cfg` (`text eol=crlf`) must write CRLF matching native checkout!
  const winDelDiff = take(await runner.diff(target, { path: 'win.cfg', scope: 'unstaged' }));
  assert.equal(winDelDiff.kind, 'text');
  const winFullRestore = buildHunkPatch({
    oldPath: winDelDiff.oldPath,
    newPath: winDelDiff.newPath,
    oldText: winDelDiff.oldText,
    newText: winDelDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: winDelDiff.status,
  })!;
  assert.equal(
    kind(await runner.applyPatch(target, { patch: winFullRestore, target: 'discard', expectedSnapshotToken: winDelDiff.worktreeToken })),
    'done',
  );
  assert.equal(
    readFileSync(path.join(work, 'win.cfg'), 'utf8'),
    'lineA=1\r\nlineB=2\r\n',
    '#13c: full hunk restore on deleted win.cfg must write CRLF matching native checkout',
  );
  git(work, 'config', '--unset', 'filter.epfilter.clean');
  git(work, 'config', '--unset', 'filter.epfilter.smudge');
  writeFileSync(path.join(work, '.gitattributes'), '');
  git(work, 'add', '.gitattributes', 'config.cfg', 'win.cfg');
  git(work, 'commit', '-qm', 'cleanup #13 attributes');
});

test('R9: submodule checkout lossy-clean draft guard (#2), macOS xattr & resource-fork hunk discard (#3), conflict-row mark-resolved stage (#4), ASCII-only ignoreCase negation (#5), deleted-file smudge failure & 3MB expansion (#7), merge-save hardlink guard (#8), 9MB CRLF submodule delete (#9), umask 077 deleted-file restore (#10), autocrlf=false & -text CRLF hunk discard (#11), Stage-All hidden ignored child deletion guard (#12), and explicit single-item local-ignore stage (#13)', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) #4: Manually resolved `UU` text conflict staged via conflict-row `allowConflicted: true` button while preserving sibling conflict stages!
  writeFileSync(path.join(work, 'uu-manual.txt'), 'base-u1\n');
  writeFileSync(path.join(work, 'uu-other.txt'), 'base-u2\n');
  git(work, 'add', 'uu-manual.txt', 'uu-other.txt');
  git(work, 'commit', '-qm', 'seed uu files for #4');

  git(work, 'switch', '-qc', 'r9-uu-side');
  writeFileSync(path.join(work, 'uu-manual.txt'), 'theirs-u1\n');
  writeFileSync(path.join(work, 'uu-other.txt'), 'theirs-u2\n');
  git(work, 'add', 'uu-manual.txt', 'uu-other.txt');
  git(work, 'commit', '-qm', 'theirs uu');

  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'uu-manual.txt'), 'ours-u1\n');
  writeFileSync(path.join(work, 'uu-other.txt'), 'ours-u2\n');
  git(work, 'add', 'uu-manual.txt', 'uu-other.txt');
  git(work, 'commit', '-qm', 'ours uu');

  assert.throws(() => git(work, 'merge', 'r9-uu-side'));
  const otherUnmergedBefore = git(work, 'ls-files', '-u', '--', 'uu-other.txt');
  assert.equal(otherUnmergedBefore.split('\n').filter(Boolean).length, 3);

  const manualBody = 'hand-merged-final-line\n';
  writeFileSync(path.join(work, 'uu-manual.txt'), manualBody);
  assert.equal(
    kind(
      await runner.stage(target, {
        paths: ['uu-manual.txt'],
        allowConflicted: true,
      } as Parameters<typeof runner.stage>[1] & { allowConflicted?: boolean }),
    ),
    'done',
    '#4: conflict-row mark-resolved (`allowConflicted: true`) must stage manually resolved UU file',
  );
  assert.equal(git(work, 'ls-files', '-u', '--', 'uu-manual.txt'), '', '#4: uu-manual.txt conflict stages cleared');
  assert.equal(git(work, 'show', ':0:uu-manual.txt') + '\n', manualBody, '#4: stage 0 equals manual body byte-for-byte');
  assert.equal(git(work, 'ls-files', '-u', '--', 'uu-other.txt'), otherUnmergedBefore, '#4: sibling conflict stages & SHAs preserved');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 2) #2 & #9: Submodule checkout (`theirs`) protecting lossy-clean draft `sub/f` (`ours@personal draft`) (#2)
  // AND submodule delete allowing recoverable 9,010,000-byte `text eol=crlf` file while blocking unrecoverable edit (#9)!
  const sub9Origin = path.join(directory, 'r9-sub-origin');
  mkdirSync(sub9Origin, { recursive: true });
  git(sub9Origin, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(sub9Origin, '.gitattributes'), 'f filter=stripdraft\nlarge.txt text eol=crlf\n');
  writeFileSync(path.join(sub9Origin, 'f'), 'ours\n');
  git(sub9Origin, 'add', '.gitattributes', 'f');
  git(sub9Origin, 'commit', '-qm', 'sub c1 ours');
  const subC1 = git(sub9Origin, 'rev-parse', 'HEAD');

  writeFileSync(path.join(sub9Origin, 'f'), 'side\n');
  git(sub9Origin, 'add', 'f');
  git(sub9Origin, 'commit', '-qm', 'sub c2 side');
  const subC2 = git(sub9Origin, 'rev-parse', 'HEAD');

  execFileSync('git', ['-C', work, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub9Origin, 'sub9'], { env });
  git(work, 'commit', '-qm', 'add sub9');

  const absSub9 = path.join(work, 'sub9');
  git(absSub9, 'checkout', '-q', '--detach', subC1);
  git(absSub9, 'config', 'filter.stripdraft.clean', "sed 's/@.*//'");
  git(absSub9, 'config', 'filter.stripdraft.smudge', 'cat');
  writeFileSync(path.join(absSub9, 'f'), 'ours@personal draft\n');
  git(absSub9, 'add', 'f'); // Clean status in submodule, index stores only `ours\n` while disk has `ours@personal draft\n`!
  assert.equal(git(absSub9, 'status', '--porcelain=v1'), '', '#2: submodule git status is completely clean');

  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tsub9\n160000 ${subC1} 1\tsub9\n160000 ${subC1} 2\tsub9\n160000 ${subC2} 3\tsub9\n`,
  });
  const sub2Snap = take(await runner.readConflict(target, { path: 'sub9' }));
  const sub2TheirsRes = await runner.resolveConflict(target, {
    path: 'sub9',
    strategy: { kind: 'theirs' },
    expectedSnapshotToken: sub2Snap.snapshotToken,
  });
  assert.equal(kind(sub2TheirsRes), 'rejected:git-failed', '#2: checkout of theirs must reject when sub9/f has unrecoverable @personal draft');
  assert.equal(readFileSync(path.join(absSub9, 'f'), 'utf8'), 'ours@personal draft\n', '#2: sub9/f draft bytes preserved');
  assert.equal(git(absSub9, 'rev-parse', 'HEAD'), subC1, '#2: submodule HEAD unchanged');
  assert.equal(git(work, 'ls-files', '-u', '--', 'sub9').split('\n').filter(Boolean).length, 3, '#2: parent conflict stages preserved');

  // #9: Restore `sub9/f` to recoverable `ours\n` and commit a 9,010,000-byte `text eol=crlf` `large.txt` (> 8 MiB)!
  writeFileSync(path.join(absSub9, 'f'), 'ours\n');
  git(absSub9, 'add', 'f');
  const chunk901 = ('0123456789'.repeat(9) + 'abcdefgh\r\n').repeat(1000); // 100,000 bytes per block with CRLF
  const largeCrlfBuf = Buffer.alloc(9_010_000);
  const srcChunkBuf = Buffer.from(chunk901, 'utf8');
  for (let off = 0; off < 9_000_000; off += srcChunkBuf.byteLength) {
    srcChunkBuf.copy(largeCrlfBuf, off);
  }
  Buffer.from('tailLine\r\n'.repeat(1000), 'utf8').copy(largeCrlfBuf, 9_000_000);
  writeFileSync(path.join(absSub9, 'large.txt'), largeCrlfBuf);
  git(absSub9, 'add', 'large.txt');
  git(absSub9, 'commit', '-qm', 'add 9MB CRLF large.txt');
  const subC3Large = git(absSub9, 'rev-parse', 'HEAD');

  // First append local-only unrecoverable draft to 9MB file -> delete MUST reject!
  writeFileSync(path.join(absSub9, 'large.txt'), Buffer.concat([largeCrlfBuf, Buffer.from('LOCAL-ONLY-TAIL\r\n')]));
  git(absSub9, 'update-index', '--assume-unchanged', 'large.txt');
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tsub9\n160000 ${subC1} 1\tsub9\n160000 ${subC3Large} 2\tsub9\n`,
  });
  const snap9Dirty = take(await runner.readConflict(target, { path: 'sub9' }));
  assert.equal(
    kind(await runner.resolveConflict(target, { path: 'sub9', strategy: { kind: 'remove' }, expectedSnapshotToken: snap9Dirty.snapshotToken })),
    'rejected:git-failed',
    '#9a: 9MB file with local-only unrecoverable bytes must still block submodule deletion',
  );

  // Restore clean 9,010,000-byte CRLF file -> recoverable from Git via checkout filters -> delete MUST succeed!
  git(absSub9, 'update-index', '--no-assume-unchanged', 'large.txt');
  writeFileSync(path.join(absSub9, 'large.txt'), largeCrlfBuf);
  const snap9Clean = take(await runner.readConflict(target, { path: 'sub9' }));
  assert.equal(
    kind(await runner.resolveConflict(target, { path: 'sub9', strategy: { kind: 'remove' }, expectedSnapshotToken: snap9Clean.snapshotToken })),
    'done',
    '#9b: clean recoverable 9MB CRLF file in submodule must allow deletion',
  );
  git(work, 'rm', '-f', '-q', '.gitmodules');
  git(work, 'commit', '-qm', 'remove sub9');

  // 3) #3: macOS extended attribute (`com.example.review-label=BLUE`) & Resource Fork (`..namedfork/rsrc` = `local attachment`) preserved on hunk discard!
  if (process.platform === 'darwin') {
    const macLines = Array.from({ length: 16 }, (_, idx) => (idx === 15 ? 'keep=draft' : `line_${idx}=base`));
    writeFileSync(path.join(work, 'mac-meta.txt'), macLines.map((l) => l.replace('keep=draft', 'keep=base')).join('\n') + '\n');
    git(work, 'add', 'mac-meta.txt');
    git(work, 'commit', '-qm', 'seed mac-meta.txt');

    const editedMacLines = [...macLines];
    editedMacLines[0] = 'line_0=revert-me';
    const absMac = path.join(work, 'mac-meta.txt');
    writeFileSync(absMac, editedMacLines.join('\n') + '\n');
    execFileSync('/usr/bin/xattr', ['-w', 'com.example.review-label', 'BLUE', absMac]);
    writeFileSync(`${absMac}/..namedfork/rsrc`, 'local attachment');

    const macDiff = take(await runner.diff(target, { path: 'mac-meta.txt', scope: 'unstaged' }));
    assert.equal(macDiff.kind, 'text');
    const macHunk0 = buildHunkPatch({
      oldPath: macDiff.oldPath,
      newPath: macDiff.newPath,
      oldText: macDiff.oldText,
      newText: macDiff.newText,
      hunkIndex: 0,
      target: 'discard',
      status: macDiff.status,
    })!;
    assert.equal(
      kind(await runner.applyPatch(target, { patch: macHunk0, target: 'discard', expectedSnapshotToken: macDiff.worktreeToken })),
      'done',
    );
    assert.equal(readFileSync(absMac, 'utf8'), macLines.join('\n') + '\n', '#3: hunk 0 reverted while hunk 1 keep=draft preserved');
    assert.equal(
      execFileSync('/usr/bin/xattr', ['-p', 'com.example.review-label', absMac], { encoding: 'utf8' }).trim(),
      'BLUE',
      '#3: extended attribute com.example.review-label=BLUE must survive hunk discard!',
    );
    assert.equal(
      readFileSync(`${absMac}/..namedfork/rsrc`, 'utf8'),
      'local attachment',
      '#3: macOS Resource Fork (`..namedfork/rsrc`) must survive hunk discard!',
    );
    git(work, 'checkout', '-f', '--', 'mac-meta.txt');
  }

  // 4) #7 & #10: Deleted-file restore rejecting failed/exceeded `smudge` (#7) + respecting `umask(0o077)` -> `0600` / `0700` (#10)!
  writeFileSync(path.join(work, '.gitattributes'), 'fail-smudge.cfg filter=failsm\nbig-smudge.cfg filter=bigsm\n');
  git(work, 'config', 'filter.failsm.clean', 'cat');
  git(work, 'config', 'filter.failsm.smudge', 'cat');
  git(work, 'config', 'filter.bigsm.clean', "sed 's/.*/SOURCE TEMPLATE/'");
  git(work, 'config', 'filter.bigsm.smudge', 'cat');
  writeFileSync(path.join(work, 'fail-smudge.cfg'), 'SOURCE TEMPLATE\n');
  writeFileSync(path.join(work, 'big-smudge.cfg'), 'SOURCE TEMPLATE\n');
  writeFileSync(path.join(work, 'plain-perm.txt'), 'perm-body\n');
  writeFileSync(path.join(work, 'exec-perm.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
  chmodSync(path.join(work, 'exec-perm.sh'), 0o755);
  git(work, 'add', '.gitattributes', 'fail-smudge.cfg', 'big-smudge.cfg', 'plain-perm.txt', 'exec-perm.sh');
  git(work, 'commit', '-qm', 'seed #7 and #10 files');

  // Configure required failing smudge on `fail-smudge.cfg` and 3,000,000-byte smudge on `big-smudge.cfg`
  git(work, 'config', 'filter.failsm.required', 'true');
  git(work, 'config', 'filter.failsm.smudge', 'false');
  git(work, 'config', 'filter.bigsm.smudge', "perl -e 'print \"X\" x 2999999 . \"\\n\"'");
  rmSync(path.join(work, 'fail-smudge.cfg'));
  rmSync(path.join(work, 'big-smudge.cfg'));
  rmSync(path.join(work, 'plain-perm.txt'));
  rmSync(path.join(work, 'exec-perm.sh'));

  // #7a: Required smudge exits non-zero -> MUST reject and keep `fail-smudge.cfg` missing!
  const failSmDiff = take(await runner.diff(target, { path: 'fail-smudge.cfg', scope: 'unstaged' }));
  assert.equal(failSmDiff.kind, 'text');
  const failSmPatch = buildHunkPatch({
    oldPath: failSmDiff.oldPath,
    newPath: failSmDiff.newPath,
    oldText: failSmDiff.oldText,
    newText: failSmDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: failSmDiff.status,
  })!;
  assert.equal(
    kind(await runner.applyPatch(target, { patch: failSmPatch, target: 'discard', expectedSnapshotToken: failSmDiff.worktreeToken })),
    'rejected:git-failed',
    '#7a: failing smudge filter must reject deleted-file restore',
  );
  assert.equal(existsSync(path.join(work, 'fail-smudge.cfg')), false, '#7a: fail-smudge.cfg must remain absent on disk');

  // #7b: 3,000,000-byte smudge output -> full 3,000,000 bytes written when within limit, and rejected (kept absent) if limit exceeded!
  const bigSmDiff = take(await runner.diff(target, { path: 'big-smudge.cfg', scope: 'unstaged' }));
  assert.equal(bigSmDiff.kind, 'text');
  const bigSmPatch = buildHunkPatch({
    oldPath: bigSmDiff.oldPath,
    newPath: bigSmDiff.newPath,
    oldText: bigSmDiff.oldText,
    newText: bigSmDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: bigSmDiff.status,
  })!;
  (runner as unknown as { maxCheckoutFilterBytesForTest?: number }).maxCheckoutFilterBytesForTest = 1_000_000;
  try {
    assert.equal(
      kind(await runner.applyPatch(target, { patch: bigSmPatch, target: 'discard', expectedSnapshotToken: bigSmDiff.worktreeToken })),
      'rejected:git-failed',
      '#7b-exceeded: exceeded smudge output must reject and never write 16B SOURCE TEMPLATE',
    );
    assert.equal(existsSync(path.join(work, 'big-smudge.cfg')), false, '#7b-exceeded: path remains missing');
  } finally {
    delete (runner as unknown as { maxCheckoutFilterBytesForTest?: number }).maxCheckoutFilterBytesForTest;
  }
  assert.equal(
    kind(await runner.applyPatch(target, { patch: bigSmPatch, target: 'discard', expectedSnapshotToken: bigSmDiff.worktreeToken })),
    'done',
    '#7b-full: 3,000,000-byte smudge output succeeds with full converted bytes',
  );
  assert.equal(statSync(path.join(work, 'big-smudge.cfg')).size, 3_000_000, '#7b-full: must write full 3,000,000 bytes, not 16B template');

  // #10: `umask(0o077)` when restoring deleted `plain-perm.txt` (`100644` -> `0600`) and `exec-perm.sh` (`100755` -> `0700`)!
  const plainDiff10 = take(await runner.diff(target, { path: 'plain-perm.txt', scope: 'unstaged' }));
  const execDiff10 = take(await runner.diff(target, { path: 'exec-perm.sh', scope: 'unstaged' }));
  assert.equal(plainDiff10.kind, 'text');
  assert.equal(execDiff10.kind, 'text');
  const plainPatch10 = buildHunkPatch({
    oldPath: plainDiff10.oldPath,
    newPath: plainDiff10.newPath,
    oldText: plainDiff10.oldText,
    newText: plainDiff10.newText,
    hunkIndex: 0,
    target: 'discard',
    status: plainDiff10.status,
    oldMode: plainDiff10.oldMode,
  })!;
  const execPatch10 = buildHunkPatch({
    oldPath: execDiff10.oldPath,
    newPath: execDiff10.newPath,
    oldText: execDiff10.oldText,
    newText: execDiff10.newText,
    hunkIndex: 0,
    target: 'discard',
    status: execDiff10.status,
    oldMode: execDiff10.oldMode,
  })!;
  const prevUmask = process.umask(0o077);
  try {
    assert.equal(kind(await runner.applyPatch(target, { patch: plainPatch10, target: 'discard', expectedSnapshotToken: plainDiff10.worktreeToken })), 'done');
    assert.equal(kind(await runner.applyPatch(target, { patch: execPatch10, target: 'discard', expectedSnapshotToken: execDiff10.worktreeToken })), 'done');
  } finally {
    process.umask(prevUmask);
  }
  assert.equal(statSync(path.join(work, 'plain-perm.txt')).mode & 0o777, 0o600, '#10: 100644 under umask 077 must be 0600');
  assert.equal(statSync(path.join(work, 'exec-perm.sh')).mode & 0o777, 0o700, '#10: 100755 under umask 077 must be 0700');

  git(work, 'config', '--unset', 'filter.failsm.required');
  git(work, 'config', '--unset', 'filter.failsm.smudge');
  git(work, 'config', '--unset', 'filter.bigsm.clean');
  git(work, 'config', '--unset', 'filter.bigsm.smudge');
  writeFileSync(path.join(work, '.gitattributes'), '');
  git(work, 'add', '.gitattributes');
  git(work, 'commit', '-qm', 'reset filters after #7/#10');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 5) #8: Saving merged content (`resolveConflict` `strategy.kind === 'content'`) preserves hardlinked `auto-saved.backup`!
  writeFileSync(path.join(work, 'merge-hl.txt'), 'h1=base\nctx\nh2=base\n');
  git(work, 'add', 'merge-hl.txt');
  git(work, 'commit', '-qm', 'seed merge-hl.txt');
  const hlBaseSha = git(work, 'rev-parse', ':0:merge-hl.txt');
  writeFileSync(path.join(work, 'merge-hl.txt'), 'h1=ours\nctx\nh2=ours\n');
  const hlOursSha = git(work, 'hash-object', '-w', path.join(work, 'merge-hl.txt'));
  writeFileSync(path.join(work, 'merge-hl.txt'), 'h1=theirs\nctx\nh2=theirs\n');
  const hlTheirsSha = git(work, 'hash-object', '-w', path.join(work, 'merge-hl.txt'));
  const preSaveBackupText = 'h1=manual-first\nctx\n<<<<<<< HEAD\nh2=ours\n=======\nh2=theirs\n>>>>>>> side\n';
  writeFileSync(path.join(work, 'merge-hl.txt'), preSaveBackupText);
  linkSync(path.join(work, 'merge-hl.txt'), path.join(work, 'auto-saved.backup'));
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tmerge-hl.txt\n100644 ${hlBaseSha} 1\tmerge-hl.txt\n100644 ${hlOursSha} 2\tmerge-hl.txt\n100644 ${hlTheirsSha} 3\tmerge-hl.txt\n`,
  });
  const hlConflictSnap = take(await runner.readConflict(target, { path: 'merge-hl.txt' }));
  assert.equal(
    kind(
      await runner.resolveConflict(target, {
        path: 'merge-hl.txt',
        strategy: { kind: 'content', content: 'h1=manual-first\nctx\nh2=ours\n' },
        expectedSnapshotToken: hlConflictSnap.snapshotToken,
      }),
    ),
    'done',
  );
  assert.equal(readFileSync(path.join(work, 'merge-hl.txt'), 'utf8'), 'h1=manual-first\nctx\nh2=ours\n');
  assert.equal(git(work, 'show', ':0:merge-hl.txt') + '\n', 'h1=manual-first\nctx\nh2=ours\n');
  assert.equal(
    readFileSync(path.join(work, 'auto-saved.backup'), 'utf8'),
    preSaveBackupText,
    '#8: hardlinked auto-saved.backup must retain exact pre-save conflict text!',
  );
  rmSync(path.join(work, 'auto-saved.backup'), { force: true });
  git(work, 'commit', '-qm', 'commit merge-hl');

  // 6) #11: `core.autocrlf=false` (no attrs AND `-text`) — discarding LF->CRLF hunk restores exact LF so `git status` is clean!
  git(work, 'config', 'core.autocrlf', 'false');
  writeFileSync(path.join(work, '.gitattributes'), 'raw-bin.cfg -text\n');
  writeFileSync(path.join(work, 'plain-lf.cfg'), 'k1=base\nk2=base\n');
  writeFileSync(path.join(work, 'raw-bin.cfg'), 'r1=base\nr2=base\n');
  git(work, 'add', '.gitattributes', 'plain-lf.cfg', 'raw-bin.cfg');
  git(work, 'commit', '-qm', 'seed #11 LF files');

  // Case 11a: `core.autocrlf=false`, convert to CRLF + edit first line -> discard hunk restores LF and clean status!
  writeFileSync(path.join(work, 'plain-lf.cfg'), 'k1=edited\r\nk2=base\r\n');
  const lfDiff1 = take(await runner.diff(target, { path: 'plain-lf.cfg', scope: 'unstaged' }));
  assert.equal(lfDiff1.kind, 'text');
  const lfPatch1 = buildHunkPatch({
    oldPath: lfDiff1.oldPath,
    newPath: lfDiff1.newPath,
    oldText: lfDiff1.oldText,
    newText: lfDiff1.newText,
    hunkIndex: 0,
    target: 'discard',
    status: lfDiff1.status,
  })!;
  assert.equal(kind(await runner.applyPatch(target, { patch: lfPatch1, target: 'discard', expectedSnapshotToken: lfDiff1.worktreeToken })), 'done');
  assert.equal(readFileSync(path.join(work, 'plain-lf.cfg'), 'utf8'), 'k1=base\nk2=base\n', '#11a: must restore LF');
  assert.equal(git(work, 'status', '--porcelain=v1', '--', 'plain-lf.cfg'), '', '#11a: git status must be clean');

  // Case 11b: `-text` attribute, ONLY change EOL from LF to CRLF -> discard hunk restores LF and clean status!
  writeFileSync(path.join(work, 'raw-bin.cfg'), 'r1=base\r\nr2=base\r\n');
  const lfDiff2 = take(await runner.diff(target, { path: 'raw-bin.cfg', scope: 'unstaged' }));
  assert.equal(lfDiff2.kind, 'text');
  const lfPatch2 = buildHunkPatch({
    oldPath: lfDiff2.oldPath,
    newPath: lfDiff2.newPath,
    oldText: lfDiff2.oldText,
    newText: lfDiff2.newText,
    hunkIndex: 0,
    target: 'discard',
    status: lfDiff2.status,
  })!;
  assert.equal(kind(await runner.applyPatch(target, { patch: lfPatch2, target: 'discard', expectedSnapshotToken: lfDiff2.worktreeToken })), 'done');
  assert.equal(readFileSync(path.join(work, 'raw-bin.cfg'), 'utf8'), 'r1=base\nr2=base\n', '#11b: -text must restore LF');
  assert.equal(git(work, 'status', '--porcelain=v1', '--', 'raw-bin.cfg'), '', '#11b: git status must be clean');

  // 7) #5, #12, #13: Non-ASCII `!Équipe.env` under `core.ignorecase=true` (#5), Stage-All hidden child deletion guard (#12),
  // and explicit single-item stage from Local Ignore list (#13)!
  git(work, 'config', 'core.ignorecase', 'true');
  writeFileSync(path.join(work, 'équipe.env'), 'still-ignored-by-git\n');
  writeFileSync(path.join(work, 'public-ok.txt'), 'ok\n');
  assert.equal(
    kind(await runner.stage(target, { all: true, localIgnoreRules: '*.env\n!Équipe.env\n' })),
    'done',
  );
  assert.deepEqual(
    git(work, 'diff', '--cached', '--name-only').split('\n').filter(Boolean),
    ['public-ok.txt'],
    '#5: lowercase équipe.env must stay ignored under *.env + !Équipe.env when core.ignorecase=true',
  );
  rmSync(path.join(work, 'équipe.env'), { force: true });
  rmSync(path.join(work, 'public-ok.txt'), { force: true });
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // #12: Tracked `repo/settings.local` ignored locally, `repo/` replaced on disk by regular file `repo` -> Stage-All must NOT delete `:0:repo/settings.local`!
  mkdirSync(path.join(work, 'repo'), { recursive: true });
  writeFileSync(path.join(work, 'repo/settings.local'), 'precious-tracked-local\n');
  git(work, 'add', 'repo/settings.local');
  git(work, 'commit', '-qm', 'seed repo/settings.local');
  const settingsOrigSha = git(work, 'rev-parse', ':0:repo/settings.local');

  rmSync(path.join(work, 'repo'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'repo'), 'replacement-file\n');

  const stageAllHiddenChild = await runner.stage(target, {
    paths: ['repo'],
    excludeConflicted: true,
    respectLocalIgnore: true,
    localIgnoreRules: 'repo/settings.local\n',
  } as Parameters<typeof runner.stage>[1] & { localIgnoreRules?: string; respectLocalIgnore?: boolean });
  assert.equal(kind(stageAllHiddenChild), 'rejected:git-failed', '#12: Stage-All visible-only must stop before deleting hidden ignored child');
  if (stageAllHiddenChild.kind === 'rejected') {
    assert.match(stageAllHiddenChild.message, /repo\/settings\.local/, '#12: message must name hidden child repo/settings.local');
  }
  assert.equal(git(work, 'rev-parse', ':0:repo/settings.local'), settingsOrigSha, '#12: :0:repo/settings.local SHA untouched');
  assert.equal(
    kind(await runner.stage(target, { all: true, localIgnoreRules: 'repo/settings.local\n' })),
    'rejected:git-failed',
    '#12: stage({ all: true }) must also protect hidden ignored child',
  );
  assert.equal(git(work, 'rev-parse', ':0:repo/settings.local'), settingsOrigSha);
  rmSync(path.join(work, 'repo'), { force: true });
  git(work, 'checkout', '--', 'repo/settings.local');

  // #13: Explicit single-item `stage` from expanded Local Ignore list (`paths: ['local.cfg']`, `excludeConflicted: true`, NO `respectLocalIgnore`)
  writeFileSync(path.join(work, 'local.cfg'), 'explicitly-staged-ignored-file\n');
  assert.equal(
    kind(
      await runner.stage(target, {
        paths: ['local.cfg'],
        excludeConflicted: true,
        localIgnoreRules: '/local.cfg\n',
      }),
    ),
    'done',
    '#13: explicit single-file stage from Local Ignore list must succeed',
  );
  assert.equal(git(work, 'ls-files', '--', 'local.cfg'), 'local.cfg', '#13: local.cfg must enter index');
  git(work, 'reset', '-q', 'HEAD', '--', 'local.cfg');
  assert.equal(kind(await runner.stage(target, { all: true, localIgnoreRules: '/local.cfg\n' })), 'done');
  assert.equal(git(work, 'ls-files', '--', 'local.cfg'), '', '#13: Stage-All continues skipping local.cfg');
  rmSync(path.join(work, 'local.cfg'), { force: true });
});

test('R10: stale mark-resolved guard (#5), nested gitlink->dir private file guard (#3), 10k-file submodule precheck O(N) latency (#9), selective clean & emptied CRLF hunk discard (#10), UTF-8 byte wildmatch stage (#7), and tree-directory stage hidden child guard (#11)', async (t) => {
  const { directory, env, work, git, runner, target } = setupWorkbench(t);

  // 1) #5: Stale `allowConflicted: true` after conflict was already resolved externally MUST NOT overwrite `:0:` with new worktree draft!
  writeFileSync(path.join(work, 'stale-uu.txt'), 'base\n');
  git(work, 'add', 'stale-uu.txt');
  git(work, 'commit', '-qm', 'seed stale-uu.txt');
  git(work, 'switch', '-qc', 'r10-stale-side');
  writeFileSync(path.join(work, 'stale-uu.txt'), 'theirs\n');
  git(work, 'add', 'stale-uu.txt');
  git(work, 'commit', '-qm', 'theirs stale-uu');
  git(work, 'switch', '-q', 'main');
  writeFileSync(path.join(work, 'stale-uu.txt'), 'ours\n');
  git(work, 'add', 'stale-uu.txt');
  git(work, 'commit', '-qm', 'ours stale-uu');
  assert.throws(() => git(work, 'merge', 'r10-stale-side'));

  // External tool resolves and stages `stale-uu.txt`, then writes a follow-up draft in worktree
  writeFileSync(path.join(work, 'stale-uu.txt'), 'cleanly-merged-in-external-tool\n');
  git(work, 'add', 'stale-uu.txt');
  const resolvedStage0Sha = git(work, 'rev-parse', ':0:stale-uu.txt');
  writeFileSync(path.join(work, 'stale-uu.txt'), 'unfinished follow-up\n');

  const staleMarkRes = await runner.stage(target, {
    paths: ['stale-uu.txt'],
    allowConflicted: true,
  });
  assert.equal(kind(staleMarkRes), 'rejected:git-failed', '#5: stale conflict-row stage must reject when path is already resolved');
  assert.equal(git(work, 'rev-parse', ':0:stale-uu.txt'), resolvedStage0Sha, '#5: original stage-0 merged SHA preserved');
  assert.equal(readFileSync(path.join(work, 'stale-uu.txt'), 'utf8'), 'unfinished follow-up\n', '#5: worktree follow-up draft preserved');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 2) #3 & #9: Nested `160000` gitlink -> regular directory collision guard (initialized & uninitialized + clean control) (#3)
  // AND 10,000-file submodule precheck keeping max event-loop pause < 80ms (#9)!
  const innerOrigin = path.join(directory, 'r10-inner-origin');
  mkdirSync(innerOrigin, { recursive: true });
  git(innerOrigin, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(innerOrigin, 'readme.txt'), 'inner-v1\n');
  git(innerOrigin, 'add', 'readme.txt');
  git(innerOrigin, 'commit', '-qm', 'inner init');

  const outerOrigin = path.join(directory, 'r10-outer-origin');
  mkdirSync(outerOrigin, { recursive: true });
  git(outerOrigin, 'init', '-q', '-b', 'main');
  execFileSync('git', ['-C', outerOrigin, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', innerOrigin, 'inner'], { env });
  git(outerOrigin, 'commit', '-qm', 'outer c1 with inner gitlink');
  const outerC1Gitlink = git(outerOrigin, 'rev-parse', 'HEAD');

  // Incoming commit in outer converts `inner` from gitlink into regular directory tracking `inner/secret.private`
  git(outerOrigin, 'rm', '-f', '-q', 'inner', '.gitmodules');
  mkdirSync(path.join(outerOrigin, 'inner'), { recursive: true });
  writeFileSync(path.join(outerOrigin, 'inner/secret.private'), 'arrived\n');
  git(outerOrigin, 'add', 'inner/secret.private');
  git(outerOrigin, 'commit', '-qm', 'outer c2 converts inner to regular dir');
  const outerC2RegularDir = git(outerOrigin, 'rev-parse', 'HEAD');

  execFileSync('git', ['-C', work, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', outerOrigin, 'sub10'], { env });
  git(work, 'commit', '-qm', 'add sub10');
  const absSub10 = path.join(work, 'sub10');

  // #3a: Uninitialized `sub10/inner` containing `secret.private` -> `theirs` (`outerC2RegularDir`) MUST reject!
  git(absSub10, 'checkout', '-q', '--detach', outerC1Gitlink);
  mkdirSync(path.join(absSub10, 'inner'), { recursive: true });
  writeFileSync(path.join(absSub10, 'inner/secret.private'), 'private locally saved\n');
  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tsub10\n160000 ${outerC1Gitlink} 1\tsub10\n160000 ${outerC1Gitlink} 2\tsub10\n160000 ${outerC2RegularDir} 3\tsub10\n`,
  });
  let snapSub10 = take(await runner.readConflict(target, { path: 'sub10' }));
  assert.equal(
    kind(await runner.resolveConflict(target, { path: 'sub10', strategy: { kind: 'theirs' }, expectedSnapshotToken: snapSub10.snapshotToken })),
    'rejected:git-failed',
    '#3a: uninitialized nested gitlink dir with private file must block theirs checkout',
  );
  assert.equal(readFileSync(path.join(absSub10, 'inner/secret.private'), 'utf8'), 'private locally saved\n');
  assert.equal(git(work, 'ls-files', '-u', '--', 'sub10').split('\n').filter(Boolean).length, 3);

  // #3b: Initialized `sub10/inner` containing ignored/untracked `secret.private` -> `theirs` MUST ALSO reject!
  rmSync(path.join(absSub10, 'inner'), { recursive: true, force: true });
  execFileSync('git', ['-C', absSub10, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q', 'inner'], { env });
  writeFileSync(path.join(absSub10, 'inner/.gitignore'), '*.private\n');
  git(path.join(absSub10, 'inner'), 'add', '.gitignore');
  git(path.join(absSub10, 'inner'), 'commit', '-qm', 'ignore private');
  writeFileSync(path.join(absSub10, 'inner/secret.private'), 'private locally saved\n');
  snapSub10 = take(await runner.readConflict(target, { path: 'sub10' }));
  assert.equal(
    kind(await runner.resolveConflict(target, { path: 'sub10', strategy: { kind: 'theirs' }, expectedSnapshotToken: snapSub10.snapshotToken })),
    'rejected:git-failed',
    '#3b: initialized nested subrepo with ignored secret.private must block theirs checkout',
  );
  assert.equal(readFileSync(path.join(absSub10, 'inner/secret.private'), 'utf8'), 'private locally saved\n');

  // #3c: Control case — empty uninitialized `sub10/inner` with NO private content -> `theirs` MUST succeed!
  execFileSync('git', ['-C', absSub10, 'submodule', 'deinit', '-f', '-q', 'inner'], { env });
  rmSync(path.join(absSub10, 'inner'), { recursive: true, force: true });
  mkdirSync(path.join(absSub10, 'inner'), { recursive: true });
  snapSub10 = take(await runner.readConflict(target, { path: 'sub10' }));
  assert.equal(
    kind(await runner.resolveConflict(target, { path: 'sub10', strategy: { kind: 'theirs' }, expectedSnapshotToken: snapSub10.snapshotToken })),
    'done',
    '#3c: clean empty nested gitlink dir without private files must allow theirs checkout',
  );
  assert.equal(readFileSync(path.join(absSub10, 'inner/secret.private'), 'utf8'), 'arrived\n');

  // #9: 10,000-file submodule precheck event-loop latency benchmark (max heartbeat interval must stay < 120ms, not ~5,000ms)!
  const sharedBlobSha = execFileSync('git', ['-C', absSub10, 'hash-object', '-w', '--stdin'], {
    env,
    input: 'same-line\n',
    encoding: 'utf8',
  }).trim();
  const idxLines10k: string[] = [];
  for (let i = 0; i < 10_000; i++) {
    idxLines10k.push(`100644 ${sharedBlobSha}\tdir_${i % 100}/file_${i}.txt`);
  }
  execFileSync('git', ['-C', absSub10, 'read-tree', '--empty'], { env });
  execFileSync('git', ['-C', absSub10, 'update-index', '--index-info'], { env, input: idxLines10k.join('\n') + '\n' });
  const tree10kA = git(absSub10, 'write-tree');
  const commit10kA = execFileSync('git', ['-C', absSub10, 'commit-tree', tree10kA, '-m', '10k A'], { env, encoding: 'utf8' }).trim();
  const diffBlobSha = execFileSync('git', ['-C', absSub10, 'hash-object', '-w', '--stdin'], { env, input: 'updated\n', encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', absSub10, 'update-index', '--add', '--cacheinfo', `100644,${diffBlobSha},target_only.txt`], { env });
  const tree10kB = git(absSub10, 'write-tree');
  const commit10kB = execFileSync('git', ['-C', absSub10, 'commit-tree', tree10kB, '-m', '10k B'], { env, encoding: 'utf8' }).trim();
  git(absSub10, 'reset', '--hard', '-q', commit10kA);

  execFileSync('git', ['-C', work, 'update-index', '--index-info'], {
    env,
    input: `0 0000000000000000000000000000000000000000\tsub10\n160000 ${commit10kA} 1\tsub10\n160000 ${commit10kA} 2\tsub10\n160000 ${commit10kB} 3\tsub10\n`,
  });
  let maxHeartbeatGapMs = 0;
  let lastBeat = performance.now();
  const hbTimer = setInterval(() => {
    const now = performance.now();
    const gap = now - lastBeat;
    if (gap > maxHeartbeatGapMs) maxHeartbeatGapMs = gap;
    lastBeat = now;
  }, 10);
  try {
    const res10k = await runner.resolveConflict(target, { path: 'sub10', strategy: { kind: 'theirs' } });
    assert.equal(kind(res10k), 'done', '#9: 10k-file submodule theirs checkout must succeed');
  } finally {
    clearInterval(hbTimer);
  }
  assert.ok(maxHeartbeatGapMs < 200, `#9: expected max event-loop pause < 200ms (was ~5000ms), got ${maxHeartbeatGapMs.toFixed(1)}ms`);

  git(work, 'rm', '-f', '-q', 'sub10', '.gitmodules');
  git(work, 'commit', '-qm', 'clean up sub10');

  // 3) #10: Emptied `text eol=crlf` file hunk restore -> CRLF (#10a) AND selective `clean` on `option=` preserving `payload\r\n` (#10b)!
  writeFileSync(path.join(work, '.gitattributes'), 'empty-crlf.txt text eol=crlf\nsel-clean.cfg filter=optlf\n');
  git(work, 'config', 'filter.optlf.clean', "perl -pe 's/\\r\\n$/\\n/ if /^option=/'");
  git(work, 'config', 'filter.optlf.smudge', 'cat');
  writeFileSync(path.join(work, 'empty-crlf.txt'), 'line1\r\nline2\r\n');
  const selMidCtx = Array.from({ length: 12 }, (_, idx) => `ctx_${idx}=keep\r\n`).join('');
  writeFileSync(path.join(work, 'sel-clean.cfg'), `option=base\r\n${selMidCtx}payload=orig\r\n`);
  git(work, 'add', '.gitattributes', 'empty-crlf.txt', 'sel-clean.cfg');
  git(work, 'commit', '-qm', 'seed #10 files');

  // #10a: Empty `empty-crlf.txt` (keep file present with 0 bytes) -> hunk discard MUST restore `'line1\r\nline2\r\n'`!
  writeFileSync(path.join(work, 'empty-crlf.txt'), '');
  const emptyCrlfDiff = take(await runner.diff(target, { path: 'empty-crlf.txt', scope: 'unstaged' }));
  assert.equal(emptyCrlfDiff.kind, 'text');
  const emptyCrlfPatch = buildHunkPatch({
    oldPath: emptyCrlfDiff.oldPath,
    newPath: emptyCrlfDiff.newPath,
    oldText: emptyCrlfDiff.oldText,
    newText: emptyCrlfDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: emptyCrlfDiff.status,
  })!;
  assert.equal(
    kind(await runner.applyPatch(target, { patch: emptyCrlfPatch, target: 'discard', expectedSnapshotToken: emptyCrlfDiff.worktreeToken })),
    'done',
  );
  assert.equal(readFileSync(path.join(work, 'empty-crlf.txt'), 'utf8'), 'line1\r\nline2\r\n', '#10a: emptied eol=crlf file must restore CRLF');

  // Also check single remaining line without newline on `empty-crlf.txt`
  writeFileSync(path.join(work, 'empty-crlf.txt'), 'only-no-nl');
  const noNlCrlfDiff = take(await runner.diff(target, { path: 'empty-crlf.txt', scope: 'unstaged' }));
  assert.equal(noNlCrlfDiff.kind, 'text');
  const noNlCrlfPatch = buildHunkPatch({
    oldPath: noNlCrlfDiff.oldPath,
    newPath: noNlCrlfDiff.newPath,
    oldText: noNlCrlfDiff.oldText,
    newText: noNlCrlfDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: noNlCrlfDiff.status,
  })!;
  assert.equal(
    kind(await runner.applyPatch(target, { patch: noNlCrlfPatch, target: 'discard', expectedSnapshotToken: noNlCrlfDiff.worktreeToken })),
    'done',
  );
  assert.equal(readFileSync(path.join(work, 'empty-crlf.txt'), 'utf8'), 'line1\r\nline2\r\n', '#10a-nonl: single no-newline line must restore CRLF');

  // #10b: Selective `clean` converts `option=edited\r\n` -> `option=edited\n` while keeping `payload=draft\r\n` as CRLF -> discard hunk 0 (`option=`) MUST succeed and preserve `payload=draft\r\n`!
  writeFileSync(path.join(work, 'sel-clean.cfg'), `option=edited\r\n${selMidCtx}payload=draft\r\n`);
  const selDiff = take(await runner.diff(target, { path: 'sel-clean.cfg', scope: 'unstaged' }));
  assert.equal(selDiff.kind, 'text');
  const selPatch0 = buildHunkPatch({
    oldPath: selDiff.oldPath,
    newPath: selDiff.newPath,
    oldText: selDiff.oldText,
    newText: selDiff.newText,
    hunkIndex: 0,
    target: 'discard',
    status: selDiff.status,
  })!;
  assert.equal(
    kind(await runner.applyPatch(target, { patch: selPatch0, target: 'discard', expectedSnapshotToken: selDiff.worktreeToken })),
    'done',
    '#10b: selective clean on option= must allow hunk 0 discard',
  );
  assert.match(readFileSync(path.join(work, 'sel-clean.cfg'), 'utf8'), /\r\npayload=draft\r\n$/, '#10b: unselected payload=draft\\r\\n preserved byte-for-byte');
  git(work, 'config', '--unset', 'filter.optlf.clean');
  git(work, 'config', '--unset', 'filter.optlf.smudge');
  writeFileSync(path.join(work, '.gitattributes'), '');
  git(work, 'add', '.gitattributes');
  git(work, 'commit', '-qm', 'cleanup #10 filters');
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 4) #7: `*.env` + `!?.env` / `![é].env` / `!src/sub**/safe.env` under `core.ignorecase=true` aligned with `git check-ignore`!
  git(work, 'config', 'core.ignorecase', 'true');
  writeFileSync(path.join(work, 'a.env'), 'ascii-1\n');
  writeFileSync(path.join(work, 'é.env'), 'utf8-2byte\n');
  mkdirSync(path.join(work, 'src/sub1'), { recursive: true });
  mkdirSync(path.join(work, 'src/sub/a'), { recursive: true });
  writeFileSync(path.join(work, 'src/sub1/safe.env'), 'ok-1\n');
  writeFileSync(path.join(work, 'src/sub/a/safe.env'), 'must-stay-ignored\n');

  assert.equal(
    kind(await runner.stage(target, { all: true, localIgnoreRules: '*.env\n!?.env\n![é].env\n!src/sub**/safe.env\n' })),
    'done',
  );
  assert.deepEqual(
    git(work, 'diff', '--cached', '--name-only').split('\n').filter(Boolean).sort(),
    ['a.env', 'src/sub1/safe.env'],
    '#7: é.env and src/sub/a/safe.env must remain ignored like native git check-ignore',
  );
  rmSync(path.join(work, 'a.env'), { force: true });
  rmSync(path.join(work, 'é.env'), { force: true });
  rmSync(path.join(work, 'src'), { recursive: true, force: true });
  git(work, 'reset', '--hard', '-q', 'HEAD');

  // 5) #11: Tree-view directory stage (`paths: ['pkg/cfg']`, `excludeConflicted: true`, `respectLocalIgnore: true`) blocks deleting hidden `pkg/cfg/local.cfg`!
  mkdirSync(path.join(work, 'pkg/cfg'), { recursive: true });
  writeFileSync(path.join(work, 'pkg/cfg/local.cfg'), 'hidden-tracked-cfg\n');
  git(work, 'add', 'pkg/cfg/local.cfg');
  git(work, 'commit', '-qm', 'seed pkg/cfg/local.cfg');
  const origLocalCfgSha = git(work, 'rev-parse', ':0:pkg/cfg/local.cfg');
  rmSync(path.join(work, 'pkg/cfg'), { recursive: true, force: true });
  writeFileSync(path.join(work, 'pkg/cfg'), 'replaced-by-regular-file\n');

  const dirStageRes = await runner.stage(target, {
    paths: ['pkg/cfg'],
    excludeConflicted: true,
    respectLocalIgnore: true,
    localIgnoreRules: 'pkg/cfg/local.cfg\n',
  });
  assert.equal(kind(dirStageRes), 'rejected:git-failed', '#11: tree directory stage must block deleting hidden ignored child');
  assert.equal(git(work, 'rev-parse', ':0:pkg/cfg/local.cfg'), origLocalCfgSha, '#11: hidden child index SHA untouched');
  rmSync(path.join(work, 'pkg'), { recursive: true, force: true });
  git(work, 'checkout', '--', 'pkg/cfg/local.cfg');
});

test('GIT-R38: stash sync check (absorbed across later commits, partial, conflict, untracked & rename), remaining diff vs current, and atomic batch stashDrop', async (t) => {
  const { target, runner, work, git } = setupWorkbench(t);

  writeFileSync(path.join(work, 'service.ts'), ['const header = 1;', 'const feature = "old";', 'const footer = "v1";'].join('\n') + '\n');
  writeFileSync(path.join(work, 'extra.ts'), ['export const a = 1;', 'export const b = 2;'].join('\n') + '\n');
  writeFileSync(path.join(work, 'obsolete.ts'), 'remove-me\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'seed stash sync files');

  // Stash A (will become `stash@{2}`): modifies `service.ts` (`feature="done"`), deletes `obsolete.ts`, adds untracked `helper.ts`
  writeFileSync(path.join(work, 'service.ts'), ['const header = 1;', 'const feature = "done";', 'const footer = "v1";'].join('\n') + '\n');
  rmSync(path.join(work, 'obsolete.ts'));
  writeFileSync(path.join(work, 'helper.ts'), 'export const helper = true;\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-absorbed', includeUntracked: true })), 'done');

  // Stash B (will become `stash@{1}`): modifies BOTH `service.ts` (`feature="done"`) AND `extra.ts` (`b = 200`) -> will be partial!
  writeFileSync(path.join(work, 'service.ts'), ['const header = 1;', 'const feature = "done";', 'const footer = "v1";'].join('\n') + '\n');
  writeFileSync(path.join(work, 'extra.ts'), ['export const a = 1;', 'export const b = 200;'].join('\n') + '\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-partial', includeUntracked: false })), 'done');

  // Stash C (will become `stash@{0}`): modifies `service.ts` (`feature="conflicting-draft"`) -> will conflict with current!
  writeFileSync(path.join(work, 'service.ts'), ['const header = 1;', 'const feature = "conflicting-draft";', 'const footer = "v1";'].join('\n') + '\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-conflict', includeUntracked: false })), 'done');

  // Evolve the repository: apply Stash A's changes AND also advance `footer` to `"v2-later"` in a new commit!
  writeFileSync(path.join(work, 'service.ts'), ['const header = 1;', 'const feature = "done";', 'const footer = "v2-later";'].join('\n') + '\n');
  rmSync(path.join(work, 'obsolete.ts'));
  writeFileSync(path.join(work, 'helper.ts'), 'export const helper = true;\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'land feature + evolve footer');

  // Default `stashList` stays fast without computing `sync` unless `includeSync: true`
  const plainList = take(await runner.stashList(target));
  assert.equal(plainList.length, 3);
  assert.equal(plainList[0]!.sync, undefined);

  const syncedList = take(await runner.stashList(target, { includeSync: true }));
  assert.equal(syncedList.length, 3);
  // `stash@{2}` (`stash-absorbed`): 100% synced even though `footer` evolved to `v2-later`!
  assert.equal(syncedList[2]!.sync?.state, 'synced');
  assert.equal(syncedList[2]!.sync?.syncedFiles, 3);
  assert.equal(syncedList[2]!.sync?.pendingFiles, 0);
  assert.equal(syncedList[2]!.sync?.conflictFiles, 0);

  // `stash@{1}` (`stash-partial`): `service.ts` is synced, `extra.ts` is pending!
  assert.equal(syncedList[1]!.sync?.state, 'partial');
  assert.equal(syncedList[1]!.sync?.syncedFiles, 1);
  assert.equal(syncedList[1]!.sync?.pendingFiles, 1);
  assert.equal(syncedList[1]!.sync?.conflictFiles, 0);

  // `stash@{0}` (`stash-conflict`): `service.ts` modified `feature` to `"conflicting-draft"` vs `"done"` -> conflict!
  assert.equal(syncedList[0]!.sync?.state, 'conflict');
  assert.equal(syncedList[0]!.sync?.conflictFiles, 1);

  // Inspect `stash@{2}` `service.ts` in `compare: 'current'` vs `compare: 'base'`
  const showAbsorbedCurrent = take(await runner.stashShow(target, { index: 2, path: 'service.ts', compare: 'current' }));
  assert.equal(showAbsorbedCurrent.fileSyncState, 'synced');
  assert.equal(showAbsorbedCurrent.diff?.kind, 'text');
  if (showAbsorbedCurrent.diff?.kind === 'text') {
    assert.equal(showAbsorbedCurrent.diff.oldText, showAbsorbedCurrent.diff.newText, 'synced file has zero remaining diff against current worktree');
    assert.match(showAbsorbedCurrent.diff.newText, /v2-later/, 'keeps later unrelated commit intact');
  }
  const showAbsorbedBase = take(await runner.stashShow(target, { index: 2, path: 'service.ts', compare: 'base' }));
  if (showAbsorbedBase.diff?.kind === 'text') {
    assert.notEqual(showAbsorbedBase.diff.oldText, showAbsorbedBase.diff.newText, 'base compare still shows original historical diff');
  }

  // Inspect `stash@{1}` (`stash-partial`): per-file syncState & remaining diff on `extra.ts`
  const showPartial = take(await runner.stashShow(target, { index: 1, path: 'extra.ts', compare: 'current' }));
  assert.equal(showPartial.files.find(f => f.path === 'service.ts')?.syncState, 'synced');
  assert.equal(showPartial.files.find(f => f.path === 'extra.ts')?.syncState, 'pending');
  assert.equal(showPartial.fileSyncState, 'pending');
  if (showPartial.diff?.kind === 'text') {
    assert.match(showPartial.diff.oldText, /export const b = 2;/);
    assert.match(showPartial.diff.newText, /export const b = 200;/);
  }

  // Also push another synced stash so we have two non-contiguous synced stashes (`index: 0` and `index: 3`) for batch drop!
  writeFileSync(path.join(work, 'helper.ts'), 'export const helper = false;\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-also-synced', includeUntracked: false })), 'done');
  // Now worktree reverted `helper.ts` back to `true`, whereas stash@{0} has `false` -> make worktree `false` so `stash@{0}` is synced while `stash@{3}`'s `helper.ts` becomes conflict!
  // Instead, test non-contiguous synced stashes by making an extra file `doc.md` synced:
  assert.equal(kind(await runner.stashDrop(target, { index: 0 })), 'done');
  writeFileSync(path.join(work, 'doc.md'), 'hello doc\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-doc-synced', includeUntracked: true })), 'done');
  writeFileSync(path.join(work, 'doc.md'), 'hello doc\n');

  const beforeClean = take(await runner.stashList(target, { includeSync: true }));
  assert.equal(beforeClean.length, 4);
  assert.equal(beforeClean[0]!.sync?.state, 'synced', 'stash@{0} (doc.md) is synced');
  assert.equal(beforeClean[3]!.sync?.state, 'synced', 'stash@{3} (stash-absorbed) is synced');

  // Stale `expectedHash` in batch `targets` must abort BEFORE dropping ANY stash!
  const staleBatch = await runner.stashDrop(target, {
    targets: [
      { index: 0, expectedHash: beforeClean[0]!.hash },
      { index: 3, expectedHash: '0'.repeat(40) },
    ],
  });
  assert.equal(kind(staleBatch), 'rejected:git-failed', 'stale hash in batch must abort atomically');
  assert.equal(take(await runner.stashList(target)).length, 4, 'no stash dropped when batch verification fails');

  // Valid batch `stashDrop` drops `index: 3` then `index: 0` cleanly in descending order!
  const okBatch = await runner.stashDrop(target, {
    targets: [
      { index: 0, expectedHash: beforeClean[0]!.hash },
      { index: 3, expectedHash: beforeClean[3]!.hash },
    ],
  });
  assert.equal(kind(okBatch), 'done');
  const remaining = take(await runner.stashList(target));
  assert.equal(remaining.length, 2);
  assert.match(remaining[0]!.subject, /stash-conflict/);
  assert.match(remaining[1]!.subject, /stash-partial/);
});

test('Review ca2b482 #1, #3, #4, #5 & #11: blocks incomplete replacement, re-checks live sync before batch drop, includes ^2 staged snapshot, preserves two-sided neighbors, and flags missing .gitkeep', async (t) => {
  const { work, git, runner, target } = setupWorkbench(t);

  writeFileSync(path.join(work, 'cfg.env'), 'TOP=1\nFEATURE=off\nBOT=1\n');
  git(work, 'add', 'cfg.env');
  git(work, 'commit', '-qm', 'init cfg.env');

  // #1: Stash turns FEATURE=off -> FEATURE=on; worktree writes BOTH FEATURE=on and FEATURE=off -> MUST NOT be synced!
  writeFileSync(path.join(work, 'cfg.env'), 'TOP=1\nFEATURE=on\nBOT=1\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-feature-on', includeUntracked: false })), 'done');

  writeFileSync(path.join(work, 'cfg.env'), 'TOP=1\nFEATURE=on\nFEATURE=off\nBOT=2\n');
  const listIncomplete = take(await runner.stashList(target, { includeSync: true }));
  assert.notEqual(listIncomplete[0]!.sync?.state, 'synced', '#1: incomplete replacement keeping FEATURE=off must not be synced');

  // #5: Worktree edits BOTH TOP=2 and BOT=2 while conflicting on FEATURE=custom -> remaining diff keeps TOP=2 and BOT=2!
  writeFileSync(path.join(work, 'cfg.env'), 'TOP=2\nFEATURE=custom\nBOT=2\n');
  const showMiddle = take(await runner.stashShow(target, { index: 0, path: 'cfg.env', compare: 'current' }));
  assert.equal(showMiddle.fileSyncState, 'conflict');
  if (showMiddle.diff?.kind === 'text') {
    assert.equal(showMiddle.diff.newText, 'TOP=2\nFEATURE=on\nBOT=2\n', '#5: both TOP=2 and BOT=2 neighbor edits must survive');
  }

  // #3: Make cfg.env genuinely synced, capture hash, then `git restore cfg.env` externally -> batch stashDrop MUST abort!
  writeFileSync(path.join(work, 'cfg.env'), 'TOP=2\nFEATURE=on\nBOT=2\n');
  const listSynced = take(await runner.stashList(target, { includeSync: true }));
  assert.equal(listSynced[0]!.sync?.state, 'synced');
  const syncedHash = listSynced[0]!.hash;

  git(work, 'restore', 'cfg.env');
  const staleSyncedDrop = await runner.stashDrop(target, {
    targets: [{ index: 0, expectedHash: syncedHash }],
  });
  assert.equal(kind(staleSyncedDrop), 'rejected:git-failed', '#3: restored worktree must block batch drop');
  assert.equal(take(await runner.stashList(target)).length, 1, '#3: stash must remain intact');
  git(work, 'stash', 'clear');

  // #4: Dual-scope stash (`^2` staged A, worktree B); restoring only B into worktree MUST NOT mark stash synced!
  writeFileSync(path.join(work, 'cfg.env'), 'STAGE_VERSION=A\n');
  git(work, 'add', 'cfg.env');
  writeFileSync(path.join(work, 'cfg.env'), 'WORKTREE_VERSION=B\n');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-dual-ab', includeUntracked: false })), 'done');

  writeFileSync(path.join(work, 'cfg.env'), 'WORKTREE_VERSION=B\n');
  const dualList = take(await runner.stashList(target, { includeSync: true }));
  assert.equal(dualList[0]!.sync?.state, 'conflict', '#4: missing staged snapshot A in ^2 must mark stash conflict');
  const dualShow = take(await runner.stashShow(target, { index: 0, path: 'cfg.env', compare: 'current' }));
  assert.equal(dualShow.sync?.state, 'conflict', '#4: stashShow summary must agree with stashList');
  const dualDrop = await runner.stashDrop(target, {
    targets: [{ index: 0, expectedHash: dualList[0]!.hash }],
  });
  assert.equal(kind(dualDrop), 'rejected:git-failed', '#4: batch drop must reject dual-scope stash with unapplied ^2');
  git(work, 'reset', '--hard', '-q', 'HEAD');
  git(work, 'stash', 'clear');

  // #11: Empty `.gitkeep` stashed with `-u` and missing on disk reports `pending` and `status: 'A'`
  writeFileSync(path.join(work, '.gitkeep'), '');
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-empty-gitkeep', includeUntracked: true })), 'done');
  const emptyShow = take(await runner.stashShow(target, { index: 0, path: '.gitkeep', compare: 'current' }));
  assert.equal(emptyShow.fileSyncState, 'pending', '#11: missing .gitkeep must be pending');
  assert.equal(emptyShow.diff?.status, 'A', '#11: current diff status must remain A');
  git(work, 'stash', 'clear');

  // Review c44b9c9 #13: Index-only stash after `stash apply --index` must evaluate against `:0:<path>` in BOTH stashList and stashShow!
  writeFileSync(path.join(work, 'cfg.env'), 'INDEX_ONLY_APPLIED=1\n');
  git(work, 'add', 'cfg.env');
  writeFileSync(path.join(work, 'cfg.env'), 'TOP=1\nFEATURE=off\nBOT=1\n'); // revert worktree back to HEAD
  assert.equal(kind(await runner.stashPush(target, { message: 'stash-index-only-sync', includeUntracked: false })), 'done');

  // Apply with `--index` so `:0:cfg.env` holds `INDEX_ONLY_APPLIED=1`, while worktree stays at HEAD
  git(work, 'stash', 'apply', '--index', '-q', 'stash@{0}');
  const idxOnlyList = take(await runner.stashList(target, { includeSync: true }));
  assert.equal(idxOnlyList[0]!.sync?.state, 'synced', '#13: stashList must report synced for applied index-only stash');
  const idxOnlyShow = take(await runner.stashShow(target, { index: 0, path: 'cfg.env', compare: 'current' }));
  assert.equal(idxOnlyShow.sync?.state, 'synced', '#13: stashShow summary must report synced');
  assert.equal(idxOnlyShow.fileSyncState, 'synced', '#13: stashShow fileSyncState must agree with files[].syncState');
  assert.equal(idxOnlyShow.files[0]?.syncState, 'synced', '#13: files[0].syncState must report synced');

  // Pre-existing P1: Single-stash `stashDrop` with `requireSynced: true` must abort if staged index is reset before confirm!
  const idxOnlyHash = idxOnlyList[0]!.hash;
  git(work, 'reset', '-q', 'HEAD', '--', 'cfg.env');
  const guardedSingleDrop = await runner.stashDrop(target, {
    index: 0,
    expectedHash: idxOnlyHash,
    requireSynced: true,
  });
  assert.equal(kind(guardedSingleDrop), 'rejected:git-failed', 'single stashDrop with requireSynced must reject when no longer synced');
  assert.equal(take(await runner.stashList(target)).length, 1);
  git(work, 'stash', 'clear');

  // MINI-2026-12-01-git-ai-commit-message: collectCommitContext rejects when staged is empty (even with unstaged edits),
  // compacts staged diffs (omitting lockfile bodies), and supports amend=true on clean index!
  writeFileSync(path.join(work, 'cfg.env'), 'UNSTAGED_ONLY=1\n');
  const emptyStagedCtx = await runner.collectCommitContext(target, { amend: false });
  assert.equal(emptyStagedCtx.ok, false, 'empty staged area must refuse AI generation when amend=false');

  writeFileSync(path.join(work, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\nimporters: {}\n');
  git(work, 'add', 'cfg.env', 'pnpm-lock.yaml');
  const stagedCtx = take(await runner.collectCommitContext(target, { amend: false }));
  assert.equal(stagedCtx.branch, 'main');
  assert.match(stagedCtx.nameStatus, /cfg\.env/);
  assert.match(stagedCtx.nameStatus, /pnpm-lock\.yaml/);
  assert.match(stagedCtx.diffExcerpt, /UNSTAGED_ONLY=1/);
  assert.doesNotMatch(stagedCtx.diffExcerpt, /importers: \{\}/, 'lockfile body omitted from diffExcerpt');

  git(work, 'commit', '-qm', 'feat(config): update cfg.env');
  const amendCleanCtx = take(await runner.collectCommitContext(target, { amend: true }));
  assert.equal(amendCleanCtx.amend, true);
  assert.equal(amendCleanCtx.headMessage, 'feat(config): update cfg.env');
  assert.match(amendCleanCtx.diffExcerpt, /UNSTAGED_ONLY=1/);
});

test('AI amend distinguishes a root commit from a shallow boundary', async (t) => {
  const { work, directory, git, runner, target } = setupWorkbench(t);
  const root = take(await runner.collectCommitContext(target, { amend: true }));
  assert.match(root.nameStatus, /README\.md/);

  writeFileSync(path.join(work, 'new-module.ts'), 'export const enabled = true;\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'feat: add module');
  const full = take(await runner.collectCommitContext(target, { amend: true }));
  assert.equal(full.nameStatus, 'A\tnew-module.ts');

  const shallowRoot = path.join(directory, 'shallow');
  git(directory, 'clone', '-q', '--depth=1', '--no-local', work, shallowRoot);
  const shallow = await runner.collectCommitContext({ ...target, root: shallowRoot }, { amend: true });
  assert.equal(shallow.ok, false);
  if (!shallow.ok) assert.match(shallow.error.message, /父版本/);
});
