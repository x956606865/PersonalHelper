import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

export function buildWinShelf() {
  mkdirSync('dist/main', { recursive: true });
  execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', 'dist/main/shelf-fullscreen.exe', 'src/native/shelf-fullscreen_windows.go', 'src/native/shelf-move_windows.go'],
    { env: { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' }, stdio: 'inherit' });
}
