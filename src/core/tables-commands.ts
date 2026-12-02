import { newTableEntityId, tableDocumentSchema } from '../contracts/tables';
import type { CreateTaskInput } from '../contracts/tasks';
import type {
  CellValue,
  FieldTarget,
  TableColumn,
  TableCommand,
  TableDocument,
  TableIcon,
  TableRow,
  TableSummary,
  TableView,
  ViewSort,
} from '../contracts/tables';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { COLUMN_SPECS, convertColumnValues, nextTagColor, normalizeCellValue, parseCellInput } from './tables-columns';
import { rewriteFormulaColumnRename } from './tables-formula';
import { initialRanks, rankBetween } from './tables-rank';

function rejected(message: string): Result<never> {
  return {
    ok: false,
    error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message, issues: [{ field: 'command', message }] },
  };
}

function orderedSiblings(rows: readonly TableRow[], parentId: string | null): TableRow[] {
  return rows
    .filter((row) => row.parentId === parentId)
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id.localeCompare(b.id)));
}

function rebalanceSiblingsIfLong(rows: TableRow[], parentId: string | null, maxLen = 256): TableRow[] {
  const siblings = orderedSiblings(rows, parentId);
  if (!siblings.some((s) => s.rank.length > maxLen)) return rows;
  const fresh = initialRanks(siblings.length);
  const rankMap = new Map(siblings.map((s, idx) => [s.id, fresh[idx]!]));
  return rows.map((r) => (rankMap.has(r.id) ? { ...r, rank: rankMap.get(r.id)! } : r));
}

function collectSubtreeIds(rows: readonly TableRow[], rootId: string): Set<string> {
  const byParent = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const list = byParent.get(row.parentId) ?? [];
    list.push(row.id);
    byParent.set(row.parentId, list);
  }
  const visited = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const childId of byParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return visited;
}

/**
 * Builds an updated single-column `sorts` array while always preserving or generating a valid UUID `id`
 * (preventing `'title'` from ever being written into `ViewSort.id` which requires `taskIdSchema`).
 */
export function buildColumnSortList(
  currentSorts: readonly ViewSort[],
  target: FieldTarget,
  mode: 'cycle' | 'asc' | 'desc' | 'clear',
): ViewSort[] {
  const existing = currentSorts.find((s) => s.columnId === target);
  if (mode === 'clear') {
    return currentSorts.filter((s) => s.columnId !== target);
  }
  const nextDir: 'asc' | 'desc' | null =
    mode === 'cycle'
      ? !existing
        ? 'asc'
        : existing.direction === 'asc'
          ? 'desc'
          : null
      : mode;
  if (!nextDir) {
    return currentSorts.filter((s) => s.columnId !== target);
  }
  return [
    {
      id: existing?.id ?? newTableEntityId(),
      columnId: target,
      direction: nextDir,
    },
  ];
}

/** TABLE-R15: Counts strictly nested descendants beneath `rootId` (excluding `rootId` itself). */
export function countDescendantRows(rows: readonly TableRow[], rootId: string): number {
  if (!rows.some((r) => r.id === rootId)) return 0;
  return Math.max(0, collectSubtreeIds(rows, rootId).size - 1);
}

/**
 * TABLE-R21: Computes total removed rows and unselected descendant sub-rows when deleting `rowIds` in batch.
 */
export function countBatchDeleteImpact(
  rows: readonly TableRow[],
  rowIds: readonly string[],
): { totalRemoved: number; extraDescendants: number } {
  const existingSet = new Set(rows.map((r) => r.id));
  const selectedValid = new Set(rowIds.filter((id) => existingSet.has(id)));
  const allRemoved = new Set<string>();
  for (const id of selectedValid) {
    for (const subId of collectSubtreeIds(rows, id)) {
      allRemoved.add(subId);
    }
  }
  let extraDescendants = 0;
  for (const id of allRemoved) {
    if (!selectedValid.has(id)) extraDescendants += 1;
  }
  return { totalRemoved: allRemoved.size, extraDescendants };
}

function defaultView(name = '全部层级', kind: 'table' | 'board' = 'table', boardColumnId: string | null = null): TableView {
  return {
    id: newTableEntityId(),
    name,
    kind,
    groupBy: [],
    boardColumnId,
    filters: [],
    sorts: [],
    hiddenColumnIds: [],
    titleWidth: 344,
  };
}

export function createBlankTable(opts: {
  id?: string;
  name: string;
  icon?: TableIcon;
  group?: string | null;
  projectId?: string | null;
  now: string;
}): TableDocument {
  const statusOptTodo = { id: newTableEntityId(), label: '待整理', color: 'amber' as const };
  const statusOptActive = { id: newTableEntityId(), label: '进行中', color: 'sky' as const };
  const statusOptDone = { id: newTableEntityId(), label: '已完成', color: 'emerald' as const };

  const statusCol: TableColumn = {
    id: newTableEntityId(),
    name: '状态',
    type: 'select',
    width: 132,
    rollup: 'filled',
    options: [statusOptTodo, statusOptActive, statusOptDone],
  };
  const tagCol: TableColumn = {
    id: newTableEntityId(),
    name: '标签',
    type: 'multiSelect',
    width: 168,
    rollup: 'none',
    options: [
      { id: newTableEntityId(), label: '日常', color: 'sakura' },
      { id: newTableEntityId(), label: '重要', color: 'coral' },
    ],
  };
  const numCol: TableColumn = {
    id: newTableEntityId(),
    name: '数值 / 预算',
    type: 'number',
    width: 132,
    rollup: 'sum',
    numberFormat: 'currency',
  };
  const dateCol: TableColumn = {
    id: newTableEntityId(),
    name: '日期',
    type: 'date',
    width: 140,
    rollup: 'none',
  };
  const checkCol: TableColumn = {
    id: newTableEntityId(),
    name: '已确认',
    type: 'checkbox',
    width: 136,
    rollup: 'checkedPercent',
  };

  const ranks = initialRanks(1);
  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name.trim(),
    icon: opts.icon ?? 'table',
    group: opts.group ?? null,
    projectId: opts.projectId ?? null,
    columns: [statusCol, tagCol, numCol, dateCol, checkCol],
    views: [
      defaultView('多层级主表', 'table', null),
      defaultView('状态看板', 'board', statusCol.id),
    ],
    rows: [
      {
        id: newTableEntityId(),
        parentId: null,
        rank: ranks[0]!,
        title: '第一条记录',
        collapsed: false,
        cells: { [statusCol.id]: statusOptTodo.id, [checkCol.id]: false },
        note: '',
        createdAt: opts.now,
        updatedAt: opts.now,
      },
    ],
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}

