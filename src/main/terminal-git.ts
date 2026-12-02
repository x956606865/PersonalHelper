import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  terminalGitRequestSchema,
  type StashRollbackOutcome,
  type TerminalGitCommit,
  type TerminalGitPreviousTarget,
  type TerminalGitRequest,
  type TerminalGitView,
} from '../contracts/terminal-git';
import { localToolEnvironment } from './terminal-agent-tools';
import type { RemoteShell } from './terminal-remote-shell';

const run = promisify(execFile);

const inspectScript = [
  'set -eu',
  'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"',
  'export PATH LC_ALL=C GIT_TERMINAL_PROMPT=0',
  'dir=$1',
  'session_dir=$2',
  'if [ -z "$dir" ] && [ -n "$session_dir" ] && [ -r "$session_dir/session.pid" ]; then',
  '  spid=$(cat "$session_dir/session.pid" 2>/dev/null) || spid=""',
  '  case "$spid" in ""|*[!0-9]*) ;; *)',
  '    if [ -d "/proc/$spid/cwd" ]; then',
  '      dir=$(readlink "/proc/$spid/cwd" 2>/dev/null || (cd -P "/proc/$spid/cwd" 2>/dev/null && pwd -P)) || dir=""',
  '    elif command -v lsof >/dev/null 2>&1; then',
  '      dir=$(lsof -a -p "$spid" -d cwd -Fn 2>/dev/null | sed -n "s/^n//p" | head -n 1) || dir=""',
  '    fi;;',
  '  esac',
  'fi',
  'if [ -z "$dir" ]; then dir=$PWD; fi',
  'if [ ! -d "$dir" ]; then printf "missingDirectory\\0%s" "$dir"; exit 0; fi',
  'if ! cd -P -- "$dir" 2>/dev/null; then printf "missingDirectory\\0%s" "$dir"; exit 0; fi',
  'resolved_cwd=$(pwd -P)',
  'if ! command -v git >/dev/null 2>&1; then printf "missingGit\\0%s" "$resolved_cwd"; exit 0; fi',
  'if ! top=$(git rev-parse --show-toplevel 2>/dev/null); then printf "notRepository\\0%s" "$resolved_cwd"; exit 0; fi',
  'cd -P -- "$top"',
  'repo_root=$(pwd -P)',
  'detached=false',
  'if ! branch=$(git symbolic-ref -q --short HEAD 2>/dev/null); then',
  '  branch="游离 HEAD"',
  '  detached=true',
  'fi',
  'if ! head_sha=$(git rev-parse --verify HEAD 2>/dev/null); then',
  '  printf "emptyRepository\\0%s\\0%s" "$repo_root" "$branch"',
  '  exit 0',
  'fi',
  'git_dir=$(git rev-parse --git-dir 2>/dev/null || printf ".git")',
  'op_state=""',
  'if [ -e "$git_dir/MERGE_HEAD" ]; then op_state="合并未完成"',
  'elif [ -e "$git_dir/REBASE_HEAD" ] || [ -d "$git_dir/rebase-merge" ] || [ -d "$git_dir/rebase-apply" ]; then op_state="变基未完成"',
  'elif [ -e "$git_dir/CHERRY_PICK_HEAD" ]; then op_state="摘取未完成"',
  'elif [ -e "$git_dir/REVERT_HEAD" ]; then op_state="反转未完成"; fi',
  'head_meta=$(git log -1 --format="%H%x09%h%x09%ct%x09%s" HEAD)',
  'status_lines=$(git status --porcelain --untracked-files=normal 2>/dev/null || true)',
  'orig_meta=""',
  'if orig_sha=$(git rev-parse --verify "ORIG_HEAD^{commit}" 2>/dev/null); then',
  '  orig_meta=$(git log -1 --format="%H%x09%h%x09%ct%x09%s" "$orig_sha" 2>/dev/null || true)',
  'fi',
  'reflog_lines=$(git log -g -n 25 --format="%H%x09%h%x09%ct%x09%gd%x09%gs%x09%s" HEAD 2>/dev/null || true)',
  'prev_sha=$(printf "%s\\n" "$reflog_lines" | awk -F "\\t" -v h="$head_sha" "NF>=1 && \\$1!=h {print \\$1; exit}")',
  'if [ -z "$prev_sha" ] && [ -n "$orig_meta" ]; then',
  '  cand=$(printf "%s" "$orig_meta" | cut -f1)',
  '  if [ "$cand" != "$head_sha" ]; then prev_sha=$cand; fi',
  'fi',
  'counts=""',
  'if [ -n "$prev_sha" ]; then',
  '  counts=$(git rev-list --left-right --count "$prev_sha...$head_sha" 2>/dev/null || true)',
  'fi',
  'commit_lines=$(git log -n 25 --format="%H%x09%h%x09%ct%x09%s" HEAD 2>/dev/null || true)',
  'printf "repository\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s" "$repo_root" "$resolved_cwd" "$branch" "$detached" "$op_state" "$head_meta" "$status_lines" "$orig_meta" "$counts" "$reflog_lines" "$commit_lines"',
].join('\n');

