import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { defaultNavigation, navigationPages, type NavigationLayout, type NavigationPage } from '../contracts/navigation';
import { success, validate, type Result } from '../contracts/result';
import { readJsonFile, writeJsonFile } from './json-file';

const pageSchema = z.enum(navigationPages);
const enabledSchema = z.array(pageSchema).min(1, '至少保留一个功能');

const storedLayout = z.object({
  enabled: enabledSchema, order: z.array(pageSchema).optional(), folded: z.array(pageSchema).optional(),
});

export async function openNavigationSettings(directory: string) {
  const file = path.join(directory, 'navigation.json');
  const settings = await readJsonFile(file, z.union([enabledSchema, storedLayout]));
  // Existing project and terminal users get the new entry once. Subsequent changes keep their choice.
  const saved = Array.isArray(settings)
    ? [...settings, ...(settings.includes('projects') || settings.includes('terminal') ? ['services' as const] : [])]
    : settings?.enabled;
  const existing = ['data/reipanel.sqlite', 'pinboard.sqlite'].some(name => existsSync(path.join(directory, name)));
  const available = navigationPages.filter(page => (page !== 'terminal' && page !== 'database') || process.platform === 'darwin');
  const defaults = existing ? available : [...defaultNavigation, 'tables', 'terminal', 'database', 'http', 'rss', 'services'];
  const previous = Array.isArray(settings) ? undefined : settings;
  const order = [...new Set([...(previous?.order ?? []), ...available])].filter(page => available.includes(page));
  const enabled = order.filter(page => (saved ?? defaults).includes(page));
  let layout: NavigationLayout = {
    order, enabled: enabled.length ? enabled : [...defaultNavigation], folded: order.filter(page => previous?.folded?.includes(page)),
  };
  if (!previous?.order) await writeJsonFile(file, layout);

  const supportedPage = pageSchema.refine(p => available.includes(p), '此平台未提供该模块');
  const changeSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('enable'), page: supportedPage, enabled: z.boolean() }),
    z.strictObject({ kind: z.literal('fold'), page: supportedPage, folded: z.boolean() }),
    z.strictObject({ kind: z.literal('move'), page: supportedPage, target: supportedPage, position: z.enum(['before', 'after']) }),
  ]);
  let pending = Promise.resolve();
  function configure(change: unknown, notify: () => void): Promise<Result<NavigationLayout>> {
    const input = validate(changeSchema, change);
    if (!input.ok) return Promise.resolve(input);
    const edit = input.value;
    const update = pending.then(async (): Promise<Result<NavigationLayout>> => {
      let { order, enabled, folded } = layout;
      if (edit.kind === 'enable') {
        const next = validate(enabledSchema, order.filter(p => p === edit.page ? edit.enabled : enabled.includes(p)));
        if (!next.ok) return next;
        enabled = next.value;
      } else if (edit.kind === 'fold') {
        folded = order.filter(p => p === edit.page ? edit.folded : folded.includes(p));
      } else if (edit.page !== edit.target) {
        order = order.filter(p => p !== edit.page);
        order.splice(order.indexOf(edit.target) + Number(edit.position === 'after'), 0, edit.page);
        enabled = order.filter(p => enabled.includes(p));
      }
      const next = { order, enabled, folded };
      if (JSON.stringify(next) !== JSON.stringify(layout)) {
        await writeJsonFile(file, next);
        layout = next;
        notify();
      }
      return success(layout);
    });
    pending = update.then(() => {}, () => {});
    return update;
  }
  return {
    get: () => layout.enabled,
    getLayout: () => layout,
    configure,
    async set(page: unknown, enabled: unknown, notify: () => void): Promise<Result<NavigationPage[]>> {
      const result = await configure({ kind: 'enable', page, enabled }, notify);
      return result.ok ? success(result.value.enabled) : result;
    },
  };
}
