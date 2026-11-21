import type { ReiPanelBridge } from '../../contracts/desktop';
import type { Result } from '../../contracts/result';

export type Bridge = Extract<ReiPanelBridge, { mode: 'tasks' }>;
const raw = window.reiPanel;
if (raw.mode !== 'tasks') throw new Error('Task preload is missing.');
export const api: Bridge = raw;

export { errorText } from './error-text';
export type Failure = Extract<Result<unknown>, { ok: false }>;
