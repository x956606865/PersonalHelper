import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { useEditorRequest } from './terminal-editor-bridge';

function draftAtEnd(field: HTMLTextAreaElement | null) {
  if (field && document.activeElement === field && field.selectionStart === field.value.length &&
      field.selectionEnd === field.value.length && field.value.trim()) return field.value;
}

export function useHistorySuggestion(input: RefObject<HTMLTextAreaElement | null>, request: ReturnType<typeof useEditorRequest>, paused: boolean) {
  const [prefix, setPrefix] = useState<string>();
  const [match, setMatch] = useState<{ prefix: string; suffix: string }>();
  const dismissed = useRef<string>(undefined);
  const composing = useRef(false);
  const overlay = useRef<HTMLDivElement>(null);
  const refresh = () => {
    const field = input.current;
    if (field?.value !== dismissed.current) dismissed.current = undefined;
    const draft = draftAtEnd(field);
    setPrefix(composing.current || draft === dismissed.current ? undefined : draft);
  };
  const dismiss = () => {
    dismissed.current = input.current?.value;
    setPrefix(undefined);
  };
  useEffect(() => {
    setMatch(undefined);
    if (!prefix || paused) return;
    let active = true;
    // Coalesce typing before querying the foreground shell's own history.
    const current = () => active && dismissed.current !== prefix && draftAtEnd(input.current) === prefix;
    const timer = window.setTimeout(() => {
      if (current()) request('s', prefix, 0, reply => {
        const command = reply.rows[0];
        if (current() && command?.startsWith(prefix) && command.length > prefix.length) {
          setMatch({ prefix, suffix: command.slice(prefix.length) });
        }
      });
    }, 100);
    return () => { active = false; window.clearTimeout(timer); };
  }, [prefix, paused, request, input]);

  const visible = !paused && match && match.prefix === prefix ? match : undefined;
  const syncScroll = () => {
    if (overlay.current && input.current) overlay.current.scrollTop = input.current.scrollTop;
  };
  useLayoutEffect(syncScroll, [visible, input]);
  const accept = () => {
    if (!visible || draftAtEnd(input.current) !== visible.prefix) return false;
    // Insert as one native editing operation so Command-Z can undo acceptance.
    return document.execCommand('insertText', false, visible.suffix);
  };
  const preview = visible && <div ref={overlay} className="entry-suggestion" aria-hidden="true">
    <span>{visible.prefix}</span><wbr/><span className="entry-suggestion-suffix">{visible.suffix}</span>
  </div>;
  return { preview, accept, dismiss, refresh, syncScroll,
    blur: () => setPrefix(undefined),
    compose: (active: boolean) => { composing.current = active; refresh(); } };
}