export function createStarterTable(opts: { id?: string; now: string }): TableDocument {
  const catLife = { id: newTableEntityId(), label: '居家与订阅', color: 'sakura' as const };
  const catGear = { id: newTableEntityId(), label: '桌面装备', color: 'sky' as const };
  const catRead = { id: newTableEntityId(), label: '书影音清单', color: 'violet' as const };

  const stPlan = { id: newTableEntityId(), label: '待评估', color: 'amber' as const };
  const stKeep = { id: newTableEntityId(), label: '长期保留', color: 'emerald' as const };
  const stDone = { id: newTableEntityId(), label: '已归档', color: 'slate' as const };

  const tagMonth = { id: newTableEntityId(), label: '月付', color: 'teal' as const };
  const tagYear = { id: newTableEntityId(), label: '年付', color: 'coral' as const };
  const tagMust = { id: newTableEntityId(), label: '高频刚需', color: 'sakura' as const };

  const colCategory: TableColumn = {
    id: newTableEntityId(), name: '分类', type: 'select', width: 140, rollup: 'count',
    options: [catLife, catGear, catRead],
  };
  const colStatus: TableColumn = {
    id: newTableEntityId(), name: '状态', type: 'select', width: 128, rollup: 'filled',
    options: [stPlan, stKeep, stDone],
  };
  const colDone: TableColumn = {
    id: newTableEntityId(), name: '核对完成', type: 'checkbox', width: 140, rollup: 'checkedPercent',
  };
  const colCost: TableColumn = {
    id: newTableEntityId(), name: '年度开销', type: 'number', width: 136, rollup: 'sum', numberFormat: 'currency',
  };
  const colTags: TableColumn = {
    id: newTableEntityId(), name: '标签', type: 'multiSelect', width: 176, rollup: 'none',
    options: [tagMonth, tagYear, tagMust],
  };
  const colDate: TableColumn = {
    id: newTableEntityId(), name: '下次续费 / 节点', type: 'date', width: 196, rollup: 'min',
  };
  const colNoteText: TableColumn = {
    id: newTableEntityId(), name: '简注', type: 'text', width: 200, rollup: 'none',
  };

  const rootRanks = initialRanks(3);
  const subRanksA = initialRanks(3);
  const subRanksB = initialRanks(2);

  const rootSubsId = newTableEntityId();
  const rootDeskId = newTableEntityId();
  const rootReadId = newTableEntityId();

  const rows: TableRow[] = [
    {
      id: rootSubsId, parentId: null, rank: rootRanks[0]!, title: '数字订阅与云服务总览', collapsed: false,
      cells: { [colCategory.id]: catLife.id, [colStatus.id]: stKeep.id, [colDone.id]: false, [colNoteText.id]: '父行自动汇总子项开销与完成度' },
      note: '## 年度订阅整理说明\n\n每年 12 月集中审视一次所有自动扣费项目，低频服务及时改为按月或停订。',
      createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: rootSubsId, rank: subRanksA[0]!, title: 'iCloud+ 2TB 家庭共享', collapsed: false,
      cells: {
        [colCategory.id]: catLife.id, [colStatus.id]: stKeep.id, [colDone.id]: true,
        [colCost.id]: 816, [colTags.id]: [tagMonth.id, tagMust.id], [colDate.id]: '2026-12-15', [colNoteText.id]: '全设备相册与备份主力',
      },
      note: '与家人共享 2TB 空间，目前占用约 1.1TB。', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: rootSubsId, rank: subRanksA[1]!, title: '1Password 个人版', collapsed: false,
      cells: {
        [colCategory.id]: catLife.id, [colStatus.id]: stKeep.id, [colDone.id]: true,
        [colCost.id]: 258, [colTags.id]: [tagYear.id, tagMust.id], [colDate.id]: '2027-02-10', [colNoteText.id]: '通行密钥与开发凭据归档',
      },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: rootSubsId, rank: subRanksA[2]!, title: '流媒体会员续订复盘', collapsed: false,
      cells: {
        [colCategory.id]: catLife.id, [colStatus.id]: stPlan.id, [colDone.id]: false,
        [colCost.id]: 198, [colTags.id]: [tagYear.id], [colDate.id]: '2026-12-28', [colNoteText.id]: '近期打开率较低，到期前决定去留',
      },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: rootDeskId, parentId: null, rank: rootRanks[1]!, title: '书桌人体工学升级清单', collapsed: false,
      cells: { [colCategory.id]: catGear.id, [colStatus.id]: stPlan.id, [colDone.id]: false, [colNoteText.id]: '分批置换，控制总预算' },
      note: '优先解决屏幕高度与手腕支撑问题。', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: rootDeskId, rank: subRanksB[0]!, title: '铝镁合金显示器悬臂支架', collapsed: false,
      cells: {
        [colCategory.id]: catGear.id, [colStatus.id]: stKeep.id, [colDone.id]: true,
        [colCost.id]: 399, [colTags.id]: [tagMust.id], [colDate.id]: '2026-11-20', [colNoteText.id]: '释放桌面纵深约 18cm',
      },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: rootDeskId, rank: subRanksB[1]!, title: '桌面屏幕挂灯（高显指版）', collapsed: false,
      cells: {
        [colCategory.id]: catGear.id, [colStatus.id]: stPlan.id, [colDone.id]: false,
        [colCost.id]: 549, [colTags.id]: [], [colDate.id]: '2026-12-12', [colNoteText.id]: '对比无线旋钮手感后再下单',
      },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: rootReadId, parentId: null, rank: rootRanks[2]!, title: '《Designing Data-Intensive Applications》重读笔记', collapsed: false,
      cells: {
        [colCategory.id]: catRead.id, [colStatus.id]: stKeep.id, [colDone.id]: false,
        [colCost.id]: 0, [colTags.id]: [tagMust.id], [colDate.id]: '2027-01-15', [colNoteText.id]: '重点整理第 7～9 章事务与共识模型',
      },
      note: '在右侧抽屉里可以随时补充每章的读书摘要。', createdAt: opts.now, updatedAt: opts.now,
    },
  ];

  const mainView = defaultView('全部层级', 'table', null);
  const groupedView: TableView = {
    ...defaultView('按分类分组', 'table', null),
    groupBy: [colCategory.id],
  };
  const boardView = defaultView('状态看板', 'board', colStatus.id);

  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: '日常整理示例',
    icon: 'sparkles',
    group: '个人日常',
    projectId: null,
    columns: [colCategory, colStatus, colDone, colCost, colTags, colDate, colNoteText],
    views: [mainView, groupedView, boardView],
    rows,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}

