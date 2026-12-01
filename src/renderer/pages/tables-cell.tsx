import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { newTableEntityId, tagColors } from '../../contracts/tables';
import type {
  CellValue,
  SelectOption,
  TableColumn,
  TableCommand,
  TagColor,
} from '../../contracts/tables';
import {
  formatNumberValue,
  nextTagColor,
  progressStepIndex,
  resolveOptionMap,
} from '../../core/tables-columns';
import { validateFormulaSyntax } from '../../core/tables-formula';
import { Icon } from '../components/icon';

export function TagPill({ label, color, onRemove }: { label: string; color: TagColor | null; onRemove?: () => void }) {
  const toneClass = color ? ` tone-${color}` : ' tone-neutral';
  return (
    <span className={`tbl-tag${toneClass}`}>
      <span className="ellipsis">{label}</span>
      {onRemove && (
        <button
          type="button"
          className="tbl-tag-remove"
          aria-label={`移除 ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <Icon name="x" size={12} />
        </button>
      )}
    </span>
  );
}

function ProgressCapsule({
  value,
  rollupPrefix,
}: {
  value: number;
  rollupPrefix?: string;
}) {
  const step = progressStepIndex(value);
  const isDone = value >= 100;
  return (
    <div className="tbl-progress-cell">
      {rollupPrefix && <span className="tbl-num-rollup-tag">{rollupPrefix}</span>}
      <div className={`tbl-progress-track${isDone ? ' is-done' : ''}`} aria-hidden="true">
        <span className={`tbl-progress-fill tbl-prog-${step}`} />
      </div>
      <span className="num tbl-progress-text">{formatNumberValue(value, 'progress')}</span>
    </div>
  );
}

export function CellDisplay({
  column,
  value,
  rollupText,
  onToggleCheckbox,
  onSetRating,
  onOpenLink,
}: {
  column: TableColumn;
  value: CellValue | undefined;
  rollupText?: string;
  onToggleCheckbox: (next: boolean) => void;
  onSetRating?: (next: number | null) => void;
  onOpenLink: (url: string) => void;
}) {
  if (column.type === 'checkbox') {
    const checked = value === true;
    return (
      <div className="tbl-cell-inline">
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={column.name}
          className={`tbl-checkbox${checked ? ' checked' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCheckbox(!checked);
          }}
        >
          {checked && <Icon name="check" size={12} strokeWidth={2.5} />}
        </button>
        {rollupText && <span className="tbl-rollup-chip num" title="子项汇总">{rollupText}</span>}
      </div>
    );
  }

  if (column.type === 'rating') {
    const current = typeof value === 'number' && value >= 1 ? Math.min(5, Math.round(value)) : 0;
    if (current === 0 && rollupText) {
      return (
        <div className="tbl-cell-inline tbl-rating-rollup" title="子项平均评分（按数字键 1-5 可单独设置父行评分）">
          <span className="tbl-num-rollup-tag">汇总</span>
          <span className="tbl-rating-rollup-val num">{rollupText}</span>
        </div>
      );
    }
    return (
      <div className="tbl-cell-inline">
        <div className="tbl-rating-stars" role="group" aria-label={column.name}>
          {[1, 2, 3, 4, 5].map((star) => {
            const lit = current >= star;
            return (
              <button
                key={star}
                type="button"
                className={`tbl-star-btn${lit ? ' is-lit' : ''}`}
                aria-label={`${column.name} ${star} 星`}
                aria-pressed={lit}
                onClick={(e) => {
                  e.stopPropagation();
                  onSetRating?.(current === star ? null : star);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <Icon name="star" size={14} />
              </button>
            );
          })}
        </div>
        {rollupText && <span className="tbl-rollup-sub num" title="子项汇总">{rollupText}</span>}
      </div>
    );
  }

  const isEmpty =
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0);

  if (column.type === 'number' || column.type === 'formula') {
    if (column.numberFormat === 'progress') {
      if (!isEmpty && typeof value === 'number') {
        return <ProgressCapsule value={value} />;
      }
      if (rollupText) {
        const parsedPct = Number(rollupText.replace('%', '').trim());
        if (Number.isFinite(parsedPct)) {
          return <ProgressCapsule value={parsedPct} rollupPrefix="汇总" />;
        }
      }
      return (
        <div className="tbl-cell-inline tbl-cell-num">
          <span className="tbl-cell-placeholder">
            {column.type === 'formula' && !column.formula?.trim() ? '未设公式' : '—'}
          </span>
        </div>
      );
    }

    if (!isEmpty && typeof value === 'number') {
      return (
        <div className="tbl-cell-inline tbl-cell-num">
          {rollupText && <span className="tbl-rollup-sub num">子项 {rollupText}</span>}
          <span className="num">{formatNumberValue(value, column.numberFormat)}</span>
        </div>
      );
    }
    if (rollupText) {
      return (
        <div className="tbl-cell-inline tbl-cell-num is-rollup" title="子项自动汇总">
          <span className="tbl-num-rollup-tag">汇总</span>
          <span className="num tbl-num-rollup-val">{rollupText}</span>
        </div>
      );
    }
    return (
      <div className="tbl-cell-inline tbl-cell-num">
        <span className="tbl-cell-placeholder">
          {column.type === 'formula' && !column.formula?.trim() ? '未设公式' : '—'}
        </span>
      </div>
    );
  }

  if (isEmpty) {
    if (rollupText) {
      return <span className="tbl-rollup-chip num" title="子项自动汇总">{rollupText}</span>;
    }
    return <span className="tbl-cell-placeholder">—</span>;
  }

  if (column.type === 'select' && typeof value === 'string') {
    const opt = resolveOptionMap(column.options).get(value);
    return (
      <div className="tbl-cell-inline">
        {opt ? <TagPill label={opt.label} color={opt.color} /> : <span className="tbl-cell-placeholder">—</span>}
        {rollupText && <span className="tbl-rollup-sub num">{rollupText}</span>}
      </div>
    );
  }

  if (column.type === 'multiSelect' && Array.isArray(value)) {
    const map = resolveOptionMap(column.options);
    const items = value.map((id) => map.get(id)).filter((o): o is SelectOption => Boolean(o));
    return (
      <div className="tbl-cell-inline">
        <div className="tbl-tags-wrap">
          {items.map((opt) => <TagPill key={opt.id} label={opt.label} color={opt.color} />)}
        </div>
        {rollupText && <span className="tbl-rollup-sub num" title="子项汇总">子项 {rollupText}</span>}
      </div>
    );
  }

  if (column.type === 'date' && typeof value === 'string') {
    return (
      <div className="tbl-cell-inline">
        <span className="tbl-date-pill num">{value}</span>
        {rollupText && <span className="tbl-rollup-sub num" title="子项汇总">子项 {rollupText}</span>}
      </div>
    );
  }

  if (column.type === 'url' && typeof value === 'string') {
    return (
      <div className="tbl-cell-inline">
        <button
          type="button"
          className="tbl-link-btn ellipsis"
          title={`在浏览器打开 ${value}`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenLink(value);
          }}
        >
          <Icon name="link" size={12} />
          <span className="ellipsis">{value}</span>
        </button>
        {rollupText && <span className="tbl-rollup-sub num" title="子项汇总">子项 {rollupText}</span>}
      </div>
    );
  }

  const textStr = String(value);
  const hasNewline = /\r|\n/.test(textStr);
  return (
    <div className="tbl-cell-inline">
      <span
        className="tbl-cell-text ellipsis"
        title={hasNewline || textStr.length > 36 ? textStr : undefined}
      >
        {hasNewline ? textStr.replace(/\s*\r?\n\s*/g, ' ↵ ') : textStr}
      </span>
      {rollupText && <span className="tbl-rollup-sub num" title="子项汇总">子项 {rollupText}</span>}
    </div>
  );
}

export function CellInlineEditor({
  rowId,
  column,
  allColumns,
  value,
  initialDraft,
  onDraftChange,
  onCommand,
  onDone,
  onStepTab,
  onOpenLongText,
}: {
  rowId: string;
  column: TableColumn;
  allColumns?: readonly TableColumn[];
  value: CellValue | undefined;
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
  onCommand: (cmd: TableCommand) => void;
  onDone: () => void;
  onStepTab?: (delta: 1 | -1) => void;
  onOpenLongText?: (draft: string) => void;
}) {
  if (column.type === 'select' || column.type === 'multiSelect') {
    return (
      <SelectCellPicker
        rowId={rowId}
        column={column}
        value={value}
        onCommand={onCommand}
        onDone={onDone}
        onStepTab={onStepTab}
      />
    );
  }

  if (column.type === 'formula') {
    return (
      <FormulaCellPopoverEditor
        column={column}
        allColumns={allColumns ?? [column]}
        initialDraft={initialDraft}
        onDraftChange={onDraftChange}
        onCommand={onCommand}
        onDone={onDone}
      />
    );
  }

  if (column.type === 'text') {
    return (
      <TextCellPopoverEditor
        rowId={rowId}
        column={column}
        value={value}
        initialDraft={initialDraft}
        onDraftChange={onDraftChange}
        onCommand={onCommand}
        onDone={onDone}
        onStepTab={onStepTab}
        onOpenLongText={onOpenLongText}
      />
    );
  }

  return (
    <ScalarCellInput
      rowId={rowId}
      column={column}
      value={value}
      initialDraft={initialDraft}
      onDraftChange={onDraftChange}
      onCommand={onCommand}
      onDone={onDone}
      onStepTab={onStepTab}
    />
  );
}

function FormulaCellPopoverEditor({
  column,
  allColumns,
  initialDraft,
  onDraftChange,
  onCommand,
  onDone,
}: {
  column: TableColumn;
  allColumns: readonly TableColumn[];
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
  onCommand: (cmd: TableCommand) => void;
  onDone: () => void;
}) {
  const initial = column.formula ?? '';
  const [draft, setDraft] = useState(initialDraft ?? initial);
  const [alignRight, setAlignRight] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const check = validateFormulaSyntax(draft, allColumns, column.id);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const cell = el.parentElement;
    const scroller = el.closest('.tbl-scroll-area');
    if (cell && scroller) {
      const cellRect = cell.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      if (cellRect.left + 320 > scrollerRect.right - 12 && cellRect.right - 320 >= scrollerRect.left) {
        setAlignRight(true);
      }
    }
  }, []);

  useEffect(() => {
    const onDocPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onDone();
    };
    document.addEventListener('mousedown', onDocPointer);
    return () => document.removeEventListener('mousedown', onDocPointer);
  }, [onDone]);

  const saveFormula = () => {
    if (!check.ok) return;
    if (draft.trim() !== initial.trim()) {
      onCommand({ kind: 'column.update', columnId: column.id, formula: draft.trim() });
    }
    onDone();
  };

  const otherCols = allColumns.filter((c) => c.id !== column.id);

  return (
    <div
      ref={wrapRef}
      className={`tbl-text-popover tbl-formula-popover${alignRight ? ' is-align-right' : ''}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="tbl-formula-pop-head">
        <span className="tbl-th-type">fx</span>
        <span className="caption muted">同行计算公式（全列生效）</span>
      </div>
      <input
        ref={inputRef}
        autoFocus
        type="text"
        className="input full tbl-formula-input"
        aria-label={`编辑 ${column.name} 公式`}
        placeholder="如 round({年度开销} / 12, 2) 或 daysUntil({下次续费})"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          onDraftChange?.(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            saveFormula();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onDone();
          }
        }}
      />
      {otherCols.length > 0 && (
        <div className="tbl-formula-chips">
          {otherCols.map((c) => (
            <button
              key={c.id}
              type="button"
              className="tbl-formula-chip"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setDraft((cur) => {
                  const next = `${cur}{${c.name}}`;
                  onDraftChange?.(next);
                  return next;
                });
                inputRef.current?.focus();
              }}
            >
              +{`{${c.name}}`}
            </button>
          ))}
        </div>
      )}
      <div className="tbl-text-popover-foot">
        <span className={`tbl-text-popover-hint${!check.ok ? ' danger-text' : ''}`}>
          {check.ok ? '支持 + - * /、round()、daysUntil()' : check.error}
        </span>
        <button
          type="button"
          className="btn btn-primary btn-xs"
          disabled={!check.ok}
          onClick={saveFormula}
        >
          应用公式
        </button>
      </div>
    </div>
  );
}

function TextCellPopoverEditor({
  rowId,
  column,
  value,
  initialDraft,
  onDraftChange,
  onCommand,
  onDone,
  onStepTab,
  onOpenLongText,
}: {
  rowId: string;
  column: TableColumn;
  value: CellValue | undefined;
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
  onCommand: (cmd: TableCommand) => void;
  onDone: () => void;
  onStepTab?: (delta: 1 | -1) => void;
  onOpenLongText?: (draft: string) => void;
}) {
  const initial = value === null || value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(initialDraft ?? initial);
  const [alignRight, setAlignRight] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const wrapRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const committed = useRef(false);

  const commit = (raw: string) => {
    if (committed.current) return;
    committed.current = true;
    if (raw !== initial) {
      onCommand({
        kind: 'row.updateCell',
        rowId,
        columnId: column.id,
        value: raw === '' ? null : raw,
      });
    }
    onDone();
  };

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const cell = el.parentElement;
    const scroller = el.closest('.tbl-scroll-area');
    if (cell && scroller) {
      const cellRect = cell.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      if (cellRect.left + 320 > scrollerRect.right - 12 && cellRect.right - 320 >= scrollerRect.left) {
        setAlignRight(true);
      }
    }
  }, []);

  useEffect(() => {
    const area = areaRef.current;
    if (area) {
      area.focus({ preventScroll: true });
      const len = area.value.length;
      area.setSelectionRange(len, len);
    }
    const onDocPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        commit(draftRef.current);
      }
    };
    document.addEventListener('mousedown', onDocPointer);
    return () => document.removeEventListener('mousedown', onDocPointer);
  }, []);

  const lineRows = Math.min(8, Math.max(3, draft.split(/\r?\n/).length));

  return (
    <div
      ref={wrapRef}
      className={`tbl-text-popover${alignRight ? ' is-align-right' : ''}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <textarea
        ref={areaRef}
        autoFocus
        className="tbl-text-popover-area"
        aria-label={`编辑 ${column.name}`}
        rows={lineRows}
        value={draft}
        placeholder="输入文本内容（Shift+Enter 换行，支持粘贴多段长文）…"
        onChange={(e) => {
          setDraft(e.target.value);
          onDraftChange?.(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Tab') {
            e.preventDefault();
            e.stopPropagation();
            const delta: 1 | -1 = e.shiftKey ? -1 : 1;
            commit(draft);
            onStepTab?.(delta);
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
            e.preventDefault();
            e.stopPropagation();
            commit(draft);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            committed.current = true;
            onDone();
          }
        }}
      />
      <div className="tbl-text-popover-foot">
        <span className="tbl-text-popover-hint">Shift+Enter 换行 · Enter 保存</span>
        {onOpenLongText && (
          <button
            type="button"
            className="btn btn-ghost btn-xs tbl-longtext-trigger"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              committed.current = true;
              onOpenLongText(draft);
              onDone();
            }}
          >
            <Icon name="resize" size={12} />
            <span>展开长文编辑</span>
          </button>
        )}
      </div>
    </div>
  );
}

