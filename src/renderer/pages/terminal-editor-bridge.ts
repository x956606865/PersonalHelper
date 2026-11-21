import { useLayoutEffect, useRef } from 'react';
import type { Terminal } from '@xterm/xterm';

interface EditorReply {
  cursor: number;
  count: number;
  rows: string[];
}

let sequence = 0;

// A request is local to one docked prompt. Later keystrokes can supersede it.
export function useEditorRequest(term: Terminal) {
  const pending = useRef<{ id: number; accept: (reply: EditorReply) => void } | undefined>(undefined);
  useLayoutEffect(() => {
    const handler = term.parser.registerOscHandler(9272, data => {
      const request = pending.current;
      if (!request) return true;
      const [id, cursor, count, encoded] = data.split(':');
      if (Number(id) !== request.id || encoded === undefined) return true;
      pending.current = undefined;
      let text: string;
      try {
        text = new TextDecoder().decode(Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0)));
      } catch { return true; }
      request.accept({ cursor: Number(cursor), count: Number(count), rows: text.split('\0').slice(0, -1) });
      return true;
    });
    return () => { pending.current = undefined; handler.dispose(); };
  }, [term]);
  return (action: 'c' | 'h', text: string, cursor: number, choice: number, accept: (reply: EditorReply) => void) => {
    const id = ++sequence;
    pending.current = { id, accept };
    term.input(`\x1b[9272~${id}:${action}:${cursor}:${choice}:${encodeURIComponent(text)};`, false);
  };
}
