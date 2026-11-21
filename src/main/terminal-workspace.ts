import { rm } from 'node:fs/promises';
import path from 'node:path';
import { terminalWorkspaceSchema, type SavedLayout, type TerminalWorkspace } from '../contracts/terminal-workspace';
import { readJsonFile, writeJsonFile } from './json-file';
import type { TerminalHost } from './terminal-host';

export async function openTerminalWorkspace(directory: string) {
  const file = path.join(directory, 'terminal-layout.json');
  const saved = await readJsonFile(file, terminalWorkspaceSchema);
  let layout: TerminalWorkspace | null = saved ?? null;
  let owner: number | undefined;
  return {
    get: () => layout,
    set(window: number, value: unknown) {
      layout = value === null ? null : terminalWorkspaceSchema.parse(value);
      owner = window;
    },
    async save(host: TerminalHost) {
      if (owner === undefined) return; // Terminal was never opened this run.
      if (!layout) {
        if (saved) await rm(file, { force: true });
        return;
      }
      const window = owner;
      function capture(node: SavedLayout): SavedLayout {
        if (node.kind === 'pane') return { ...node, cwd: host.workingDirectory(window, node.id) ?? node.cwd };
        return { ...node, first: capture(node.first), second: capture(node.second) };
      }
      await writeJsonFile(file, { ...layout, tabs: layout.tabs.map(tab => ({ ...tab, layout: capture(tab.layout) })) });
    },
  };
}
