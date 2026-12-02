import { databaseRecordLink } from './database';
import { z } from 'zod';
import { newTaskId, taskIdSchema } from './result';
import type { Result } from './result';

export const tableIcons = ['table', 'listChecks', 'book', 'sparkles', 'folder', 'calendar', 'flag', 'box'] as const;
export type TableIcon = typeof tableIcons[number];

export const builtinTableTemplates = [
  'blank',
  'comparison',
  'reading',
  'subscriptions',
  'breakdown',
  'starter',
] as const;
export type BuiltinTableTemplateId = typeof builtinTableTemplates[number];

export const tagColors = ['sakura', 'amber', 'emerald', 'sky', 'violet', 'slate', 'coral', 'teal'] as const;
export type TagColor = typeof tagColors[number];

export const columnTypes = [
  'text',
  'number',
  'select',
  'multiSelect',
  'checkbox',
  'date',
  'url',
  'rating',
  'formula',
] as const;
export type ColumnType = typeof columnTypes[number];

export const numberFormats = ['plain', 'currency', 'percent', 'progress'] as const;
export type NumberFormat = typeof numberFormats[number];

export const boardRowScopes = ['root', 'leaf', 'all'] as const;
export type BoardRowScope = typeof boardRowScopes[number];

export const rollupModes = ['none', 'count', 'filled', 'checkedPercent', 'sum', 'avg', 'min', 'max'] as const;
export type RollupMode = typeof rollupModes[number];

export const filterOperators = [
  'contains', 'notContains', 'eq', 'neq', 'gt', 'lt', 'isEmpty', 'isNotEmpty', 'isChecked', 'isUnchecked',
] as const;
export type FilterOperator = typeof filterOperators[number];

export const viewKinds = ['table', 'board'] as const;
export type ViewKind = typeof viewKinds[number];

export const selectOptionSchema = z.strictObject({
  id: taskIdSchema,
  label: z.string().trim().min(1).max(60),
  color: z.enum(tagColors),
});
export type SelectOption = z.infer<typeof selectOptionSchema>;

export const tableColumnSchema = z.strictObject({
  id: taskIdSchema,
  name: z.string().trim().min(1).max(60),
  type: z.enum(columnTypes),
  width: z.number().int().min(96).max(560),
  rollup: z.enum(rollupModes),
  numberFormat: z.enum(numberFormats).optional(),
  formula: z.string().max(400).optional(),
  options: z.array(selectOptionSchema).max(80).optional(),
});
export type TableColumn = z.infer<typeof tableColumnSchema>;

export const cellValueSchema = z.union([
  z.string().max(4000),
  z.number().finite(),
  z.boolean(),
  z.array(taskIdSchema).max(40),
  z.null(),
]);
export type CellValue = z.infer<typeof cellValueSchema>;

export const tableRowSchema = z.strictObject({
  databaseRecord: databaseRecordLink.optional(),
  id: taskIdSchema,
  parentId: taskIdSchema.nullable(),
  rank: z.string().min(1).max(2048),
  title: z.string().max(300),
  collapsed: z.boolean(),
  cells: z.record(taskIdSchema, cellValueSchema),
  note: z.string().max(24000),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});
export type TableRow = z.infer<typeof tableRowSchema>;

export const fieldTargetSchema = z.union([z.literal('title'), taskIdSchema]);
export type FieldTarget = z.infer<typeof fieldTargetSchema>;

export const viewFilterSchema = z.strictObject({
  id: taskIdSchema,
  columnId: fieldTargetSchema,
  operator: z.enum(filterOperators),
  value: z.string().max(200),
});
export type ViewFilter = z.infer<typeof viewFilterSchema>;

export const viewSortSchema = z.strictObject({
  id: taskIdSchema,
  columnId: fieldTargetSchema,
  direction: z.enum(['asc', 'desc']),
});
export type ViewSort = z.infer<typeof viewSortSchema>;

export const tableViewSchema = z.strictObject({
  id: taskIdSchema,
  name: z.string().trim().min(1).max(50),
  kind: z.enum(viewKinds),
  groupBy: z.array(taskIdSchema).max(2),
  boardColumnId: taskIdSchema.nullable(),
  boardRowScope: z.enum(boardRowScopes).optional(),
  filters: z.array(viewFilterSchema).max(16),
  sorts: z.array(viewSortSchema).max(6),
  hiddenColumnIds: z.array(taskIdSchema).max(60),
  titleWidth: z.number().int().min(160).max(640),
});
export type TableView = z.infer<typeof tableViewSchema>;

export const tableDocumentSchema = z.strictObject({
  version: z.literal(1),
  id: taskIdSchema,
  name: z.string().trim().min(1).max(80),
  icon: z.enum(tableIcons),
  group: z.string().trim().min(1).max(40).nullable(),
  projectId: taskIdSchema.nullable(),
  columns: z.array(tableColumnSchema).max(60),
  views: z.array(tableViewSchema).min(1).max(24),
  rows: z.array(tableRowSchema).max(10000),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});
