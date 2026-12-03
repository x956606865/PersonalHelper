import { useRef, useState } from 'react';
import { attachmentMarkdown, type Attachment } from '../../contracts/task-notes';
import { Icon } from './icon';
import { RichMarkdownEditor, type MarkdownEditorHandle } from './rich-markdown-editor';
import { MarkdownReadingField, type PreviewImage } from './rich-markdown-view';
import { Spinner } from './ui';

const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

/**
 * Markdown body plus managed attachments, shared by task notes, project notes and documents.
 * The draft stays local until Save; a failed save keeps it so nothing typed is lost.
 */
export function NotesEditor({ markdown, attachments, placeholder, onSave, onAddFiles, onOpenAttachment, onOpenLink, startEditing, label, previewImage, editHost }: {
  markdown: string; attachments: Attachment[]; placeholder: string; startEditing?: boolean; editHost?:HTMLElement|null; label: string; previewImage: PreviewImage;
  onSave: (markdown: string, removeIds: string[], originalMarkdown: string) => Promise<boolean>;
  onAddFiles: () => Promise<void>; onOpenAttachment: (id: string) => void; onOpenLink: (url: string) => void;
}) {
  const [originalMarkdown, setOriginalMarkdown] = useState<string | null>(startEditing ? markdown : null);
  const editing = originalMarkdown !== null;
  const richEditor = useRef<MarkdownEditorHandle>(null);
  const [remove, setRemove] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const save = async () => {
    if (saving || originalMarkdown === null) return;
    setSaving(true);
    try {
      const ok = await onSave(richEditor.current?.getMarkdown() ?? originalMarkdown, remove, originalMarkdown);
      if (ok) { setOriginalMarkdown(null); setRemove([]); }
    } finally { setSaving(false); }
  };
  return <div onKeyDownCapture={e => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (editing && !e.nativeEvent.isComposing && e.key.toLowerCase() === 's' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault(); e.stopPropagation(); void save();
    }
  }} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    {editing ? <>
      <div inert={saving}><RichMarkdownEditor ref={richEditor} initialValue={originalMarkdown} previewImage={previewImage} label={label} placeholder="开始写作…" /></div>
      <div className="field-row">
        <button type="button" className="btn btn-sm btn-primary" disabled={saving} onClick={() => void save()}>{saving && <Spinner />}保存</button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={saving} onClick={() => { setOriginalMarkdown(null); setRemove([]); }}>取消</button>
        <span className="caption muted">{/Mac/.test(navigator.platform) ? '⌘S' : 'Ctrl+S'}</span>
      </div>
    </> : <MarkdownReadingField editHost={editHost} markdown={markdown} placeholder={placeholder} onEdit={() => setOriginalMarkdown(markdown)}
      previewImage={previewImage} onOpenAttachment={onOpenAttachment} onOpenLink={onOpenLink} />}
    <div className="field-row">
      {attachments.filter((a) => !remove.includes(a.id)).map((a) => <span key={a.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, maxWidth: '100%' }}>
        <button type="button" className="attach" title={`${a.originalName} · ${size(a.byteLength)}，点击在访达中显示`} onClick={() => onOpenAttachment(a.id)}>
          <Icon name={a.mediaType.startsWith('image/') ? 'image' : 'paperclip'} size={14} /><span className="ellipsis">{a.originalName}</span>
        </button>
        {editing && <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`插入正文：${a.originalName}`}
          title="插入正文" onMouseDown={e => e.preventDefault()} onClick={() => richEditor.current?.insertMarkdown(attachmentMarkdown(a))}><Icon name="plus" size={12} /></button>}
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
