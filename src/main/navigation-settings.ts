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
  const saved = await readJsonFile(file, enabledSchema);
  const existing = ['data/reipanel.sqlite', 'pinboard.sqlite'].some(name => existsSync(path.join(directory, name)));
  let enabled = navigationPages.filter(page => (saved ?? (existing ? navigationPages : defaultNavigation)).includes(page));
  if (!saved) await writeJsonFile(file, enabled);

  let pending = Promise.resolve();
  return {
    get: () => enabled,
    set(page: unknown, value: unknown, notify: () => void): Promise<Result<NavigationPage[]>> {
      const input = validate(z.tuple([pageSchema, z.boolean()]), [page, value]);
      if (!input.ok) return Promise.resolve(input);
      const [target, checked] = input.value;
      const update = pending.then(async () => {
        if (enabled.includes(target) === checked) return success(enabled);
        const next = validate(enabledSchema, navigationPages.filter(p => p === target ? checked : enabled.includes(p)));
        if (!next.ok) return next;
        await writeJsonFile(file, next.value);
        enabled = next.value;
        notify();
        return success(enabled);
      });
      pending = update.then(() => {}, () => {});
      return update;
    },
  };
}