export type TableDocument = z.infer<typeof tableDocumentSchema>;

export const tableSummarySchema = z.strictObject({
  id: taskIdSchema,
  name: z.string().trim().min(1).max(80),
  icon: z.enum(tableIcons),
  group: z.string().trim().min(1).max(40).nullable(),
  projectId: taskIdSchema.nullable(),
  rowCount: z.number().int().min(0),
  columnCount: z.number().int().min(0),
  updatedAt: z.string().min(1).max(64),
});
export type TableSummary = z.infer<typeof tableSummarySchema>;

export const createTableInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  icon: z.enum(tableIcons).optional(),
  group: z.string().trim().min(1).max(40).nullable().optional(),
  projectId: taskIdSchema.nullable().optional(),
  template: z.enum(builtinTableTemplates).optional(),
  customTemplateId: taskIdSchema.optional(),
  csvImport: z
    .strictObject({
      csvText: z.string().min(1).max(2_000_000),
      hasHeader: z.boolean().optional(),
    })
    .optional(),
});
export type CreateTableInput = z.infer<typeof createTableInputSchema>;

export const tableCustomTemplateSummarySchema = z.strictObject({
  id: taskIdSchema,
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(160).nullable(),
  icon: z.enum(tableIcons),
  columnCount: z.number().int().min(0),
  rowCount: z.number().int().min(0),
  createdAt: z.string().min(1).max(64),
});
export type TableCustomTemplateSummary = z.infer<typeof tableCustomTemplateSummarySchema>;

export const tableCustomTemplateSchema = z.strictObject({
  version: z.literal(1),
  id: taskIdSchema,
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(160).nullable(),
  icon: z.enum(tableIcons),
  columns: z.array(tableColumnSchema).max(60),
  views: z.array(tableViewSchema).min(1).max(24),
  rows: z.array(tableRowSchema).max(1000),
  createdAt: z.string().min(1).max(64),
});
export type TableCustomTemplate = z.infer<typeof tableCustomTemplateSchema>;

export const saveTableTemplateInputSchema = z.strictObject({
  tableId: taskIdSchema,
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(160).nullable().optional(),
  includeRows: z.boolean().optional(),
});
export type SaveTableTemplateInput = z.infer<typeof saveTableTemplateInputSchema>;

export const updateTableMetaInputSchema = z.strictObject({
  tableId: taskIdSchema,
  name: z.string().trim().min(1).max(80).optional(),
  icon: z.enum(tableIcons).optional(),
  group: z.string().trim().min(1).max(40).nullable().optional(),
  projectId: taskIdSchema.nullable().optional(),
});
export type UpdateTableMetaInput = z.infer<typeof updateTableMetaInputSchema>;

