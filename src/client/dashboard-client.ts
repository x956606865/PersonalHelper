import type { DashboardClient, DashboardLayout } from '../contracts/dashboard';
import type { Result } from '../contracts/result';
import { interruptedDashboard, parseDashboardReply, validateDashboardInput } from '../contracts/dashboard-wire';
import type { DashboardOperation } from '../contracts/dashboard-wire';

export function createDashboardClient(transport: { invoke(operation: DashboardOperation, input: unknown): Promise<unknown> }): DashboardClient {
  async function request(operation: DashboardOperation, input: unknown): Promise<Result<DashboardLayout>> {
    const parsed = validateDashboardInput(operation, input); if (!parsed.ok) return parsed as Result<never>;
    try {
      return parseDashboardReply(await transport.invoke(operation, structuredClone(parsed.value))) ?? interruptedDashboard(operation);
    } catch { return interruptedDashboard(operation); }
  }
  return {
    getLayout: () => request('dashboard.getLayout', {}),
    setLayout: input => request('dashboard.setLayout', input),
  };
}