function applyColumnCommand(doc: TableDocument, command: TableCommand): Result<TableDocument> | null {
  if (command.kind === 'column.add') {
    if (doc.columns.length >= 60) return rejected('单张表最多添加 60 个自定义列。');
    const spec = COLUMN_SPECS[command.type];
    const col: TableColumn = {
      id: command.id ?? newTableEntityId(),
      name: command.name.trim(),
      type: command.type,
      width: command.type === 'checkbox' || command.type === 'rating' ? 136 : 148,
      rollup: spec.defaultRollup,
      ...(command.type === 'number' || command.type === 'formula'
        ? { numberFormat: command.numberFormat ?? 'plain' }
        : {}),
      ...(command.type === 'formula' ? { formula: command.formula ?? '' } : {}),
      ...(command.type === 'select' || command.type === 'multiSelect' ? { options: [] } : {}),
    };
    const columns = [...doc.columns];
    if (command.beforeColumnId) {
      const targetIdx = columns.findIndex((c) => c.id === command.beforeColumnId);
      if (targetIdx >= 0) columns.splice(targetIdx, 0, col);
      else columns.push(col);
    } else {
      columns.push(col);
    }
    return success({ ...doc, columns });
  }

  if (command.kind === 'column.update') {
    const existing = doc.columns.find((c) => c.id === command.columnId);
    if (!existing) return rejected('找不到要修改的列。');
    const nextType = command.type ?? existing.type;
    const nextName = command.name?.trim() ?? existing.name;
    const spec = COLUMN_SPECS[nextType];
    const nextRollup = command.rollup ?? (nextType === existing.type ? existing.rollup : spec.defaultRollup);
    const baseUpdatedCol: TableColumn = {
      id: existing.id,
      name: nextName,
      type: nextType,
      width: existing.width,
      rollup: spec.supportedRollups.includes(nextRollup) ? nextRollup : spec.defaultRollup,
      ...(nextType === 'number' || nextType === 'formula'
        ? { numberFormat: command.numberFormat ?? existing.numberFormat ?? 'plain' }
        : {}),
      ...(nextType === 'formula' ? { formula: command.formula ?? existing.formula ?? '' } : {}),
      ...(nextType === 'select' || nextType === 'multiSelect'
        ? { options: command.options ?? existing.options ?? [] }
        : {}),
    };
    const converted =
      nextType === existing.type
        ? { column: baseUpdatedCol, rows: doc.rows }
        : convertColumnValues(existing, baseUpdatedCol, doc.rows);

    // TABLE-R17: When updating select/multiSelect options in place, strip removed option IDs from cells & filters.
    const shouldSanitizeOptions =
      nextType === existing.type &&
      command.options !== undefined &&
      (nextType === 'select' || nextType === 'multiSelect');
    const validOptionIds = shouldSanitizeOptions
      ? new Set((converted.column.options ?? []).map((opt) => opt.id))
      : null;

    const sanitizedRows = shouldSanitizeOptions
      ? converted.rows.map((row) => {
          if (!(existing.id in row.cells)) return row;
          const normalized = normalizeCellValue(converted.column, row.cells[existing.id]);
          const cells = { ...row.cells };
          if (normalized === null || (Array.isArray(normalized) && normalized.length === 0)) {
            delete cells[existing.id];
          } else {
            cells[existing.id] = normalized;
          }
          return { ...row, cells };
        })
      : converted.rows;

    const sanitizedViews = validOptionIds
      ? doc.views.map((view) => ({
          ...view,
          filters: view.filters.map((f) =>
            f.columnId === existing.id &&
            (f.operator === 'eq' || f.operator === 'neq') &&
            f.value &&
            !validOptionIds.has(f.value)
              ? { ...f, value: '' }
              : f,
          ),
        }))
      : doc.views;

    const updatedColumns = doc.columns.map((c) => {
      if (c.id === existing.id) return converted.column;
      if (nextName !== existing.name && c.type === 'formula' && c.formula) {
        return { ...c, formula: rewriteFormulaColumnRename(c.formula, existing.name, nextName) };
      }
      return c;
    });

    return success({
      ...doc,
      columns: updatedColumns,
      views: sanitizedViews,
      rows: sanitizedRows,
    });
  }

  if (command.kind === 'column.resize') {
    if (command.target === 'title') {
      const views = doc.views.map((v) =>
        !command.viewId || v.id === command.viewId ? { ...v, titleWidth: Math.min(640, Math.max(160, command.width)) } : v,
      );
      return success({ ...doc, views });
    }
    const width = Math.min(560, Math.max(96, command.width));
    return success({
      ...doc,
      columns: doc.columns.map((c) => (c.id === command.target ? { ...c, width } : c)),
    });
  }

  if (command.kind === 'column.move') {
    const idx = doc.columns.findIndex((c) => c.id === command.columnId);
    if (idx < 0) return rejected('找不到要移动的列。');
    if (command.beforeColumnId !== undefined) {
      if (command.beforeColumnId === command.columnId) return success(doc);
      const columns = [...doc.columns];
      const [moved] = columns.splice(idx, 1);
      if (command.beforeColumnId === null) {
        columns.push(moved!);
      } else {
        const targetIdx = columns.findIndex((c) => c.id === command.beforeColumnId);
        if (targetIdx < 0) columns.push(moved!);
        else columns.splice(targetIdx, 0, moved!);
      }
      return success({ ...doc, columns });
    }
    if (!command.direction) return success(doc);
    const swapIdx = command.direction === 'left' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= doc.columns.length) return success(doc);
    const columns = [...doc.columns];
    const [moved] = columns.splice(idx, 1);
    columns.splice(swapIdx, 0, moved!);
    return success({ ...doc, columns });
  }

  if (command.kind === 'column.delete') {
    const removedId = command.columnId;
    if (!doc.columns.some((c) => c.id === removedId)) return rejected('找不到要删除的列。');
    const columns = doc.columns.filter((c) => c.id !== removedId);
    const fallbackBoardCol = columns.find((c) => c.type === 'select')?.id ?? null;
    const views = doc.views.map((view) => ({
      ...view,
      groupBy: view.groupBy.filter((id) => id !== removedId),
      boardColumnId: view.boardColumnId === removedId ? fallbackBoardCol : view.boardColumnId,
      filters: view.filters.filter((f) => f.columnId !== removedId),
      sorts: view.sorts.filter((s) => s.columnId !== removedId),
      hiddenColumnIds: view.hiddenColumnIds.filter((id) => id !== removedId),
    }));
    const rows = doc.rows.map((row) => {
      if (!(removedId in row.cells)) return row;
      const cells = { ...row.cells };
      delete cells[removedId];
      return { ...row, cells };
    });
    return success({ ...doc, columns, views, rows });
  }

  if (command.kind === 'column.addOption') {
    const col = doc.columns.find((c) => c.id === command.columnId);
    if (!col || (col.type !== 'select' && col.type !== 'multiSelect')) {
      return rejected('该列不支持选项标签。');
    }
    const label = command.label.trim();
    const existing = (col.options ?? []).find((opt) => opt.label.toLowerCase() === label.toLowerCase());
    if (existing) return success(doc);
    const nextOpt = {
      id: command.optionId ?? newTableEntityId(),
      label,
      color: command.color ?? nextTagColor((col.options ?? []).length),
    };
    return success({
      ...doc,
      columns: doc.columns.map((c) => (c.id === col.id ? { ...c, options: [...(c.options ?? []), nextOpt] } : c)),
    });
  }

  return null;
}

