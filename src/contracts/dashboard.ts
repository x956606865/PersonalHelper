import { z } from 'zod';
import { taskIdSchema } from './result';
import type { Result } from './result';
import { dockerNameSchema } from './docker';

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
/** DASH-R2, R5, R8: a card is its type plus what that type needs to know. */
export const dashboardCardSchema = z.discriminatedUnion('type', [
  projectCard('project'), projectCard('project-services'), projectCard('project-env'),
  z.strictObject({ ...common, type: z.literal('today-tasks') }),
  z.strictObject({ ...common, type: z.literal('docker'), scope: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('all') }),
    z.strictObject({ kind: z.literal('compose'), project: dockerNameSchema }),
    // Names, not ids: a recreated container keeps its name but gets a new id.
    z.strictObject({ kind: z.literal('names'), names: z.array(dockerNameSchema).min(1).max(DASHBOARD_CARD_LIMIT) }),
  ]) }),
]);
export type DashboardCard = z.infer<typeof dashboardCardSchema>;
export type DashboardCardType = DashboardCard['type'];

/** Array order is board order. */
export const dashboardLayoutSchema = z.strictObject({
  cards: z.array(dashboardCardSchema).max(DASHBOARD_CARD_LIMIT)
    .refine(cards => new Set(cards.map(card => card.id)).size === cards.length, '卡片不能重复。'),
});
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>;
/** On-disk shape of `userData/dashboard.json`; a local preference, not part of the task database (DASH-R4). */
export const dashboardFileSchema = dashboardLayoutSchema.extend({ version: z.literal(1) });

/** `window.reiPanel.dashboard`. Only the main window shows the board, so a write simply replaces the layout. */
export interface DashboardClient {
  getLayout(): Promise<Result<DashboardLayout>>;
  setLayout(input: z.input<typeof dashboardLayoutSchema>): Promise<Result<DashboardLayout>>;
}
