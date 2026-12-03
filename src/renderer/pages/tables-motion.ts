import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

const FLIP_DURATION_MS = 230;
const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

function shouldReduceMotion(): boolean {
  return (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function dismissTableSurface(element: HTMLElement | null, close: () => void) {
  if (!element || shouldReduceMotion()) { close(); return; }
  if (element.inert) return;
  element.inert = true;
  element.dataset.leaving = 'true';
  const exit = element.getAnimations().find(animation =>
    animation instanceof CSSAnimation && animation.animationName.endsWith('-out'));
  if (!exit) { close(); return; }
  void exit.finished.catch(() => {}).then(() => { if (element.isConnected) close(); });
}

function cancelRunningAnimations(el: HTMLElement): void {
  if (typeof el.getAnimations !== 'function') return;
  for (const anim of el.getAnimations()) {
    anim.cancel();
  }
}

/**
 * CSP-safe FLIP (`First -> Last -> Invert -> Play`) glide animation using Web Animations API.
 * Never touches DOM inline `style` attributes (`style-src 'self'` safe).
 */
export function useFlipElements(opts: {
  scrollerRef: RefObject<HTMLElement | null>;
  scopeKey: string;
  orderKey: string;
  selector: string;
  idAttr: string;
  axis?: 'x' | 'y' | 'both';
}): void {
  const { scrollerRef, scopeKey, orderKey, selector, idAttr, axis = 'both' } = opts;
  const prevScopeRef = useRef<string | null>(null);
  const prevOrderRef = useRef<string | null>(null);
  const prevCoordsRef = useRef<Map<string, { x: number; y: number }>>(new Map());

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    const elements = Array.from(scroller.querySelectorAll<HTMLElement>(selector));
    for (const el of elements) cancelRunningAnimations(el);

    const scrollLeft = scroller.scrollLeft;
    const scrollTop = scroller.scrollTop;
    const nextCoords = new Map<string, { x: number; y: number }>();
    const elementById = new Map<string, HTMLElement>();

    for (const el of elements) {
      const id = el.getAttribute(idAttr);
      if (!id) continue;
      const rect = el.getBoundingClientRect();
      nextCoords.set(id, { x: rect.left + scrollLeft, y: rect.top + scrollTop });
      elementById.set(id, el);
    }

    const sameScope = prevScopeRef.current === scopeKey;
    const orderChanged = prevOrderRef.current !== null && prevOrderRef.current !== orderKey;

    if (sameScope && orderChanged && !shouldReduceMotion()) {
      let animatedCount = 0;
      for (const [id, next] of nextCoords) {
        if (animatedCount >= 80) break;
        const prev = prevCoordsRef.current.get(id);
        const el = elementById.get(id);
        if (!prev || !el || typeof el.animate !== 'function') continue;
        const dx = axis === 'y' ? 0 : Math.round(prev.x - next.x);
        const dy = axis === 'x' ? 0 : Math.round(prev.y - next.y);
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
        el.animate(
          [
            { transform: `translate(${dx}px, ${dy}px)` },
            { transform: 'translate(0px, 0px)' },
          ],
          { duration: FLIP_DURATION_MS, easing: FLIP_EASING },
        );
        animatedCount += 1;
      }
    }

    prevScopeRef.current = scopeKey;
    prevOrderRef.current = orderKey;
    prevCoordsRef.current = nextCoords;
  });
}

/**
 * Horizontal FLIP glide for whole table columns (`<th>` + all matching `<td>` cells in that column).
 */
export function useFlipTableColumns(opts: {
  scrollerRef: RefObject<HTMLElement | null>;
  scopeKey: string;
  colOrderKey: string;
}): void {
  const { scrollerRef, scopeKey, colOrderKey } = opts;
  const prevScopeRef = useRef<string | null>(null);
  const prevOrderRef = useRef<string | null>(null);
  const prevColXRef = useRef<Map<string, number>>(new Map());

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    const headers = Array.from(scroller.querySelectorAll<HTMLElement>('th[data-col-id]'));
    for (const th of headers) cancelRunningAnimations(th);
    const cells = Array.from(scroller.querySelectorAll<HTMLElement>('td[data-col-track]'));
    for (const td of cells) cancelRunningAnimations(td);

    const scrollLeft = scroller.scrollLeft;
    const nextColX = new Map<string, number>();
    for (const th of headers) {
      const colId = th.getAttribute('data-col-id');
      if (!colId) continue;
      nextColX.set(colId, th.getBoundingClientRect().left + scrollLeft);
    }

    const sameScope = prevScopeRef.current === scopeKey;
    const orderChanged = prevOrderRef.current !== null && prevOrderRef.current !== colOrderKey;

    if (sameScope && orderChanged && !shouldReduceMotion()) {
      const deltaByCol = new Map<string, number>();
      for (const [colId, nextX] of nextColX) {
        const prevX = prevColXRef.current.get(colId);
        if (prevX === undefined) continue;
        const dx = Math.round(prevX - nextX);
        if (Math.abs(dx) >= 2) deltaByCol.set(colId, dx);
      }

      if (deltaByCol.size > 0) {
        for (const th of headers) {
          const colId = th.getAttribute('data-col-id');
          const dx = colId ? deltaByCol.get(colId) : undefined;
          if (dx && typeof th.animate === 'function') {
            th.animate(
              [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0px)' }],
              { duration: FLIP_DURATION_MS, easing: FLIP_EASING },
            );
          }
        }
        for (const td of cells) {
          const colId = td.getAttribute('data-col-track');
          const dx = colId ? deltaByCol.get(colId) : undefined;
          if (dx && typeof td.animate === 'function') {
            td.animate(
              [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0px)' }],
              { duration: FLIP_DURATION_MS, easing: FLIP_EASING },
            );
          }
        }
      }
    }

    prevScopeRef.current = scopeKey;
    prevOrderRef.current = colOrderKey;
    prevColXRef.current = nextColX;
  });
}

/**
 * Brief settle highlight ID (`720ms`) so the user's eye locks onto the newly landed row, column, or card.
 */
export function useSettleHighlight(durationMs = 720): [string | null, (id: string) => void] {
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const flash = (id: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setHighlightedId(id);
    timerRef.current = setTimeout(() => {
      setHighlightedId((cur) => (cur === id ? null : cur));
      timerRef.current = null;
    }, durationMs);
  };

  return [highlightedId, flash];
}
