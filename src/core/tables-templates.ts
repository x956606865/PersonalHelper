import { newTableEntityId } from '../contracts/tables';
import type {
  BuiltinTableTemplateId,
  TableColumn,
  TableCustomTemplate,
  TableCustomTemplateSummary,
  TableDocument,
  TableIcon,
  TableRow,
  TableView,
} from '../contracts/tables';
import { createBlankTable, createStarterTable } from './tables-commands';
import { initialRanks } from './tables-rank';

export interface BuiltinTableTemplateMeta {
  id: BuiltinTableTemplateId;
  label: string;
  summary: string;
  icon: TableIcon;
  defaultGroup: string | null;
  suggestedName: string;
}

export const BUILTIN_TABLE_TEMPLATES: readonly BuiltinTableTemplateMeta[] = [
  {
    id: 'blank',
    label: '精简空白表',
    summary: '含状态、标签、预算、日期与确认列，适合快速从零搭建。',
    icon: 'table',
    defaultGroup: null,
    suggestedName: '新建多层级表',
  },
  {
    id: 'comparison',
    label: '采购比价清单',
    summary: '父行按品类归组并自动算出候选最低价，含渠道与下单进度看板。',
    icon: 'box',
    defaultGroup: '装备与采购',
    suggestedName: '采购比价清单',
  },
  {
    id: 'reading',
    label: '书影音清单',
    summary: '支持按书/影/剧/播客分类与章节拆解，配在看进度看板。',
    icon: 'book',
    defaultGroup: '书影音记录',
    suggestedName: '年度书影音清单',
  },
  {
    id: 'subscriptions',
    label: '周期账单订阅',
    summary: '汇总包年/包月折算年费与最早到期续费节点，防止自动扣费遗忘。',
    icon: 'calendar',
    defaultGroup: '财务与订阅',
    suggestedName: '周期订阅账单',
  },
  {
    id: 'breakdown',
    label: '多级事项拆解',
    summary: '三级 WBS 父子事项拆解，自动向上汇总工时与子项完成进度。',
    icon: 'listChecks',
    defaultGroup: '计划拆解',
    suggestedName: '多级计划拆解',
  },
  {
    id: 'starter',
    label: '日常综合示例',
    summary: '预置订阅、桌面升级与读书笔记多级示例，覆盖分组与看板视图。',
    icon: 'sparkles',
    defaultGroup: '个人日常',
    suggestedName: '日常整理示例',
  },
];

function makeView(
  name: string,
  kind: 'table' | 'board',
  opts?: { groupBy?: string[]; boardColumnId?: string | null },
): TableView {
  return {
    id: newTableEntityId(),
    name,
    kind,
    groupBy: opts?.groupBy ?? [],
    boardColumnId: opts?.boardColumnId ?? null,
    filters: [],
    sorts: [],
    hiddenColumnIds: [],
    titleWidth: 344,
  };
}

