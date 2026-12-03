import { z } from 'zod';
import {grantTableId} from '../core/database-grant-table';
import { resultSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import {
  applyTableCommandInputSchema,
  createTableInputSchema,
  saveTableTemplateInputSchema,
  tableCustomTemplateSummarySchema,
  tableDocumentSchema,
  tableRowSchema,
  tableHistoryStateSchema,
  tableSummarySchema,
  updateTableMetaInputSchema,
} from './tables';

export const TABLES_CHANGED_CHANNEL = 'tables:changed';

export const tablesInputSchemas = {
  'tables.list': z.strictObject({}),
  'tables.get': z.strictObject({ tableId: taskIdSchema }),
  'tables.create': createTableInputSchema,
  'tables.updateMeta': updateTableMetaInputSchema,
  'tables.duplicate': z.strictObject({ tableId: taskIdSchema }),
  'tables.remove': z.strictObject({ tableId: taskIdSchema }),
  'tables.apply': applyTableCommandInputSchema,
  'tables.undo': z.strictObject({ tableId: taskIdSchema }),
  'tables.redo': z.strictObject({ tableId: taskIdSchema }),
  'tables.history': z.strictObject({ tableId: taskIdSchema }),
  'tables.listTemplates': z.strictObject({}),
  'tables.saveTemplate': saveTableTemplateInputSchema,
  'tables.deleteTemplate': z.strictObject({ templateId: taskIdSchema }),
  'tables.copyText': z.strictObject({ text: z.string().max(2_000_000) }),
  'tables.openLink': z.strictObject({ url: z.string().trim().min(1).max(2048) }),
} as const;

export type TablesOperation = keyof typeof tablesInputSchemas;
export const tablesOperationNames = Object.keys(tablesInputSchemas) as [TablesOperation, ...TablesOperation[]];

export const tablesChannels: Record<TablesOperation, string> = {
  'tables.list': 'tables:list',
  'tables.get': 'tables:get',
  'tables.create': 'tables:create',
  'tables.updateMeta': 'tables:update-meta',
  'tables.duplicate': 'tables:duplicate',
  'tables.remove': 'tables:remove',
  'tables.apply': 'tables:apply',
  'tables.undo': 'tables:undo',
  'tables.redo': 'tables:redo',
  'tables.history': 'tables:history',
  'tables.listTemplates': 'tables:list-templates',
  'tables.saveTemplate': 'tables:save-template',
  'tables.deleteTemplate': 'tables:delete-template',
  'tables.copyText': 'tables:copy-text',
  'tables.openLink': 'tables:open-link',
};

const replySchemas: Record<TablesOperation, z.ZodType<Result<unknown>>> = {
  'tables.list': resultSchema(z.array(tableSummarySchema)),
  'tables.get': resultSchema(z.union([tableDocumentSchema,tableDocumentSchema.extend({id:z.literal(grantTableId),rows:z.array(tableRowSchema)})])),
  'tables.create': resultSchema(tableDocumentSchema),
  'tables.updateMeta': resultSchema(tableSummarySchema),
  'tables.duplicate': resultSchema(tableDocumentSchema),
  'tables.remove': resultSchema(z.null()),
  'tables.apply': resultSchema(tableDocumentSchema),
  'tables.undo': resultSchema(tableDocumentSchema),
  'tables.redo': resultSchema(tableDocumentSchema),
  'tables.history': resultSchema(tableHistoryStateSchema),
  'tables.listTemplates': resultSchema(z.array(tableCustomTemplateSummarySchema)),
  'tables.saveTemplate': resultSchema(tableCustomTemplateSummarySchema),
  'tables.deleteTemplate': resultSchema(z.null()),
  'tables.copyText': resultSchema(z.null()),
  'tables.openLink': resultSchema(z.null()),
};

export function validateTablesInput(operation: TablesOperation, input: unknown): Result<unknown> {
  return validate(tablesInputSchemas[operation] as z.ZodType<unknown>, input);
}

export function parseTablesReply(operation: TablesOperation, input: unknown): Result<unknown> | undefined {
  const parsed = replySchemas[operation].safeParse(input);
  return parsed.success ? parsed.data : undefined;
}

export function interruptedTables(operation: TablesOperation): Result<never> {
  if (
    operation === 'tables.list' ||
    operation === 'tables.get' ||
    operation === 'tables.history' ||
    operation === 'tables.listTemplates'
  ) {
    return { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '表格模块暂不可用。' } };
  }
  return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认表格改动是否已保存，请刷新查看。' } };
}
