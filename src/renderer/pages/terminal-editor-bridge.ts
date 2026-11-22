import { useCallback, useLayoutEffect, useRef } from 'react';
import type { Terminal } from '@xterm/xterm';

interface EditorReply {
  count: number;
  rows: string[];
}

let sequence = 0;

// A request is local to one docked prompt. Later keystrokes can supersede it.
export function useEditorRequest(term: Terminal, ready: boolean) {
  const pending = useRef<{ id: number; accept: (reply: EditorReply) => void } | undefined>(undefined);
  const deferred = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (ready && deferred.current) {
      term.input(deferred.current, false);
      deferred.current = undefined;
    }
  }, [ready, term]);
  useLayoutEffect(() => {
    const handler = term.parser.registerOscHandler(9272, data => {
      const request = pending.current;
      if (!request) return true;
      const [id, count, encoded] = data.split(':');
      if (Number(id) !== request.id || encoded === undefined) return true;
      pending.current = undefined;
      let text: string;
      try {
        text = new TextDecoder().decode(Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0)));
      } catch { return true; }
      request.accept({ count: Number(count), rows: text.split('\0').slice(0, -1) });
      return true;
    });
    return () => { pending.current = undefined; handler.dispose(); };
  }, [term]);
  return useCallback((action: 'c' | 'h' | 's' | 'p' | 'b', text: string, cursor: number, accept: (reply: EditorReply) => void, offset = 0) => {
    const id = ++sequence;
    pending.current = { id, accept };
    const packet = `\x1b[9272~${id}:${action}:${cursor}:${offset}:${encodeURIComponent(text)};`;
    if (ready) term.input(packet, false);
    else deferred.current = packet;
  }, [term, ready]);
}
