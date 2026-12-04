// Publish a version from the exact source commit already on origin.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const output = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const repo = 'x956606865/PersonalHelper';
const tag = 'v' + pkg.version;
const commit = output('git', ['rev-parse', 'HEAD']);
if (process.env.GITHUB_ACTIONS !== 'true') {
  const branch = output('git', ['branch', '--show-current']);
  const remote = output('git', ['ls-remote', 'origin', 'refs/heads/' + branch]);
  if (!branch || remote.split(/\s+/)[0] !== commit) throw Error('请先把当前提交推送到 origin，再启动云端构建。');
  run('git', ['push', 'origin', 'HEAD:refs/heads/release/mac']);
  console.log('查看 macOS 构建与发布：https://github.com/' + repo + '/actions/workflows/release-mac.yml');
  process.exit(0);
}
if (process.env.GITHUB_SHA !== commit || process.env.GITHUB_REPOSITORY !== repo ||
    !['refs/heads/release/mac', 'refs/tags/' + tag].includes(process.env.GITHUB_REF))
  throw Error('发布来源与仓库、版本号或提交不匹配。');
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('请在 Apple 芯片 macOS runner 上构建。');
const changes = output('git', ['status', '--porcelain', '--', 'package.json', 'package-lock.json', 'src', 'scripts', 'build', 'LICENSE']);
if (changes) throw Error('打包输入存在未提交的改动。请先提交再发布。');
const existingTag = output('git', ['ls-remote', '--tags', 'origin', 'refs/tags/' + tag]);
const releases = JSON.parse(output('gh', ['release', 'list', '-R', repo, '--limit', '100', '--json', 'tagName,isDraft']));
const existing = releases.some(r => r.tagName === tag)
  ? JSON.parse(output('gh', ['release','view',tag,'-R',repo,'--json','isDraft,targetCommitish'])) : undefined;
if ((existing && (!existing.isDraft || existing.targetCommitish !== commit)) || (existingTag && existingTag.split(/\s+/)[0] !== commit))
  throw Error('该版本已发布或对应其他提交，请更新 package.json 和锁文件中的版本号。');

run('npm', ['run', 'package']);
run('npm', ['run', 'test:packaged']);
run(process.execPath, ['scripts/desktop-smoke.mjs', '--packaged']);
const file = 'ReiPanel-macOS-arm64.dmg';
const releaseDir = path.resolve('out', 'releases', tag);
await mkdir(releaseDir, {recursive:true});
const dmg = path.join(releaseDir, file);
const source = path.resolve('out', pkg.productName + '-darwin-arm64', pkg.productName + '.app');
const staging = await mkdtemp(path.join(os.tmpdir(), 'rei-release-'));
try {
  run('ditto', [source, path.join(staging, pkg.productName + '.app')]);
  await symlink('/Applications', path.join(staging, 'Applications'));
  run('hdiutil', ['create', '-ov', '-format', 'UDZO', '-fs', 'HFS+', '-volname', pkg.productName, '-srcfolder', staging, dmg]);
} finally { await rm(staging, {recursive:true, force:true}); }
run('hdiutil', ['verify', dmg]);
const hash = createHash('sha256');
for await (const chunk of createReadStream(dmg)) hash.update(chunk);
const digest = hash.digest('hex');
await writeFile(dmg + '.sha256', digest + '  ' + file + '\n');
const notes = path.join(releaseDir, 'notes.md');
await writeFile(notes, [
  '适用于 Apple 芯片 Mac，macOS 13 或更高版本。打开 DMG，将「Rei 工作台」拖入「应用程序」。',
  '', '本版采用临时签名，尚未经过 Apple 公证。', '', 'SHA-256：`' + digest + '`', '',
  '[产品官网](https://x956606865.github.io/PersonalHelper/)', ''
].join('\n'));
if (!existing) run('gh', ['release','create',tag,'-R',repo,'--draft','--target',commit,'--title',pkg.productName+' '+tag,'--notes-file',notes]);
else run('gh', ['release','edit',tag,'-R',repo,'--notes-file',notes]);
run('gh', ['release','upload',tag,dmg,dmg+'.sha256','-R',repo,'--clobber']);
const assets = JSON.parse(output('gh', ['release','view',tag,'-R',repo,'--json','assets'])).assets;
if (assets.find(a => a.name === file)?.digest !== 'sha256:' + digest || !assets.some(a=>a.name === file+'.sha256'))
  throw Error('远端资产校验失败，Release 仍为草稿。');
run('gh', ['release','edit',tag,'-R',repo,'--draft=false','--latest']);
