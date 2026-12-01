import { useEffect, useRef, useState } from 'react';
import type { TerminalClient } from '../../contracts/terminal';
import type {
  StashRollbackOutcome,
  TerminalGitCommit,
  TerminalGitView,
} from '../../contracts/terminal-git';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';

const recentDirsStorageKey = 'reipanel.terminal.gitRecentDirs';
type HistoryTab = 'reflog' | 'commits';
type RepoView = Extract<TerminalGitView, { kind: 'repository' }>;

interface FeedbackBanner {
  tone: 'ok' | 'warn' | 'error';
  text: string;
}

function cleanError(error: unknown): string {
  return String(error).replace(/^Error: Error invoking remote method '[^']+': Error: /, '').replace(/^Error: /, '');
}

export function readRecentGitDirs(hostKey: string): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(recentDirsStorageKey) ?? '{}');
    if (!parsed || typeof parsed !== 'object') return [];
    const list = (parsed as Record<string, unknown>)[hostKey];
    if (!Array.isArray(list)) return [];
    return list.filter((item): item is string => typeof item === 'string' && item.startsWith('/')).slice(0, 6);
  } catch {
    return [];
  }
}

function saveRecentGitDir(hostKey: string, dir: string): string[] {
  const current = readRecentGitDirs(hostKey);
  const next = [dir, ...current.filter(item => item !== dir)].slice(0, 6);
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(recentDirsStorageKey) ?? '{}');
    const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    localStorage.setItem(recentDirsStorageKey, JSON.stringify({ ...map, [hostKey]: next }));
  } catch {
    /* Ignore storage quota issues. */
  }
  return next;
}

export function formatGitTime(timestampSeconds: number, nowMs = Date.now()): string {
  if (!timestampSeconds) return '';
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - timestampSeconds);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  const date = new Date(timestampSeconds * 1000);
  return date.toLocaleDateString('zh-CN');
}

function outcomeBanner(shortSha: string, outcome: StashRollbackOutcome, stashRef?: string): FeedbackBanner {
  if (outcome === 'kept_in_stash') {
    return {
      tone: 'warn',
      text: `代码已干净回退至 ${shortSha}；因本地未提交修改与目标版本存在冲突，未写入冲突标记，原修改已安全保留在 ${stashRef ?? 'stash@{0}'}。`,
    };
  }
  if (outcome === 'restored') {
    return {
      tone: 'ok',
      text: `已回退至 ${shortSha}，未提交的本地修改已自动无损恢复到工作区。`,
    };
  }
  if (outcome === 'discarded') {
    return {
      tone: 'ok',
      text: `已回退至 ${shortSha}，原已跟踪文件的未提交修改已重置。`,
    };
  }
  return {
    tone: 'ok',
    text: `已回退至提交 ${shortSha}。`,
  };
}

export interface TerminalGitPanelBodyProps {
  host: string;
  remote: boolean;
  view?: TerminalGitView;
  loading: boolean;
  banner?: FeedbackBanner;
  dirPickerOpen: boolean;
  dirDraft: string;
  recentDirs: string[];
  historyTab: HistoryTab;
  onToggleDirPicker: () => void;
  onDirDraftChange: (value: string) => void;
  onApplyDir: (dir: string) => void;
  onChooseLocalDir?: () => void;
  onRefresh: () => void;
  onClose: () => void;
  onHistoryTabChange: (tab: HistoryTab) => void;
  onSelectRollback: (commit: TerminalGitCommit) => void;
  onDismissBanner: () => void;
}