function applyViewCommand(doc: TableDocument, command: TableCommand): Result<TableDocument> | null {
  if (command.kind === 'view.add') {
    if (doc.views.length >= 24) return rejected('单张表最多保存 24 个视图。');
    const boardCol = command.viewKind === 'board'
      ? (command.boardColumnId ?? doc.columns.find((c) => c.type === 'select')?.id ?? null)
      : null;
    const view: TableView = {
      ...defaultView(command.name.trim(), command.viewKind, boardCol),
      id: command.id ?? newTableEntityId(),
      ...(command.boardRowScope ? { boardRowScope: command.boardRowScope } : {}),
    };
    return success({ ...doc, views: [...doc.views, view] });
  }

  if (command.kind === 'view.update') {
    if (!doc.views.some((v) => v.id === command.viewId)) return rejected('找不到要修改的视图。');
    const validCols = new Set(doc.columns.map((c) => c.id));
    const views = doc.views.map((view) => {
      if (view.id !== command.viewId) return view;
      const nextKind = command.viewKind ?? view.kind;
      const nextBoardScope = command.boardRowScope ?? view.boardRowScope;
      return {
        ...view,
        name: command.name?.trim() ?? view.name,
        kind: nextKind,
        groupBy: command.groupBy ? command.groupBy.filter((id) => validCols.has(id)).slice(0, 2) : view.groupBy,
        boardColumnId: command.boardColumnId !== undefined
          ? command.boardColumnId
          : nextKind === 'board' && !view.boardColumnId
            ? (doc.columns.find((c) => c.type === 'select')?.id ?? null)
            : view.boardColumnId,
        ...(nextBoardScope !== undefined ? { boardRowScope: nextBoardScope } : {}),
        filters: command.filters ?? view.filters,
        sorts: command.sorts ?? view.sorts,
        hiddenColumnIds: command.hiddenColumnIds
          ? command.hiddenColumnIds.filter((id) => validCols.has(id))
          : view.hiddenColumnIds,
      };
    });
    return success({ ...doc, views });
  }

  if (command.kind === 'view.delete') {
    if (doc.views.length <= 1) return rejected('至少需要保留一个视图。');
    if (!doc.views.some((v) => v.id === command.viewId)) return rejected('找不到要删除的视图。');
    return success({ ...doc, views: doc.views.filter((v) => v.id !== command.viewId) });
  }

  if (command.kind === 'view.duplicate') {
    if (doc.views.length >= 24) return rejected('单张表最多保存 24 个视图。');
    const srcIdx = doc.views.findIndex((v) => v.id === command.viewId);
    if (srcIdx < 0) return rejected('找不到要复制的视图。');
    const src = doc.views[srcIdx]!;
    const cloned: TableView = {
      ...structuredClone(src),
      id: command.id ?? newTableEntityId(),
      name: `${src.name} 副本`.slice(0, 50),
      filters: src.filters.map((f) => ({ ...f, id: newTableEntityId() })),
      sorts: src.sorts.map((s) => ({ ...s, id: newTableEntityId() })),
    };
    const views = [...doc.views];
    views.splice(srcIdx + 1, 0, cloned);
    return success({ ...doc, views });
  }

  return null;
}

