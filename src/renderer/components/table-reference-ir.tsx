import { createRoot, type Root } from 'react-dom/client';
import type Vditor from 'vditor';
import { parseTableReference, referenceLanguage, TableReferenceCard, type TableReference, type TableReferenceTools } from './table-reference';

function selectRange(range: Range) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

export function caretInEditor(editor: Vditor) {
  const ir = editor.vditor.ir!;
  const selection = window.getSelection();
  const current = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  const saved = current && ir.element.contains(current.startContainer) ? current : ir.range;
  if (saved && ir.element.contains(saved.startContainer)) {
    const range = saved.cloneRange();
    range.collapse(true);
    // A block inserted inside an IR marker would split the Markdown syntax (including attachment URLs).
    const node = range.startContainer;
    const inline = (node instanceof Element ? node : node.parentElement)?.closest('span.vditor-ir__node');
    if (inline) {
      let outer = inline;
      while (outer.parentElement?.closest('span.vditor-ir__node')) outer = outer.parentElement.closest('span.vditor-ir__node')!;
      range.setStartAfter(outer);
      range.collapse(true);
    }
    return range;
  }
  const end = document.createRange();
  end.selectNodeContents(ir.element);
  end.collapse(false);
  return end;
}

export function insertReference(editor: Vditor, range: Range, ref: TableReference) {
  const input = editor.vditor.ir!.element;
  editor.vditor.undo?.addToUndoStack(editor.vditor);
  const anchor = document.createElement('p');
  anchor.dataset.block = '0';
  // Vditor inserts fenced blocks after a block. Split prose at the saved caret first.
  let block = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  while (block && block !== input && block.parentElement !== input) block = block.parentElement;
  if (block === input) {
    range.insertNode(anchor);
  } else if (block?.parentElement === input) {
    if (block.matches('p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote')) {
      const tail = range.cloneRange();
      tail.setEnd(block, block.childNodes.length);
      const after = block.cloneNode(false) as HTMLElement;
      after.append(tail.extractContents());
      block.after(anchor);
      if (after.textContent?.trim() || after.querySelector('img')) anchor.after(after);
      if (!block.textContent?.trim() && !block.querySelector('img')) block.remove();
    } else {
      block.after(anchor);
    }
  } else {
    input.append(anchor);
  }
  range.selectNodeContents(anchor);
  range.collapse(true);
  input.focus({ preventScroll: true });
  selectRange(range);
  editor.insertMD(['```' + referenceLanguage, [ref.tableId, ref.viewId, ref.pageSize].join('/'), '```'].join('\n'));
  const inserted = anchor.nextElementSibling;
  anchor.remove();
  if (!inserted) return;
  let next = inserted.nextElementSibling;
  if (!next || !next.matches('p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote')) {
    next = document.createElement('p');
    next.setAttribute('data-block', '0');
    next.append(document.createElement('br'));
    inserted.after(next);
  }
  const caret = document.createRange();
  caret.selectNodeContents(next);
  caret.collapse(true);
  selectRange(caret);
  editor.vditor.undo?.addToUndoStack(editor.vditor);
}

// Keep the interactive DOM outside Lute's serialization and undo snapshots. Only the
// fenced source and an empty native preview host belong to the contenteditable tree.
export function bindTableReferences(editor: Vditor, tools: TableReferenceTools) {
  const input = editor.vditor.ir!.element;
  const mounted = new Map<Element, { host: HTMLElement; root: Root; source: string }>();
  const selector = 'div[data-type="code-block"]';
  const inspect = (block: Element) => {
    const source = block.querySelector(':scope > pre > code.language-' + referenceLanguage)?.textContent?.trim();
    const ref = source && parseTableReference(source);
    const existing = mounted.get(block);
    if (existing && existing.source === source && existing.host.parentElement === block) return;
    if (existing) {
      existing.root.unmount();
      existing.host.remove();
      mounted.delete(block);
    }
    block.querySelector(':scope > .ref-host')?.remove();
    if (!ref || !source) return;
    const host = document.createElement('div');
    host.className = 'ref-host vditor-ir__preview';
    host.contentEditable = 'false';
    block.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const root = createRoot(shadow);
    mounted.set(block, { source, host, root });
    root.render(<><link rel="stylesheet" href="./index.css" />
      <TableReferenceCard reference={ref} tools={tools} onRemove={() => {
        input.focus({ preventScroll: true });
        const range = document.createRange();
        editor.vditor.undo?.addToUndoStack(editor.vditor);
        range.setStartBefore(block);
        range.collapse(true);
        block.remove();
        selectRange(range);
        editor.vditor.undo?.addToUndoStack(editor.vditor);
      }} /></>);
  };

  input.querySelectorAll(selector).forEach(inspect);
  const observer = new MutationObserver(records => {
    const changed = new Set<Element>();
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const owner = target?.closest(selector);
      if (owner) changed.add(owner);
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(selector)) changed.add(node);
        node.querySelectorAll(selector).forEach(block => changed.add(block));
      }
    }
    for (const [block, entry] of mounted) {
      if (!input.contains(block)) { entry.root.unmount(); mounted.delete(block); }
    }
    for (const block of changed) if (input.contains(block)) inspect(block);
  });
  observer.observe(input, { childList: true, characterData: true, subtree: true });
  return () => {
    observer.disconnect();
    for (const { root } of mounted.values()) queueMicrotask(() => root.unmount());
    mounted.clear();
  };
}
