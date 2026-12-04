import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  HINT_OPEN_DELAY_MS,
  HINT_WARM_DELAY_MS,
  HINT_WARM_WINDOW_MS,
} from '../src/renderer/components/icon-button-hints';
import {
  actionToolId,
  partitionTerminalTools,
  shouldCompactPinnedTools,
  TerminalToolPicker,
  type TerminalTool,
} from '../src/renderer/pages/terminal-tool-picker';

type ElementNode = DefaultTreeAdapterMap['element'];
type ChildNode = DefaultTreeAdapterMap['childNode'];

function isElement(node: ChildNode): node is ElementNode {
  return 'tagName' in node;
}

function walkElements(nodes: ChildNode[], visit: (el: ElementNode) => void): void {
  for (const node of nodes) {
    if (isElement(node)) {
      visit(node);
      walkElements(node.childNodes, visit);
    }
  }
}

function getAttr(el: ElementNode, name: string): string | undefined {
  return el.attrs.find(attr => attr.name === name)?.value;
}

function hasClass(el: ElementNode, className: string): boolean {
  const value = getAttr(el, 'class') ?? '';
  return value.split(/\s+/).includes(className);
}

function textOf(node: ChildNode | DefaultTreeAdapterMap['documentFragment']): string {
  if ('value' in node) return node.value;
  if ('childNodes' in node) return node.childNodes.map(textOf).join('');
  return '';
}

function sampleTools(): TerminalTool[] {
  const noop = () => {};
  return [
    { id: 'ssh', name: 'SSH 主机', icon: 'server', open: noop },
    { id: 'tunnels', name: 'SSH 隧道', icon: 'link', open: noop },
    { id: 'files', name: 'SSH 文件传输', icon: 'folder', disabled: true, title: '等待远端报告当前目录', open: noop },
    { id: 'pm2', name: 'PM2 进程', icon: 'listProcesses', pressed: true, open: noop },
    { id: 'nginx', name: 'Nginx 管理', icon: 'globe', open: noop },
    { id: 'new-action', name: '新增运维按钮', icon: 'plus', open: noop },
    { id: actionToolId('qa-be'), name: 'qa-be', icon: 'play', showName: true, title: 'qa-be（右键编辑）', edit: noop, open: noop },
  ];
}

test('partitionTerminalTools separates built-in tools from custom actions and places new-action last', () => {
  const { builtin, actions } = partitionTerminalTools(sampleTools());
  assert.deepEqual(
    builtin.map(tool => tool.id),
    ['ssh', 'tunnels', 'files', 'pm2', 'nginx'],
  );
  assert.deepEqual(
    actions.map(tool => tool.id),
    [actionToolId('qa-be'), 'new-action'],
  );
});

test('shouldCompactPinnedTools expands when space allows and degrades to icon-only with hysteresis when cramped', () => {
  const base = {
    barInnerWidth: 1000,
    tabsWidth: 260,
    newTabWidth: 54,
    fixedToolsWidth: 220,
    expandedPinsWidth: 320,
    barGap: 6,
  };
  // Total required: 260 + 54 + 220 + 320 + 12 + 12(breathing) = 878 <= 1000 -> expanded.
  assert.equal(shouldCompactPinnedTools({ ...base, currentlyCompact: false }), false);

  // Shrink bar so expanded pins no longer fit -> compact.
  assert.equal(shouldCompactPinnedTools({ ...base, barInnerWidth: 850, currentlyCompact: false }), true);

  // Inside hysteresis band (required 878, barInnerWidth 890 -> 890 - 20 = 870 < 878): stay compact to prevent flicker.
  assert.equal(shouldCompactPinnedTools({ ...base, barInnerWidth: 890, currentlyCompact: true }), true);

  // Once enough room returns beyond hysteresis (910 - 20 = 890 >= 878): expand back to icon + label.
  assert.equal(shouldCompactPinnedTools({ ...base, barInnerWidth: 910, currentlyCompact: true }), false);

  // Zero pinned tools never compacts.
  assert.equal(
    shouldCompactPinnedTools({ ...base, barInnerWidth: 300, expandedPinsWidth: 0, currentlyCompact: true }),
    false,
  );
});