function applyRowCommand(doc: TableDocument, command: TableCommand, now: string): Result<TableDocument> | null {
  if (command.kind === 'row.add') {
    if (doc.rows.length >= 10000) return rejected('单张表最多保存 10,000 行记录。');
    const parentId = command.parentId ?? null;
    if (parentId && !doc.rows.some((r) => r.id === parentId)) return rejected('找不到指定的父行。');

    const siblings = orderedSiblings(doc.rows, parentId);
    let rank: string;
    if (command.afterRowId) {
      const idx = siblings.findIndex((s) => s.id === command.afterRowId);
      const left = idx >= 0 ? siblings[idx]!.rank : (siblings[siblings.length - 1]?.rank ?? null);
      const right = idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1]!.rank : null;
      rank = rankBetween(left, right);
    } else {
      rank = rankBetween(siblings[siblings.length - 1]?.rank ?? null, null);
    }

    const sanitizedCells: Record<string, CellValue> = {};
    for (const col of doc.columns) {
      if (command.cells && col.id in command.cells) {
        const val = normalizeCellValue(col, command.cells[col.id]);
        if (val !== null) sanitizedCells[col.id] = val;
      } else if (col.type === 'checkbox') {
        sanitizedCells[col.id] = false;
      }
    }

    const newRow: TableRow = {
      id: command.id ?? newTableEntityId(),
      parentId,
      rank,
      title: command.title ?? '',
      collapsed: false,
      cells: sanitizedCells,
      note: '',
      createdAt: now,
      updatedAt: now,
    };
    const rows = rebalanceSiblingsIfLong(
      [...doc.rows.map((r) => (r.id === parentId && r.collapsed ? { ...r, collapsed: false } : r)), newRow],
      parentId,
    );
    return success({ ...doc, rows });
  }

  if (command.kind === 'row.updateCell') {
    const target = doc.rows.find((r) => r.id === command.rowId);
    if (!target) return rejected('找不到要修改的行。');
    if (command.columnId === 'title') {
      const title = typeof command.value === 'string' ? command.value.slice(0, 300) : '';
      return success({
        ...doc,
        rows: doc.rows.map((r) => (r.id === target.id ? { ...r, title, updatedAt: now } : r)),
      });
    }
    const col = doc.columns.find((c) => c.id === command.columnId);
    if (!col) return rejected('找不到要修改的列。');
    const parsed = parseCellInput(col, command.value);
    if (!parsed.ok) return parsed;
    const normalized = parsed.value;
    const cells = { ...target.cells };
    if (normalized === null || (Array.isArray(normalized) && normalized.length === 0)) delete cells[col.id];
    else cells[col.id] = normalized;
    return success({
      ...doc,
      rows: doc.rows.map((r) => (r.id === target.id ? { ...r, cells, updatedAt: now } : r)),
    });
  }

  if (command.kind === 'row.setDatabaseRecord') {
    if (!doc.rows.some(row => row.id === command.rowId)) return rejected('找不到要关联的行。');
    return success({ ...doc, rows: doc.rows.map(row => row.id === command.rowId
      ? { ...row, databaseRecord: command.record ?? undefined, updatedAt: now } : row) });
  }

  if (command.kind === 'row.updateNote') {
    if (!doc.rows.some((r) => r.id === command.rowId)) return rejected('找不到要修改备注的行。');
    return success({
      ...doc,
      rows: doc.rows.map((r) => (r.id === command.rowId ? { ...r, note: command.note, updatedAt: now } : r)),
    });
  }

  if (command.kind === 'row.indent') {
    const target = doc.rows.find((r) => r.id === command.rowId);
    if (!target) return rejected('找不到要缩进的行。');
    const siblings = orderedSiblings(doc.rows, target.parentId);
    const idx = siblings.findIndex((s) => s.id === target.id);
    if (idx <= 0) return success(doc);
    const newParent = siblings[idx - 1]!;
    const newSiblings = orderedSiblings(doc.rows, newParent.id);
    const nextRank = rankBetween(newSiblings[newSiblings.length - 1]?.rank ?? null, null);
    return success({
      ...doc,
      rows: doc.rows.map((r) => {
        if (r.id === target.id) return { ...r, parentId: newParent.id, rank: nextRank, updatedAt: now };
        if (r.id === newParent.id && r.collapsed) return { ...r, collapsed: false };
        return r;
      }),
    });
  }

  if (command.kind === 'row.outdent') {
    const target = doc.rows.find((r) => r.id === command.rowId);
    if (!target || !target.parentId) return success(doc);
    const parent = doc.rows.find((r) => r.id === target.parentId);
    const grandParentId = parent?.parentId ?? null;
    const auntSiblings = orderedSiblings(doc.rows, grandParentId);
    const parentIdx = parent ? auntSiblings.findIndex((s) => s.id === parent.id) : -1;
    const left = parentIdx >= 0 ? auntSiblings[parentIdx]!.rank : (auntSiblings[auntSiblings.length - 1]?.rank ?? null);
    const right = parentIdx >= 0 && parentIdx + 1 < auntSiblings.length ? auntSiblings[parentIdx + 1]!.rank : null;
    const nextRank = rankBetween(left, right);
    return success({
      ...doc,
      rows: doc.rows.map((r) => (r.id === target.id ? { ...r, parentId: grandParentId, rank: nextRank, updatedAt: now } : r)),
    });
  }

  if (command.kind === 'row.move') {
    const target = doc.rows.find((r) => r.id === command.rowId);
    if (!target) return rejected('找不到要移动的行。');
    if (command.parentId !== null && !doc.rows.some((r) => r.id === command.parentId)) {
      return rejected('目标父行不存在。');
    }
    const subtree = collectSubtreeIds(doc.rows, target.id);
    if (command.parentId !== null && subtree.has(command.parentId)) {
      return rejected('不能将父行移动到其自身或子行内部。');
    }

    const nextCells = { ...target.cells };
    if (command.cellsPatch) {
      for (const [colId, rawVal] of Object.entries(command.cellsPatch)) {
        const col = doc.columns.find((c) => c.id === colId);
        if (!col) return rejected('找不到要修改的列。');
        const parsed = parseCellInput(col, rawVal as CellValue);
        if (!parsed.ok) return parsed;
        if (parsed.value === null || (Array.isArray(parsed.value) && parsed.value.length === 0)) {
          delete nextCells[col.id];
        } else {
          nextCells[col.id] = parsed.value;
        }
      }
    }

    const siblings = orderedSiblings(doc.rows, command.parentId).filter((s) => s.id !== target.id);
    let nextRank: string;
    if (command.beforeRowId === target.id && command.parentId === target.parentId) {
      nextRank = target.rank;
    } else if (command.beforeRowId) {
      const beforeIdx = siblings.findIndex((s) => s.id === command.beforeRowId);
      if (beforeIdx < 0) {
        nextRank = rankBetween(siblings[siblings.length - 1]?.rank ?? null, null);
      } else {
        const left = beforeIdx > 0 ? siblings[beforeIdx - 1]!.rank : null;
        const right = siblings[beforeIdx]!.rank;
        nextRank = rankBetween(left, right);
      }
    } else {
      nextRank = rankBetween(siblings[siblings.length - 1]?.rank ?? null, null);
    }

    const movedRows = doc.rows.map((r) => {
      if (r.id === target.id) {
        return { ...r, parentId: command.parentId, rank: nextRank, cells: nextCells, updatedAt: now };
      }
      if (r.id === command.parentId && r.collapsed) return { ...r, collapsed: false };
      return r;
    });
    return success({
      ...doc,
      rows: rebalanceSiblingsIfLong(movedRows, command.parentId),
    });
  }

  if (command.kind === 'row.toggleCollapsed') {
    return success({
      ...doc,
      rows: doc.rows.map((r) => (r.id === command.rowId ? { ...r, collapsed: !r.collapsed } : r)),
    });
  }

  if (command.kind === 'row.setAllCollapsed') {
    const parentIds = new Set(doc.rows.map((r) => r.parentId).filter((id): id is string => id !== null));
    return success({
      ...doc,
      rows: doc.rows.map((r) => (parentIds.has(r.id) ? { ...r, collapsed: command.collapsed } : r)),
    });
  }

  if (command.kind === 'row.delete') {
    if (!doc.rows.some((r) => r.id === command.rowId)) return rejected('找不到要删除的行。');
    const toRemove = collectSubtreeIds(doc.rows, command.rowId);
    return success({
      ...doc,
      rows: doc.rows.filter((r) => !toRemove.has(r.id)),
    });
  }

  return null;
}