function ScalarCellInput({
  rowId,
  column,
  value,
  initialDraft,
  onDraftChange,
  onCommand,
  onDone,
  onStepTab,
}: {
  rowId: string;
  column: TableColumn;
  value: CellValue | undefined;
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
  onCommand: (cmd: TableCommand) => void;
  onDone: () => void;
  onStepTab?: (delta: 1 | -1) => void;
}) {
  const initial = value === null || value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(initialDraft ?? initial);
  const committed = useRef(false);

  const commit = (raw: string) => {
    if (committed.current) return;
    committed.current = true;
    const trimmed = column.type === 'text' ? raw : raw.trim();
    if (trimmed !== initial) {
      onCommand({
        kind: 'row.updateCell',
        rowId,
        columnId: column.id,
        value: trimmed === '' ? null : trimmed,
      });
    }
    onDone();
  };

  return (
    <input
      autoFocus
      className="tbl-inline-input"
      type={column.type === 'date' ? 'date' : 'text'}
      inputMode={column.type === 'number' ? 'decimal' : undefined}
      aria-label={`编辑 ${column.name}`}
      value={draft}
      placeholder={column.type === 'url' ? 'https://...' : column.type === 'number' ? '输入数值' : '输入内容'}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onChange={(e) => {
        setDraft(e.target.value);
        onDraftChange?.(e.target.value);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.isConnected) return;
        commit(draft);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          const delta: 1 | -1 = e.shiftKey ? -1 : 1;
          commit(draft);
          onStepTab?.(delta);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          commit(draft);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          committed.current = true;
          onDone();
        }
      }}
    />
  );
}