function buildComparisonTable(opts: {
  id?: string;
  name: string;
  icon: TableIcon;
  group: string | null;
  projectId: string | null;
  now: string;
}): TableDocument {
  const catDesk = { id: newTableEntityId(), label: '办公家具', color: 'sky' as const };
  const catTech = { id: newTableEntityId(), label: '数码外设', color: 'violet' as const };
  const stCmp = { id: newTableEntityId(), label: '待比价', color: 'amber' as const };
  const stPick = { id: newTableEntityId(), label: '首选方案', color: 'emerald' as const };
  const stPass = { id: newTableEntityId(), label: '暂缓淘汰', color: 'slate' as const };
  const chSelf = { id: newTableEntityId(), label: '官方自营', color: 'teal' as const };
  const chShop = { id: newTableEntityId(), label: '品牌旗舰店', color: 'sakura' as const };

  const colCat: TableColumn = {
    id: newTableEntityId(), name: '品类', type: 'select', width: 132, rollup: 'count', options: [catDesk, catTech],
  };
  const colStage: TableColumn = {
    id: newTableEntityId(), name: '候选状态', type: 'select', width: 132, rollup: 'filled', options: [stCmp, stPick, stPass],
  };
  const colChannel: TableColumn = {
    id: newTableEntityId(), name: '购买渠道', type: 'select', width: 140, rollup: 'none', options: [chSelf, chShop],
  };
  const colPrice: TableColumn = {
    id: newTableEntityId(), name: '到手价', type: 'number', width: 136, rollup: 'min', numberFormat: 'currency',
  };
  const colOrdered: TableColumn = {
    id: newTableEntityId(), name: '已下单', type: 'checkbox', width: 128, rollup: 'checkedPercent',
  };
  const colSpec: TableColumn = {
    id: newTableEntityId(), name: '核心优缺点', type: 'text', width: 220, rollup: 'none',
  };
  const colUrl: TableColumn = {
    id: newTableEntityId(), name: '参考链接', type: 'url', width: 168, rollup: 'none',
  };

  const rootRanks = initialRanks(2);
  const childRanks = initialRanks(2);
  const chairParentId = newTableEntityId();
  const monitorRootId = newTableEntityId();

  const rows: TableRow[] = [
    {
      id: chairParentId, parentId: null, rank: rootRanks[0]!, title: '人体工学办公椅选购', collapsed: false,
      cells: { [colCat.id]: catDesk.id, [colStage.id]: stCmp.id, [colOrdered.id]: false, [colSpec.id]: '父行自动显示候选最低价' },
      note: '重点对比腰背分区支撑与坐垫透气性。', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: chairParentId, rank: childRanks[0]!, title: '双背网布工学椅 Pro', collapsed: false,
      cells: {
        [colCat.id]: catDesk.id, [colStage.id]: stPick.id, [colChannel.id]: chSelf.id,
        [colPrice.id]: 1699, [colOrdered.id]: false, [colSpec.id]: '4D 扶手 + 5 年质保，试坐贴合度高',
      },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: chairParentId, rank: childRanks[1]!, title: '轻量居家网布椅标准版', collapsed: false,
      cells: {
        [colCat.id]: catDesk.id, [colStage.id]: stCmp.id, [colChannel.id]: chShop.id,
        [colPrice.id]: 1199, [colOrdered.id]: false, [colSpec.id]: '占地更小，头枕不可前后调节',
      },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: monitorRootId, parentId: null, rank: rootRanks[1]!, title: '27 寸 4K Type-C 显示器', collapsed: false,
      cells: {
        [colCat.id]: catTech.id, [colStage.id]: stPick.id, [colChannel.id]: chSelf.id,
        [colPrice.id]: 2399, [colOrdered.id]: true, [colSpec.id]: '一线连 90W 反向供电 + 硬件低蓝光',
      },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
  ];

  const columns = [colCat, colStage, colChannel, colPrice, colOrdered, colSpec, colUrl];
  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name,
    icon: opts.icon,
    group: opts.group,
    projectId: opts.projectId,
    columns,
    views: [
      makeView('比价总表', 'table'),
      makeView('候选看板', 'board', { boardColumnId: colStage.id }),
      makeView('按品类分组', 'table', { groupBy: [colCat.id] }),
    ],
    rows,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}

function buildReadingTable(opts: {
  id?: string;
  name: string;
  icon: TableIcon;
  group: string | null;
  projectId: string | null;
  now: string;
}): TableDocument {
  const mdBook = { id: newTableEntityId(), label: '书籍', color: 'violet' as const };
  const mdFilm = { id: newTableEntityId(), label: '电影 / 剧集', color: 'coral' as const };
  const mdPod = { id: newTableEntityId(), label: '播客', color: 'teal' as const };

  const stWish = { id: newTableEntityId(), label: '想看', color: 'amber' as const };
  const stNow = { id: newTableEntityId(), label: '在看', color: 'sky' as const };
  const stFin = { id: newTableEntityId(), label: '已读完', color: 'emerald' as const };

  const tgTech = { id: newTableEntityId(), label: '技术深度', color: 'sky' as const };
  const tgSci = { id: newTableEntityId(), label: '科幻叙事', color: 'sakura' as const };

  const colMedia: TableColumn = {
    id: newTableEntityId(), name: '媒介', type: 'select', width: 128, rollup: 'count', options: [mdBook, mdFilm, mdPod],
  };
  const colState: TableColumn = {
    id: newTableEntityId(), name: '阅读状态', type: 'select', width: 128, rollup: 'filled', options: [stWish, stNow, stFin],
  };
  const colTags: TableColumn = {
    id: newTableEntityId(), name: '主题标签', type: 'multiSelect', width: 176, rollup: 'none', options: [tgTech, tgSci],
  };
  const colDone: TableColumn = {
    id: newTableEntityId(), name: '已完成', type: 'checkbox', width: 132, rollup: 'checkedPercent',
  };
  const colDate: TableColumn = {
    id: newTableEntityId(), name: '读完日期', type: 'date', width: 148, rollup: 'max',
  };
  const colQuote: TableColumn = {
    id: newTableEntityId(), name: '短评与摘录', type: 'text', width: 236, rollup: 'none',
  };

  const rootRanks = initialRanks(2);
  const chRanks = initialRanks(2);
  const bookId = newTableEntityId();

  const rows: TableRow[] = [
    {
      id: bookId, parentId: null, rank: rootRanks[0]!, title: '《数据库系统内幕》精读拆解', collapsed: false,
      cells: { [colMedia.id]: mdBook.id, [colState.id]: stNow.id, [colTags.id]: [tgTech.id], [colDone.id]: false },
      note: '按第一部分存储引擎、第二部分分布式系统分章记录读书卡片。', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: bookId, rank: chRanks[0]!, title: '上篇：B-Tree 与 LSM-Tree 存储引擎', collapsed: false,
      cells: { [colMedia.id]: mdBook.id, [colState.id]: stFin.id, [colDone.id]: true, [colDate.id]: '2026-11-18', [colQuote.id]: '写放大与读放大的权衡清晰透彻' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: bookId, rank: chRanks[1]!, title: '下篇：分布式共识与无主复制', collapsed: false,
      cells: { [colMedia.id]: mdBook.id, [colState.id]: stNow.id, [colDone.id]: false, [colQuote.id]: '对照 Raft 论文阅读第 10～14 章' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: null, rank: rootRanks[1]!, title: '《人生切割术》第二季', collapsed: false,
      cells: { [colMedia.id]: mdFilm.id, [colState.id]: stWish.id, [colTags.id]: [tgSci.id], [colDone.id]: false, [colQuote.id]: '周末连看计划' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
  ];

  const columns = [colMedia, colState, colTags, colDone, colDate, colQuote];
  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name,
    icon: opts.icon,
    group: opts.group,
    projectId: opts.projectId,
    columns,
    views: [
      makeView('全部书影音', 'table'),
      makeView('进度看板', 'board', { boardColumnId: colState.id }),
      makeView('按媒介分组', 'table', { groupBy: [colMedia.id] }),
    ],
    rows,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}

function buildSubscriptionsTable(opts: {
  id?: string;
  name: string;
  icon: TableIcon;
  group: string | null;
  projectId: string | null;
  now: string;
}): TableDocument {
  const catCloud = { id: newTableEntityId(), label: '云与效率工具', color: 'sky' as const };
  const catMedia = { id: newTableEntityId(), label: '流媒体与会员', color: 'sakura' as const };
  const cycYear = { id: newTableEntityId(), label: '包年扣费', color: 'coral' as const };
  const cycMonth = { id: newTableEntityId(), label: '按月扣费', color: 'teal' as const };

  const colCat: TableColumn = {
    id: newTableEntityId(), name: '账单分类', type: 'select', width: 140, rollup: 'count', options: [catCloud, catMedia],
  };
  const colCycle: TableColumn = {
    id: newTableEntityId(), name: '扣费周期', type: 'select', width: 132, rollup: 'none', options: [cycYear, cycMonth],
  };
  const colAuto: TableColumn = {
    id: newTableEntityId(), name: '自动续费中', type: 'checkbox', width: 136, rollup: 'checkedPercent',
  };
  const colAnnual: TableColumn = {
    id: newTableEntityId(), name: '折算年费', type: 'number', width: 136, rollup: 'sum', numberFormat: 'currency',
  };
  const colRenew: TableColumn = {
    id: newTableEntityId(), name: '下次扣费日', type: 'date', width: 168, rollup: 'min',
  };
  const colMemo: TableColumn = {
    id: newTableEntityId(), name: '账户与提醒', type: 'text', width: 210, rollup: 'none',
  };

  const rootRanks = initialRanks(2);
  const subRanks = initialRanks(2);
  const cloudGroupId = newTableEntityId();

  const rows: TableRow[] = [
    {
      id: cloudGroupId, parentId: null, rank: rootRanks[0]!, title: '主力效率与云存储订阅', collapsed: false,
      cells: { [colCat.id]: catCloud.id, [colAuto.id]: false, [colMemo.id]: '父行汇总全年总支出与最近扣费日' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: cloudGroupId, rank: subRanks[0]!, title: 'iCloud+ 2TB 家庭方案', collapsed: false,
      cells: { [colCat.id]: catCloud.id, [colCycle.id]: cycMonth.id, [colAuto.id]: true, [colAnnual.id]: 816, [colRenew.id]: '2026-12-15', [colMemo.id]: 'Apple ID 家庭组共享' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: cloudGroupId, rank: subRanks[1]!, title: '主力域名续费 (.dev)', collapsed: false,
      cells: { [colCat.id]: catCloud.id, [colCycle.id]: cycYear.id, [colAuto.id]: true, [colAnnual.id]: 118, [colRenew.id]: '2027-03-01', [colMemo.id]: 'Cloudflare Registrar 原价续费' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: null, rank: rootRanks[1]!, title: '音乐家庭会员年卡', collapsed: false,
      cells: { [colCat.id]: catMedia.id, [colCycle.id]: cycYear.id, [colAuto.id]: false, [colAnnual.id]: 198, [colRenew.id]: '2027-01-20', [colMemo.id]: '已关闭自动续费，到期按需续订' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
  ];

  const columns = [colCat, colCycle, colAuto, colAnnual, colRenew, colMemo];
  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name,
    icon: opts.icon,
    group: opts.group,
    projectId: opts.projectId,
    columns,
    views: [
      makeView('订阅总览', 'table'),
      makeView('按分类汇总', 'table', { groupBy: [colCat.id] }),
      makeView('周期看板', 'board', { boardColumnId: colCycle.id }),
    ],
    rows,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}

function buildBreakdownTable(opts: {
  id?: string;
  name: string;
  icon: TableIcon;
  group: string | null;
  projectId: string | null;
  now: string;
}): TableDocument {
  const stPlan = { id: newTableEntityId(), label: '准备期', color: 'slate' as const };
  const stRun = { id: newTableEntityId(), label: '推进中', color: 'sky' as const };
  const stRev = { id: newTableEntityId(), label: '待验收', color: 'amber' as const };
  const stDone = { id: newTableEntityId(), label: '已完成', color: 'emerald' as const };

  const p0 = { id: newTableEntityId(), label: 'P0 关键', color: 'coral' as const };
  const p1 = { id: newTableEntityId(), label: 'P1 重点', color: 'amber' as const };
  const p2 = { id: newTableEntityId(), label: 'P2 常规', color: 'teal' as const };

  const colStage: TableColumn = {
    id: newTableEntityId(), name: '阶段状态', type: 'select', width: 132, rollup: 'filled', options: [stPlan, stRun, stRev, stDone],
  };
  const colPrio: TableColumn = {
    id: newTableEntityId(), name: '优先级', type: 'select', width: 124, rollup: 'none', options: [p0, p1, p2],
  };
  const colDone: TableColumn = {
    id: newTableEntityId(), name: '已完成', type: 'checkbox', width: 136, rollup: 'checkedPercent',
  };
  const colHours: TableColumn = {
    id: newTableEntityId(), name: '预估工时(h)', type: 'number', width: 136, rollup: 'sum', numberFormat: 'plain',
  };
  const colDue: TableColumn = {
    id: newTableEntityId(), name: '计划节点', type: 'date', width: 156, rollup: 'max',
  };
  const colOut: TableColumn = {
    id: newTableEntityId(), name: '交付产出', type: 'text', width: 220, rollup: 'none',
  };

  const rRanks = initialRanks(2);
  const cRanks = initialRanks(2);
  const gRanks = initialRanks(2);
  const phase1Id = newTableEntityId();
  const task1Id = newTableEntityId();

  const rows: TableRow[] = [
    {
      id: phase1Id, parentId: null, rank: rRanks[0]!, title: '阶段一：核心架构与方案定稿', collapsed: false,
      cells: { [colStage.id]: stRun.id, [colPrio.id]: p0.id, [colDone.id]: false },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: task1Id, parentId: phase1Id, rank: cRanks[0]!, title: '数据契约与边界梳理', collapsed: false,
      cells: { [colStage.id]: stRun.id, [colPrio.id]: p0.id, [colDone.id]: false },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: task1Id, rank: gRanks[0]!, title: '输出契约字段校验单测', collapsed: false,
      cells: { [colStage.id]: stDone.id, [colPrio.id]: p0.id, [colDone.id]: true, [colHours.id]: 3, [colDue.id]: '2026-12-02', [colOut.id]: '契约与边界全绿' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: task1Id, rank: gRanks[1]!, title: '完成异常恢复降级推演', collapsed: false,
      cells: { [colStage.id]: stRun.id, [colPrio.id]: p1.id, [colDone.id]: false, [colHours.id]: 4, [colDue.id]: '2026-12-05', [colOut.id]: '评审纪要' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: phase1Id, rank: cRanks[1]!, title: '交互原型走查', collapsed: false,
      cells: { [colStage.id]: stPlan.id, [colPrio.id]: p2.id, [colDone.id]: false, [colHours.id]: 2, [colDue.id]: '2026-12-08', [colOut.id]: '确认首屏细节' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
    {
      id: newTableEntityId(), parentId: null, rank: rRanks[1]!, title: '阶段二：端到端验收与交付', collapsed: false,
      cells: { [colStage.id]: stPlan.id, [colPrio.id]: p1.id, [colDone.id]: false, [colHours.id]: 5, [colDue.id]: '2026-12-15', [colOut.id]: '真实界面截图与回归报告' },
      note: '', createdAt: opts.now, updatedAt: opts.now,
    },
  ];

  const columns = [colStage, colPrio, colDone, colHours, colDue, colOut];
  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name,
    icon: opts.icon,
    group: opts.group,
    projectId: opts.projectId,
    columns,
    views: [
      makeView('WBS 多级拆解', 'table'),
      makeView('阶段看板', 'board', { boardColumnId: colStage.id }),
    ],
    rows,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}

/**
 * TABLE-R22: Creates a new `TableDocument` from any of the 6 built-in scenario templates.
 */
export function createTableFromBuiltinTemplate(opts: {
  id?: string;
  template: BuiltinTableTemplateId;
  name: string;
  icon?: TableIcon;
  group?: string | null;
  projectId?: string | null;
  now: string;
}): TableDocument {
  const meta = BUILTIN_TABLE_TEMPLATES.find((m) => m.id === opts.template) ?? BUILTIN_TABLE_TEMPLATES[0]!;
  const name = opts.name.trim();
  const icon = opts.icon ?? meta.icon;
  const group = opts.group !== undefined ? opts.group : meta.defaultGroup;
  const projectId = opts.projectId ?? null;

  switch (opts.template) {
    case 'blank':
      return createBlankTable({ id: opts.id, name, icon, group, projectId, now: opts.now });
    case 'starter':
      return {
        ...createStarterTable({ id: opts.id, now: opts.now }),
        name,
        icon,
        group,
        projectId,
      };
    case 'comparison':
      return buildComparisonTable({ id: opts.id, name, icon, group, projectId, now: opts.now });
    case 'reading':
      return buildReadingTable({ id: opts.id, name, icon, group, projectId, now: opts.now });
    case 'subscriptions':
      return buildSubscriptionsTable({ id: opts.id, name, icon, group, projectId, now: opts.now });
    case 'breakdown':
      return buildBreakdownTable({ id: opts.id, name, icon, group, projectId, now: opts.now });
  }
}

export function toCustomTemplateSummary(tpl: TableCustomTemplate): TableCustomTemplateSummary {
  return {
    id: tpl.id,
    name: tpl.name,
    description: tpl.description,
    icon: tpl.icon,
    columnCount: tpl.columns.length,
    rowCount: tpl.rows.length,
    createdAt: tpl.createdAt,
  };
}

export const MAX_TEMPLATE_SAMPLE_ROWS = 1000;

export function formatSaveTemplateRowLabel(rowCount: number): string {
  if (rowCount > MAX_TEMPLATE_SAMPLE_ROWS) {
    return `同时保留前 ${MAX_TEMPLATE_SAMPLE_ROWS.toLocaleString('en-US')} 行数据作为模板示例行（当前共 ${rowCount.toLocaleString('en-US')} 行；不勾选则新建干净空表）`;
  }
  return `同时保留当前 ${rowCount} 行数据作为模板示例行（不勾选则新建干净空表）`;
}

/**
 * TABLE-R22: Snapshots a `TableDocument`'s schema, views, and (optionally) skeleton rows into a reusable template.
 */
export function extractCustomTemplate(
  source: TableDocument,
  opts: {
    id?: string;
    name: string;
    description?: string | null;
    includeRows?: boolean;
    now: string;
  },
): TableCustomTemplate {
  const clonedCols = structuredClone(source.columns);
  const clonedViews = source.views.map((v) => ({ ...structuredClone(v), id: newTableEntityId() }));
  const rows = opts.includeRows ? structuredClone(source.rows).slice(0, MAX_TEMPLATE_SAMPLE_ROWS) : [];
  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name.trim().slice(0, 60),
    description: opts.description?.trim() ? opts.description.trim().slice(0, 160) : null,
    icon: source.icon,
    columns: clonedCols,
    views: clonedViews,
    rows,
    createdAt: opts.now,
  };
}

/**
 * TABLE-R22: Instantiates a fresh `TableDocument` from a saved `TableCustomTemplate` with remapped IDs.
 */
export function instantiateCustomTemplate(
  tpl: TableCustomTemplate,
  opts: {
    id?: string;
    name: string;
    icon?: TableIcon;
    group?: string | null;
    projectId?: string | null;
    now: string;
  },
): TableDocument {
  const colIdMap = new Map(tpl.columns.map((c) => [c.id, newTableEntityId()]));
  const optIdMap = new Map<string, string>();

  const columns: TableColumn[] = tpl.columns.map((col) => {
    const nextColId = colIdMap.get(col.id)!;
    const nextOptions = col.options?.map((opt) => {
      const nextOptId = newTableEntityId();
      optIdMap.set(opt.id, nextOptId);
      return { ...opt, id: nextOptId };
    });
    return {
      ...structuredClone(col),
      id: nextColId,
      ...(nextOptions ? { options: nextOptions } : {}),
    };
  });

  const views: TableView[] = tpl.views.map((v) => ({
    ...structuredClone(v),
    id: newTableEntityId(),
    groupBy: v.groupBy.map((cid) => colIdMap.get(cid)).filter((id): id is string => Boolean(id)),
    boardColumnId: v.boardColumnId ? (colIdMap.get(v.boardColumnId) ?? null) : null,
    hiddenColumnIds: v.hiddenColumnIds.map((cid) => colIdMap.get(cid)).filter((id): id is string => Boolean(id)),
    filters: v.filters.map((f) => ({
      ...f,
      id: newTableEntityId(),
      columnId: f.columnId === 'title' ? 'title' : (colIdMap.get(f.columnId) ?? 'title'),
      value: optIdMap.get(f.value) ?? f.value,
    })),
    sorts: v.sorts.map((s) => ({
      ...s,
      id: newTableEntityId(),
      columnId: s.columnId === 'title' ? 'title' : (colIdMap.get(s.columnId) ?? 'title'),
    })),
  }));

  let rows: TableRow[];
  if (tpl.rows.length > 0) {
    const rowIdMap = new Map(tpl.rows.map((r) => [r.id, newTableEntityId()]));
    rows = tpl.rows.map((row) => {
      const remappedCells: TableRow['cells'] = {};
      for (const [oldColId, rawVal] of Object.entries(row.cells)) {
        const nextColId = colIdMap.get(oldColId);
        if (!nextColId) continue;
        if (typeof rawVal === 'string' && optIdMap.has(rawVal)) {
          remappedCells[nextColId] = optIdMap.get(rawVal)!;
        } else if (Array.isArray(rawVal)) {
          remappedCells[nextColId] = rawVal.map((id) => optIdMap.get(id) ?? id);
        } else {
          remappedCells[nextColId] = structuredClone(rawVal);
        }
      }
      return {
        ...structuredClone(row),
        id: rowIdMap.get(row.id)!,
        parentId: row.parentId ? (rowIdMap.get(row.parentId) ?? null) : null,
        cells: remappedCells,
        createdAt: opts.now,
        updatedAt: opts.now,
      };
    });
  } else {
    const ranks = initialRanks(1);
    const defaultCells: TableRow['cells'] = {};
    for (const col of columns) {
      if (col.type === 'checkbox') defaultCells[col.id] = false;
      else if (col.type === 'select' && col.options?.[0]) defaultCells[col.id] = col.options[0].id;
    }
    rows = [
      {
        id: newTableEntityId(),
        parentId: null,
        rank: ranks[0]!,
        title: '第一条记录',
        collapsed: false,
        cells: defaultCells,
        note: '',
        createdAt: opts.now,
        updatedAt: opts.now,
      },
    ];
  }

  return {
    version: 1,
    id: opts.id ?? newTableEntityId(),
    name: opts.name.trim(),
    icon: opts.icon ?? tpl.icon,
    group: opts.group ?? null,
    projectId: opts.projectId ?? null,
    columns,
    views: views.length > 0 ? views : [makeView('多层级主表', 'table')],
    rows,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}