function applyBatchCommand(doc: TableDocument, command: TableCommand, now: string): Result<TableDocument> | null {
  if (command.kind === 'row.batchUpdateCells') {
    const targetIds = new Set(command.rowIds);
    if (command.columnId === 'title') {
      const title = typeof command.value === 'string' ? command.value.slice(0, 300) : '';
      return success({
        ...doc,
        rows: doc.rows.map((r) => (targetIds.has(r.id) ? { ...r, title, updatedAt: now } : r)),
      });
    }
    const col = doc.columns.find((c) => c.id === command.columnId);
    if (!col) return rejected('找不到要批量修改的列。');
    const parsed = parseCellInput(col, command.value);
    if (!parsed.ok) return parsed;
    const normalized = parsed.value;
    const shouldDelete = normalized === null || (Array.isArray(normalized) && normalized.length === 0);
    return success({
      ...doc,
      rows: doc.rows.map((r) => {
        if (!targetIds.has(r.id)) return r;
        const cells = { ...r.cells };
        if (shouldDelete) delete cells[col.id];
        else cells[col.id] = normalized;
        return { ...r, cells, updatedAt: now };
      }),
    });
  }

  if (command.kind === 'row.batchHierarchy') {
    const selectedSet = new Set(command.rowIds);
    const effectiveRoots = new Set(
      doc.rows
        .filter((r) => selectedSet.has(r.id) && (!r.parentId || !selectedSet.has(r.parentId)))
        .map((r) => r.id),
    );
    if (effectiveRoots.size === 0) return success(doc);

    if (command.direction === 'indent') {
      const parentGroups = new Set<string | null>();
      for (const r of doc.rows) {
        if (effectiveRoots.has(r.id)) parentGroups.add(r.parentId);
      }
      const updates = new Map<string, { parentId: string | null; rank: string }>();
      const uncollapseParents = new Set<string>();
      const lastChildRankByParent = new Map<string, string | null>();

      for (const parentId of parentGroups) {
        const siblings = orderedSiblings(doc.rows, parentId);
        let anchor: TableRow | null = null;
        for (const sib of siblings) {
          if (!effectiveRoots.has(sib.id)) {
            anchor = sib;
            continue;
          }
          if (!anchor) continue;
          if (!lastChildRankByParent.has(anchor.id)) {
            const existingChildren = orderedSiblings(doc.rows, anchor.id);
            lastChildRankByParent.set(anchor.id, existingChildren[existingChildren.length - 1]?.rank ?? null);
          }
          const prevRank = lastChildRankByParent.get(anchor.id) ?? null;
          const nextRank = rankBetween(prevRank, null);
          lastChildRankByParent.set(anchor.id, nextRank);
          updates.set(sib.id, { parentId: anchor.id, rank: nextRank });
          uncollapseParents.add(anchor.id);
        }
      }

      if (updates.size === 0) return success(doc);
      let rows = doc.rows.map((r) => {
        const upd = updates.get(r.id);
        if (upd) return { ...r, parentId: upd.parentId, rank: upd.rank, updatedAt: now };
        if (uncollapseParents.has(r.id) && r.collapsed) return { ...r, collapsed: false };
        return r;
      });
      for (const pid of uncollapseParents) rows = rebalanceSiblingsIfLong(rows, pid);
      return success({ ...doc, rows });
    }

    // direction === 'outdent'
    const rowMap = new Map(doc.rows.map((r) => [r.id, r]));
    const byCurrentParent = new Map<string, TableRow[]>();
    for (const r of doc.rows) {
      if (!effectiveRoots.has(r.id) || !r.parentId) continue;
      const list = byCurrentParent.get(r.parentId) ?? [];
      list.push(r);
      byCurrentParent.set(r.parentId, list);
    }
    if (byCurrentParent.size === 0) return success(doc);

    let workingRows = [...doc.rows];
    const touchedGrandParents = new Set<string | null>();

    for (const [parentId, rawChildren] of byCurrentParent.entries()) {
      const parent = rowMap.get(parentId);
      const grandParentId = parent?.parentId ?? null;
      touchedGrandParents.add(grandParentId);
      const sortedChildren = [...rawChildren].sort((a, b) =>
        a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id.localeCompare(b.id),
      );
      const auntSiblings = orderedSiblings(workingRows, grandParentId);
      const parentIdx = parent ? auntSiblings.findIndex((s) => s.id === parent.id) : -1;
      let left = parentIdx >= 0 ? auntSiblings[parentIdx]!.rank : (auntSiblings[auntSiblings.length - 1]?.rank ?? null);
      const right = parentIdx >= 0 && parentIdx + 1 < auntSiblings.length ? auntSiblings[parentIdx + 1]!.rank : null;

      const childRankUpdates = new Map<string, string>();
      for (const child of sortedChildren) {
        const nextRank = rankBetween(left, right);
        childRankUpdates.set(child.id, nextRank);
        left = nextRank;
      }
      workingRows = workingRows.map((r) =>
        childRankUpdates.has(r.id)
          ? { ...r, parentId: grandParentId, rank: childRankUpdates.get(r.id)!, updatedAt: now }
          : r,
      );
    }

    for (const gp of touchedGrandParents) workingRows = rebalanceSiblingsIfLong(workingRows, gp);
    return success({ ...doc, rows: workingRows });
  }

  if (command.kind === 'row.batchDelete') {
    const existingSet = new Set(doc.rows.map((r) => r.id));
    const toRemove = new Set<string>();
    for (const id of command.rowIds) {
      if (!existingSet.has(id)) continue;
      for (const subId of collectSubtreeIds(doc.rows, id)) {
        toRemove.add(subId);
      }
    }
    if (toRemove.size === 0) return rejected('找不到要删除的行。');
    return success({
      ...doc,
      rows: doc.rows.filter((r) => !toRemove.has(r.id)),
    });
  }

  if (command.kind === 'table.upserts') {
    const addedCols = command.addedColumns ?? [];
    if (doc.columns.length + addedCols.length > 60) {
      return rejected('单张表最多添加 60 个自定义列。');
    }
    const existingColIds = new Set(doc.columns.map((c) => c.id));
    const mergedCols: TableColumn[] = [
      ...doc.columns.map((c) =>
        command.columnOptionsPatch?.[c.id]
          ? { ...c, options: command.columnOptionsPatch[c.id] }
          : c,
      ),
      ...addedCols
        .filter((c) => !existingColIds.has(c.id))
        .map((c) =>
          command.columnOptionsPatch?.[c.id]
            ? { ...c, options: command.columnOptionsPatch[c.id] }
            : c,
        ),
    ];
    const colMap = new Map(mergedCols.map((c) => [c.id, c]));

    const updatesByRowId = new Map(
      (command.updatedRows ?? []).map((u) => [u.rowId, u]),
    );
    let workingRows = doc.rows.map((row) => {
      const upd = updatesByRowId.get(row.id);
      if (!upd) return row;
      const nextCells = { ...row.cells };
      if (upd.cellsPatch) {
        for (const [colId, rawVal] of Object.entries(upd.cellsPatch)) {
          const col = colMap.get(colId);
          if (!col) continue;
          const normalized = normalizeCellValue(col, rawVal);
          if (normalized === null || (Array.isArray(normalized) && normalized.length === 0)) {
            delete nextCells[col.id];
          } else {
            nextCells[col.id] = normalized;
          }
        }
      }
      return {
        ...row,
        ...(upd.title !== undefined ? { title: upd.title.slice(0, 300) } : {}),
        cells: nextCells,
        updatedAt: now,
      };
    });

    const addedRows = command.addedRows ?? [];
    if (workingRows.length + addedRows.length > 10_000) {
      return rejected('单张表最多保存 10,000 行记录。');
    }

    if (addedRows.length > 0) {
      const knownIds = new Set(workingRows.map((r) => r.id));
      const lastRankByParent = new Map<string | null, string | null>();
      const uncollapseParents = new Set<string>();
      const touchedParents = new Set<string | null>();

      for (const item of addedRows) {
        if (knownIds.has(item.id)) continue;
        const parentId = item.parentId && knownIds.has(item.parentId) ? item.parentId : null;
        if (!lastRankByParent.has(parentId)) {
          const sibs = orderedSiblings(workingRows, parentId);
          lastRankByParent.set(parentId, sibs[sibs.length - 1]?.rank ?? null);
        }
        const rank = rankBetween(lastRankByParent.get(parentId) ?? null, null);
        lastRankByParent.set(parentId, rank);
        touchedParents.add(parentId);
        if (parentId) uncollapseParents.add(parentId);

        const cells: Record<string, CellValue> = {};
        for (const col of mergedCols) {
          if (col.id in item.cells) {
            const normalized = normalizeCellValue(col, item.cells[col.id]);
            if (normalized !== null && !(Array.isArray(normalized) && normalized.length === 0)) {
              cells[col.id] = normalized;
            }
          } else if (col.type === 'checkbox') {
            cells[col.id] = false;
          }
        }

        const newRow: TableRow = {
          id: item.id,
          parentId,
          rank,
          title: item.title.slice(0, 300),
          collapsed: false,
          cells,
          note: '',
          createdAt: now,
          updatedAt: now,
        };
        workingRows.push(newRow);
        knownIds.add(newRow.id);
      }

      if (uncollapseParents.size > 0) {
        workingRows = workingRows.map((r) =>
          uncollapseParents.has(r.id) && r.collapsed ? { ...r, collapsed: false } : r,
        );
      }
      for (const pid of touchedParents) {
        workingRows = rebalanceSiblingsIfLong(workingRows, pid);
      }
    }

    return success({ ...doc, columns: mergedCols, rows: workingRows });
  }

  return null;
}

