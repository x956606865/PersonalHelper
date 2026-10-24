import { useState } from 'react';
import { newProjectLinkId, PROJECT_LINK_LIMITS, projectLinkSchema } from '../../contracts/organization';
import type { Project, ProjectLink } from '../../contracts/organization';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, Spinner, useToast } from '../components/ui';

/** PROJECT-R41: shared by the overview section and the dock's 链接 tab. */
export function useProjectLinks(projectId: string) {
  return useLive(() => api.projects.getLinks({ id: projectId }), [(l) => api.projects.subscribe(l)], [projectId]);
}

/** Host plus path, without the scheme, so a row stays short. */
export const linkLabel = (url: string) => url.replace(/^https?:\/\//, '').replace(/^mailto:/, '').replace(/\/$/, '');

export function useLinkActions() {
  const toast = useToast();
  return (item: ProjectLink) => {
    if (item.kind === 'link') {
      void api.projectContent.openLink({ url: item.url }).then((r) => { if (!r.ok) toast('error', errorText(r.error)); });
      return;
    }
    navigator.clipboard.writeText(item.value).then(() => toast('success', `已复制“${item.name}”`), () => toast('error', '没有复制成功'));
  };
}

export function ProjectLinksSection({ project }: { project: Project }) {
  const links = useProjectLinks(project.id);
  const activate = useLinkActions();
  const [editing, setEditing] = useState(false);
  const items = links.data?.items ?? [];
  return <section className="card-soft" aria-labelledby="h-links">
    <div className="card-head">
      <h2 id="h-links" className="card-title">链接与信息</h2>
      <button type="button" className="btn btn-sm btn-ghost subtle" disabled={!links.data} onClick={() => setEditing(true)}>
        <Icon name={items.length ? 'pencil' : 'plus'} size={14} />{items.length ? '编辑' : '添加'}</button>
    </div>
    {links.error ? <LoadError message={errorText(links.error)} onRetry={links.reload} />
      : !links.data ? <Skeleton rows={1} />
      : !items.length ? <p className="empty-inline">可以放 Jira、官网、设计稿这些常用链接，或者工单前缀之类的文字。</p>
      : <ul className="link-grid">
        {items.map((item) => <li key={item.id}>
          <button type="button" className="link-tile" onClick={() => activate(item)} title={item.kind === 'link' ? item.url : '点击复制'}>
            <span className="link-tile-icon"><Icon name={item.kind === 'link' ? 'link' : 'copy'} size={14} /></span>
            <span className="link-tile-text">
              <span className="link-tile-name">{item.name}</span>
              <span className={`link-tile-value${item.kind === 'link' ? '' : ' mono'}`}>{item.kind === 'link' ? linkLabel(item.url) : item.value}</span>
            </span>
          </button>
        </li>)}
      </ul>}
    {editing && links.data && <LinksDialog project={project} items={items} onClose={() => setEditing(false)} onReload={links.reload} />}
  </section>;
}

interface Draft { id: string; kind: ProjectLink['kind']; name: string; value: string }
const toDraft = (item: ProjectLink): Draft => ({ id: item.id, kind: item.kind, name: item.name, value: item.kind === 'link' ? item.url : item.value });

// "jira.example.com/browse" and "localhost:5173" are what people paste; anything without "://" (or mailto:) is taken as https.
const withScheme = (value: string) => /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:)/i.test(value) ? value : `https://${value}`;

function toItem(draft: Draft): { item?: ProjectLink; error?: string } {
  const value = draft.value.trim();
  if (!value) return { error: draft.kind === 'link' ? '请填写网址。' : '内容不能为空。' };
  const parsed = projectLinkSchema.safeParse(draft.kind === 'link'
    ? { id: draft.id, kind: 'link', name: draft.name, url: value && withScheme(value) }
    : { id: draft.id, kind: 'text', name: draft.name, value: draft.value });
  return parsed.success ? { item: parsed.data } : { error: parsed.error.issues[0]?.message ?? '请检查这一条。' };
}

