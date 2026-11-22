import { z } from 'zod';
import { taskIdSchema } from './result';
import type { Result } from './result';
import { comfyAddressSchema, comfySealedKeySchema, type ComfySnapshot } from './comfy-monitor';
import { dockerNameSchema } from './docker';
import { brewServiceNameSchema, watchedPortsSchema } from './local-tools';
import { serviceCommandSchema } from './services';

export const DASHBOARD_CONTRACT_VERSION = '0.1.0' as const;
export const DASHBOARD_CARD_LIMIT = 60;

/** DASH-R3: three fixed sizes on a four-column grid. s = 1×1, m = 2×1, l = 2×2. */
export const dashboardSizes = ['s', 'm', 'l'] as const;
/** Layouts saved before the sizes were reduced to three still load. */
const legacySizes: Record<string, (typeof dashboardSizes)[number]> = { '1x1': 's', '2x1': 'm', '1x2': 'l', '2x2': 'l', '4x2': 'l' };
export const dashboardSizeSchema = z.preprocess(value => typeof value === 'string' ? legacySizes[value] ?? value : value, z.enum(dashboardSizes));
export type DashboardSize = z.infer<typeof dashboardSizeSchema>;

const common = { id: taskIdSchema, size: dashboardSizeSchema, interactive: z.boolean() };
const projectCard = <T extends string>(type: T) => z.strictObject({ ...common, type: z.literal(type), projectId: taskIdSchema });
/** DASH-R2, R5, R8, R11—R14: a card is its type plus what that type needs to know. */
export const dashboardCardSchema = z.discriminatedUnion('type', [
  projectCard('project'), projectCard('project-services'), projectCard('project-env'), projectCard('project-git'),
  z.strictObject({ ...common, type: z.literal('today-tasks') }),
  z.strictObject({ ...common, type: z.literal('docker'), scope: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('all') }),
    z.strictObject({ kind: z.literal('compose'), project: dockerNameSchema }),
    // Names, not ids: a recreated container keeps its name but gets a new id.
    z.strictObject({ kind: z.literal('names'), names: z.array(dockerNameSchema).min(1).max(DASHBOARD_CARD_LIMIT) }),
  ]) }),
  z.strictObject({ ...common, type: z.literal('comfyui'), title: z.string().trim().min(1).max(40), address: comfyAddressSchema, sealedKey: comfySealedKeySchema.optional() }),
  // DASH-R11: the ports to watch.
  z.strictObject({ ...common, type: z.literal('ports'), ports: watchedPortsSchema }),
  // DASH-R12: an empty list means every Homebrew service.
  z.strictObject({ ...common, type: z.literal('brew'), names: z.array(brewServiceNameSchema).max(DASHBOARD_CARD_LIMIT) }),
  // DASH-R13: `intervalSeconds` 0 runs only when asked; `projectId` picks the directory.
  z.strictObject({ ...common, type: z.literal('command'), title: z.string().trim().min(1).max(40), command: serviceCommandSchema,
    projectId: taskIdSchema.nullable(), intervalSeconds: z.union([z.literal(0), z.literal(10), z.literal(30), z.literal(60), z.literal(300)]) }),
]);
export type DashboardCard = z.infer<typeof dashboardCardSchema>;
export type DashboardCardType = DashboardCard['type'];

export const DASHBOARD_BOARD_LIMIT = 12;
const cardsSchema = z.array(dashboardCardSchema).max(DASHBOARD_CARD_LIMIT)
  .refine(cards => new Set(cards.map(card => card.id)).size === cards.length, '卡片不能重复。');
/** DASH-R15: one tab of the page. Array order is card order. */
export const dashboardBoardSchema = z.strictObject({ id: taskIdSchema, name: z.string().trim().min(1).max(30), cards: cardsSchema });
export type DashboardBoard = z.infer<typeof dashboardBoardSchema>;

/** At least one board always exists; array order is tab order. */
export const dashboardLayoutSchema = z.strictObject({
  boards: z.array(dashboardBoardSchema).min(1).max(DASHBOARD_BOARD_LIMIT)
    .refine(boards => new Set(boards.map(board => board.id)).size === boards.length, '看板不能重复。'),
});
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>;
/** On-disk shape of `userData/dashboard.json`; a local preference, not part of the task database (DASH-R4). */
export const dashboardFileSchema = dashboardLayoutSchema.extend({ version: z.literal(2) });
/** The single-board file written before DASH-R15; read once and rewritten as version 2 on the next change. */
export const dashboardFileV1Schema = z.strictObject({ version: z.literal(1), cards: cardsSchema });
export const DEFAULT_BOARD_NAME = '看板';

/** `window.reiPanel.dashboard`. Only the main window shows the board, so a write simply replaces the layout. */
export interface DashboardClient {
  sealComfyKey(input: { cardId: string; address: string; apiKey: string }): Promise<Result<string>>;
  comfySnapshot(input: { cardId: string }): Promise<Result<ComfySnapshot>>;
  getLayout(): Promise<Result<DashboardLayout>>;
  setLayout(input: z.input<typeof dashboardLayoutSchema>): Promise<Result<DashboardLayout>>;
}
