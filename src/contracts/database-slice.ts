import { z } from 'zod';

export const SLICE_MAX_ROWS_PER_TABLE = 5000;
export const SLICE_MAX_TOTAL_ROWS = 20000;
export const SLICE_STATEMENT_TIMEOUT_MS = 15_000;
export const SLICE_MAX_PARENT_DEPTH = 8;

const ident = z.string().trim().min(1).max(128).refine(v => !v.includes('\0'));
const safeImage = z.string().trim().min(1).max(200).regex(/^[a-zA-Z0-9._/:@-]+$/, '镜像名格式无效。');
const sliceParam = z.union([z.string().max(8192), z.number(), z.boolean(), z.null()]);
export type SliceParam = z.infer<typeof sliceParam>;

export const sliceTableRef = z.object({
  schema: ident,
  name: ident,
}).strict();
export type SliceTableRef = z.infer<typeof sliceTableRef>;

export const sliceConflictMode = z.enum(['ignore', 'upsert']);
export type SliceConflictMode = z.infer<typeof sliceConflictMode>;

export const sliceLogicalForeignKey = z.object({
  from: sliceTableRef,
  to: sliceTableRef,
  columns: z.array(z.object({
    source: ident,
    target: ident,
  }).strict()).min(1).max(16),
  when: z.string().trim().min(1).max(1000).refine(v => !v.includes('\0')).optional(),
}).strict();
export type SliceLogicalForeignKey = z.infer<typeof sliceLogicalForeignKey>;

const baseTableFields = {
  schema: ident,
  name: ident,
  conflict: sliceConflictMode.optional(),
  reason: z.string().trim().max(300).optional(),
};

export const sliceTableSpec = z.discriminatedUnion('strategy', [
  z.object({
    strategy: z.literal('full'),
    ...baseTableFields,
    limit: z.number().int().min(1).max(SLICE_MAX_ROWS_PER_TABLE).default(SLICE_MAX_ROWS_PER_TABLE),
  }).strict(),
  z.object({
    strategy: z.literal('query'),
    ...baseTableFields,
    where: z.string().trim().min(1).max(4000).refine(v => !v.includes('\0')).optional(),
    params: z.array(sliceParam).max(32).default([]),
    orderBy: z.string().trim().min(1).max(500).refine(v => !v.includes('\0')).optional(),
    limit: z.number().int().min(1).max(SLICE_MAX_ROWS_PER_TABLE),
  }).strict(),
  z.object({
    strategy: z.literal('expand'),
    ...baseTableFields,
    fromTable: sliceTableRef,
    joinOn: z.array(z.object({
      local: ident,
      from: ident,
    }).strict()).min(1).max(16),
    where: z.string().trim().min(1).max(4000).refine(v => !v.includes('\0')).optional(),
    params: z.array(sliceParam).max(32).default([]),
    orderBy: z.string().trim().min(1).max(500).refine(v => !v.includes('\0')).optional(),
    limit: z.number().int().min(1).max(SLICE_MAX_ROWS_PER_TABLE),
  }).strict(),
]);
export type SliceTableSpec = z.infer<typeof sliceTableSpec>;

export const sliceManifestV1 = z.object({
  version: z.literal(1),
  mode: z.enum(['bootstrap', 'augment']),
  purpose: z.string().trim().min(1).max(500),
  sourceConnectionId: z.uuid(),
  targetSandboxId: z.uuid().optional(),
  sandboxOptions: z.object({
    name: z.string().trim().min(1).max(80).optional(),
    image: safeImage.optional(),
    port: z.number().int().min(1024).max(65535).optional(),
  }).strict().optional(),
  defaultConflict: sliceConflictMode.default('ignore'),
  autoResolveParents: z.boolean().default(true),
  maxParentDepth: z.number().int().min(0).max(SLICE_MAX_PARENT_DEPTH).default(5),
  logicalForeignKeys: z.array(sliceLogicalForeignKey).max(64).default([]),
  tables: z.array(sliceTableSpec).min(1).max(64),
}).strict().superRefine((val, ctx) => {
  if (val.mode === 'augment' && !val.targetSandboxId) {
    ctx.addIssue({
      code: 'custom',
      path: ['targetSandboxId'],
      message: 'augment 增量模式必须指定 targetSandboxId。',
    });
  }
});
export type SliceManifestV1 = z.infer<typeof sliceManifestV1>;

export const schemaDriftIssue = z.object({
  schema: z.string(),
  name: z.string(),
  kind: z.enum(['missing_table', 'missing_columns']),
  missingColumns: z.array(z.string()).optional(),
});
export type SchemaDriftIssue = z.infer<typeof schemaDriftIssue>;

export const driftResolution = z.enum(['intersection', 'rebuild']);
export type DriftResolution = z.infer<typeof driftResolution>;

export const sliceTableReport = z.object({
  schema: z.string(),
  name: z.string(),
  role: z.enum(['manifest', 'parent']),
  fetchedRows: z.number().int().nonnegative(),
  writtenRows: z.number().int().nonnegative(),
  skippedRows: z.number().int().nonnegative(),
  warnings: z.array(z.string()).optional(),
});
export type SliceTableReport = z.infer<typeof sliceTableReport>;

export const sliceExecutionReport = z.object({
  sandboxId: z.uuid(),
  registeredProfileId: z.uuid(),
  tables: z.array(sliceTableReport),
  totalFetched: z.number().int().nonnegative(),
  totalWritten: z.number().int().nonnegative(),
  truncatedByLimit: z.boolean(),
  elapsedMs: z.number().int().nonnegative(),
});
export type SliceExecutionReport = z.infer<typeof sliceExecutionReport>;

export type SlicePlanStatus = 'pending' | 'running' | 'succeeded' | 'denied' | 'failed';

export interface SlicePlanView {
  id: string;
  status: SlicePlanStatus;
  manifest: SliceManifestV1;
  sourceName: string;
  targetSandboxName?: string;
  driftIssues: SchemaDriftIssue[];
  driftResolution?: DriftResolution;
  stage?: string;
  createdAt: number;
  decidedAt?: number;
  completedAt?: number;
  report?: SliceExecutionReport;
  error?: string;
}

export const sandboxSliceHistoryEntry = z.object({
  id: z.uuid(),
  planId: z.uuid(),
  mode: z.enum(['bootstrap', 'augment']),
  purpose: z.string(),
  createdAt: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative(),
  totalFetched: z.number().int().nonnegative(),
  totalWritten: z.number().int().nonnegative(),
  truncatedByLimit: z.boolean(),
  tables: z.array(sliceTableReport),
  manifestSummary: z.array(z.object({
    schema: z.string(),
    name: z.string(),
    strategy: z.enum(['full', 'query', 'expand']),
    where: z.string().optional(),
    limit: z.number().int(),
  })),
});
export type SandboxSliceHistoryEntry = z.infer<typeof sandboxSliceHistoryEntry>;
