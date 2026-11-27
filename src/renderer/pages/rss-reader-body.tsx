import { Fragment, useState, type ReactNode } from 'react';
import type { RssBlock, RssDoc, RssEnclosure, RssInline } from '../../contracts/rss';
import { Icon } from '../components/icon';

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function renderInlines(inlines: ReadonlyArray<RssInline>, onOpenLink: (url: string) => void): ReactNode {
  return inlines.map((item, idx) => {
    if (typeof item === 'string') return <Fragment key={idx}>{item}</Fragment>;
    if (item.t === 'br') return <br key={idx} />;
    if (item.t === 'a') {
      return (
        <a
          key={idx}
          href={item.href}
          title={item.href}
          className="rss-inline-link"
          onClick={(e) => {
            e.preventDefault();
            onOpenLink(item.href);
          }}
        >
          {renderInlines(item.c, onOpenLink)}
        </a>
      );
    }
    const children = renderInlines(item.c, onOpenLink);
    switch (item.t) {
      case 'strong': return <strong key={idx}>{children}</strong>;
      case 'em': return <em key={idx}>{children}</em>;
      case 'code': return <code key={idx} className="rss-inline-code">{children}</code>;
      case 'del': return <del key={idx}>{children}</del>;
      case 'mark': return <mark key={idx}>{children}</mark>;
      case 'sub': return <sub key={idx}>{children}</sub>;
      case 'sup': return <sup key={idx}>{children}</sup>;
      case 'kbd': return <kbd key={idx}>{children}</kbd>;
    }
  });
}

function RssImageFigure({
  proxyUrl,
  alt,
  caption,
  autoLoad,
}: {
  proxyUrl?: string;
  alt?: string;
  caption?: string;
  autoLoad: boolean;
}) {
  const [manualLoad, setManualLoad] = useState(false);
  const [failed, setFailed] = useState(false);
  const shouldLoad = (autoLoad || manualLoad) && Boolean(proxyUrl);

  if (!proxyUrl) return null;

  if (!shouldLoad) {
    return (
      <div className="rss-image-deferred">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setManualLoad(true)}>
          <Icon name="image" size={14} />加载图片{alt ? `：${alt}` : ''}
        </button>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="rss-image-fallback">
        <Icon name="image" size={14} />
        <span>图片未能加载{alt ? `（${alt}）` : ''}</span>
      </div>
    );
  }

  return (
    <figure className="rss-figure">
      <img src={proxyUrl} alt={alt ?? ''} loading="lazy" onError={() => setFailed(true)} />
      {(caption || alt) && <figcaption>{caption ?? alt}</figcaption>}
    </figure>
  );
}

function renderBlocks(
  blocks: ReadonlyArray<RssBlock>,
  imageProxyUrls: Record<string, string>,
  showImages: boolean,
  onOpenLink: (url: string) => void,
): ReactNode {
  return blocks.map((block, idx) => {
    switch (block.t) {
      case 'p':
        return <p key={idx}>{renderInlines(block.c, onOpenLink)}</p>;
      case 'h': {
        const content = renderInlines(block.c, onOpenLink);
        if (block.level <= 2) return <h3 key={idx}>{content}</h3>;
        if (block.level === 3) return <h4 key={idx}>{content}</h4>;
        if (block.level === 4) return <h5 key={idx}>{content}</h5>;
        return <h6 key={idx}>{content}</h6>;
      }
      case 'blockquote':
        return (
          <blockquote key={idx} className="rss-quote">
            {renderBlocks(block.blocks, imageProxyUrls, showImages, onOpenLink)}
          </blockquote>
        );
      case 'code':
        return (
          <pre key={idx} className="rss-code-block" data-lang={block.lang}>
            <code>{block.code}</code>
          </pre>
        );
      case 'list': {
        const Tag = block.ordered ? 'ol' : 'ul';
        return (
          <Tag key={idx} className="rss-list">
            {block.items.map((itemBlocks, itemIdx) => {
              const singlePara = itemBlocks.length === 1 && itemBlocks[0]?.t === 'p' ? itemBlocks[0] : null;
              return (
                <li key={itemIdx}>
                  {singlePara
                    ? renderInlines(singlePara.c, onOpenLink)
                    : renderBlocks(itemBlocks, imageProxyUrls, showImages, onOpenLink)}
                </li>
              );
            })}
          </Tag>
        );
      }
      case 'table':
        return (
          <div key={idx} className="rss-table-wrap">
            <table className="rss-table">
              {block.head.length > 0 && (
                <thead>
                  <tr>
                    {block.head.map((cell, cIdx) => (
                      <th key={cIdx}>{renderInlines(cell, onOpenLink)}</th>
                    ))}
                  </tr>
                </thead>
              )}
              {block.rows.length > 0 && (
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx}>{renderInlines(cell, onOpenLink)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        );
      case 'image':
        return (
          <RssImageFigure
            key={idx}
            proxyUrl={imageProxyUrls[block.src]}
            alt={block.alt}
            caption={block.caption}
            autoLoad={showImages}
          />
        );
      case 'hr':
        return <hr key={idx} className="rss-hr" />;
    }
  });
}

function EnclosureList({
  enclosures,
  onOpenLink,
}: {
  enclosures: ReadonlyArray<RssEnclosure>;
  onOpenLink: (url: string) => void;
}) {
  return (
    <footer className="rss-enclosures" aria-label="媒体附件">
      {enclosures.map((enc) => {
        const size = formatBytes(enc.length);
        const detail = [enc.type, size].filter(Boolean).join(' · ');
        return (
          <button
            key={enc.url}
            type="button"
            className="btn btn-secondary btn-sm"
            title={enc.url}
            onClick={() => onOpenLink(enc.url)}
          >
            <Icon name="paperclip" size={14} />
            打开附件{detail ? `（${detail}）` : ''}
          </button>
        );
      })}
    </footer>
  );
}

export function RssReaderBody({
  doc,
  imageProxyUrls,
  showImages,
  onOpenLink,
}: {
  doc: RssDoc;
  imageProxyUrls: Record<string, string>;
  showImages: boolean;
  onOpenLink: (url: string) => void;
}) {
  const hasBlocks = doc.blocks.length > 0;
  const enclosures = doc.enclosures ?? [];
  if (!hasBlocks && !enclosures.length) {
    return <div className="rss-body">订阅源未提供正文。</div>;
  }
  return (
    <div className="rss-body">
      {renderBlocks(doc.blocks, imageProxyUrls, showImages, onOpenLink)}
      {enclosures.length > 0 && <EnclosureList enclosures={enclosures} onOpenLink={onOpenLink} />}
    </div>
  );
}
