import type { LocalToolsClient } from '../contracts/local-tools';
import type { Result } from '../contracts/result';
import { interruptedLocalTools, parseLocalToolsReply, validateLocalToolsInput } from '../contracts/local-tools-wire';
import type { LocalToolsOperation } from '../contracts/local-tools-wire';

export function createLocalToolsClient(transport: { invoke(operation: LocalToolsOperation, input: unknown): Promise<unknown> }): LocalToolsClient {
  async function request<T>(operation: LocalToolsOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateLocalToolsInput(operation, input); if (!parsed.ok) return parsed;
    try {
      return (parseLocalToolsReply(operation, await transport.invoke(operation, structuredClone(parsed.value))) ?? interruptedLocalTools(operation)) as Result<T>;
    } catch { return interruptedLocalTools(operation); }
  }
  return {
    listPorts: input => request('localTools.listPorts', input),
    endPortProcess: input => request('localTools.endPortProcess', input),
    listBrewServices: () => request('localTools.listBrewServices', {}),
    brewAction: input => request('localTools.brewAction', input),
    runCommand: input => request('localTools.runCommand', input),
  };
}
