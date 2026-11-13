import type { DockerClient, DockerSnapshot } from '../contracts/docker';
import type { Result } from '../contracts/result';
import { interruptedDocker, parseDockerReply, validateDockerInput } from '../contracts/docker-wire';
import type { DockerOperation } from '../contracts/docker-wire';

export function createDockerClient(transport: { invoke(operation: DockerOperation, input: unknown): Promise<unknown> }): DockerClient {
  async function request(operation: DockerOperation, input: unknown): Promise<Result<DockerSnapshot>> {
    const parsed = validateDockerInput(operation, input); if (!parsed.ok) return parsed as Result<never>;
    try {
      return parseDockerReply(await transport.invoke(operation, structuredClone(parsed.value))) ?? interruptedDocker(operation);
    } catch { return interruptedDocker(operation); }
  }
  return {
    list: () => request('docker.list', {}),
    start: input => request('docker.start', input),
    stop: input => request('docker.stop', input),
    restart: input => request('docker.restart', input),
  };
}