test('TerminalToolPicker renders tile grid panels with fast data-hint attributes and no blocking native title', () => {
  const tools = sampleTools();
  const html = renderToStaticMarkup(<TerminalToolPicker tools={tools} initialPins={['ssh', 'pm2', actionToolId('qa-be')]} />);
  const fragment = parseFragment(html);

  const grids: ElementNode[] = [];
  const tiles: ElementNode[] = [];
  const pinnedButtons: ElementNode[] = [];
  const buttonsWithNativeTitle: ElementNode[] = [];

  walkElements(fragment.childNodes, el => {
    if (hasClass(el, 'terminal-tool-grid')) grids.push(el);
    if (hasClass(el, 'terminal-tool-tile')) tiles.push(el);
    if (hasClass(el, 'terminal-pinned-tool')) pinnedButtons.push(el);
    if (el.tagName === 'button' && getAttr(el, 'title') !== undefined) {
      buttonsWithNativeTitle.push(el);
    }
  });

  assert.equal(grids.length, 2, 'should render built-in tools grid and actions grid');
  assert.equal(tiles.length, tools.length, 'every tool should render as a tile card');
  assert.equal(buttonsWithNativeTitle.length, 0, 'no toolbar or panel button should carry native title that delays hover hints');

  // Expanded by default: every pinned tool renders icon + visible label text.
  assert.equal(pinnedButtons.length, 3);
  for (const btn of pinnedButtons) {
    assert.equal(getAttr(btn, 'data-compact'), 'false');
    const label = getAttr(btn, 'aria-label');
    assert.ok(label && textOf(btn).includes(label), `expanded pinned button "${label}" should render its label text`);
  }

  // Disabled tool carries its explanation hint on the tile wrapper so hover works even when button is disabled.
  const disabledTile = tiles.find(tile => getAttr(tile, 'data-hint') === '等待远端报告当前目录');
  assert.ok(disabledTile, 'disabled tool tile should expose data-hint on wrapper');
});

test('TerminalToolPicker compact mode hides pinned labels and exposes fast data-hint hover labels', () => {
  const html = renderToStaticMarkup(
    <TerminalToolPicker tools={sampleTools()} initialPins={['ssh', 'pm2']} initialCompact />,
  );
  const fragment = parseFragment(html);
  const pinnedButtons: ElementNode[] = [];

  walkElements(fragment.childNodes, el => {
    if (hasClass(el, 'terminal-pinned-tool')) pinnedButtons.push(el);
  });

  assert.equal(pinnedButtons.length, 2);
  for (const btn of pinnedButtons) {
    assert.equal(getAttr(btn, 'data-compact'), 'true');
    assert.equal(textOf(btn).trim(), '', 'compact pinned tool should render icon-only without label text');
    assert.equal(getAttr(btn, 'data-hint'), getAttr(btn, 'aria-label'), 'compact pinned tool must expose data-hint');
  }
});

test('icon-button-hints uses snappy hover delays and terminal tool styles obey no-single-edge-stripe rule', () => {
  assert.ok(HINT_OPEN_DELAY_MS <= 100, `expected fast open delay <= 100ms, got ${HINT_OPEN_DELAY_MS}`);
  assert.ok(HINT_WARM_DELAY_MS <= 30, `expected fast warm switch delay <= 30ms, got ${HINT_WARM_DELAY_MS}`);
  assert.ok(HINT_WARM_WINDOW_MS >= 200, 'warm window should cover moving between adjacent toolbar icons');

  const css = readFileSync(path.resolve('src/renderer/pages/terminal.css'), 'utf8');
  const toolCssMatch = css.match(/\/\* Terminal tool panel[\s\S]*?\/\* End terminal tool panel \*\//);
  assert.ok(toolCssMatch, 'terminal.css should contain marked terminal tool panel rules');
  const toolCss = toolCssMatch[0];
  assert.doesNotMatch(
    toolCss,
    /border-(left|right|top|bottom)\s*:\s*[2-9]px/,
    'tool panel CSS must not use single-edge accent stripes',
  );
});