function SelectCellPicker({
  rowId,
  column,
  value,
  onCommand,
  onDone,
  onStepTab,
}: {
  rowId: string;
  column: TableColumn;
  value: CellValue | undefined;
  onCommand: (cmd: TableCommand) => void;
  onDone: () => void;
  onStepTab?: (delta: 1 | -1) => void;
}) {
  const [query, setQuery] = useState('');
  const [chosenColor, setChosenColor] = useState<TagColor>(() => nextTagColor((column.options ?? []).length));
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocPointer = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onDone();
    };
    document.addEventListener('mousedown', onDocPointer);
    return () => document.removeEventListener('mousedown', onDocPointer);
  }, [onDone]);

  const isMulti = column.type === 'multiSelect';
  const selectedIds: string[] = isMulti
    ? (Array.isArray(value) ? value : [])
    : (typeof value === 'string' ? [value] : []);

  const options = column.options ?? [];
  const trimmed = query.trim();
  const lowerTrimmed = trimmed.toLowerCase();
  const exactMatch = trimmed
    ? options.find((opt) => opt.label.toLowerCase() === lowerTrimmed)
    : undefined;
  const filtered = trimmed
    ? options
        .filter((opt) => opt.label.toLowerCase().includes(lowerTrimmed))
        .sort((a, b) => {
          const aExact = a.label.toLowerCase() === lowerTrimmed ? 0 : a.label.toLowerCase().startsWith(lowerTrimmed) ? 1 : 2;
          const bExact = b.label.toLowerCase() === lowerTrimmed ? 0 : b.label.toLowerCase().startsWith(lowerTrimmed) ? 1 : 2;
          return aExact - bExact;
        })
    : options;

  const toggleOption = (optId: string) => {
    if (isMulti) {
      const next = selectedIds.includes(optId)
        ? selectedIds.filter((id) => id !== optId)
        : [...selectedIds, optId];
      onCommand({ kind: 'row.updateCell', rowId, columnId: column.id, value: next });
    } else {
      const next = selectedIds[0] === optId ? null : optId;
      onCommand({ kind: 'row.updateCell', rowId, columnId: column.id, value: next });
      onDone();
    }
  };

  const createAndSelect = () => {
    if (!trimmed) return;
    const optionId = newTableEntityId();
    onCommand({ kind: 'column.addOption', columnId: column.id, optionId, label: trimmed, color: chosenColor });
    if (isMulti) {
      onCommand({ kind: 'row.updateCell', rowId, columnId: column.id, value: [...selectedIds, optionId] });
      setQuery('');
      setChosenColor(nextTagColor(options.length + 1));
    } else {
      onCommand({ kind: 'row.updateCell', rowId, columnId: column.id, value: optionId });
      onDone();
    }
  };

  return (
    <div ref={wrapRef} className="tbl-select-popover" onClick={(e) => e.stopPropagation()}>
      <input
        autoFocus
        type="text"
        className="input full tbl-select-search"
        placeholder="搜索或输入新选项回车创建…"
        aria-label={`选择或创建 ${column.name}`}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Tab') {
            e.preventDefault();
            e.stopPropagation();
            const delta: 1 | -1 = e.shiftKey ? -1 : 1;
            onDone();
            onStepTab?.(delta);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onDone();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (exactMatch) toggleOption(exactMatch.id);
            else if (trimmed) createAndSelect();
            else if (filtered[0]) toggleOption(filtered[0].id);
          }
        }}
      />
      <div className="tbl-select-list">
        {filtered.map((opt) => {
          const active = selectedIds.includes(opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              className={`tbl-select-item${active ? ' active' : ''}`}
              aria-pressed={active}
              onClick={() => toggleOption(opt.id)}
            >
              <TagPill label={opt.label} color={opt.color} />
              {active && <Icon name="check" size={14} />}
            </button>
          );
        })}
        {!isMulti && selectedIds.length > 0 && !trimmed && (
          <button
            type="button"
            className="tbl-select-item subtle"
            onClick={() => {
              onCommand({ kind: 'row.updateCell', rowId, columnId: column.id, value: null });
              onDone();
            }}
          >
            清空选择
          </button>
        )}
        {trimmed && !exactMatch && (
          <div className="tbl-select-create">
            <button type="button" className="tbl-select-item create" onClick={createAndSelect}>
              <Icon name="plus" size={14} />
              <span>创建</span>
              <TagPill label={trimmed} color={chosenColor} />
            </button>
            <div className="tbl-color-dots" role="group" aria-label="标签颜色">
              {tagColors.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={c}
                  aria-pressed={chosenColor === c}
                  className={`tbl-color-dot tone-${c}${chosenColor === c ? ' active' : ''}`}
                  onClick={() => setChosenColor(c)}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
