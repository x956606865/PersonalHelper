import { useRef, type RefObject } from 'react';
import { Icon } from '../components/icon';

export function TerminalCommandEditor({ input, directory, fontFamily, fontSize, submit, transfer, recent }: {
  input: RefObject<HTMLTextAreaElement | null>;
  directory: string;
  fontFamily: string;
  fontSize: number;
  submit: (text: string) => void;
  transfer: (text: string, afterCursor: number, key: string) => void;
  recent: readonly string[];
}) {
  const historyIndex = useRef<number | undefined>(undefined);
  const savedDraft = useRef('');
  const execute = () => submit(input.current!.value);
  return <div className="terminal-command-editor" onClick={() => input.current?.focus()}>
    <div className="entry-directory" title={directory}>
      <Icon name="folder" size={14}/><span>{directory}</span>
    </div>
    <div className="entry-line">
      <Icon name="chevronRight" size={16}/>
      <textarea ref={input} aria-label="命令编辑器" rows={1} spellCheck={false}
        autoCapitalize="off" autoCorrect="off" placeholder="输入命令" style={{fontFamily, fontSize}}
        onInput={() => { historyIndex.current = undefined; }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          const field = event.currentTarget;
          if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey) {
            event.preventDefault(); execute(); return;
          }
          const backward = event.key === 'ArrowUp';
          if (!event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey &&
              (backward || event.key === 'ArrowDown') && field.selectionStart === field.selectionEnd &&
              !(backward ? field.value.slice(0, field.selectionStart) : field.value.slice(field.selectionEnd)).includes('\n')) {
            if (backward && !recent.length) {
              event.preventDefault();
              transfer(field.value, Array.from(field.value.slice(field.selectionEnd)).length, '\x1b[A');
              return;
            }
            const at = historyIndex.current ?? recent.length;
            const next = at + (backward ? -1 : 1);
            if (next >= 0 && next <= recent.length) {
              if (historyIndex.current === undefined) savedDraft.current = field.value;
              field.value = recent[next] ?? savedDraft.current;
              historyIndex.current = next;
              field.setSelectionRange(field.value.length, field.value.length);
              event.preventDefault(); return;
            }
          }
          // Completion, reverse search and job control use the actual login shell's keymap.
          let key: string | undefined;
          if (event.key === 'Tab' && !event.shiftKey) key = '\t';
          if (event.ctrlKey && !event.metaKey && ['r', 'c', 'd', 'z', 'l'].includes(event.key)) {
            key = String.fromCharCode(event.key.charCodeAt(0) - 96);
          }
          if (key !== undefined) {
            event.preventDefault();
            transfer(field.value, Array.from(field.value.slice(field.selectionEnd)).length, key);
          }
        }} />
      <div className="entry-actions">
        <span title="Shift + Return">⇧↵ 换行</span>
        <button type="button" aria-label="执行命令" title="执行命令（↵）" onClick={event => { event.stopPropagation(); execute(); }}>↵</button>
      </div>
    </div>
  </div>;
}
