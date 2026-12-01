import {sshHostSchema, type SshHost} from './ssh';
import { z } from 'zod';

type SavedPane = { kind: 'pane'; id: string; ssh?:SshHost; cwd?: string };
export type SavedLayout = SavedPane | {
  kind: 'split'; id: string; axis: 'row' | 'column'; ratio: number; first: SavedLayout; second: SavedLayout;
};

// Project only layout metadata, including when the input is a live renderer tree.
const layout: z.ZodType<SavedLayout> = z.lazy(() => z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pane'), id: z.uuid(), ssh:sshHostSchema.optional(), remoteDirectory:z.string().startsWith('/').optional(), cwd: z.string().startsWith('/').optional() }).transform(({remoteDirectory,...pane}) => ({...pane,cwd:pane.ssh ? remoteDirectory ?? pane.cwd : pane.cwd})),
  z.object({ kind: z.literal('split'), id: z.uuid(), axis: z.enum(['row', 'column']),
    ratio: z.number().min(0.1).max(0.9), first: layout, second: layout }),
]));
export const terminalWorkspaceSchema = z.object({
  visible: z.boolean(), current: z.uuid().optional(),
  tabs: z.array(z.object({ id: z.uuid(), number: z.number().int().positive(), customTitle: z.string().optional(), scope: z.string().min(1).max(120).optional(), focused: z.uuid(), layout })),
});
export type TerminalWorkspace = z.infer<typeof terminalWorkspaceSchema>;
