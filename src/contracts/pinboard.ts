import { z } from 'zod';
import { taskIdSchema } from './result';
import { watchedPortsSchema } from './local-tools';

export const wallPanelSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('today-tasks') }),
  z.strictObject({ type: z.literal('project-git'), projectId: taskIdSchema }),
  z.strictObject({ type: z.literal('ports'), ports: watchedPortsSchema }),
]);
export type WallPanel = z.infer<typeof wallPanelSchema>;

export type PinPosition = { x: number; y: number };
export type WallPin = { x: number | null; y: number | null; layer: number; panel: WallPanel | null; id: number; created: number; text: string | null; preview: string | null };

export type Wall = { id: number; name: string };

export interface PinboardClient {
  walls(): Promise<Wall[]>;
  createWall(name: string): Promise<Wall>;
  list(wallId?: number): Promise<WallPin[]>;
  addText(text: string, wallId?: number): Promise<WallPin>;
  addPanel(wallId: number, panel: WallPanel): Promise<WallPin>;
  updatePanel(id: number, panel: WallPanel): Promise<void>;
  paste(wallId?: number): Promise<WallPin | null>;
  move(id: number, position: PinPosition): Promise<number>;
  copy(id: number): Promise<void>;
  remove(id: number): Promise<void>;
}

export const pinboardChannels = {
  walls: 'pinboard:walls', createWall: 'pinboard:create-wall',
  list: 'pinboard:list', addText: 'pinboard:add-text', paste: 'pinboard:paste',
  addPanel: 'pinboard:add-panel', updatePanel: 'pinboard:update-panel',
  move: 'pinboard:move', copy: 'pinboard:copy', remove: 'pinboard:remove',
} as const;
