import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from '../components/icon';

export interface TerminalTool {
  id: string;
  name: string;
  icon: IconName;
  showName?: boolean;
  disabled?: boolean;
  pressed?: boolean;
  title?: string;
  edit?: () => void;
  open: () => void;
}

export interface PinFitInput {
  barInnerWidth: number;
  tabsWidth: number;
  newTabWidth: number;
  fixedToolsWidth: number;
  expandedPinsWidth: number;
  barGap: number;
  currentlyCompact: boolean;
}

const COMPACT_HYSTERESIS_PX = 20;
const MIN_TOOLBAR_BREATHING_PX = 12;

export function shouldCompactPinnedTools(input: PinFitInput): boolean {
  if (input.expandedPinsWidth <= 0 || input.barInnerWidth <= 0) return false;
  // Two gaps in .terminal-bar separate tablist, new-tab controls, and terminal-tools.
  const required =
    input.tabsWidth +
    input.newTabWidth +
    input.fixedToolsWidth +
    input.expandedPinsWidth +
    input.barGap * 2 +
    MIN_TOOLBAR_BREATHING_PX;
  const threshold = input.currentlyCompact
    ? input.barInnerWidth - COMPACT_HYSTERESIS_PX
    : input.barInnerWidth;
  return required > threshold;
}

export function partitionTerminalTools(tools: TerminalTool[]): {
  builtin: TerminalTool[];
  actions: TerminalTool[];
} {
  const builtin: TerminalTool[] = [];
  const savedActions: TerminalTool[] = [];
  let createAction: TerminalTool | undefined;
  for (const tool of tools) {
    if (tool.id === 'new-action') {
      createAction = tool;
    } else if (tool.id.startsWith('saved:')) {
      savedActions.push(tool);
    } else {
      builtin.push(tool);
    }
  }
  const actions = createAction ? [...savedActions, createAction] : savedActions;
  return { builtin, actions };
}

const preference = 'reipanel.terminal.pinnedTools';

function readPins(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(preference) ?? '[]');
    return Array.isArray(value)
      ? [...new Set(value.filter((id): id is string => typeof id === 'string'))]
      : [];
  } catch {
    return [];
  }
}

export const actionToolId = (name: string) => 'saved:' + name;
export const isActionPinned = (name: string) => readPins().includes(actionToolId(name));

function savePins(pins: string[]) {
  localStorage.setItem(preference, JSON.stringify(pins));
  window.dispatchEvent(new Event('terminal-pins-changed'));
}

export function setActionPin(name: string, pinned: boolean, oldName?: string) {
  const pins = readPins();
  const id = actionToolId(name);
  const old = actionToolId(oldName ?? name);
  if (old === id && pins.includes(id) === pinned) return;
  const next = pins.flatMap(item => (item === old ? (pinned ? [id] : []) : [item]));
  if (pinned && !next.includes(id)) next.push(id);
  savePins([...new Set(next)]);
}

interface TerminalToolPickerProps {
  tools: TerminalTool[];
  initialPins?: string[];
  initialCompact?: boolean;
}

