import { useContext, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { PreviewImage } from './rich-markdown-view';
import type Vditor from 'vditor';
import { createPortal, flushSync } from 'react-dom';
import { TableReferencePicker, TableReferenceContext } from './table-reference';
import { bindTableReferences, caretInEditor, insertReference } from './table-reference-ir';
import './rich-markdown.css';

declare global { interface Window { Vditor: typeof Vditor } }

let runtime: Promise<typeof Vditor> | undefined;

function loadEditor() {
  if (runtime) return runtime;
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = './vditor/index.css';
  const script = document.createElement('script');
  script.src = './vditor/runtime.js';
  const load = (element: HTMLScriptElement | HTMLLinkElement) => new Promise<void>((resolve, reject) => {
    element.onload = () => resolve();
    element.onerror = () => reject(new Error('编辑器资源加载失败'));
    document.head.insertBefore(element, document.querySelector('link[rel="stylesheet"]'));
  });
  runtime = Promise.all([load(css), load(script)]).then(() => {
    // Let Vditor reuse the Lute engine in this local bundle.
    script.id = 'vditorLuteScript';
    return window.Vditor;
  }).catch(error => {
    css.remove();
    script.remove();
    runtime = undefined;
    throw error;
  });
  return runtime;
}

// Supply inline toolbar icons so Vditor never needs its synchronous network icon loader.
const paths = {
  headings: 'M4 5v14M14 5v14M4 12h10m3 4 2-2v6',
  bold: 'M6 4h7a4 4 0 0 1 0 8H6zm0 8h8a4 4 0 0 1 0 8H6z',
  italic: 'M11 4h9M4 20h9m3-16L8 20',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  check: 'm2 6 2 2 4-4m-6 12 2 2 4-4M12 6h9M12 16h9',
  link: 'm10 13 4-4m-6 3-2 2a3.5 3.5 0 0 0 5 5l3-3m-4-8 3-3a3.5 3.5 0 0 1 5 5l-2 2',
  table: 'M3 4h18v16H3zM3 10h18M10 10v10',
  undo: 'm8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12',
  redo: 'm16 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12',
};
const toolbar = Object.entries(paths).map(([name, path]) => ({
  name, icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`,
}));

// The IR link marker holds the Markdown destination. Only the adjacent display image gets a preview URL.
function bindAttachmentImages(root: HTMLElement, preview: PreviewImage) {
  const previews = new Map<string, ReturnType<PreviewImage>>();
  function resolveImage(image: HTMLImageElement) {
    const src = image.getAttribute('src');
    if (!src?.startsWith('attachment:')) return;
    const id = src.slice(11);
    let pending = previews.get(id);
    if (!pending) { pending = preview(id); previews.set(id, pending); }
    void pending.then(url => {
      if (url && image.isConnected && image.getAttribute('src') === src) image.src = url;
    });
  }
  function visit(node: Node) {
    if (node instanceof HTMLImageElement) resolveImage(node);
    else if (node instanceof HTMLElement) node.querySelectorAll<HTMLImageElement>('img[src^="attachment:"]').forEach(resolveImage);
  }
  visit(root);
  const observer = new MutationObserver(records => {
    for (const record of records) record.addedNodes.forEach(visit);
  });
  observer.observe(root, { childList: true, subtree: true });
  return observer;
}

export interface MarkdownEditorHandle {
  getMarkdown(): string;
  insertMarkdown(markdown: string): void;
}

export function RichMarkdownEditor({ initialValue, placeholder, label, previewImage, autoFocus = true, ref }: {
  initialValue: string; placeholder: string; label: string; autoFocus?: boolean; previewImage?: PreviewImage; ref?: Ref<MarkdownEditorHandle>;
}) {
  const tableReferences = useContext(TableReferenceContext);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Vditor | null>(null);
  // One mount is one editing session. Parent rerenders must preserve its selection and undo history.
  const session = useRef({ initialValue, placeholder, label, previewImage, autoFocus, tableReferences }).current;
  const [insertion, setInsertion] = useState<Range | null>(null);
  const normalized = useRef('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const fallback = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({
    insertMarkdown(markdown) {
      if (fallback.current) {
        const el = fallback.current;
        el.setRangeText(markdown, el.selectionStart, el.selectionEnd, 'end');
        el.focus();
      } else if (editor.current) {
        editor.current.focus();
        editor.current.insertMD(markdown);
      }
    },
    getMarkdown() {
      if (fallback.current) return fallback.current.value;
      const value = editor.current?.getValue();
      // Preserve the original bytes on a no-op save, even if Lute normalized the syntax.
      return value === undefined || value === normalized.current ? session.initialValue : value;
    },
  }), [session]);
  useEffect(() => {
    let mounted = true;
    let instance: Vditor | undefined;
    let images: MutationObserver | undefined;
    let disposeTables: (() => void) | undefined;
    void loadEditor().then(Editor => {
      if (!mounted || !host.current) return;
      instance = new Editor(host.current, {
        value: session.initialValue, mode: 'ir', lang: 'zh_CN', i18n: window.VditorI18n, icon: undefined,
        cdn: './vditor', cache: { enable: false },
        toolbar: session.tableReferences ? [...toolbar, {
          name: 'table-reference', tip: '插入表格引用', tipPosition: 'nw',
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 19H3V4h16v7M3 9h16M8 9v10m7-3 3-3a2 2 0 0 1 3 3l-3 3m0-3-3 3a2 2 0 0 1-3-3l2-2"/></svg>',
          click: () => { if (instance) setInsertion(caretInEditor(instance)); },
        }] : toolbar, placeholder: session.placeholder,
        link: { isOpen: false }, image: { isPreview: false },
        preview: { mode: 'editor', actions: [], theme: { current: '' }, hljs: { enable: false },
          markdown: { sanitize: true, callout: false, inlineMath: false, codeBlockPreview: false, mathBlockPreview: false } },
        after: () => {
          if (!instance) return;
          if (!mounted) { instance.destroy(); return; }
          editor.current = instance;
          normalized.current = instance.getValue();
          const input = instance.vditor.ir!.element;
          if (session.tableReferences) disposeTables = bindTableReferences(instance, session.tableReferences);
          if (session.previewImage) images = bindAttachmentImages(input, session.previewImage);
          input.setAttribute('role', 'textbox');
          input.setAttribute('aria-label', session.label);
          input.setAttribute('aria-multiline', 'true');
          setStatus('ready');
          if (session.autoFocus) instance.focus();
        },
      });
    }).catch(() => { if (mounted) setStatus('fallback'); });
    return () => {
      mounted = false;
      images?.disconnect();
      disposeTables?.();
      if (editor.current) {
        window.clearTimeout(editor.current.vditor.ir?.processTimeoutId);
        editor.current.destroy();
        editor.current = null;
      }
    };
  }, [session]);
  if (status === 'fallback') return <>
    <span role="status">即时编辑器加载失败，可以继续编辑 Markdown 源文。</span>
    <textarea ref={fallback} className="textarea" aria-label={label} defaultValue={session.initialValue} autoFocus={session.autoFocus} />
  </>;
  return <div className="rich-md rich-md-editor" aria-busy={status === 'loading'}>
    <div ref={host} onMouseDownCapture={e => {
      // Moving focus to the toolbar can scroll a narrow detail pane before mouseup.
      if (e.target instanceof Element && e.target.closest('button[data-type="table-reference"]')) e.preventDefault();
    }} />
    {insertion && tableReferences && createPortal(<TableReferencePicker client={tableReferences.client}
      onClose={() => {
        flushSync(() => setInsertion(null));
        editor.current?.focus();
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(insertion);
      }}
      onInsert={reference => {
        flushSync(() => setInsertion(null));
        if (editor.current) insertReference(editor.current, insertion, reference);
      }} />, host.current?.closest('dialog:modal') ?? document.body)}
    {status === 'loading' && <span className="rich-md-loading" role="status">正在打开编辑器…</span>}
  </div>;
}
