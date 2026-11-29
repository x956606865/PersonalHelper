import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  addPathToIgnoreRules,
  compileLocalIgnoreRules,
  extractMentionedPathsFromGitMessage,
  filterLocallyIgnoredPaths,
  isPathLocallyIgnored,
  removePathFromIgnoreRules,
} from '../src/core/git-local-ignore';
import { GitLocalIgnoreStore } from '../src/main/git-local-ignore-store';

describe('Git M2 software-level Local Ignore matcher and userData store', () => {
  it('supports .gitignore-style globs, anchored paths, directories, comments and !negation rules', () => {
    const rules = [
      '# Local private scripts and configs',
      '*.local.sh',
      '!scripts/keep.local.sh',
      'docs/private/',
      '/config/dev-override.json',
      'packages/**/scratch?.md',
    ].join('\n');

    const matcher = compileLocalIgnoreRules(rules);
    assert.equal(isPathLocallyIgnored('run.local.sh', matcher), true);
    assert.equal(isPathLocallyIgnored('scripts/deploy.local.sh', matcher), true);
    assert.equal(isPathLocallyIgnored('scripts/keep.local.sh', matcher), false, 'negated pattern must un-ignore');
    assert.equal(isPathLocallyIgnored('docs/private/todo.md', matcher), true);
    assert.equal(isPathLocallyIgnored('docs/private/sub/secret.txt', matcher), true);
    assert.equal(isPathLocallyIgnored('docs/public/todo.md', matcher), false);
    assert.equal(isPathLocallyIgnored('config/dev-override.json', matcher), true);
    assert.equal(isPathLocallyIgnored('nested/config/dev-override.json', matcher), false, 'leading slash anchors at root');
    assert.equal(isPathLocallyIgnored('packages/core/scratch1.md', matcher), true);
    assert.equal(isPathLocallyIgnored('packages/a/b/scratchA.md', matcher), true);
    assert.equal(isPathLocallyIgnored('packages/a/b/scratch12.md', matcher), false);
  });

  it('adds and removes paths cleanly, appending !negation when a broader wildcard still covers the file', () => {
    let text = '# existing\n*.sh\n';
    // Already covered by *.sh -> addPathToIgnoreRules does not add redundant duplicate
    assert.equal(addPathToIgnoreRules(text, 'scripts/test.sh'), text);

    // Unignoring a file matched by `*.sh` appends `!scripts/test.sh`
    text = removePathFromIgnoreRules(text, 'scripts/test.sh');
    assert.equal(isPathLocallyIgnored('scripts/test.sh', compileLocalIgnoreRules(text)), false);
    assert.equal(isPathLocallyIgnored('scripts/other.sh', compileLocalIgnoreRules(text)), true);

    // Re-ignoring removes the `!scripts/test.sh` negation
    text = addPathToIgnoreRules(text, 'scripts/test.sh');
    assert.equal(isPathLocallyIgnored('scripts/test.sh', compileLocalIgnoreRules(text)), true);

    // Direct exact file add & remove
    let exact = addPathToIgnoreRules('', 'notes/my-todo.md');
    assert.deepEqual([...filterLocallyIgnoredPaths(['notes/my-todo.md', 'README.md'], exact)], ['notes/my-todo.md']);
    exact = removePathFromIgnoreRules(exact, 'notes/my-todo.md');
    assert.equal(isPathLocallyIgnored('notes/my-todo.md', compileLocalIgnoreRules(exact)), false);
  });

  it('extracts locally-ignored file paths mentioned in Git dirty/overwrite error messages', () => {
    const stderr = [
      'error: Your local changes to the following files would be overwritten by merge:',
      '\tconfig/local-env.json',
      '\tsrc/app.ts',
      'Please commit your changes or stash them before you merge.',
    ].join('\n');

    const hit = extractMentionedPathsFromGitMessage(stderr, ['config/local-env.json', 'scripts/dev.sh']);
    assert.deepEqual(hit, ['config/local-env.json']);
  });

  it('persists local ignore rules per repositoryId in GitLocalIgnoreStore without touching .git', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rei-local-ignore-'));
    try {
      const file = path.join(dir, 'git-local-ignore.json');
      const store = new GitLocalIgnoreStore(file);
      const repoA = '5ed00000-0000-4000-8000-000000000001';
      const repoB = '5ed00000-0000-4000-8000-000000000002';

      assert.equal(await store.get(repoA), '');
      await store.set(repoA, '*.local.sh\nconfig/dev.json');
      await store.set(repoB, 'notes/private/');

      const reopened = new GitLocalIgnoreStore(file);
      assert.equal(await reopened.get(repoA), '*.local.sh\nconfig/dev.json');
      assert.equal(await reopened.get(repoB), 'notes/private/');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('G22: addPathToIgnoreRules anchors root paths and escapes leading #/! and glob characters', () => {
    const hashRules = addPathToIgnoreRules('', '#local.env');
    const hashMatcher = compileLocalIgnoreRules(hashRules);
    assert.equal(isPathLocallyIgnored('#local.env', hashMatcher), true, '#local.env must not be treated as a comment');

    const rootRules = addPathToIgnoreRules('', 'notes.md');
    const rootMatcher = compileLocalIgnoreRules(rootRules);
    assert.equal(isPathLocallyIgnored('notes.md', rootMatcher), true);
    assert.equal(isPathLocallyIgnored('docs/notes.md', rootMatcher), false, 'ignoring root notes.md must not ignore subdirectory notes.md');

    const globRules = addPathToIgnoreRules('', 'src/[id]*.tsx');
    const globMatcher = compileLocalIgnoreRules(globRules);
    assert.equal(isPathLocallyIgnored('src/[id]*.tsx', globMatcher), true);
    assert.equal(isPathLocallyIgnored('src/i_anything.tsx', globMatcher), false, 'glob characters in file path must be escaped');

    const afterRemove = removePathFromIgnoreRules(hashRules, '#local.env');
    assert.equal(isPathLocallyIgnored('#local.env', compileLocalIgnoreRules(afterRemove)), false);
  });

  it('R3-P2-7: rejects unrepresentable newline filenames and preserves trailing-space rules across subsequent edits', () => {
    assert.throws(
      () => addPathToIgnoreRules('', 'bad\nname.txt'),
      /换行/,
      'POSIX filename containing newline cannot be represented in .gitignore line syntax and must be rejected',
    );

    let rules = addPathToIgnoreRules('', 'trailing ');
    assert.equal(isPathLocallyIgnored('trailing ', compileLocalIgnoreRules(rules)), true);
    assert.equal(isPathLocallyIgnored('trailing', compileLocalIgnoreRules(rules)), false);

    // Appending a second rule must NOT strip the escaped trailing space from `trailing\ `
    rules = addPathToIgnoreRules(rules, 'second.txt');
    const matcher = compileLocalIgnoreRules(rules);
    assert.equal(isPathLocallyIgnored('trailing ', matcher), true, 'trailing-space rule must survive subsequent rule additions');
    assert.equal(isPathLocallyIgnored('second.txt', matcher), true);
  });

  it('R4-#10 & #11: un-ignoring root file preserves unanchored basename rule for subdirectories, and trailing-TAB filename matches only exact TAB path', () => {
    // #10: Unanchored `.env.local` covers both root `.env.local` and `packages/app/.env.local`
    const startRules = '.env.local\n';
    const afterRootUnignore = removePathFromIgnoreRules(startRules, '.env.local');
    const m10 = compileLocalIgnoreRules(afterRootUnignore);
    assert.equal(isPathLocallyIgnored('.env.local', m10), false, '#10: root .env.local must be un-ignored');
    assert.equal(
      isPathLocallyIgnored('packages/app/.env.local', m10),
      true,
      '#10: subdirectory .env.local must stay ignored by original rule',
    );

    // #11: Filename ending with TAB (`report\t`) must never hide `report` (without TAB)
    let tabRules = addPathToIgnoreRules('', 'report\t');
    tabRules = addPathToIgnoreRules(tabRules, 'other.log');
    const m11 = compileLocalIgnoreRules(tabRules);
    assert.equal(isPathLocallyIgnored('report\t', m11), true, '#11: exact trailing-TAB filename must be ignored');
    assert.equal(isPathLocallyIgnored('report', m11), false, '#11: sibling filename without TAB must remain visible');
  });

  it('R5-#14: un-ignoring literal wildcard-named file `cache*.json` preserves shared wildcard rule `/cache*.json` for `cache2.json`', () => {
    const start = '/cache*.json\n';
    assert.equal(isPathLocallyIgnored('cache*.json', compileLocalIgnoreRules(start)), true);
    assert.equal(isPathLocallyIgnored('cache2.json', compileLocalIgnoreRules(start)), true);

    const next = removePathFromIgnoreRules(start, 'cache*.json');
    const matcher = compileLocalIgnoreRules(next);
    assert.equal(isPathLocallyIgnored('cache*.json', matcher), false, '#14: literal cache*.json must be un-ignored');
    assert.equal(isPathLocallyIgnored('cache2.json', matcher), true, '#14: cache2.json must stay ignored by /cache*.json');
  });

  it('R6-#8: matches bracket character classes `keys/[ab].local` and restricts `build/` to directories without matching regular file `build`', () => {
    const matcher = compileLocalIgnoreRules('keys/[ab].local\nbuild/\n[!0-9].tmp\n');
    assert.equal(isPathLocallyIgnored('keys/a.local', matcher), true, '#8: [ab] must match keys/a.local');
    assert.equal(isPathLocallyIgnored('keys/b.local', matcher), true, '#8: [ab] must match keys/b.local');
    assert.equal(isPathLocallyIgnored('keys/c.local', matcher), false, '#8: [ab] must not match keys/c.local');
    assert.equal(isPathLocallyIgnored('build', matcher), false, '#8: directory-only rule build/ must NOT match regular file build');
    assert.equal(isPathLocallyIgnored('src/build', matcher), false, '#8: directory-only rule build/ must NOT match regular file src/build');
    assert.equal(isPathLocallyIgnored('build/index.js', matcher), true, '#8: directory-only rule build/ must match files inside build/');
    assert.equal(isPathLocallyIgnored('src/build/out.js', matcher), true, '#8: unanchored build/ must match files inside src/build/');
    assert.equal(isPathLocallyIgnored('x.tmp', matcher), true, '#8: [!0-9].tmp must match x.tmp');
    assert.equal(isPathLocallyIgnored('5.tmp', matcher), false, '#8: [!0-9].tmp must not match 5.tmp');
  });

  it('R7-#9 & #10: enforces parent-directory exclusion over child `!negation` like native Git, supports explicit parent re-inclusion & UI un-ignore, and parses POSIX character classes `[[:digit:]]`', () => {
    // #9a: Excluded parent directory `private/` blocks child `!private/key.env` unless parent directory itself is re-included
    const blockedChild = compileLocalIgnoreRules('private/\n!private/key.env\n');
    assert.equal(
      isPathLocallyIgnored('private/key.env', blockedChild),
      true,
      '#9: !private/key.env must NOT override excluded parent directory private/',
    );

    // #9b: Explicit parent re-inclusion (`!private/` + `private/*` + `!private/key.env`) re-includes `private/key.env`
    const reincludedParent = compileLocalIgnoreRules('private/\n!private/\nprivate/*\n!private/key.env\n');
    assert.equal(isPathLocallyIgnored('private/key.env', reincludedParent), false, '#9: explicit parent re-inclusion allows child');
    assert.equal(isPathLocallyIgnored('private/other.env', reincludedParent), true, '#9: sibling inside private/* stays ignored');

    // #9c: UI right-click un-ignore (`removePathFromIgnoreRules`) on a child under `/private/` makes that child visible while keeping siblings ignored
    const afterUiUnignore = removePathFromIgnoreRules('/private/\n', 'private/key.env');
    const uiMatcher = compileLocalIgnoreRules(afterUiUnignore);
    assert.equal(isPathLocallyIgnored('private/key.env', uiMatcher), false, '#9: UI un-ignore must surface private/key.env');
    assert.equal(isPathLocallyIgnored('private/other.env', uiMatcher), true, '#9: sibling private/other.env must stay ignored');

    // #10: POSIX bracket character classes (`[[:digit:]]`, `[[:alpha:]]`, `[![:digit:]]`)
    const posixMatcher = compileLocalIgnoreRules('keys/[[:digit:]].local\nlogs/[![:digit:]].log\n');
    assert.equal(isPathLocallyIgnored('keys/7.local', posixMatcher), true, '#10: [[:digit:]] must match keys/7.local');
    assert.equal(isPathLocallyIgnored('keys/a.local', posixMatcher), false, '#10: [[:digit:]] must not match keys/a.local');
    assert.equal(isPathLocallyIgnored('logs/a.log', posixMatcher), true, '#10: [![:digit:]] must match logs/a.log');
    assert.equal(isPathLocallyIgnored('logs/3.log', posixMatcher), false, '#10: [![:digit:]] must not match logs/3.log');
  });

  it('R8-#9: respects repository `ignoreCase` (`core.ignorecase`) for case-variant paths like `Private/token.env` under `/private/`', () => {
    const ciMatcher = compileLocalIgnoreRules('/private/\n', { ignoreCase: true });
    const csMatcher = compileLocalIgnoreRules('/private/\n', { ignoreCase: false });

    assert.equal(isPathLocallyIgnored('Private/token.env', ciMatcher), true, '#9: ignoreCase=true must match Private/token.env');
    assert.equal(isPathLocallyIgnored('PRIVATE/Sub/Key.pem', ciMatcher), true, '#9: ignoreCase=true must match PRIVATE/Sub/Key.pem');
    assert.equal(isPathLocallyIgnored('Private/token.env', csMatcher), false, '#9: ignoreCase=false must NOT match Private/token.env');
    assert.equal(isPathLocallyIgnored('private/token.env', csMatcher), true, '#9: ignoreCase=false still matches exact case');

    const unignoredCi = removePathFromIgnoreRules('/private/\n', 'Private/token.env', { ignoreCase: true });
    const afterCi = compileLocalIgnoreRules(unignoredCi, { ignoreCase: true });
    assert.equal(isPathLocallyIgnored('Private/token.env', afterCi), false, '#9: UI un-ignore with ignoreCase=true surfaces Private/token.env');
    assert.equal(isPathLocallyIgnored('Private/other.env', afterCi), true, '#9: sibling Private/other.env stays ignored');
  });

  it('R9-#5: folds only ASCII letters under `ignoreCase: true` like Git wildmatch so `*.env` + `!Équipe.env` still ignores `équipe.env`', () => {
    const matcher = compileLocalIgnoreRules('*.env\n!Équipe.env\n/private/\n', { ignoreCase: true });
    assert.equal(
      isPathLocallyIgnored('équipe.env', matcher),
      true,
      '#5: non-ASCII `!Équipe.env` must NOT un-ignore lowercase `équipe.env` under Git ASCII-only ignorecase',
    );
    assert.equal(
      isPathLocallyIgnored('ÉQUIPE.ENV', matcher),
      false,
      '#5: exact `É` + ASCII uppercase `QUIPE.ENV` matches `!Équipe.env` under ASCII-only ignorecase',
    );
    assert.equal(isPathLocallyIgnored('Private/token.env', matcher), true, '#5: ASCII `/private/` still matches `Private/token.env`');
  });

  it('R10-#7: matches UTF-8 path bytes for `?` and `[...]` classes and restricts `**` cross-directory matching to slash boundaries like Git wildmatch', () => {
    const qMatcher = compileLocalIgnoreRules('*.env\n!?.env\n', { ignoreCase: true });
    assert.equal(isPathLocallyIgnored('a.env', qMatcher), false, 'ASCII 1-byte `a.env` un-ignored by `!?.env`');
    assert.equal(isPathLocallyIgnored('A.env', qMatcher), false, 'ASCII 1-byte `A.env` un-ignored by `!?.env`');
    assert.equal(isPathLocallyIgnored('é.env', qMatcher), true, '2-byte UTF-8 `é.env` stays ignored under `!?.env`');
    assert.equal(isPathLocallyIgnored('É.env', qMatcher), true, '2-byte UTF-8 `É.env` stays ignored under `!?.env`');

    const clsMatcher = compileLocalIgnoreRules('*.env\n![é].env\n', { ignoreCase: true });
    assert.equal(isPathLocallyIgnored('é.env', clsMatcher), true, '2-byte UTF-8 `é.env` stays ignored under byte-class `![é].env`');

    const subStarMatcher = compileLocalIgnoreRules('*.env\n!src/sub**/safe.env\n', { ignoreCase: true });
    assert.equal(isPathLocallyIgnored('src/sub1/safe.env', subStarMatcher), false, '`!src/sub**/safe.env` un-ignores single-segment `src/sub1/safe.env`');
    assert.equal(isPathLocallyIgnored('src/sub/a/safe.env', subStarMatcher), true, '`!src/sub**/safe.env` must NOT cross `/` into `src/sub/a/safe.env`');
  });
});