export function TerminalToolPicker({
  tools,
  initialPins,
  initialCompact = false,
}: TerminalToolPickerProps) {
  const [pins, setPins] = useState<string[]>(() => initialPins ?? readPins());
  const [compact, setCompact] = useState<boolean>(initialCompact);
  const compactRef = useRef<boolean>(initialCompact);
  compactRef.current = compact;

  const menu = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === preference || event.key === null) setPins(readPins());
    };
    const refresh = () => setPins(readPins());
    window.addEventListener('terminal-pins-changed', refresh);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('terminal-pins-changed', refresh);
    };
  }, []);

  const pinnedTools = useMemo(
    () =>
      pins
        .map(toolId => tools.find(item => item.id === toolId))
        .filter((tool): tool is TerminalTool => Boolean(tool)),
    [pins, tools],
  );

  const { builtin, actions } = useMemo(() => partitionTerminalTools(tools), [tools]);

  const measureFit = useCallback(() => {
    const triggerEl = triggerRef.current;
    const measureEl = measureRef.current;
    if (!triggerEl || !measureEl || pinnedTools.length === 0) {
      if (compactRef.current) {
        compactRef.current = false;
        setCompact(false);
      }
      return;
    }
    const toolsEl = triggerEl.closest<HTMLElement>('.terminal-tools');
    const barEl = toolsEl?.closest<HTMLElement>('.terminal-bar');
    if (!toolsEl || !barEl) return;

    const barStyle = getComputedStyle(barEl);
    const barInnerWidth =
      barEl.clientWidth -
      (parseFloat(barStyle.paddingLeft) || 0) -
      (parseFloat(barStyle.paddingRight) || 0);
    if (barInnerWidth <= 0) return;

    const barGap = parseFloat(barStyle.columnGap || barStyle.gap) || 6;
    const toolsStyle = getComputedStyle(toolsEl);
    const toolsGap = parseFloat(toolsStyle.columnGap || toolsStyle.gap) || 2;

    const tablistEl = barEl.querySelector<HTMLElement>('.terminal-tablist');
    const newTabEl = barEl.querySelector<HTMLElement>('.terminal-new-tab');
    const tabsWidth = tablistEl ? tablistEl.scrollWidth : 0;
    const newTabWidth = newTabEl ? newTabEl.offsetWidth : 0;

    let fixedToolsWidth = 0;
    let fixedCount = 0;
    for (const child of Array.from(toolsEl.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (
        child.classList.contains('terminal-pinned-tool') ||
        child.classList.contains('terminal-pinned-measure') ||
        child.hasAttribute('popover')
      ) {
        continue;
      }
      const width = child.offsetWidth;
      if (width <= 0) continue;
      const childStyle = getComputedStyle(child);
      const margins =
        (parseFloat(childStyle.marginLeft) || 0) + (parseFloat(childStyle.marginRight) || 0);
      fixedToolsWidth += width + margins;
      fixedCount += 1;
    }
    // Include gaps between fixed items plus the gap between the pinned group and the picker trigger.
    fixedToolsWidth += fixedCount * toolsGap;

    const expandedPinsWidth = Math.ceil(measureEl.getBoundingClientRect().width);
    const nextCompact = shouldCompactPinnedTools({
      barInnerWidth,
      tabsWidth,
      newTabWidth,
      fixedToolsWidth,
      expandedPinsWidth,
      barGap,
      currentlyCompact: compactRef.current,
    });
    if (nextCompact !== compactRef.current) {
      compactRef.current = nextCompact;
      setCompact(nextCompact);
    }
  }, [pinnedTools.length]);

  useLayoutEffect(() => {
    measureFit();
  }, [measureFit, pinnedTools]);

  useEffect(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;
    const toolsEl = triggerEl.closest<HTMLElement>('.terminal-tools');
    const barEl = toolsEl?.closest<HTMLElement>('.terminal-bar');
    if (!toolsEl || !barEl) return;
    const tablistEl = barEl.querySelector<HTMLElement>('.terminal-tablist');

    const schedule = () => measureFit();
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : undefined;
    resizeObserver?.observe(barEl);
    resizeObserver?.observe(toolsEl);
    if (tablistEl) resizeObserver?.observe(tablistEl);

    const mutationObserver =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(schedule) : undefined;
    if (tablistEl) {
      mutationObserver?.observe(tablistEl, { childList: true, subtree: true, characterData: true });
    }
    mutationObserver?.observe(toolsEl, { childList: true });

    window.addEventListener('resize', schedule);
    document.fonts?.ready.then(schedule);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [measureFit]);

  function togglePin(toolId: string) {
    const current = readPins();
    const next = current.includes(toolId)
      ? current.filter(existing => existing !== toolId)
      : [...current, toolId];
    savePins(next);
  }

  function launch(tool: TerminalTool) {
    menu.current?.hidePopover();
    tool.open();
  }

  function renderTile(tool: TerminalTool) {
    const pinned = pins.includes(tool.id);
    const pinLabel = (pinned ? '取消固定' : '固定') + tool.name;
    const isCreate = tool.id === 'new-action';
    const disabledHint = tool.disabled ? (tool.title ?? `${tool.name}（当前不可用）`) : undefined;
    return (
      <div className="terminal-tool-tile" key={tool.id} data-hint={disabledHint}>
        {tool.edit && (
          <button
            type="button"
            className="terminal-icon terminal-tool-edit"
            aria-label={'编辑 ' + tool.name}
            data-hint="编辑运维按钮"
            onClick={() => {
              menu.current?.hidePopover();
              tool.edit?.();
            }}
          >
            <Icon name="pencil" size={12} />
          </button>
        )}
        <button
          type="button"
          className="terminal-icon terminal-pin"
          aria-label={pinLabel}
          data-hint={pinLabel}
          aria-pressed={pinned}
          onClick={() => togglePin(tool.id)}
        >
          <Icon name="pin" size={12} />
        </button>
        <button
          type="button"
          className="terminal-tool-launch"
          data-create={isCreate ? 'true' : undefined}
          data-hint={!tool.disabled ? tool.title : undefined}
          disabled={tool.disabled}
          aria-pressed={tool.pressed}
          onClick={() => launch(tool)}
        >
          <span className="terminal-tool-glyph" aria-hidden="true">
            <Icon name={tool.icon} size={16} />
          </span>
          <span className="terminal-tool-label">{tool.name}</span>
        </button>
      </div>
    );
  }

  return (
    <>
      {pinnedTools.length > 0 && (
        <div
          ref={measureRef}
          className="terminal-pinned-measure"
          aria-hidden="true"
        >
          {pinnedTools.map(tool => (
            <span className="terminal-pinned-measure-item" key={tool.id}>
              <Icon name={tool.icon} size={16} />
              <span>{tool.name}</span>
            </span>
          ))}
        </div>
      )}
      {pinnedTools.map(tool => {
        const hintText = compact
          ? (tool.title ?? tool.name)
          : (tool.title ?? (tool.name.length > 9 ? tool.name : undefined));
        return (
          <button
            type="button"
            key={tool.id}
            className={
              'terminal-icon terminal-pinned-tool' +
              (tool.showName ? ' terminal-action-pin' : '')
            }
            data-compact={compact ? 'true' : 'false'}
            data-hint={hintText}
            aria-label={tool.name}
            aria-pressed={tool.pressed}
            disabled={tool.disabled}
            onContextMenu={
              tool.edit
                ? event => {
                    event.preventDefault();
                    tool.edit?.();
                  }
                : undefined
            }
            onClick={() => launch(tool)}
          >
            <Icon name={tool.icon} size={16} />
            {!compact && <span>{tool.name}</span>}
          </button>
        );
      })}
      <button
        ref={triggerRef}
        type="button"
        className="terminal-icon terminal-labeled terminal-picker-trigger"
        popoverTarget={id}
        aria-haspopup="dialog"
        aria-label="终端工具"
        data-hint="打开终端工具面板"
      >
        <Icon name="grid" size={16} />
        工具
        <Icon name="chevronDown" size={12} />
      </button>
      <div
        id={id}
        ref={menu}
        popover="auto"
        className="terminal-tool-menu"
        role="dialog"
        aria-label="终端工具"
      >
        <section className="terminal-tool-section">
          <header className="terminal-tool-section-header">
            <span>终端工具</span>
            <small>图钉可固定到顶栏</small>
          </header>
          <div className="terminal-tool-grid">{builtin.map(renderTile)}</div>
        </section>
        {actions.length > 0 && (
          <section className="terminal-tool-section terminal-tool-section-actions">
            <header className="terminal-tool-section-header">
              <span>运维按钮</span>
            </header>
            <div className="terminal-tool-grid">{actions.map(renderTile)}</div>
          </section>
        )}
      </div>
    </>
  );
}
