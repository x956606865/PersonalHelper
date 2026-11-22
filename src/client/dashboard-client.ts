import type { DashboardClient } from '../contracts/dashboard';
import type { Result } from '../contracts/result';
import { interruptedDashboard, parseDashboardReply, validateDashboardInput } from '../contracts/dashboard-wire';
import type { DashboardOperation } from '../contracts/dashboard-wire';

export function createDashboardClient(transport: { invoke(operation: DashboardOperation, input: unknown): Promise<unknown> }): DashboardClient {
  async function request<T>(operation: DashboardOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateDashboardInput(operation, input); if (!parsed.ok) return parsed as Result<never>;
    try {
      return (parseDashboardReply(operation, await transport.invoke(operation, structuredClone(parsed.value))) ?? interruptedDashboard(operation)) as Result<T>;
    } catch { return interruptedDashboard(operation); }
  }
  return {
    sealComfyKey: input => request('dashboard.sealComfyKey', input),
    comfySnapshot: input => request('dashboard.comfySnapshot', input),
    getLayout: () => request('dashboard.getLayout', {}),
    setLayout: input => request('dashboard.setLayout', input),
  };
}
