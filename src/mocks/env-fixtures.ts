import type { MockEnvFile } from './env';

/** Generated example values only; never reads local project environment files. */
export function sampleEnvFiles(): MockEnvFile[] {
  return [
    { displayPath: '/mock/project/.env', state: 'present', text: '\uFEFF# Example configuration\r\nAPP_MODE=demo\r\nPORT=3000\r\n' },
    { displayPath: '/mock/project/.env.local', state: 'missing' },
  ];
}
