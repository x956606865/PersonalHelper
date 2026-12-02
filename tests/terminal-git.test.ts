import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PaneGit } from '../src/main/terminal-git';
import type { RemoteShell } from '../src/main/terminal-remote-shell';

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('/usr/bin/git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      HOME: cwd,
      PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
      LC_ALL: 'C',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      ...env,
    },
  }).trim();
}

const authorEnv = {
  GIT_AUTHOR_NAME: 'Deploy Tester',
  GIT_AUTHOR_EMAIL: 'deploy@example.com',
  GIT_COMMITTER_NAME: 'Deploy Tester',
  GIT_COMMITTER_EMAIL: 'deploy@example.com',
};

function makeShRemote(env: NodeJS.ProcessEnv, integrationDir?: string): RemoteShell {
  return {
    label: 'prod-bash-server',
    binary: '/bin/sh',
    env,
    kind: 'ssh',
    trusted: new Set<string>(),
    historyId: 'bash-session',
    sessionDir: integrationDir,
    transferArgs(script: string, args: string[]) {
      return ['-c', script, '--', ...args];
    },
  } as unknown as RemoteShell;
}

test('PaneGit handles non-repository paths and detects previous deployment commit across multi-commit git pull', async () => {
  const base = path.resolve('.cache/terminal-git-tests');
  await mkdir(base, { recursive: true });
  const rawRoot = await mkdtemp(path.join(base, 'case-'));
  const root = await realpath(rawRoot);
  try {
    const bareRemote = path.join(root, 'origin.git');
    const upstreamWork = path.join(root, 'upstream');
    const serverRepo = path.join(root, 'srv-app');
    const plainDir = path.join(root, 'plain-dir');
    const sessionDir = path.join(root, 'session');
    await mkdir(plainDir, { recursive: true });
    await mkdir(sessionDir, { recursive: true });
    const ceilingEnv = { HOME: root, GIT_CEILING_DIRECTORIES: root };

    git(root, ['init', '--bare', '-b', 'main', bareRemote], ceilingEnv);
    git(root, ['clone', bareRemote, upstreamWork], ceilingEnv);

    // Initial deployed commit v1
    await writeFile(path.join(upstreamWork, 'app.ts'), 'export const version = 1;\n');
    await writeFile(path.join(upstreamWork, 'config.ts'), 'export const port = 3000;\n');
    git(upstreamWork, ['add', '.'], ceilingEnv);
    git(upstreamWork, ['commit', '-m', 'feat: release v1'], { ...ceilingEnv, ...authorEnv });
    const v1Sha = git(upstreamWork, ['rev-parse', 'HEAD'], ceilingEnv);
    git(upstreamWork, ['push', '-u', 'origin', 'main'], ceilingEnv);

    // Server clones v1
    git(root, ['clone', bareRemote, serverRepo], ceilingEnv);

    // Upstream pushes 3 new commits (v2, v3, v4)
    for (const v of [2, 3, 4]) {
      await writeFile(path.join(upstreamWork, 'app.ts'), `export const version = ${v};\n`);
      git(upstreamWork, ['add', 'app.ts'], ceilingEnv);
      git(upstreamWork, ['commit', '-m', `feat: release v${v}`], { ...ceilingEnv, ...authorEnv });
    }
    const v4Sha = git(upstreamWork, ['rev-parse', 'HEAD'], ceilingEnv);
    git(upstreamWork, ['push', 'origin', 'main'], ceilingEnv);

    // Server runs deployment git pull (pulling 3 commits at once!) without local git user config
    git(serverRepo, ['pull', '--ff-only'], ceilingEnv);

    const remote = makeShRemote(
      {
        HOME: root,
        PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CEILING_DIRECTORIES: root,
      },
      sessionDir
    );
    const paneGit = new PaneGit(remote, () => plainDir);

    // 1. Inspecting a non-repo directory returns notRepository cleanly
    const nonRepo = await paneGit.request({ kind: 'inspect', cwd: plainDir });
    assert.equal(nonRepo.kind, 'notRepository');
    assert.equal(nonRepo.cwd, plainDir);

    // 1b. Pure bash SSH session without explicit cwd probes session.pid cwd automatically
    await writeFile(path.join(sessionDir, 'session.pid'), String(process.pid) + '\n');
    const bashAutoProbe = makeShRemote(
      {
        HOME: root,
        PATH: '/opt/homebrew/bin:/usr/sbin:/usr/bin:/bin',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
      sessionDir
    );
    const autoDetected = await new PaneGit(bashAutoProbe).request({ kind: 'inspect' });
    assert.equal(autoDetected.kind, 'repository');
    assert.equal(autoDetected.repoRoot, await realpath(process.cwd()));

    // 2. Inspecting deployed repo identifies v4 as HEAD and v1 as previousTarget (3 commits behind!)
    const snap = await paneGit.request({ kind: 'inspect', cwd: serverRepo });
    assert.equal(snap.kind, 'repository');
    assert.equal(snap.repoRoot, serverRepo);
    assert.equal(snap.branch, 'main');
    assert.equal(snap.head.sha, v4Sha);
    assert.equal(snap.head.subject, 'feat: release v4');
    assert.equal(snap.dirtyCount, 0);
    assert.ok(snap.previousTarget, 'should identify pre-pull commit as previousTarget');
    assert.equal(snap.previousTarget.commit.sha, v1Sha);
    assert.equal(snap.previousTarget.commit.subject, 'feat: release v1');
    assert.equal(snap.previousTarget.commitsBehind, 3);
    assert.match(snap.previousTarget.triggerAction, /pull/i);
    assert.ok(snap.commits.length >= 4);

    // 3. Stale expectedHead is rejected safely
    await assert.rejects(
      () =>
        paneGit.request({
          kind: 'rollback',
          repoRoot: serverRepo,
          expectedHead: v1Sha,
          targetSha: v1Sha,
          preserveChanges: true,
        }),
      /已发生变化/
    );

    // 4. Dirty worktree (modified tracked file + untracked local file) on server WITHOUT git user.name/email:
    // Rollback to v1 automatically stashes, resets to v1, and cleanly pops both tracked & untracked changes!
    await writeFile(path.join(serverRepo, 'config.ts'), 'export const port = 8080; // server override\n');
    await writeFile(path.join(serverRepo, 'local-ops.txt'), 'keep me on server\n');

    const dirtySnap = await paneGit.request({ kind: 'inspect', cwd: serverRepo });
    assert.equal(dirtySnap.kind, 'repository');
    assert.equal(dirtySnap.dirtyCount, 2);
    assert.equal(dirtySnap.untrackedCount, 1);

    const rolled = await paneGit.request({
      kind: 'rollback',
      repoRoot: serverRepo,
      expectedHead: v4Sha,
      targetSha: v1Sha,
      preserveChanges: true,
    });
    assert.equal(rolled.kind, 'rolledBack');
    assert.equal(rolled.targetSha, v1Sha);
    assert.equal(rolled.stashOutcome, 'restored');

    assert.equal(git(serverRepo, ['rev-parse', 'HEAD'], ceilingEnv), v1Sha);
    assert.equal(await readFile(path.join(serverRepo, 'app.ts'), 'utf8'), 'export const version = 1;\n');
    assert.equal(
      await readFile(path.join(serverRepo, 'config.ts'), 'utf8'),
      'export const port = 8080; // server override\n'
    );
    assert.equal(await readFile(path.join(serverRepo, 'local-ops.txt'), 'utf8'), 'keep me on server\n');
    assert.equal(git(serverRepo, ['stash', 'list'], ceilingEnv), '', 'temporary stash should be dropped after clean restore');

    // 5. Conflicting local modification: must NOT leave <<<<<<< conflict markers in server worktree,
    // and must keep user changes safely in stash@{0}!
    git(serverRepo, ['checkout', '--', 'config.ts'], ceilingEnv);
    await rm(path.join(serverRepo, 'local-ops.txt'));
    git(serverRepo, ['pull', '--ff-only'], ceilingEnv);
    assert.equal(git(serverRepo, ['rev-parse', 'HEAD'], ceilingEnv), v4Sha);

    // Modify app.ts (which also changed between v1 and v4 on the exact same line!) + an untracked file
    await writeFile(path.join(serverRepo, 'app.ts'), 'export const version = 999; // hotfix on server\n');
    await writeFile(path.join(serverRepo, 'extra-note.txt'), 'saved in stash too\n');

    const conflictRollback = await paneGit.request({
      kind: 'rollback',
      repoRoot: serverRepo,
      expectedHead: v4Sha,
      targetSha: v1Sha,
      preserveChanges: true,
    });
    assert.equal(conflictRollback.kind, 'rolledBack');
    assert.equal(conflictRollback.targetSha, v1Sha);
    assert.equal(conflictRollback.stashOutcome, 'kept_in_stash');
    assert.equal(conflictRollback.stashRef, 'stash@{0}');

    const appContentAfter = await readFile(path.join(serverRepo, 'app.ts'), 'utf8');
    assert.equal(appContentAfter, 'export const version = 1;\n', 'worktree must match clean v1 without conflict markers');
    assert.ok(!appContentAfter.includes('<<<<<<<'));
    assert.equal(existsSync(path.join(serverRepo, 'extra-note.txt')), false, 'partial untracked restore must be cleaned so stash@{0} remains whole');
    assert.equal(git(serverRepo, ['status', '--porcelain'], ceilingEnv), '', 'worktree and index must be 100% clean');
    assert.match(git(serverRepo, ['stash', 'list'], ceilingEnv), /reipanel-rollback-to-/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PaneGit rollback preserves index-only changes (#1) and protects ignored local config files from overwrite or clean deletion (#2)', async () => {
  const base = path.resolve('.cache/terminal-git-tests');
  await mkdir(base, { recursive: true });
  const root = await realpath(await mkdtemp(path.join(base, 'safety-')));
  try {
    const repo = path.join(root, 'repo');
    await mkdir(repo, { recursive: true });
    const ceilingEnv = { HOME: root, GIT_CEILING_DIRECTORIES: root };

    git(root, ['init', '-b', 'main', repo], ceilingEnv);

    // v1 tracks local.env (before it was moved to .gitignore) and has base app.ts
    await writeFile(path.join(repo, 'app.ts'), 'line1\nline2\n');
    await writeFile(path.join(repo, 'local.env'), 'DB=old-tracked-value\n');
    git(repo, ['add', '.'], ceilingEnv);
    git(repo, ['commit', '-m', 'v1 tracked local.env'], { ...ceilingEnv, ...authorEnv });
    const v1 = git(repo, ['rev-parse', 'HEAD'], ceilingEnv);

    // v2 untracks local.env and adds local.env to .gitignore (without private.conf yet)
    git(repo, ['rm', '--cached', 'local.env'], ceilingEnv);
    await writeFile(path.join(repo, '.gitignore'), 'local.env\n');
    await writeFile(path.join(repo, 'app.ts'), 'line1\nline2-v2\n');
    git(repo, ['add', '.gitignore', 'app.ts'], ceilingEnv);
    git(repo, ['commit', '-m', 'v2 ignore local.env'], { ...ceilingEnv, ...authorEnv });
    const v2 = git(repo, ['rev-parse', 'HEAD'], ceilingEnv);

    // v3 adds private.conf to .gitignore and updates app.ts
    await writeFile(path.join(repo, '.gitignore'), 'local.env\nprivate.conf\n');
    await writeFile(path.join(repo, 'app.ts'), 'line1\nline2-v3\n');
    git(repo, ['add', '.gitignore', 'app.ts'], ceilingEnv);
    git(repo, ['commit', '-m', 'v3 ignore private.conf'], { ...ceilingEnv, ...authorEnv });
    const v3 = git(repo, ['rev-parse', 'HEAD'], ceilingEnv);

    // Put real production secrets in ignored files on disk
    await writeFile(path.join(repo, 'local.env'), 'DB=REAL_PROD_SECRET\n');
    await writeFile(path.join(repo, 'private.conf'), 'KEY=KEEP_ALIVE\n');

    const remote = makeShRemote({
      HOME: root,
      PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CEILING_DIRECTORIES: root,
    });
    const paneGit = new PaneGit(remote);

    // #2a: Rolling back from v3 to v1 must BLOCK because v1 tracks `local.env` which is currently ignored on disk!
    await assert.rejects(
      () =>
        paneGit.request({
          kind: 'rollback',
          repoRoot: repo,
          expectedHead: v3,
          targetSha: v1,
          preserveChanges: true,
        }),
      /local\.env/
    );
    assert.equal(await readFile(path.join(repo, 'local.env'), 'utf8'), 'DB=REAL_PROD_SECRET\n');

    // #2b: Rolling back from v3 to v2 with a conflicting edit on app.ts + an untracked temp.txt:
    // v2's .gitignore does NOT ignore `private.conf`, yet conflict cleanup must ONLY clean `temp.txt`, NEVER `private.conf`!
    await writeFile(path.join(repo, 'app.ts'), 'line1\nline2-server-conflict\n');
    await writeFile(path.join(repo, 'temp-untracked.txt'), 'stash me\n');
    const conflictRes = await paneGit.request({
      kind: 'rollback',
      repoRoot: repo,
      expectedHead: v3,
      targetSha: v2,
      preserveChanges: true,
    });
    assert.equal(conflictRes.kind, 'rolledBack');
    assert.equal(conflictRes.stashOutcome, 'kept_in_stash');
    assert.equal(
      await readFile(path.join(repo, 'private.conf'), 'utf8'),
      'KEY=KEEP_ALIVE\n',
      '#2b: ignored private.conf must survive conflict cleanup even when target .gitignore lacks it'
    );
    assert.equal(existsSync(path.join(repo, 'temp-untracked.txt')), false);
    git(repo, ['stash', 'drop', 'stash@{0}'], ceilingEnv);
    await rm(path.join(repo, 'private.conf'));

    // #1: Index-only modification where `stash apply --index` fails (because target v2 conflicts with staged index),
    // while worktree matches v3 HEAD so plain `stash apply` would falsely succeed with 0 diff and drop the stash!
    git(repo, ['reset', '--hard', v3], ceilingEnv);
    await writeFile(path.join(repo, 'app.ts'), 'line1\nline2-staged-unique\n');
    git(repo, ['add', 'app.ts'], ceilingEnv);
    // Revert working tree back to v3 HEAD, leaving unique content ONLY in the index!
    await writeFile(path.join(repo, 'app.ts'), 'line1\nline2-v3\n');

    const indexOnlyRes = await paneGit.request({
      kind: 'rollback',
      repoRoot: repo,
      expectedHead: v3,
      targetSha: v2,
      preserveChanges: true,
    });
    assert.equal(indexOnlyRes.kind, 'rolledBack');
    assert.equal(
      indexOnlyRes.stashOutcome,
      'kept_in_stash',
      '#1: when --index restore fails, stash must NOT be dropped via plain apply fallback'
    );
    assert.match(git(repo, ['stash', 'list'], ceilingEnv), /reipanel-rollback-to-/);
    assert.match(git(repo, ['show', 'stash@{0}^2:app.ts'], ceilingEnv), /line2-staged-unique/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rollback protects ignored children only where a target file replaces their directory', async () => {
  const repo = await mkdtemp(path.join(tmpdir(), 'rei-rollback-paths-'));
  try {
    git(repo, ['init', '-b', 'main']);
    await mkdir(path.join(repo, 'build'));
    await writeFile(path.join(repo, 'config'), 'previous layout');
    await writeFile(path.join(repo, 'build/asset.bin'), 'tracked asset');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'old layout'], authorEnv);
    const targetSha = git(repo, ['rev-parse', 'HEAD']);

    git(repo, ['rm', 'config', 'build/asset.bin']);
    await mkdir(path.join(repo, 'config'));
    await writeFile(path.join(repo, 'config/default'), 'tracked defaults');
    await writeFile(path.join(repo, '.gitignore'), 'config/*.env\nbuild/\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'directory layout'], authorEnv);
    const expectedHead = git(repo, ['rev-parse', 'HEAD']);
    await mkdir(path.join(repo, 'build'), { recursive: true });
    const overlapping = path.join(repo, 'config/local.env');
    const sibling = path.join(repo, 'build/local.env');
    await writeFile(overlapping, 'config settings');
    await writeFile(sibling, 'build settings');
    const pane = new PaneGit(makeShRemote({ PATH: '/usr/bin:/bin', HOME: repo }));
    const rollback = () => pane.request({ kind: 'rollback', repoRoot: repo, expectedHead, targetSha, preserveChanges: true });

    await assert.rejects(rollback, /config\/local\.env/);
    assert.equal(git(repo, ['rev-parse', 'HEAD']), expectedHead);
    assert.equal(git(repo, ['stash', 'list']), '');
    assert.equal(await readFile(overlapping, 'utf8'), 'config settings');
    await rm(overlapping);
    assert.equal((await rollback()).kind, 'rolledBack');
    assert.equal(git(repo, ['rev-parse', 'HEAD']), targetSha);
    assert.equal(await readFile(sibling, 'utf8'), 'build settings');
    assert.equal(await readFile(path.join(repo, 'build/asset.bin'), 'utf8'), 'tracked asset');

    // HEAD tracks config, but an unstaged local directory now occupies it. Even
    // when the target uses a directory too, stash push first restores HEAD.
    await rm(path.join(repo, 'config'));
    await mkdir(path.join(repo, 'config'));
    await writeFile(path.join(repo, '.git/info/exclude'), '*.env\n');
    await writeFile(overlapping, 'unstaged config settings');
    await assert.rejects(
      pane.request({ kind: 'rollback', repoRoot: repo, expectedHead: targetSha, targetSha: expectedHead, preserveChanges: true }),
      /config\/local\.env/,
    );
    assert.equal(git(repo, ['rev-parse', 'HEAD']), targetSha);
    assert.equal(git(repo, ['stash', 'list']), '');
    assert.equal(await readFile(overlapping, 'utf8'), 'unstaged config settings');
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
