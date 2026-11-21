import { useLayoutEffect, useRef } from 'react';
import type { WallPin } from '../../contracts/pinboard';

export function usePinGrid(pins: WallPin[]) {
  const grid = useRef<HTMLDivElement>(null);
  // Leave each card in grid flow to preserve its neighbours' slots. A moved card's
  // translation subtracts its current grid origin so its saved canvas point stays fixed.
  useLayoutEffect(() => {
    const el = grid.current!;
    function measure() {
      for (const card of el.querySelectorAll<HTMLElement>('.wall-note')) {
        card.style.setProperty('--slot-x', card.offsetLeft + 'px');
        card.style.setProperty('--slot-y', card.offsetTop + 'px');
      }
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pins]);

  return grid;
}
