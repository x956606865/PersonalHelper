import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { DashboardLayout } from '../contracts/dashboard';
import { validateDashboardInput } from '../contracts/dashboard-wire';
import type { DashboardOperation } from '../contracts/dashboard-wire';
import { readDashboardLayout, writeDashboardLayout } from './dashboard-store';

/** DASH-R4: owns `dashboard.json`. Cards that point at archived or missing projects stay stored; the page explains them (DASH-R7). */
export class DashboardHost {
  private stored: Promise<DashboardLayout> | undefined;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string) {}

  async request(operation: DashboardOperation, input: unknown): Promise<Result<DashboardLayout>> {
    const validated = validateDashboardInput(operation, input); if (!validated.ok) return validated as Result<never>;
    if (operation === 'dashboard.getLayout') return success(await this.load());
    const next = validated.value as DashboardLayout;
    // Serialized so two quick edits land in the order they were made.
    const write = this.writes.then(async () => { await writeDashboardLayout(this.file, next); this.stored = Promise.resolve(next); });
    this.writes = write.catch(() => undefined);
    try { await write; } catch (error) {
      console.error('Dashboard layout write failed:', error);
      return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message: '看板布局没有保存，请稍后再试。' } };
    }
    return success(next);
  }

  private load(): Promise<DashboardLayout> { return this.stored ??= readDashboardLayout(this.file); }
}