function LinksDialog({ project, items, onClose, onReload }: { project: Project; items: ProjectLink[]; onClose: () => void; onReload: () => void }) {
  const [drafts, setDrafts] = useState<Draft[]>(() => items.map(toDraft));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<string>();
  const [saving, setSaving] = useState(false);
  const patch = (id: string, change: Partial<Draft>) => setDrafts((list) => list.map((d) => d.id === id ? { ...d, ...change } : d));
  const move = (index: number, by: number) => setDrafts((list) => {
    const next = [...list]; const [item] = next.splice(index, 1); next.splice(index + by, 0, item!); return next;
  });
  const add = (kind: Draft['kind']) => setDrafts((list) => [...list, { id: newProjectLinkId(), kind, name: '', value: '' }]);

  const save = async () => {
    const results = drafts.map((d) => [d.id, toItem(d)] as const);
    const problems = Object.fromEntries(results.flatMap(([id, r]) => r.error ? [[id, r.error]] : []));
    setErrors(problems); setFailed(undefined);
    if (Object.keys(problems).length) return;
    setSaving(true);
    const r = await api.projects.setLinks({ id: project.id, expectedRevision: project.revision, items: results.map(([, r]) => r.item!) });
    setSaving(false);
    if (!r.ok) { setFailed(errorText(r.error)); onReload(); return; }
    onClose();
  };

  return <Dialog wide title="链接与信息" onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>{saving && <Spinner />}保存</button>
  </>}>
    <ol className="link-editor">
      {drafts.map((d, i) => <li key={d.id} className="link-editor-row">
        <div className="segmented" role="group" aria-label="类型">
          <button type="button" aria-pressed={d.kind === 'link'} onClick={() => patch(d.id, { kind: 'link' })}>链接</button>
          <button type="button" aria-pressed={d.kind === 'text'} onClick={() => patch(d.id, { kind: 'text' })}>文字</button>
        </div>
        <input className="input link-editor-name" placeholder="名称" aria-label="名称" value={d.name} maxLength={PROJECT_LINK_LIMITS.name}
          onChange={(e) => patch(d.id, { name: e.target.value })} />
        <input className={`input grow${d.kind === 'text' ? ' mono' : ''}`} aria-label={d.kind === 'link' ? '网址' : '内容'}
          placeholder={d.kind === 'link' ? 'https://…' : '点击时复制的内容'} value={d.value} maxLength={d.kind === 'link' ? 8192 : PROJECT_LINK_LIMITS.text}
          onChange={(e) => patch(d.id, { value: e.target.value })} spellCheck={false} />
        <span className="link-editor-actions">
          <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label="上移" disabled={i === 0} onClick={() => move(i, -1)}><Icon name="chevronUp" size={12} /></button>
          <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label="下移" disabled={i === drafts.length - 1} onClick={() => move(i, 1)}><Icon name="chevronDown" size={12} /></button>
          <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`删除 ${d.name || '这一条'}`}
            onClick={() => setDrafts((list) => list.filter((x) => x.id !== d.id))}><Icon name="trash" size={12} /></button>
        </span>
        {errors[d.id] && <span className="caption danger-text link-editor-error">{errors[d.id]}</span>}
      </li>)}
    </ol>
    {!drafts.length && <p className="empty-inline">还没有内容</p>}
    <div className="field-row">
      <button type="button" className="btn btn-sm btn-secondary" disabled={drafts.length >= PROJECT_LINK_LIMITS.items} onClick={() => add('link')}><Icon name="link" size={14} />添加链接</button>
      <button type="button" className="btn btn-sm btn-secondary" disabled={drafts.length >= PROJECT_LINK_LIMITS.items} onClick={() => add('text')}><Icon name="copy" size={14} />添加文字</button>
    </div>
    <p className="caption muted">文字以明文保存在本机，不要放密码或密钥。</p>
    {failed && <Notice tone="error">{failed}</Notice>}
  </Dialog>;
}
