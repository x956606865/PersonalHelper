import { z } from 'zod';
import type { Result } from './result';

export const DOCKER_CONTRACT_VERSION = '0.1.0' as const;

/** As printed by `docker ps`: a short or full hex id. The only thing the renderer names when it asks for an action. */
export const dockerContainerIdSchema = z.string().regex(/^[a-f0-9]{12,64}$/);
export const dockerNameSchema = z.string().min(1).max(256);
export const dockerContainerSchema = z.strictObject({
  id: dockerContainerIdSchema, name: dockerNameSchema, image: z.string(),
  /** Docker's own state word: created, running, paused, restarting, exited, dead… */
  state: z.string(),
  /** Docker's own wording, e.g. "Up 53 minutes (healthy)" or "Exited (0) 4 days ago". */
  status: z.string(),
  health: z.enum(['healthy', 'unhealthy', 'starting']).nullable(),
  ports: z.string(),
  composeProject: z.string().nullable(), composeService: z.string().nullable(),
});
export type DockerContainer = z.infer<typeof dockerContainerSchema>;

/** DASH-R8: an absent CLI and a stopped daemon are ordinary states of the card, not errors. */
export const dockerSnapshotSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ready'), containers: z.array(dockerContainerSchema) }),
  z.strictObject({ state: z.literal('not_installed') }),
  z.strictObject({ state: z.literal('unavailable'), message: z.string() }),
]);
export type DockerSnapshot = z.infer<typeof dockerSnapshotSchema>;

export const dockerContainerRefSchema = z.strictObject({ containerId: dockerContainerIdSchema });

/** `window.reiPanel.docker`. Actions answer with the listing as it is afterwards. */
export interface DockerClient {
  list(): Promise<Result<DockerSnapshot>>;
  start(input: z.input<typeof dockerContainerRefSchema>): Promise<Result<DockerSnapshot>>;
  stop(input: z.input<typeof dockerContainerRefSchema>): Promise<Result<DockerSnapshot>>;
  restart(input: z.input<typeof dockerContainerRefSchema>): Promise<Result<DockerSnapshot>>;
}
