import { safeStorage } from 'electron';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import { comfyApiKeySchema, type ComfySnapshot } from '../contracts/comfy-monitor';
import type { DashboardLayout } from '../contracts/dashboard';
import { validateDashboardInput } from '../contracts/dashboard-wire';
import type { DashboardOperation } from '../contracts/dashboard-wire';
import { ComfyMonitor } from './comfy-monitor';
import { readDashboardLayout, writeDashboardLayout } from './dashboard-store';

/** DASH-R4: owns `dashboard.json`. Cards that point at archived or missing projects stay stored; the page explains them (DASH-R7). */
export class DashboardHost {
  private readonly monitor = new ComfyMonitor();
  private stored: Promise<DashboardLayout> | undefined;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string) {}

  async request(operation: DashboardOperation, input: unknown): Promise<Result<DashboardLayout | ComfySnapshot | string>> {
    const validated = validateDashboardInput(operation, input); if (!validated.ok) return validated as Result<never>;
    if (operation === 'dashboard.sealComfyKey') {
      try {
        const sealed = await safeStorage.encryptStringAsync(JSON.stringify(validated.value));
        return success(sealed.toString('base64'));
      } catch {
        return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed', message: '无法加密 API Key，请检查本机钥匙串后重试。' } };
      }
    }
    if (operation === 'dashboard.getLayout') return success(await this.load());
    if (operation === 'dashboard.comfySnapshot') {
      await this.writes;
      const { cardId } = validated.value as { cardId: string };
      const card = (await this.load()).boards.flatMap(board => board.cards).find(item => item.id === cardId);
      if (card?.type !== 'comfyui') return success({ state: 'unavailable', message: '找不到这张 ComfyUI 卡片。' });
      let key: string | undefined;
      if (card.sealedKey) {
        try {
          const decrypted = await safeStorage.decryptStringAsync(Buffer.from(card.sealedKey, 'base64'));
          const saved = JSON.parse(decrypted.result);
          if (saved.address !== card.address || saved.cardId !== card.id) throw new Error();
          key = comfyApiKeySchema.parse(saved.apiKey);
        } catch {
          return success({ state: 'unavailable', message: '无法读取此实例的 API Key，请在卡片设置中重新输入。' });
        }
      }
      return success(await this.monitor.read(card, key));
    }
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
