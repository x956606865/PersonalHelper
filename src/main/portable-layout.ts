import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface PortableBase { publicKey: string; runtime: string }
export interface ActiveUpdate { slot: 'a' | 'b'; version: string; baseVersion: string; runtime: string }

export function isVersion(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
    && value.split('.').every(n => Number.isSafeInteger(Number(n)));
}

export function newer(version: string, current: string) {
  const right = current.split('.').map(Number);
  for (const [index, field] of version.split('.').entries()) {
    if (Number(field) !== right[index]) return Number(field) > right[index]!;
  }
  return false;
}

export function portableLayout(appRoot: string) {
  const base: PortableBase = JSON.parse(readFileSync(path.join(appRoot, 'portable-base.json'), 'utf8'));
  const baseVersion: string = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version;
  // The existing unpacked node_modules is also an ancestor of the updated worker and main bundles.
  const directory = path.join(appRoot + '.unpacked', 'rei-updates');
  const pointer = path.join(directory, 'active.json');
  let active: ActiveUpdate | undefined;
  if (existsSync(pointer)) {
    const saved = JSON.parse(readFileSync(pointer, 'utf8'));
    if (saved.baseVersion === baseVersion && saved.runtime === base.runtime && (saved.slot === 'a' || saved.slot === 'b')
        && isVersion(saved.version) && newer(saved.version, baseVersion)) active = saved;
  }
  return { base, baseVersion, directory, pointer, active, version: active?.version ?? baseVersion };
}
