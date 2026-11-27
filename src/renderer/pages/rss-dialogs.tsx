import { useState } from 'react';
import type { RssAutoRefreshMinutes, RssFeed, RssRetentionDays, RssSettings } from '../../contracts/rss';
import { Dialog, Notice } from '../components/ui';
import { api } from '../lib/bridge';

const rss = () => api.rss!;

export function cleanRssError(error: unknown): string {
  return String(error).replace(/^Error: (Error invoking remote method '[^']+': Error: )?/, '');
}

const AUTO_REFRESH_OPTIONS: ReadonlyArray<{ value: RssAutoRefreshMinutes; label: string }> = [
  { value: 0, label: '仅手动刷新' },
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每 1 小时（默认）' },
  { value: 180, label: '每 3 小时' },
  { value: 360, label: '每 6 小时' },
];

const RETENTION_OPTIONS: ReadonlyArray<{ value: RssRetentionDays; label: string }> = [
  { value: 30, label: '保留最近 30 天' },
  { value: 90, label: '保留最近 90 天（默认）' },
  { value: 180, label: '保留最近 180 天' },
  { value: 0, label: '永久保留' },
];

export function AddFeedDialog({
  folders,
  added,
  close,
}: {
  folders: ReadonlyArray<string>;
  added: (id: string) => void;
  close: () => void;
}) {
  const [url, setUrl] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const id = await rss().add(url.trim(), {
        customTitle: customTitle.trim() || null,
        folder: folder.trim() || null,
      });
      added(id);
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="添加订阅"
      onClose={() => { if (!busy) close(); }}
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" form="rss-add-form" disabled={!url.trim() || busy}>
          {busy ? '正在读取…' : '订阅'}
        </button>
      </>}
    >
      <form id="rss-add-form" className="rss-dialog-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          订阅地址
          <input
            autoFocus
            className="input full"
            type="url"
            placeholder="https://example.com/feed.xml"
            required
            disabled={busy}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label className="field">
          显示名称（选填）
          <input
            className="input full"
            type="text"
            maxLength={200}
            placeholder="留空则使用订阅源自带标题"
            disabled={busy}
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
          />
        </label>
        <label className="field">
          分组（选填）
          <input
            className="input full"
            type="text"
            list="rss-folder-suggestions"
            maxLength={80}
            placeholder="例如：技术博客、产品动态"
            disabled={busy}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
        {folders.length > 0 && (
          <datalist id="rss-folder-suggestions">
            {folders.map((name) => <option key={name} value={name} />)}
          </datalist>
        )}
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

export function EditFeedDialog({
  feed,
  folders,
  saved,
  close,
}: {
  feed: RssFeed;
  folders: ReadonlyArray<string>;
  saved: () => void;
  close: () => void;
}) {
  const [customTitle, setCustomTitle] = useState(feed.customTitle ?? '');
  const [folder, setFolder] = useState(feed.folder ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await rss().updateFeed(feed.id, {
        customTitle: customTitle.trim() || null,
        folder: folder.trim() || null,
      });
      saved();
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="编辑订阅"
      description={feed.url}
      onClose={() => { if (!busy) close(); }}
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" form="rss-edit-form" disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
      </>}
    >
      <form id="rss-edit-form" className="rss-dialog-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          显示名称
          <input
            autoFocus
            className="input full"
            type="text"
            maxLength={200}
            placeholder={feed.sourceTitle}
            disabled={busy}
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
          />
          <span className="rss-field-hint">留空将恢复为源标题「{feed.sourceTitle}」</span>
        </label>
        <label className="field">
          分组
          <input
            className="input full"
            type="text"
            list="rss-edit-folder-suggestions"
            maxLength={80}
            placeholder="留空表示不分组"
            disabled={busy}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
        {folders.length > 0 && (
          <datalist id="rss-edit-folder-suggestions">
            {folders.map((name) => <option key={name} value={name} />)}
          </datalist>
        )}
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

export function RssSettingsDialog({
  initial,
  saved,
  close,
}: {
  initial: RssSettings;
  saved: () => void;
  close: () => void;
}) {
  const [autoRefreshMinutes, setAutoRefreshMinutes] = useState<RssAutoRefreshMinutes>(initial.autoRefreshMinutes);
  const [retentionDays, setRetentionDays] = useState<RssRetentionDays>(initial.retentionDays);
  const [showImages, setShowImages] = useState<boolean>(initial.showImages);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await rss().setSettings({ autoRefreshMinutes, retentionDays, showImages });
      saved();
    } catch (e) {
      setError(cleanRssError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="RSS 阅读设置"
      onClose={() => { if (!busy) close(); }}
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" form="rss-settings-form" disabled={busy}>
          {busy ? '保存中…' : '保存设置'}
        </button>
      </>}
    >
      <form id="rss-settings-form" className="rss-dialog-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          自动刷新频率
          <select
            className="input full"
            disabled={busy}
            value={autoRefreshMinutes}
            onChange={(e) => setAutoRefreshMinutes(Number(e.target.value) as RssAutoRefreshMinutes)}
          >
            {AUTO_REFRESH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <span className="rss-field-hint">应用运行期间按所选间隔在后台受控并发刷新到期订阅。</span>
        </label>
        <label className="field">
          历史文章缓存保留期
          <select
            className="input full"
            disabled={busy}
            value={retentionDays}
            onChange={(e) => setRetentionDays(Number(e.target.value) as RssRetentionDays)}
          >
            {RETENTION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <span className="rss-field-hint">仅自动清理超期的已读且未收藏文章；未读与收藏内容永久保留。</span>
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={showImages}
            disabled={busy}
            onChange={(e) => setShowImages(e.target.checked)}
          />
          自动显示文章配图（经工作台安全代理加载；关闭后可按需点击加载）
        </label>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}
