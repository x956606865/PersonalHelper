export type SplitAxis = 'row' | 'column';
export interface ContainerShellTarget { source:string; token:string; id:string; name:string; host:string; context:string }
export interface Pane {
  container?:ContainerShellTarget;
  remoteDirectory?:string;
  dockerContext?:string;
  pm2Home?:string;
  ssh?:import('../../contracts/ssh').SshHost;
  kind: 'pane';
  id: string;
  state: 'starting' | 'running' | 'exited' | 'failed';
  title: string;
  message: string;
  directoryFrom?: string;
  initialCommand?:{command:string; replies:[string,string][]};
  approvalTicket?: string;
  cwd?: string;
}
export interface Split {
  kind: 'split';
  id: string;
  axis: SplitAxis;
  ratio: number;
  first: Layout;
  second: Layout;
}
export type Layout = Pane | Split;
export interface PaneRect { x: number; y: number; width: number; height: number }
export interface PlacedPane { pane: Pane; rect: PaneRect }
export interface Divider { split: Split; rect: PaneRect }

export type PaneDirection = 'left' | 'right' | 'up' | 'down';

// Only consider panes sharing the requested edge. Prefer the longest shared segment,
// keeping layout order (top/left first) when two neighbors share it equally.
export function adjacentPane(panes: PlacedPane[], id: string, direction: PaneDirection): Pane | undefined {
  const from = panes.find(item => item.pane.id === id)?.rect;
  if (!from) return;
  const horizontal = direction === 'left' || direction === 'right';
  const forward = direction === 'right' || direction === 'down';
  const pos = horizontal ? 'x' : 'y', size = horizontal ? 'width' : 'height';
  const cross = horizontal ? 'y' : 'x', span = horizontal ? 'height' : 'width';
  const edge = from[pos] + (forward ? from[size] : 0);
  let best: Pane | undefined;
  let bestOverlap = 0;
  for (const { pane, rect } of panes) {
    const nearEdge = rect[pos] + (forward ? 0 : rect[size]);
    if (pane.id === id || Math.abs(nearEdge - edge) > 1e-8) continue;
    const overlap = Math.min(from[cross] + from[span], rect[cross] + rect[span]) - Math.max(from[cross], rect[cross]);
    if (overlap > bestOverlap) { best = pane; bestOverlap = overlap; }
  }
  return best;
}

export function newPane(directoryFrom?: string): Pane {
  return { kind: 'pane', id: crypto.randomUUID(), directoryFrom, state: 'starting', title: '', message: '' };
}

// Returning null removes a node; its surviving sibling then occupies the whole former split.
export function replaceNode(layout: Layout, id: string, replace: (node: Layout) => Layout | null): Layout | null {
  if (layout.id === id) return replace(layout);
  if (layout.kind === 'pane') return layout;
  const first = replaceNode(layout.first, id, replace);
  const second = replaceNode(layout.second, id, replace);
  if (!first) return second;
  if (!second) return first;
  if (first === layout.first && second === layout.second) return layout;
  return { ...layout, first, second };
}

// Container sessions are transient. Keep the other panes in a mixed tab on restart.
export function restorableLayout(node:Layout):Layout|null {
  if (node.kind === 'pane') return node.container ? null : node;
  const first=restorableLayout(node.first), second=restorableLayout(node.second);
  if (!first || !second) return first ?? second;
  return first===node.first && second===node.second ? node : {...node,first,second};
}

// Return flat, stably keyed surfaces so editing a split never remounts its PTY views.
export function placeLayout(root: Layout) {
  const panes: PlacedPane[] = [];
  const dividers: Divider[] = [];
  function visit(node: Layout, rect: PaneRect) {
    if (node.kind === 'pane') { panes.push({ pane: node, rect }); return; }
    dividers.push({ split: node, rect });
    if (node.axis === 'row') {
      const width = rect.width * node.ratio;
      visit(node.first, { ...rect, width });
      visit(node.second, { ...rect, x: rect.x + width, width: rect.width - width });
    } else {
      const height = rect.height * node.ratio;
      visit(node.first, { ...rect, height });
      visit(node.second, { ...rect, y: rect.y + height, height: rect.height - height });
    }
  }
  visit(root, { x: 0, y: 0, width: 100, height: 100 });
  return { panes, dividers };
}