export function TerminalGitPanelBody({
  host,
  remote,
  view,
  loading,
  banner,
  dirPickerOpen,
  dirDraft,
  recentDirs,
  historyTab,
  onToggleDirPicker,
  onDirDraftChange,
  onApplyDir,
  onChooseLocalDir,
  onRefresh,
  onClose,
  onHistoryTabChange,
  onSelectRollback,
  onDismissBanner,
}: TerminalGitPanelBodyProps) {
  const activePath =
    view?.kind === 'repository' || view?.kind === 'emptyRepository'
      ? view.repoRoot
      : view && 'cwd' in view
        ? view.cwd
        : '';

  const showDirBar =
    dirPickerOpen ||
    view?.kind === 'notRepository' ||
    view?.kind === 'missingDirectory';

  const repo: RepoView | undefined = view?.kind === 'repository' ? view : undefined;
  const rows = repo ? (historyTab === 'reflog' && repo.reflog.length ? repo.reflog : repo.commits) : [];
  const blocked = Boolean(repo?.operationState);

  return (
    <section className="terminal-git" aria-label="Git 版本面板">
      <header className="terminal-git-header">
        <strong>Git 版本</strong>
        <span className="terminal-git-host">{host}</span>
        {activePath && (
          <button
            type="button"
            className="terminal-git-cwd-btn"
            aria-expanded={showDirBar}
            onClick={onToggleDirPicker}
          >
            <Icon name="folder" size={14} />
            <span>{activePath}</span>
          </button>
        )}
        <span className="terminal-git-spacer" />
        <button
          type="button"
          className="terminal-icon"
          aria-label="切换仓库目录"
          aria-pressed={showDirBar}
          onClick={onToggleDirPicker}
        >
          <Icon name="folderInput" size={14} />
        </button>
        <button
          type="button"
          className="terminal-icon"
          aria-label="刷新 Git 状态"
          disabled={loading}
          onClick={onRefresh}
        >
          <Icon name="refresh" size={14} />
        </button>
        <button
          type="button"
          className="terminal-icon"
          aria-label="关闭 Git 面板"
          onClick={onClose}
        >
          <Icon name="x" size={14} />
        </button>
      </header>

      {showDirBar && (
        <div className="terminal-git-dir-bar" role="region" aria-label="仓库目录选择">
          <form
            className="terminal-git-dir-form"
            onSubmit={event => {
              event.preventDefault();
              const trimmed = dirDraft.trim();
              if (trimmed.startsWith('/')) onApplyDir(trimmed);
            }}
          >
            <input
              className="input"
              aria-label="仓库绝对路径"
              placeholder={remote ? '输入服务器仓库绝对路径，例如 /srv/my-app' : '输入本机仓库绝对路径'}
              value={dirDraft}
              onChange={event => onDirDraftChange(event.target.value)}
            />
            {!remote && onChooseLocalDir && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={onChooseLocalDir}>
                浏览…
              </button>
            )}
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={!dirDraft.trim().startsWith('/') || loading}
            >
              定位仓库
            </button>
          </form>
          {recentDirs.length > 0 && (
            <div className="terminal-git-recent" role="group" aria-label="最近使用的仓库目录">
              <span>最近仓库：</span>
              {recentDirs.map(dir => (
                <button
                  type="button"
                  key={dir}
                  className="terminal-git-recent-chip"
                  aria-current={repo?.repoRoot === dir ? 'true' : undefined}
                  onClick={() => onApplyDir(dir)}
                >
                  {dir}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="terminal-git-body">
        {banner && (
          <div className="terminal-git-banner" data-tone={banner.tone} role={banner.tone === 'error' ? 'alert' : 'status'}>
            <span>{banner.text}</span>
            <button
              type="button"
              className="terminal-icon"
              aria-label="关闭提示"
              onClick={onDismissBanner}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        )}

        {!view ? (
          loading && <p className="terminal-git-empty-note" role="status">正在读取 Git 仓库状态…</p>
        ) : view.kind === 'missingGit' ? (
          <p className="terminal-git-empty-note" role="alert">当前主机环境未安装 git 命令。</p>
        ) : view.kind === 'missingDirectory' ? (
          <p className="terminal-git-empty-note" role="alert">目录不存在或不可访问：{view.cwd}。请在上方输入有效仓库路径。</p>
        ) : view.kind === 'notRepository' ? (
          <p className="terminal-git-empty-note">当前目录（{view.cwd}）不在 Git 仓库中，请在上方输入或点选项目仓库路径。</p>
        ) : view.kind === 'emptyRepository' ? (
          <p className="terminal-git-empty-note">仓库（{view.repoRoot} · {view.branch}）尚无任何提交记录。</p>
        ) : repo ? (
          <>
            {repo.operationState && (
              <div className="terminal-git-banner" data-tone="warn" role="alert">
                <span>检测到仓库处于「{repo.operationState}」状态，请先在终端完成或中止该操作后再执行版本回退。</span>
              </div>
            )}

            <div className="terminal-git-cards">
              <div className="terminal-git-card" role="group" aria-label="当前提交指向">
                <div className="terminal-git-card-top">
                  <span className="terminal-git-card-label">当前指向</span>
                  <span className="terminal-git-badge">
                    <Icon name="branch" size={12} />
                    {repo.branch}
                  </span>
                  <span
                    className="terminal-git-badge"
                    data-state={repo.dirtyCount > 0 ? 'dirty' : 'clean'}
                  >
                    {repo.dirtyCount > 0 ? `${repo.dirtyCount} 处未提交修改` : '工作区干净'}
                  </span>
                </div>
                <div className="terminal-git-card-main">
                  <div className="terminal-git-commit-summary">
                    <div className="terminal-git-commit-line">
                      <code className="terminal-git-sha">{repo.head.shortSha}</code>
                      <span className="terminal-git-subject">{repo.head.subject}</span>
                    </div>
                    <span className="terminal-git-meta">
                      HEAD · {formatGitTime(repo.head.timestamp)}
                    </span>
                  </div>
                </div>
              </div>

              <div
                className="terminal-git-card"
                data-highlight={Boolean(repo.previousTarget) || undefined}
                role="group"
                aria-label="上次变动前指向"
              >
                <div className="terminal-git-card-top">
                  <span className="terminal-git-card-label">上次变动前指向</span>
                  {repo.previousTarget && (
                    <span className="terminal-git-badge">
                      {repo.previousTarget.commitsBehind > 0
                        ? `落后当前 ${repo.previousTarget.commitsBehind} 个提交`
                        : repo.previousTarget.triggerAction}
                    </span>
                  )}
                </div>
                {repo.previousTarget ? (
                  <div className="terminal-git-card-main">
                    <div className="terminal-git-commit-summary">
                      <div className="terminal-git-commit-line">
                        <code className="terminal-git-sha">{repo.previousTarget.commit.shortSha}</code>
                        <span className="terminal-git-subject">{repo.previousTarget.commit.subject}</span>
                      </div>
                      <span className="terminal-git-meta">
                        变动动作：{repo.previousTarget.triggerAction} · {formatGitTime(repo.previousTarget.commit.timestamp)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={blocked || loading}
                      onClick={() => onSelectRollback(repo.previousTarget!.commit)}
                    >
                      <Icon name="undo" size={14} />
                      回退到此指向
                    </button>
                  </div>
                ) : (
                  <p className="terminal-git-empty-note">
                    暂无上次拉取或指针移动记录，可从下方列表选择特定提交回退。
                  </p>
                )}
              </div>
            </div>

            <div className="terminal-git-history-bar">
              <div className="terminal-git-tabs" role="group" aria-label="历史版本视图">
                <button
                  type="button"
                  aria-pressed={historyTab === 'reflog'}
                  onClick={() => onHistoryTabChange('reflog')}
                >
                  部署与变动轨迹
                </button>
                <button
                  type="button"
                  aria-pressed={historyTab === 'commits'}
                  onClick={() => onHistoryTabChange('commits')}
                >
                  最近提交列表
                </button>
              </div>
              <span className="terminal-git-meta">点击任意历史提交可一键回退</span>
            </div>

            <div className="terminal-git-list" role="list" aria-label="可选历史提交">
              {rows.map((item, idx) => {
                const isCurrent = item.sha === repo.head.sha;
                return (
                  <div
                    key={`${item.sha}-${item.selector ?? idx}`}
                    role="listitem"
                    className="terminal-git-row"
                    data-current={isCurrent || undefined}
                  >
                    <code className="terminal-git-sha">{item.shortSha}</code>
                    <div className="terminal-git-row-title">
                      <span className="terminal-git-row-subject">{item.subject}</span>
                      {historyTab === 'reflog' && item.reason && (
                        <span className="terminal-git-row-reason">{item.reason}</span>
                      )}
                    </div>
                    <span className="terminal-git-row-time">{formatGitTime(item.timestamp)}</span>
                    {isCurrent ? (
                      <span className="terminal-git-current-pill">当前</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={blocked || loading}
                        aria-label={`回退到提交 ${item.shortSha}`}
                        onClick={() => onSelectRollback(item)}
                      >
                        回退
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

export function TerminalGitConfirmDialogBody({
  host,
  repo,
  target,
  preserveChanges,
  rollingBack,
  dialogError,
  onPreserveChangesChange,
}: {
  host: string;
  repo: Extract<TerminalGitView, { kind: 'repository' }>;
  target: TerminalGitCommit;
  preserveChanges: boolean;
  rollingBack: boolean;
  dialogError: string;
  onPreserveChangesChange: (checked: boolean) => void;
}) {
  return (
    <div className="terminal-git-dialog-body">
      <dl className="terminal-git-target-dl">
        <dt>主机</dt>
        <dd>{host}</dd>
        <dt>仓库目录</dt>
        <dd>{repo.repoRoot}</dd>
        <dt>当前指向</dt>
        <dd>{repo.head.shortSha} · {repo.head.subject}</dd>
        <dt>回退目标</dt>
        <dd>{target.shortSha} · {target.subject}</dd>
      </dl>

      <div className="terminal-git-dirty-box">
        <strong>
          {repo.dirtyCount > 0
            ? `检测到 ${repo.dirtyCount} 处未提交的本地修改${repo.untrackedCount > 0 ? `（含 ${repo.untrackedCount} 个未跟踪文件）` : ''}`
            : '未提交修改保护'}
        </strong>
        {repo.dirtyCount > 0 && repo.dirtyFiles.length > 0 && (
          <pre className="terminal-git-dirty-files">
            {repo.dirtyFiles.join('\n')}
            {repo.dirtyCount > repo.dirtyFiles.length
              ? `\n…共 ${repo.dirtyCount} 项`
              : ''}
          </pre>
        )}
        <label className="terminal-git-preserve-toggle">
          <input
            type="checkbox"
            checked={preserveChanges}
            disabled={rollingBack}
            onChange={event => onPreserveChangesChange(event.target.checked)}
          />
          <span>
            保留未提交的本地修改（执行时若存在未提交改动则先自动 Stash 暂存，回退后若无冲突自动恢复；若有冲突则保留在 stash@{'{0}'}）
          </span>
        </label>
        {!preserveChanges && (
          <p className="terminal-git-discard-note">
            取消勾选后，已跟踪文件的未提交修改将被 git reset --hard 直接覆盖丢弃。
          </p>
        )}
      </div>

      {dialogError && (
        <p role="alert" className="danger-text">
          {dialogError}
        </p>
      )}
    </div>
  );
}

export function TerminalGit({
  client,
  pane,
  host,
  remote,
  cwd,
  close,
}: {
  client: Pick<TerminalClient, 'gitRequest' | 'chooseDirectory'>;
  pane: string;
  host: string;
  remote: boolean;
  cwd?: string;
  close: () => void;
}) {
  const [customCwd, setCustomCwd] = useState<string>();
  const [recentDirs, setRecentDirs] = useState(() => readRecentGitDirs(host));
  const [dirPickerOpen, setDirPickerOpen] = useState(false);
  const [dirDraft, setDirDraft] = useState(cwd ?? '');
  const [view, setView] = useState<TerminalGitView>();
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<FeedbackBanner>();
  const [historyTab, setHistoryTab] = useState<HistoryTab>('reflog');
  const [pendingTarget, setPendingTarget] = useState<TerminalGitCommit>();
  const [preserveChanges, setPreserveChanges] = useState(true);
  const [rollingBack, setRollingBack] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);
  const lockRef = useRef(false);

  const effectiveCwd = customCwd ?? cwd;

  useEffect(() => {
    setRecentDirs(readRecentGitDirs(host));
  }, [host]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        let result = await client.gitRequest(pane, {
          kind: 'inspect',
          ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
        });
        // If SSH bash starts in $HOME (not a repo) and user hasn't chosen a custom dir yet,
        // automatically fall back to the most recently used repo path on this host if valid!
        if (active && result.kind === 'notRepository' && !customCwd) {
          const fallbackRepo = readRecentGitDirs(host)[0];
          if (fallbackRepo && fallbackRepo !== result.cwd) {
            const retry = await client.gitRequest(pane, { kind: 'inspect', cwd: fallbackRepo }).catch(() => undefined);
            if (retry?.kind === 'repository') {
              result = retry;
              setCustomCwd(fallbackRepo);
            }
          }
        }
        if (!active) return;
        setView(result);
        if (result.kind === 'repository') {
          setDirDraft(result.repoRoot);
          setRecentDirs(saveRecentGitDir(host, result.repoRoot));
        } else if ('cwd' in result) {
          setDirDraft(result.cwd);
        }
      } catch (error) {
        if (active) setBanner({ tone: 'error', text: cleanError(error) });
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [client, pane, host, effectiveCwd, customCwd, refreshTick]);

  async function chooseLocalDir() {
    try {
      const picked = await client.chooseDirectory(pane);
      if (picked) {
        setDirDraft(picked);
        setCustomCwd(picked);
        setDirPickerOpen(false);
      }
    } catch (error) {
      setBanner({ tone: 'error', text: cleanError(error) });
    }
  }

  function openConfirm(target: TerminalGitCommit) {
    setDialogError('');
    setPreserveChanges(true);
    setPendingTarget(target);
  }

  async function executeRollback() {
    if (!pendingTarget || view?.kind !== 'repository' || lockRef.current) return;
    lockRef.current = true;
    setRollingBack(true);
    setDialogError('');
    try {
      const res = await client.gitRequest(pane, {
        kind: 'rollback',
        repoRoot: view.repoRoot,
        expectedHead: view.head.sha,
        targetSha: pendingTarget.sha,
        preserveChanges,
      });
      const refreshed = await client
        .gitRequest(pane, { kind: 'inspect', cwd: view.repoRoot })
        .catch(() => undefined);
      if (refreshed) {
        setView(refreshed);
        if (refreshed.kind === 'repository') {
          setDirDraft(refreshed.repoRoot);
          setRecentDirs(saveRecentGitDir(host, refreshed.repoRoot));
        }
      } else {
        setRefreshTick(n => n + 1);
      }
      if (res.kind === 'rolledBack') {
        setBanner(outcomeBanner(res.shortSha, res.stashOutcome, res.stashRef));
      }
      setPendingTarget(undefined);
    } catch (error) {
      setDialogError(cleanError(error));
    } finally {
      lockRef.current = false;
      setRollingBack(false);
    }
  }

  const repo = view?.kind === 'repository' ? view : undefined;

  return (
    <>
      <TerminalGitPanelBody
        host={host}
        remote={remote}
        view={view}
        loading={loading}
        banner={banner}
        dirPickerOpen={dirPickerOpen}
        dirDraft={dirDraft}
        recentDirs={recentDirs}
        historyTab={historyTab}
        onToggleDirPicker={() => setDirPickerOpen(open => !open)}
        onDirDraftChange={setDirDraft}
        onApplyDir={dir => {
          setBanner(undefined);
          setCustomCwd(dir);
          setDirDraft(dir);
          setDirPickerOpen(false);
        }}
        onChooseLocalDir={!remote ? () => void chooseLocalDir() : undefined}
        onRefresh={() => {
          setBanner(undefined);
          setRefreshTick(n => n + 1);
        }}
        onClose={close}
        onHistoryTabChange={setHistoryTab}
        onSelectRollback={openConfirm}
        onDismissBanner={() => setBanner(undefined)}
      />

      {pendingTarget && repo && (
        <Dialog
          title="回退 Git 提交指向？"
          onClose={() => {
            if (!rollingBack) setPendingTarget(undefined);
          }}
          footer={
            <>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={rollingBack}
                onClick={() => setPendingTarget(undefined)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={rollingBack}
                onClick={() => void executeRollback()}
              >
                {rollingBack ? '正在回退…' : '确认回退'}
              </button>
            </>
          }
        >
          <TerminalGitConfirmDialogBody
            host={host}
            repo={repo}
            target={pendingTarget}
            preserveChanges={preserveChanges}
            rollingBack={rollingBack}
            dialogError={dialogError}
            onPreserveChangesChange={setPreserveChanges}
          />
        </Dialog>
      )}
    </>
  );
}
