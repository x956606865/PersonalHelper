import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ChatTurn } from './conversation';

// Follow new output until the reader scrolls up. A new question starts at the latest turn.
export function ChatTranscript({turns, className, children}: {turns: ChatTurn[]; className: string; children: ReactNode}) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const latest = turns.at(-1);
  useLayoutEffect(() => { following.current = true; }, [turns.length]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [turns.length, latest?.answer, latest?.complete]);
  return <div ref={viewport} className={className} onScroll={event => {
    const el = event.currentTarget;
    following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 4;
  }}>{children}</div>;
}
