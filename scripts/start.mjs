import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

process.env.electron_config_cache ??= path.resolve('.cache/electron');
const require = createRequire(import.meta.url);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), ['.', ...process.argv.slice(2)], { env, stdio: 'inherit' });
child.once('error', (error) => { console.error(error); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
