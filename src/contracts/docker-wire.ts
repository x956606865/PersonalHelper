import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { dockerContainerRefSchema, dockerSnapshotSchema } from './docker';
import type { DockerSnapshot } from './docker';

// Renderer → main. Main runs the `docker` CLI; the renderer never sends a command line.
export const dockerInputSchemas = {
  'docker.list': z.strictObject({}),
  'docker.start': dockerContainerRefSchema, 'docker.stop': dockerContainerRefSchema, 'docker.restart': dockerContainerRefSchema,
} as const;
export type DockerOperation = keyof typeof dockerInputSchemas;
export const dockerOperationNames = Object.keys(dockerInputSchemas) as [DockerOperation, ...DockerOperation[]];
export const dockerChannels: Record<DockerOperation, string> = {
  'docker.list': 'docker:list', 'docker.start': 'docker:start', 'docker.stop': 'docker:stop', 'docker.restart': 'docker:restart',
};

export function validateDockerInput(operation: DockerOperation, input: unknown): Result<unknown> {
  return validate(dockerInputSchemas[operation] as z.ZodType<unknown>, input);
}
export function parseDockerReply(input: unknown): Result<DockerSnapshot> | undefined {
  const parsed = resultSchema(dockerSnapshotSchema).safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function interruptedDocker(operation: DockerOperation): Result<never> {
  return operation === 'docker.list'
    ? { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '暂时读不到 Docker 状态。' } }
    : { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认容器操作是否完成，请查看最新状态。' } };
}
