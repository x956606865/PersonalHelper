import { z } from 'zod';
import { taskIdSchema } from './result';
import {
  driftResolution,
  sliceManifestV1,
  type SandboxSliceHistoryEntry,
  type SlicePlanView,
} from './database-slice';

const safeName = z.string().trim().min(1).max(80).refine(v => !v.includes('\0'));
const safeImage = z.string().trim().min(1).max(200).regex(/^[a-zA-Z0-9._/:@-]+$/, '镜像名格式无效。');
export const sandboxSnapshotName = z.string().trim().min(1).max(40).regex(/^[a-zA-Z0-9._-]+$/, '快照名仅支持字母、数字、点、横线与下划线。');

export const sandboxSnapshotRecord = z.object({
  name: sandboxSnapshotName,
  dbName: z.string().min(1).max(63),
  createdAt: z.number().int().nonnegative(),
});
export type SandboxSnapshotRecord = z.infer<typeof sandboxSnapshotRecord>;

export const sandboxRuntimeState = z.enum([
  'running',
  'stopped',
  'missing',
  'docker_not_installed',
  'docker_unavailable',
]);
export type SandboxRuntimeState = z.infer<typeof sandboxRuntimeState>;

export const databaseSandboxRecord = z.object({
  id: z.uuid(),
  name: safeName,
  sourceProfileId: z.uuid(),
  sourceName: safeName,
  projectId: taskIdSchema.optional(),
  registeredProfileId: z.uuid(),
  containerName: z.string().min(1).max(128),
  volumeName: z.string().min(1).max(128),
  image: safeImage,
  pgMajor: z.number().int().min(9).max(99),
  port: z.number().int().min(1024).max(65535),
  database: z.string().min(1).max(128),
  user: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
  createdAt: z.number().int().nonnegative(),
  lastSchemaSyncAt: z.number().int().nonnegative().optional(),
  lastSchemaError: z.string().max(4000).optional(),
  schemaWarnings: z.array(z.string().max(1000)).max(50).optional(),
  snapshots: z.array(sandboxSnapshotRecord).max(20).optional(),
});
export type DatabaseSandboxRecord = z.infer<typeof databaseSandboxRecord>;

export interface DatabaseSandboxView {
  id: string;
  name: string;
  sourceProfileId: string;
  sourceName: string;
  projectId?: string;
  registeredProfileId: string;
  containerName: string;
  volumeName: string;
  image: string;
  pgMajor: number;
  port: number;
  database: string;
  user: string;
  connectionUrl: string;
  createdAt: number;
  lastSchemaSyncAt?: number;
  lastSchemaError?: string;
  schemaWarnings?: string[];
  snapshots: SandboxSnapshotRecord[];
  runtimeState: SandboxRuntimeState;
  dockerMessage?: string;
}

export const sandboxActions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({
    action: z.literal('create'),
    sourceProfileId: z.uuid(),
    name: safeName.optional(),
    image: safeImage.optional(),
    port: z.number().int().min(1024).max(65535).optional(),
    cloneSchema: z.boolean().default(true),
  }),
  z.object({ action: z.enum(['start', 'stop', 'restart', 'cloneSchema']), id: z.uuid() }),
  z.object({ action: z.literal('remove'), id: z.uuid(), removeVolume: z.boolean().default(false) }),
  z.object({ action: z.literal('submitPlan'), manifest: sliceManifestV1 }),
  z.object({ action: z.literal('approvePlan'), planId: z.uuid(), driftResolution: driftResolution.optional() }),
  z.object({ action: z.literal('retryPlan'), planId: z.uuid(), image: safeImage.optional(), driftResolution: driftResolution.optional() }),
  z.object({ action: z.literal('denyPlan'), planId: z.uuid(), reason: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal('sliceHistory'), sandboxId: z.uuid() }),
  z.object({ action: z.enum(['createSnapshot', 'restoreSnapshot', 'deleteSnapshot']), id: z.uuid(), name: sandboxSnapshotName }),
]);
export type SandboxAction = z.infer<typeof sandboxActions>;

export type SandboxReply =
  | {
      kind: 'sandboxes';
      dockerState: 'ready' | 'not_installed' | 'unavailable';
      dockerMessage?: string;
      sandboxes: DatabaseSandboxView[];
      plans?: SlicePlanView[];
      created?: DatabaseSandboxView;
      schemaCloneSummary?: { warnings: string[]; error?: string };
    }
  | {
      kind: 'sandboxSliceHistory';
      sandboxId: string;
      entries: SandboxSliceHistoryEntry[];
    };