export const tableCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('column.add'),
    id: taskIdSchema.optional(),
    name: z.string().trim().min(1).max(60),
    type: z.enum(columnTypes),
    numberFormat: z.enum(numberFormats).optional(),
    formula: z.string().max(400).optional(),
    beforeColumnId: taskIdSchema.nullable().optional(),
  }),
  z.strictObject({
    kind: z.literal('column.update'),
    columnId: taskIdSchema,
    name: z.string().trim().min(1).max(60).optional(),
    type: z.enum(columnTypes).optional(),
    rollup: z.enum(rollupModes).optional(),
    numberFormat: z.enum(numberFormats).optional(),
    formula: z.string().max(400).optional(),
    options: z.array(selectOptionSchema).max(80).optional(),
  }),
  z.strictObject({
    kind: z.literal('column.resize'),
    target: fieldTargetSchema,
    viewId: taskIdSchema.optional(),
    width: z.number().int().min(96).max(640),
  }),
  z.strictObject({
    kind: z.literal('column.move'),
    columnId: taskIdSchema,
    direction: z.enum(['left', 'right']).optional(),
    beforeColumnId: taskIdSchema.nullable().optional(),
  }),
  z.strictObject({
    kind: z.literal('column.delete'),
    columnId: taskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('column.addOption'),
    columnId: taskIdSchema,
    optionId: taskIdSchema.optional(),
    label: z.string().trim().min(1).max(60),
    color: z.enum(tagColors).optional(),
  }),
  z.strictObject({
    kind: z.literal('view.add'),
    id: taskIdSchema.optional(),
    name: z.string().trim().min(1).max(50),
    viewKind: z.enum(viewKinds),
    boardColumnId: taskIdSchema.nullable().optional(),
    boardRowScope: z.enum(boardRowScopes).optional(),
  }),
  z.strictObject({
    kind: z.literal('view.update'),
    viewId: taskIdSchema,
    name: z.string().trim().min(1).max(50).optional(),
    viewKind: z.enum(viewKinds).optional(),
    groupBy: z.array(taskIdSchema).max(2).optional(),
    boardColumnId: taskIdSchema.nullable().optional(),
    boardRowScope: z.enum(boardRowScopes).optional(),
    filters: z.array(viewFilterSchema).max(16).optional(),
    sorts: z.array(viewSortSchema).max(6).optional(),
    hiddenColumnIds: z.array(taskIdSchema).max(60).optional(),
  }),
  z.strictObject({
    kind: z.literal('view.delete'),
    viewId: taskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('view.duplicate'),
    viewId: taskIdSchema,
    id: taskIdSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('row.add'),
    id: taskIdSchema.optional(),
    parentId: taskIdSchema.nullable().optional(),
    afterRowId: taskIdSchema.nullable().optional(),
    title: z.string().max(300).optional(),
    cells: z.record(taskIdSchema, cellValueSchema).optional(),
  }),
  z.strictObject({
    kind: z.literal('row.updateCell'),
    rowId: taskIdSchema,
    columnId: fieldTargetSchema,
    value: cellValueSchema,
  }),
  z.strictObject({ kind: z.literal('row.setDatabaseRecord'), rowId: taskIdSchema, record: databaseRecordLink.nullable() }),
  z.strictObject({
    kind: z.literal('row.updateNote'),
    rowId: taskIdSchema,
    note: z.string().max(24000),
  }),
  z.strictObject({
    kind: z.literal('row.indent'),
    rowId: taskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('row.outdent'),
    rowId: taskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('row.move'),
    rowId: taskIdSchema,
    parentId: taskIdSchema.nullable(),
    beforeRowId: taskIdSchema.nullable(),
    cellsPatch: z.record(taskIdSchema, cellValueSchema).optional(),
  }),
  z.strictObject({
    kind: z.literal('row.toggleCollapsed'),
    rowId: taskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('row.setAllCollapsed'),
    collapsed: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('row.delete'),
    rowId: taskIdSchema,
  }),
  z.strictObject({
    kind: z.literal('row.batchUpdateCells'),
    rowIds: z.array(taskIdSchema).min(1).max(10000),
    columnId: fieldTargetSchema,
    value: cellValueSchema,
  }),
  z.strictObject({
    kind: z.literal('row.batchHierarchy'),
    rowIds: z.array(taskIdSchema).min(1).max(10000),
    direction: z.enum(['indent', 'outdent']),
  }),
  z.strictObject({
    kind: z.literal('row.batchDelete'),
    rowIds: z.array(taskIdSchema).min(1).max(10000),
  }),
  z.strictObject({
    kind: z.literal('table.upserts'),
    addedColumns: z.array(tableColumnSchema).max(60).optional(),
    columnOptionsPatch: z.record(taskIdSchema, z.array(selectOptionSchema).max(80)).optional(),
    updatedRows: z
      .array(
        z.strictObject({
          rowId: taskIdSchema,
          title: z.string().max(300).optional(),
          cellsPatch: z.record(taskIdSchema, cellValueSchema).optional(),
        }),
      )
      .max(5000)
      .optional(),
    addedRows: z
      .array(
        z.strictObject({
          id: taskIdSchema,
          parentId: taskIdSchema.nullable(),
          title: z.string().max(300),
          cells: z.record(taskIdSchema, cellValueSchema),
        }),
      )
      .max(5000)
      .optional(),
  }),
]);
export type TableCommand = z.infer<typeof tableCommandSchema>;

export const applyTableCommandInputSchema = z.strictObject({
  tableId: taskIdSchema,
  command: tableCommandSchema,
});
export type ApplyTableCommandInput = z.infer<typeof applyTableCommandInputSchema>;

export const tableHistoryStateSchema = z.strictObject({
  canUndo: z.boolean(),
  canRedo: z.boolean(),
});
export type TableHistoryState = z.infer<typeof tableHistoryStateSchema>;

export const newTableEntityId = (): string => newTaskId();

export interface TablesClient {
  list(): Promise<Result<TableSummary[]>>;
  get(tableId: string): Promise<Result<TableDocument>>;
  create(input: CreateTableInput): Promise<Result<TableDocument>>;
  updateMeta(input: UpdateTableMetaInput): Promise<Result<TableSummary>>;
  duplicate(tableId: string): Promise<Result<TableDocument>>;
  remove(tableId: string): Promise<Result<null>>;
  apply(tableId: string, command: TableCommand): Promise<Result<TableDocument>>;
  undo(tableId: string): Promise<Result<TableDocument>>;
  redo(tableId: string): Promise<Result<TableDocument>>;
  history(tableId: string): Promise<Result<TableHistoryState>>;
  listTemplates(): Promise<Result<TableCustomTemplateSummary[]>>;
  saveTemplate(input: SaveTableTemplateInput): Promise<Result<TableCustomTemplateSummary>>;
  deleteTemplate(templateId: string): Promise<Result<null>>;
  copyText(text: string): Promise<Result<null>>;
  openLink(url: string): Promise<Result<null>>;
  subscribe(listener: () => void): () => void;
}
