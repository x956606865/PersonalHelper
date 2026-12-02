import { useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Icon } from './icon';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './rich-markdown.css';

export type PreviewImage = (attachmentId: string) => Promise<string | undefined>;
const plugins = [remarkGfm];
const allowedUrl = (url: string) => /^(?:https?:\/\/|mailto:|attachment:)/i.test(url) ? url : '';

function AttachmentImage({ id, alt, preview }: { id: string; alt: string; preview: PreviewImage }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let active = true;
    void preview(id).then(value => { if (active) setUrl(value); });
    return () => { active = false; };
  }, [id, preview]);
  return url ? <img src={url} alt={alt} loading="lazy" /> : <span>{alt}</span>;
}

export function RichMarkdownView({ markdown, onOpenLink, onOpenAttachment, previewImage }: {
  markdown: string; onOpenLink: (url: string) => void; onOpenAttachment?: (id: string) => void;
  previewImage?: PreviewImage;
}) {
  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => href ? <a href={href} onClick={e => {
      e.preventDefault();
      if (href.startsWith('attachment:')) onOpenAttachment?.(href.slice(11));
      else onOpenLink(href);
    }}>{children}</a> : <span>{children}</span>,
    img: ({ src, alt }) => typeof src === 'string' && src.startsWith('attachment:') && previewImage
      ? <AttachmentImage key={src} id={src.slice(11)} alt={alt || '附件图片'} preview={previewImage} /> : <span>{alt}</span>,
    table: ({ children }) => <div className="rich-md-table"><table>{children}</table></div>,
  }), [onOpenAttachment, onOpenLink, previewImage]);
  return <div className="rich-md rich-md-reader" data-selectable>
    <Markdown remarkPlugins={plugins} urlTransform={allowedUrl} components={components} skipHtml>{markdown}</Markdown>
  </div>;
}

export function MarkdownReadingField({ onEdit, placeholder, ...props }: ComponentProps<typeof RichMarkdownView> & {
  onEdit: () => void; placeholder: string;
}) {
  return <div className="rich-md-surface" onDoubleClick={onEdit}>
    {props.markdown.trim() ? <RichMarkdownView {...props} /> : <span className="muted">{placeholder}</span>}
    <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label="编辑" title="编辑（双击正文也可以）"
      onClick={onEdit}><Icon name="pencil" size={14} /></button>
  </div>;
}
