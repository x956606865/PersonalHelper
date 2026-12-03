import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { defaultNavigation, navigationPages, type NavigationPage } from '../contracts/navigation';
import { success, validate, type Result } from '../contracts/result';
import { readJsonFile, writeJsonFile } from './json-file';

const pageSchema = z.enum(navigationPages);
const enabledSchema = z.array(pageSchema).min(1, '至少保留一个功能');

export async function openNavigationSettings(directory: string) {
  const file = path.join(directory, 'navigation.json');
  const settings = await readJsonFile(file, z.union([enabledSchema, z.object({ enabled: enabledSchema })]));
  // Existing project and terminal users get the new entry once. Subsequent changes keep their choice.
  const saved = Array.isArray(settings)
    ? [...settings, ...(settings.includes('projects') || settings.includes('terminal') ? ['services' as const] : [])]
    : settings?.enabled;
  const existing = ['data/reipanel.sqlite', 'pinboard.sqlite'].some(name => existsSync(path.join(directory, name)));
  const available = navigationPages.filter(page => (page !== 'terminal' && page !== 'database') || process.platform === 'darwin');
  const defaults = existing ? available : [...defaultNavigation, 'tables', 'terminal', 'database', 'http', 'rss', 'services'];
  let enabled = available.filter(page => (saved ?? defaults).includes(page));
  if (!enabled.length) enabled = [...defaultNavigation];
  if (!settings || Array.isArray(settings)) await writeJsonFile(file, { enabled });

  let pending = Promise.resolve();
  return {
    get: () => enabled,
    set(page: unknown, value: unknown, notify: () => void): Promise<Result<NavigationPage[]>> {
      const input = validate(z.tuple([pageSchema.refine(p => available.includes(p), '此平台未提供该模块'), z.boolean()]), [page, value]);
      if (!input.ok) return Promise.resolve(input);
      const [target, checked] = input.value;
      const update = pending.then(async () => {
        if (enabled.includes(target) === checked) return success(enabled);
        const next = validate(enabledSchema, available.filter(p => p === target ? checked : enabled.includes(p)));
        if (!next.ok) return next;
        await writeJsonFile(file, { enabled: next.value });
        enabled = next.value;
        notify();
        return success(enabled);
      });
      pending = update.then(() => {}, () => {});
      return update;
    },
  };
}
