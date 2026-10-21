import type { ReiPanelBridge } from '../../contracts/desktop';
import type { Result, TaskError } from '../../contracts/result';

export type Bridge = Extract<ReiPanelBridge, { mode: 'tasks' }>;
const raw = window.reiPanel;
if (raw.mode !== 'tasks') throw new Error('Task preload is missing.');
export const api: Bridge = raw;

/** Plain-language message for a failed write; keeps the core's own wording when it has one. */
export function errorText(error: TaskError): string {
  if (error.code === 'OUTCOME_UNKNOWN') return '不确定这次操作有没有保存成功，已重新读取最新内容，请确认后再操作。';
  if (error.code === 'VALIDATION_ERROR' && error.issues[0]) return error.issues[0].message;
  if (error.code === 'SERVICE_BUSY') return serviceBusy[error.reason];
  if (error.code.endsWith('CONFLICT')) return '内容刚被其他窗口改过，已刷新为最新版本，请再试一次。';
  return error.message || '操作没有完成，请稍后再试。';
}

export type Failure = Extract<Result<unknown>, { ok: false }>;

const serviceBusy = {
  running: '服务正在运行，请先停止。',
  stopping: '服务正在停止，请稍候。',
  action_running: '这个服务有操作正在执行，请等它结束或先中止。',
  orphaned: '上次运行遗留的进程还没处理，请先停止或不再管理它。',
  quitting: '应用正在退出。',
} as const;