const rollbackScript = [
  'set -eu',
  'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"',
  'export PATH LC_ALL=C GIT_TERMINAL_PROMPT=0',
  'repo_root=$1',
  'expected_head=$2',
  'target_sha=$3',
  'preserve=$4',
  '[ -d "$repo_root" ] || { echo "仓库目录不存在。" >&2; exit 1; }',
  'cd -P -- "$repo_root"',
  'top=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "目标目录不是有效的 Git 仓库。" >&2; exit 1; }',
  'cd -P -- "$top"',
  'git_dir=$(git rev-parse --git-dir)',
  'if [ -e "$git_dir/MERGE_HEAD" ] || [ -e "$git_dir/REBASE_HEAD" ] || [ -d "$git_dir/rebase-merge" ] || [ -d "$git_dir/rebase-apply" ] || [ -e "$git_dir/CHERRY_PICK_HEAD" ] || [ -e "$git_dir/REVERT_HEAD" ]; then',
  '  echo "当前仓库存在未完成的合并、变基或摘取操作，请先处理后再回退。" >&2',
  '  exit 1',
  'fi',
  'current_head=$(git rev-parse --verify HEAD 2>/dev/null) || { echo "无法读取当前 HEAD 指向。" >&2; exit 1; }',
  'if [ "$current_head" != "$expected_head" ]; then',
  '  echo "当前仓库提交已发生变化，请刷新面板确认后再回退。" >&2',
  '  exit 1',
  'fi',
  'resolved_target=$(git rev-parse --verify "$target_sha^{commit}" 2>/dev/null) || { echo "目标提交不存在或无法解析。" >&2; exit 1; }',
  'short_target=$(git rev-parse --short "$resolved_target")',
  'dirty=$(git status --porcelain --untracked-files=normal)',
  // reset writes the target tree; stash push also checks out HEAD before the reset.
  // Compare each tree to the working directory, including unstaged file-to-directory changes.
  // Keep pathnames NUL-delimited through xargs (the remote shell may be POSIX sh).
  'paths=$(mktemp)',
  "trap 'rm -f -- \"$paths\"' 0",
  'git diff-index --no-renames --diff-filter=D --name-only -z "$resolved_target" -- > "$paths"',
  'if [ "$preserve" = true ] && [ -n "$dirty" ]; then',
  '  git diff-index --no-renames --diff-filter=D --name-only -z HEAD -- >> "$paths"',
  'fi',
  "xargs -0 sh -ec '",
  '  for target do',
  '    existing=$target',
  '    prefix=',
  '    rest=$target',
  '    while [ "$rest" != "${rest#*/}" ]; do',
  '      prefix=$prefix${rest%%/*}',
  '      if [ -L "$prefix" ] || [ ! -d "$prefix" ]; then existing=$prefix; break; fi',
  '      prefix=$prefix/',
  '      rest=${rest#*/}',
  '    done',
  '    if [ ! -e "$existing" ] && [ ! -L "$existing" ]; then continue; fi',
  '    ignored=$(git --literal-pathspecs -c core.quotepath=false ls-files --others --ignored --exclude-standard -- "$existing")',
  '    if [ -n "$ignored" ]; then',
  '      printf "回退会覆盖本地忽略文件（%s），已中止回退。\\n" "$ignored" >&2',
  '      exit 1',
  '    fi',
  '  done',
  "' -- < \"$paths\"",
  'stash_outcome=none',
  'stash_ref=""',
  'if [ -n "$dirty" ]; then',
  '  if [ "$preserve" = true ]; then',
  '    has_staged=false',
  '    if ! git diff --cached --quiet; then',
  '      has_staged=true',
  '    fi',
  '    before_stash=$(git rev-parse --verify refs/stash 2>/dev/null || true)',
  '    stash_msg="reipanel-rollback-to-$short_target"',
  '    if git var GIT_COMMITTER_IDENT >/dev/null 2>&1; then',
  '      git stash push -u -q -m "$stash_msg"',
  '    else',
  '      git -c user.name="reiPanel" -c user.email="reipanel@localhost" stash push -u -q -m "$stash_msg"',
  '    fi',
  '    after_stash=$(git rev-parse --verify refs/stash 2>/dev/null || true)',
  '    if [ -z "$after_stash" ] || [ "$after_stash" = "$before_stash" ]; then',
  '      echo "未能暂存本地未提交修改，已中止回退以保护工作区。" >&2',
  '      exit 1',
  '    fi',
  '    git reset --hard -q "$resolved_target"',
  '    apply_ok=false',
  '    if [ "$has_staged" = true ]; then',
  '      git stash apply --index -q "$after_stash" >/dev/null 2>&1 && apply_ok=true',
  '    else',
  '      { git stash apply --index -q "$after_stash" >/dev/null 2>&1 || git stash apply -q "$after_stash" >/dev/null 2>&1; } && apply_ok=true',
  '    fi',
  '    if [ "$apply_ok" = true ]; then',
  '      if [ "$(git rev-parse --verify "stash@{0}" 2>/dev/null || true)" = "$after_stash" ]; then',
  '        git stash drop -q "stash@{0}" >/dev/null 2>&1 || true',
  '      fi',
  '      stash_outcome=restored',
  '    else',
  '      git reset --hard -q "$resolved_target"',
  '      stash_added=$(',
  '        {',
  '          if git rev-parse --verify "$after_stash^3^{tree}" >/dev/null 2>&1; then',
  '            git -c core.quotepath=false ls-tree -r --name-only "$after_stash^3"',
  '          fi',
  '          git -c core.quotepath=false diff-tree -r --diff-filter=A --name-only "$after_stash^1" "$after_stash" 2>/dev/null || true',
  '          git -c core.quotepath=false diff-tree -r --diff-filter=A --name-only "$after_stash^1" "$after_stash^2" 2>/dev/null || true',
  '        } | sort -u',
  '      )',
  '      if [ -n "$stash_added" ]; then',
  '        while IFS= read -r p; do',
  '          [ -n "$p" ] || continue',
  '          if ! git cat-file -e "$resolved_target:$p" 2>/dev/null; then',
  '            rm -f -- "$p" 2>/dev/null || true',
  '            case "$p" in',
  '              */*) rmdir -p "${p%/*}" 2>/dev/null || true ;;',
  '            esac',
  '          fi',
  '        done <<EOF',
  '$stash_added',
  'EOF',
  '      fi',
  '      stash_outcome=kept_in_stash',
  '      stash_ref="stash@{0}"',
  '    fi',
  '  else',
  '    git reset --hard -q "$resolved_target"',
  '    stash_outcome=discarded',
  '  fi',
  'else',
  '  git reset --hard -q "$resolved_target"',
  'fi',
  'printf "rolledBack\\0%s\\0%s\\0%s\\0%s" "$resolved_target" "$short_target" "$stash_outcome" "$stash_ref"',
].join('\n');