export function toTableSummary(doc: TableDocument): TableSummary {
  return {
    id: doc.id,
    name: doc.name,
    icon: doc.icon,
    group: doc.group,
    projectId: doc.projectId,
    rowCount: doc.rows.length,
    columnCount: doc.columns.length,
    updatedAt: doc.updatedAt,
  };
}

export function duplicateTableDocument(source: TableDocument, now: string): TableDocument {
  const rowIdMap = new Map(source.rows.map((row) => [row.id, newTableEntityId()]));
  return {
    ...structuredClone(source),
    id: newTableEntityId(),
    name: `${source.name} 副本`.slice(0, 80),
    views: source.views.map((view) => ({ ...structuredClone(view), id: newTableEntityId() })),
    rows: source.rows.map((row) => ({
      ...structuredClone(row),
      id: rowIdMap.get(row.id)!,
      parentId: row.parentId ? (rowIdMap.get(row.parentId) ?? null) : null,
      createdAt: now,
      updatedAt: now,
    })),
    createdAt: now,
    updatedAt: now,
  };
}

export function applyTableCommand(doc: TableDocument, command: TableCommand, now: string): Result<TableDocument> {
  const outcome =
    applyColumnCommand(doc, command) ??
    applyViewCommand(doc, command) ??
    applyRowCommand(doc, command, now) ??
    applyBatchCommand(doc, command, now);
  if (!outcome) return rejected('未知的表格操作。');
  if (!outcome.ok) return outcome;
  const stamped: TableDocument = { ...outcome.value, updatedAt: now };
  return validate(tableDocumentSchema, stamped);
}

/**
 * TABLE-R27: Builds a validated `CreateTaskInput` for dispatching a table row into Today's task list.
 */
export function buildTaskPayloadFromTableRow(
  doc: TableDocument,
  row: TableRow,
  todayIso: string,
): CreateTaskInput {
  const parent = row.parentId ? doc.rows.find((r) => r.id === row.parentId) : undefined;
  const rawTitle = row.title.trim() || '未命名表格条目';
  const combinedTitle =
    parent && parent.title.trim()
      ? `${parent.title.trim()}：${rawTitle}`
      : rawTitle;
  const title = [...combinedTitle].slice(0, 240).join('');

  let dueDate: string | null = null;
  for (const col of doc.columns) {
    if (col.type !== 'date') continue;
    const raw = row.cells[col.id];
    if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
      dueDate = raw.trim();
      break;
    }
  }

  return {
    id: newTableEntityId(),
    title,
    projectId: doc.projectId,
    planned: { kind: 'date', date: todayIso },
    due: dueDate ? { kind: 'date', date: dueDate } : null,
  };
}
