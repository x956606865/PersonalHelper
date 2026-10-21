import { useEffect, useState } from 'react';
import type { Attachment } from '../../contracts/task-notes';
import { Icon } from './icon';
import { Markdown } from './markdown';
import { Spinner } from './ui';

const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

/**
 * Markdown body plus managed attachments, shared by task notes, project notes and documents.
 * The draft stays local until Save; a failed save keeps it so nothing typed is lost.
 */
export function NotesEditor({ markdown, attachments, placeholder, onSave, onAddFiles, onOpenAttachment, onOpenLink, startEditing }: {
  markdown: string; attachments: Attachment[]; placeholder: string; startEditing?: boolean;
  onSave: (markdown: string, removeIds: string[]) => Promise<boolean>;
  onAddFiles: () => Promise<void>; onOpenAttachment: (id: string) => void; onOpenLink: (url: string) => void;
}) {
  const [editing, setEditing] = useState(!!startEditing);
  const [draft, setDraft] = useState(markdown);
  const [remove, setRemove] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (!editing) setDraft(markdown); }, [markdown, editing]);
  const save = async () => {
    setSaving(true);
    const ok = await onSave(draft, remove);
    setSaving(false);
    if (ok) { setEditing(false); setRemove([]); }
  };
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    {editing ? <>
      <textarea className="textarea" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} aria-label="备注内容（Markdown）"
        onKeyDown={(e) => { if (e.key === 's' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }} />
      <div className="field-row">
        <button type="button" className="btn btn-sm btn-primary" disabled={saving} onClick={() => void save()}>{saving && <Spinner />}保存</button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setEditing(false); setDraft(markdown); setRemove([]); }}>取消</button>
        <span className="caption muted">支持 Markdown，⌘S 保存</span>
      </div>
    </> : <div className="note-view" style={{ position: 'relative', paddingRight: 40 }} onDoubleClick={() => setEditing(true)}>
      {markdown.trim() ? <Markdown text={markdown} onOpenLink={onOpenLink} /> : <span className="muted">{placeholder}</span>}
      <button type="button" className="btn btn-xs btn-ghost btn-icon" style={{ position: 'absolute', top: 8, right: 8 }} aria-label="编辑" title="编辑（双击正文也可以）" onClick={() => setEditing(true)}><Icon name="pencil" size={14} /></button>
    </div>}
    <div className="field-row">
      {attachments.filter((a) => !remove.includes(a.id)).map((a) => <span key={a.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, maxWidth: '100%' }}>
        <button type="button" className="attach" title={`${a.originalName} · ${size(a.byteLength)}，点击在访达中显示`} onClick={() => onOpenAttachment(a.id)}>
          <Icon name={a.mediaType.startsWith('image/') ? 'image' : 'paperclip'} size={14} /><span className="ellipsis">{a.originalName}</span>
        </button>
        {editing && <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`移除 ${a.originalName}`} onClick={() => setRemove((r) => [...r, a.id])}><Icon name="x" size={12} /></button>}
      </span>)}
      <button type="button" className="btn btn-sm btn-ghost subtle" disabled={adding}
        onClick={() => { setAdding(true); void onAddFiles().finally(() => setAdding(false)); }}>
        {adding ? <Spinner /> : <Icon name="paperclip" size={14} />}添加附件
      </button>
    </div>
    {editing && remove.length > 0 && <p className="caption muted">保存后会移除 {remove.length} 个附件。</p>}
  </div>;
}