function compactReflogReason(reason: string): string {
  return reason.replace(/\b([0-9a-f]{7})[0-9a-f]{33}\b/gi, '$1');
}

function parseCommitLine(line: string): TerminalGitCommit | undefined {
  const parts = line.split('\t');
  if (parts.length < 4) return undefined;
  const [sha, shortSha, tsRaw, ...rest] = parts;
  if (!sha || !shortSha) return undefined;
  const timestamp = Number(tsRaw) || 0;
  if (parts.length >= 6) {
    const [selector, reason, ...subjectParts] = rest;
    return {
      sha,
      shortSha,
      timestamp,
      selector: selector || undefined,
      reason: reason ? compactReflogReason(reason) : undefined,
      subject: subjectParts.join('\t') || '（无提交说明）',
    };
  }
  return {
    sha,
    shortSha,
    timestamp,
    subject: rest.join('\t') || '（无提交说明）',
  };
}

function parseCounts(raw: string): { ahead: number; behind: number } {
  const [left, right] = raw.trim().split(/\s+/);
  const ahead = Number(left);
  const behind = Number(right);
  return {
    ahead: Number.isFinite(ahead) && ahead >= 0 ? ahead : 0,
    behind: Number.isFinite(behind) && behind >= 0 ? behind : 0,
  };
}

function derivePreviousTarget(
  head: TerminalGitCommit,
  reflog: TerminalGitCommit[],
  origCommit: TerminalGitCommit | undefined,
  countsRaw: string
): TerminalGitPreviousTarget | undefined {
  const { ahead, behind } = parseCounts(countsRaw);
  const idx = reflog.findIndex(item => item.sha !== head.sha);
  if (idx >= 0) {
    const target = reflog[idx]!;
    const mover = idx > 0 ? reflog[idx - 1] : reflog[0];
    return {
      commit: target,
      triggerAction: mover?.reason || 'HEAD 变动',
      commitsBehind: behind,
      commitsAhead: ahead,
    };
  }
  if (origCommit && origCommit.sha !== head.sha) {
    return {
      commit: { ...origCommit, selector: 'ORIG_HEAD' },
      triggerAction: 'ORIG_HEAD',
      commitsBehind: behind,
      commitsAhead: ahead,
    };
  }
  return undefined;
}

