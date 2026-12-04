// gh-pages contains only the committed website tree.
import { execFileSync } from 'node:child_process';
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
if (git('status','--porcelain','--','website')) throw Error('请先提交官网文件，再发布该版本。');
const tree = git('rev-parse','HEAD:website');
const ref = 'refs/heads/gh-pages';
const remote = git('ls-remote','origin',ref);
const parents = [];
if (remote) {
  git('fetch','--no-tags','origin',ref);
  const previous = git('rev-parse','FETCH_HEAD');
  if (git('rev-parse',previous+'^{tree}') === tree) { console.log('官网已是当前版本。'); process.exit(0); }
  parents.push('-p', previous);
}
const commit = git('commit-tree', tree, ...parents, '-m', '发布 Rei 工作台官网 '+git('rev-parse','--short','HEAD'));
execFileSync('git',['push','origin',commit+':'+ref],{stdio:'inherit'});