export class PaneGit {
  constructor(
    private readonly remote?: RemoteShell,
    private readonly localCwd?: () => string | undefined
  ) {}

  private async execScript(script: string, argv: string[], timeout = 20000): Promise<string> {
    try {
      if (this.remote && typeof this.remote.execPersistent === 'function') {
        const { stdout } = await this.remote.execPersistent(script, argv, { timeout });
        return stdout;
      }
      const { stdout } = await run(
        this.remote?.binary ?? '/bin/sh',
        this.remote ? this.remote.transferArgs(script, argv) : ['-c', script, '--', ...argv],
        {
          env: this.remote?.env ?? (await localToolEnvironment()),
          timeout,
          maxBuffer: 2 * 1024 * 1024,
        }
      );
      return stdout;
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim().slice(0, 400);
      throw new Error(stderr || 'Git 操作失败，请检查仓库路径与主机连接。');
    }
  }

  async request(input: TerminalGitRequest): Promise<TerminalGitView> {
    const req = terminalGitRequestSchema.parse(input);
    if (req.kind === 'inspect') {
      const fallbackCwd = req.cwd ?? (this.remote ? '' : this.localCwd?.() ?? '');
      const sessionDir = this.remote ? (this.remote.sessionDir ?? '') : '';
      const stdout = await this.execScript(inspectScript, [fallbackCwd, sessionDir]);
      const fields = stdout.split('\0');
      const kind = fields[0];
      if (kind === 'missingGit' || kind === 'missingDirectory' || kind === 'notRepository') {
        return { kind, cwd: fields[1] || fallbackCwd || '/' };
      }
      if (kind === 'emptyRepository') {
        return { kind: 'emptyRepository', repoRoot: fields[1] || '/', branch: fields[2] || 'main' };
      }
      if (kind !== 'repository' || fields.length < 12) {
        throw new Error('无法解析目标主机的 Git 仓库状态。');
      }
      const [
        ,
        repoRoot,
        cwd,
        branch,
        detachedRaw,
        opState,
        headRaw,
        statusRaw,
        origRaw,
        countsRaw,
        reflogRaw,
        commitsRaw,
      ] = fields;

      const head = parseCommitLine(headRaw ?? '');
      if (!head || !repoRoot || !cwd) {
        throw new Error('无法解析当前 HEAD 提交信息。');
      }

      const statusRows = (statusRaw ?? '').split('\n').filter(Boolean);
      let untrackedCount = 0;
      const dirtyFiles: string[] = [];
      for (const row of statusRows) {
        if (row.startsWith('?? ')) untrackedCount++;
        if (dirtyFiles.length < 8) dirtyFiles.push(row.slice(3).trim());
      }

      const rawReflog = (reflogRaw ?? '')
        .split('\n')
        .filter(Boolean)
        .map(parseCommitLine)
        .filter((item): item is TerminalGitCommit => Boolean(item));

      // Collapse consecutive identical SHAs in reflog display while keeping the earliest mover context.
      const dedupReflog: TerminalGitCommit[] = [];
      for (const item of rawReflog) {
        if (dedupReflog.at(-1)?.sha === item.sha) continue;
        dedupReflog.push(item);
      }

      const commits = (commitsRaw ?? '')
        .split('\n')
        .filter(Boolean)
        .map(parseCommitLine)
        .filter((item): item is TerminalGitCommit => Boolean(item));

      const origCommit = origRaw ? parseCommitLine(origRaw) : undefined;
      const previousTarget = derivePreviousTarget(head, rawReflog, origCommit, countsRaw ?? '');

      return {
        kind: 'repository',
        repoRoot,
        cwd,
        branch: branch || 'HEAD',
        detached: detachedRaw === 'true',
        operationState: opState || undefined,
        head,
        dirtyCount: statusRows.length,
        untrackedCount,
        dirtyFiles,
        previousTarget,
        reflog: dedupReflog,
        commits,
      };
    }

    const stdout = await this.execScript(
      rollbackScript,
      [req.repoRoot, req.expectedHead, req.targetSha, req.preserveChanges ? 'true' : 'false'],
      30000
    );
    const [tag, targetSha, shortSha, outcomeRaw, stashRef] = stdout.split('\0');
    if (tag !== 'rolledBack' || !targetSha || !shortSha) {
      throw new Error('未能确认 Git 回退结果，请刷新面板核对。');
    }
    const validOutcomes: StashRollbackOutcome[] = ['none', 'discarded', 'restored', 'kept_in_stash'];
    const stashOutcome = validOutcomes.find(item => item === outcomeRaw) ?? 'none';
    return {
      kind: 'rolledBack',
      targetSha,
      shortSha,
      stashOutcome,
      stashRef: stashRef || undefined,
    };
  }
}
