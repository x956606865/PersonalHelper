import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const shotsDir = process.env.REI_GIT_SCREENSHOTS ?? path.resolve('docs/plans/assets/git-workbench-v2');
const tempRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'rei-git-wb-v2-')));
const profileDir = path.join(tempRoot, 'profile');
const homeDir = path.join(tempRoot, 'home');
const remoteDir = path.join(tempRoot, 'remote.git');
const workDir = path.join(tempRoot, 'rei-core-engine');

mkdirSync(profileDir, { recursive: true });
mkdirSync(homeDir, { recursive: true });
writeFileSync(
  path.join(homeDir, '.gitconfig'),
  '[user]\n\tname = Rei Developer\n\temail = dev@reipanel.local\n[init]\n\tdefaultBranch = main\n',
);

const gitEnv = {
  ...process.env,
  HOME: homeDir,
  GIT_CONFIG_GLOBAL: path.join(homeDir, '.gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  LC_ALL: 'C',
};
delete gitEnv.ELECTRON_RUN_AS_NODE;

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    env: gitEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function buildProcessorSource({ headerMode, retryLimit, batchNote, prettierStyle = false }) {
  if (prettierStyle) {
    return (
      [
        'import type {',
        '  TaskContext,',
        '  BatchOutcome,',
        '} from "./types";',
        '',
        `// Mode: ${headerMode}`,
        'export async function runPipeline(',
        '  ctx: TaskContext,',
        '  items: string[],',
        '): Promise<BatchOutcome> {',
        `  const mode = "${headerMode}";`,
        '  const startedAt = Date.now();',
        '  const processed: string[] = [];',
        '',
        '  for (const raw of items) {',
        '    const normalized = raw.trim().toLowerCase();',
        '    if (!normalized) continue;',
        '    processed.push(`${mode}:${normalized}`);',
        '  }',
        '',
        '  // Middle unchanged region for context folding verification',
        '  const metrics = {',
        '    totalInput: items.length,',
        '    acceptedCount: processed.length,',
        '    skippedCount: items.length - processed.length,',
        '    durationMs: Date.now() - startedAt,',
        '    healthy: processed.length > 0,',
        '    region: "ap-northeast-1",',
        '    protocol: "grpc-v2",',
        '    compression: "zstd",',
        '    checksum: "sha256",',
        '    concurrency: 4,',
        '    queueDepth: 128,',
        '    keepAliveMs: 15000,',
        '  };',
        '',
        '  const retryPolicy = {',
        '    strategy: "exponential",',
        `    maxRetries: ${retryLimit},`,
        `    summaryNote: "${batchNote}",`,
        '  };',
        '  return { processed, metrics, retryPolicy };',
        '}',
      ].join('\n') + '\n'
    );
  }
  return (
    [
      "import type { TaskContext, BatchOutcome } from './types'",
      '',
      `// Mode: ${headerMode}`,
      'export async function runPipeline(ctx: TaskContext, items: string[]): Promise<BatchOutcome> {',
      `  const mode = '${headerMode}'`,
      '  const startedAt = Date.now();',
      '  const processed: string[] = [];',
      '',
      '  for (const raw of items) {',
      '    const normalized = raw.trim().toLowerCase();',
      '    if (!normalized) continue;',
      '    processed.push(`${mode}:${normalized}`);',
      '  }',
      '',
      '  // Middle unchanged region for context folding verification',
      '  const metrics = {',
      '    totalInput: items.length,',
      '    acceptedCount: processed.length,',
      '    skippedCount: items.length - processed.length,',
      '    durationMs: Date.now() - startedAt,',
      '    healthy: processed.length > 0,',
      '    region: "ap-northeast-1",',
      '    protocol: "grpc-v2",',
      '    compression: "zstd",',
      '    checksum: "sha256",',
      '    concurrency: 4,',
      '    queueDepth: 128,',
      '    keepAliveMs: 15000,',
      '  };',
      '',
      `  const retryPolicy = { strategy: 'exponential', maxRetries: ${retryLimit}, summaryNote: '${batchNote}' }`,
      '  return { processed, metrics, retryPolicy }',
      '}',
    ].join('\n') + '\n'
  );
}

function seedRepository() {
  execFileSync('git', ['init', '-q', '--bare', remoteDir], { env: gitEnv });
  execFileSync('git', ['clone', '-q', remoteDir, workDir], { env: gitEnv, stdio: 'ignore' });

  mkdirSync(path.join(workDir, 'src/engine'), { recursive: true });
  writeFileSync(path.join(workDir, 'README.md'), '# Rei Core Engine\n\nLocal-first desktop workspace runtime.\n');
  writeFileSync(
    path.join(workDir, 'src/pure-reformat.ts'),
    "export const ENV_OPTIONS = { host: '127.0.0.1', port: 8080, tls: false }\n",
  );
  writeFileSync(
    path.join(workDir, 'src/legacy-name.ts'),
    [
      'export interface ServiceDescriptor {',
      '  id: string;',
      '  name: string;',
      '  port: number;',
      '  autoRestart: boolean;',
      '}',
      '',
      'export const DEFAULT_PORT = 4310;',
    ].join('\n') + '\n',
  );
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({ headerMode: 'base-v1', retryLimit: 2, batchNote: 'initial-baseline' }),
  );
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'chore: initial engine baseline');
  git(workDir, 'tag', 'v1.0.0');
  git(workDir, 'push', '-q', '-u', 'origin', 'main', '--tags');

  // Branch 1: 2 commits for cherry-pick master-detail preview & 3-way merge conflict resolution
  git(workDir, 'switch', '-qc', 'feature/conflict-suite');
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({ headerMode: 'incoming-stream', retryLimit: 8, batchNote: 'incoming-high-retry' }),
  );
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'feat: tune stream mode and high retry');

  mkdirSync(path.join(workDir, 'docs'), { recursive: true });
  writeFileSync(path.join(workDir, 'docs/release-notes.md'), '# Release Notes\n\n- Added stream retry tuning.\n');
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'docs: add stream release notes');

  // Branch 2: dark mode conflict showcase
  git(workDir, 'switch', '-q', 'main');
  git(workDir, 'switch', '-qc', 'feature/dark-conflict');
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({ headerMode: 'night-batch', retryLimit: 6, batchNote: 'dark-branch-profile' }),
  );
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'feat: configure night batch profile');

  // Advance main
  git(workDir, 'switch', '-q', 'main');
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({ headerMode: 'main-strict', retryLimit: 3, batchNote: 'main-verified' }),
  );
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'feat: enforce strict mode on main');

  // Staged changes for Scenarios 1..4
  git(workDir, 'mv', 'src/legacy-name.ts', 'src/modern-service.ts');
  writeFileSync(
    path.join(workDir, 'src/modern-service.ts'),
    [
      'export interface ServiceDescriptor {',
      '  id: string;',
      '  name: string;',
      '  port: number;',
      '  autoRestart: boolean;',
      '}',
      '',
      'export const DEFAULT_PORT = 4320;',
    ].join('\n') + '\n',
  );
  git(workDir, 'add', 'src/modern-service.ts');
  mkdirSync(path.join(workDir, 'src/ui/widgets/deep'), { recursive: true });
  writeFileSync(
    path.join(workDir, 'src/ui/widgets/deep/card.tsx'),
    'export function StatusCard({ label }: { label: string }) {\n  return <div>{label}</div>;\n}\n',
  );
  git(workDir, 'add', 'src/ui/widgets/deep/card.tsx');

  // Pure formatting edit on `src/pure-reformat.ts` (quotes, line-wrapping, trailing comma, semicolon)
  writeFileSync(
    path.join(workDir, 'src/pure-reformat.ts'),
    'export const ENV_OPTIONS = {\n  host: "127.0.0.1",\n  port: 8080,\n  tls: false,\n};\n',
  );

  // Mixed formatting + real edit on `src/engine/processor.ts`:
  // Hunk #1 (`headerMode: 'main-strict'` -> `"main-strict"` + line wrap + semicolons) = 100% pure formatting!
  // Hunk #2 (`retryLimit: 3` -> `5`, wrapped across 5 lines with double quotes & trailing comma) = 1 real semantic change!
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({
      headerMode: 'main-strict',
      retryLimit: 5,
      batchNote: 'main-verified',
      prettierStyle: true,
    }),
  );

  // Local private script that the user wants to Locally Ignore
  mkdirSync(path.join(workDir, 'scripts'), { recursive: true });
  writeFileSync(path.join(workDir, 'scripts/local-debug.sh'), '#!/usr/bin/env bash\necho "local dev helper"\n');
}

let app;
let page;
const cspViolations = [];
const pageErrors = [];

async function setWindowSize(w, h) {
  await (await app.browserWindow(page)).evaluate((win, [width, height]) => win.setContentSize(width, height), [w, h]);
}

async function takeCleanScreenshot(fileName, { keepFocus = false, keepHover = false } = {}) {
  if (!keepFocus && !keepHover) {
    await page.mouse.move(8, 8);
  }
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        document.documentElement.dataset.e2eShot = '1';
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );
  await page.screenshot({ path: path.join(shotsDir, fileName) });
  await page.evaluate(() => {
    delete document.documentElement.dataset.e2eShot;
  });
}

async function assertZeroSingleSideBorders() {
  const offending = await page.evaluate(() => {
    const selectors = [
      '.git-view-tab',
      '.git-change-row',
      '.git-scm-card',
      '.git-subpanel',
      '.git-diff-card',
      '.git-diff-row',
      '.git-sbs-cell',
      '.git-merge-card',
      '.git-conflict-block',
      '.git-repo-pill',
      '.git-history-item',
    ];
    const issues = [];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const cs = getComputedStyle(el);
        const widths = [
          parseFloat(cs.borderTopWidth) || 0,
          parseFloat(cs.borderRightWidth) || 0,
          parseFloat(cs.borderBottomWidth) || 0,
          parseFloat(cs.borderLeftWidth) || 0,
        ];
        const nonZero = widths.filter((w) => w > 0).length;
        if (
          (sel === '.git-view-tab' ||
            sel === '.git-change-row' ||
            sel === '.git-diff-row' ||
            sel === '.git-sbs-cell' ||
            sel === '.git-repo-pill' ||
            sel === '.git-history-item' ||
            sel === '.git-conflict-block') &&
          nonZero > 0 &&
          nonZero < 4
        ) {
          issues.push(`${sel} has unilateral border widths: ${widths.join(',')}`);
        }
      }
    }
    return issues;
  });
  assert.deepEqual(offending, [], `Single-side border violation: ${offending.join('; ')}`);
}

async function assertBadgeRightAlignment() {
  const spread = await page.evaluate(() => {
    const badges = Array.from(document.querySelectorAll('.git-change-row .git-status-badge'));
    if (badges.length < 2) return 0;
    const rights = badges.map((el) => el.getBoundingClientRect().right);
    return Math.max(...rights) - Math.min(...rights);
  });
  assert.ok(spread < 1, `Expected .git-status-badge right edges within < 1px, got ${spread}px`);
}

try {
  await mkdir(shotsDir, { recursive: true });
  seedRepository();

  const executablePath = path.resolve(
    `out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`,
  );
  app = await _electron.launch({
    executablePath,
    env: gitEnv,
    args: [`--core-user-data=${profileDir}`, '--use-mock-keychain'],
  });

  page = await app.firstWindow();
  page.setDefaultTimeout(12_000);

  page.on('console', (msg) => {
    const text = msg.text();
    if (/Content Security Policy|Refused to apply inline style/i.test(text)) {
      cspViolations.push(text);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });

  await setWindowSize(1440, 900);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.waitForFunction(() => Boolean(window.reiPanel?.navigation));
  await page.evaluate(async () => {
    await window.reiPanel.navigation.set('projects', true);
    localStorage.setItem('reipanel.theme', 'light');
    document.documentElement.dataset.theme = 'light';
  });
  await page.addStyleTag({
    content: 'html[data-e2e-shot="1"] .toasts { display: none !important; visibility: hidden !important; }',
  });

  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, workDir);

  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  const createDialog = page.getByRole('dialog', { name: '新建项目' });
  await createDialog.getByLabel('名称', { exact: true }).fill('Rei 核心引擎');
  await createDialog.getByRole('button', { name: '创建项目', exact: true }).click();
  await createDialog.waitFor({ state: 'hidden' });

  const collapseBtn = page.getByRole('button', { name: '收起项目列表' });
  if (await collapseBtn.isVisible()) await collapseBtn.click();

  await page.getByRole('tab', { name: 'Git', exact: true }).click();
  await page.getByRole('button', { name: '登记仓库' }).click();
  await page.locator('.git-scm-card').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.git-change-row').length === 5);
  // Wait for `仅格式` badge detection on `src/pure-reformat.ts`
  await page.locator('.git-fmt-only-pill', { hasText: '仅格式' }).waitFor();

  // ==================== Scenario 1: Top 5 Peer Icon Tabs + Compact Tree + Live Hover Tooltip ====================
  await assertBadgeRightAlignment();
  await page.getByRole('button', { name: '目录树视图', exact: true }).click();
  await page.locator('.git-tree-dir-label', { hasText: 'ui/widgets/deep' }).waitFor();
  await assertBadgeRightAlignment();
  await assertZeroSingleSideBorders();

  // Hover/focus an icon tab (`Stashes 暂存堆栈`) to verify `.icon-button-hint` popover renders reliably!
  const stashesTab = page.getByRole('tab', { name: 'Stashes 暂存堆栈', exact: true });
  await stashesTab.hover();
  await stashesTab.evaluate((el) => {
    el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const hint = document.querySelector('.icon-button-hint');
    if (hint && hint.matches(':popover-open') && hint.textContent?.includes('Stashes')) return true;
    const tab = document.querySelector('[role="tab"][aria-label="Stashes 暂存堆栈"]');
    tab?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    return false;
  });
  await takeCleanScreenshot('01-v2-tabs-tree-and-tooltip.png', { keepHover: true });
  await page.mouse.move(8, 8);
  await page.getByRole('button', { name: '列表视图', exact: true }).click();

  // ==================== Scenario 2: Semantic Formatting-Noise Filter (`过滤格式` + `仅格式` Badge) ====================
  await page.locator('.git-change-select', { hasText: 'processor.ts' }).click();
  await page.getByRole('table', { name: '左右并排代码对比' }).waitFor();
  await page.getByRole('button', { name: '过滤格式', exact: true }).click();
  // Hunk #1 is 100% pure formatting -> folded into `.git-formatting-fold-bar`!
  await page.locator('.git-formatting-fold-bar').waitFor();
  // Hunk #2 dims reformatted lines (`.is-formatting-noise`) while highlighting ONLY `5`!
  assert.ok((await page.locator('.is-formatting-noise').count()) >= 3, 'expected dimmed formatting-noise cells');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('02-v2-formatting-noise-filter.png');
  // Turn off formatting filter temporarily for raw partial-line staging test
  await page.getByRole('button', { name: '过滤格式', exact: true }).click();

  // ==================== Scenario 3: Local Ignore (`本地忽略`) + Stage-All Protection ====================
  const s3IgnoreBtn = page.getByRole('button', { name: '本地忽略 scripts/local-debug.sh', exact: true });
  await s3IgnoreBtn.focus();
  await s3IgnoreBtn.click();
  await page.locator('.git-ignored-group', { hasText: '已本地忽略' }).waitFor();
  // Expand `已本地忽略` to showcase clean grouping, and verify `.gitignore` in worktree was NOT modified!
  assert.equal(existsSync(path.join(workDir, '.gitignore')), false, 'local ignore must not create .gitignore');
  await page.locator('.git-ignored-group .git-group-toggle').click();
  await takeCleanScreenshot('03-v2-local-ignore-isolation.png');
  await page.locator('.git-ignored-group .git-group-toggle').click();

  // Discard pure-reformat file via the Sparkles toolbar button (`放弃全部纯格式更改`)!
  await page.getByRole('button', { name: '放弃全部纯格式更改', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !document.body.textContent?.includes('pure-reformat.ts'));

  // ==================== Scenario 4: Inline Multi-line Stage + Stage-All Skips Local Ignore + Commit & Amend ====================
  await page.locator('.git-change-select', { hasText: 'processor.ts' }).click();
  await page.getByRole('button', { name: '行内', exact: true }).click();
  await page.getByRole('table', { name: '行内代码对比' }).waitFor();
  const firstDelRow = page.locator('.git-diff-row.is-del').first();
  const firstAddRow = page.locator('.git-diff-row.is-add').first();
  await firstDelRow.click();
  await firstAddRow.click({ modifiers: ['Shift'] });
  await page.getByRole('region', { name: '已选代码行操作' }).waitFor();
  await page.locator('.git-line-selection-bar button.btn-primary').click();

  // Now click `全部暂存` -> must stage `processor.ts` while AUTOMATICALLY SKIPPING `scripts/local-debug.sh`!
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.waitForFunction(() => {
    const groups = Array.from(document.querySelectorAll('.git-change-group'));
    return groups.some((g) => g.textContent?.includes('暂存的更改') && g.textContent?.includes('processor.ts'));
  });
  const stagedNames = git(workDir, 'diff', '--cached', '--name-only');
  assert.equal(stagedNames.includes('scripts/local-debug.sh'), false, 'Stage All must skip locally-ignored file');

  const commitInput = page.getByLabel('提交说明');
  await commitInput.fill('feat: update processor retry policy');
  await page.locator('.git-commit-primary').click();
  await page.waitForFunction(
    () => (document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '') === '',
  );

  // Toggle Amend -> verify HEAD message prefills
  await page.getByLabel('修正上次提交 (Amend)').check();
  await page.waitForFunction(
    () =>
      (document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '') ===
      'feat: update processor retry policy',
  );
  await commitInput.fill('feat: update processor retry policy (amended)');
  await takeCleanScreenshot('04-v2-commit-amend-with-local-ignore-safe.png');
  await page.locator('.git-commit-primary').click();
  await page.waitForFunction(
    () => (document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '') === '',
  );
  assert.equal(existsSync(path.join(workDir, 'scripts/local-debug.sh')), true, 'local-debug.sh stays untouched locally');

  // ==================== Scenario 5: Cherry-Pick Peer Tab (Master-Detail Preview) + Local-Ignore Conflict Breakthrough ====================
  // Add `src/engine/processor.ts` into local ignore rules to prove that when cherry-pick conflicts on it,
  // it breaks through to the top conflict list with `本地忽略·冲突` alert badge!
  await page.getByRole('button', { name: '本地忽略规则', exact: true }).click();
  const ignoreDialog = page.getByRole('dialog', { name: '本地忽略规则（仅本软件生效）' });
  await ignoreDialog.getByLabel('本地忽略规则内容').fill('scripts/local-debug.sh\nsrc/engine/processor.ts\n');
  await ignoreDialog.getByRole('button', { name: '保存规则', exact: true }).click();
  await ignoreDialog.waitFor({ state: 'hidden' });

  // Switch to `摘取提交` peer icon tab -> verify Commit box is hidden and candidate Diff previews on right!
  await page.getByRole('tab', { name: '摘取提交', exact: true }).click();
  assert.equal(await page.locator('.git-commit-box').count(), 0, 'Commit box must hide outside Changes tab');
  await page.getByLabel('来源分支').selectOption('feature/conflict-suite');
  await page.locator('.git-cherry-row').first().waitFor();
  await page.locator('.git-diff-card').waitFor();
  await takeCleanScreenshot('05-v2-cherry-pick-master-detail-preview.png');

  await page.locator('.git-commit-all input[type="checkbox"]').check();
  await page.getByRole('button', { name: '应用 2 个提交' }).click();

  // Automatically switched back to `changes` tab & opened 3-Way Merge Editor AND surfaced `本地忽略·冲突`!
  await page.getByRole('region', { name: '三路合并解决器 src/engine/processor.ts' }).waitFor();
  await page.locator('.git-ignore-alert-pill', { hasText: '本地忽略·冲突' }).waitFor();

  const c1Group = page.getByRole('group', { name: '冲突 #1 解决方案' });
  const c2Group = page.getByRole('group', { name: '冲突 #2 解决方案' });
  await c1Group.getByRole('button', { name: '保留双方 (当前在前)', exact: true }).click();
  await c2Group.getByRole('button', { name: '采用传入', exact: true }).click();

  const resultEditor = page.getByLabel('合并结果代码编辑器');
  const currentMerged = await resultEditor.inputValue();
  const refinedMerged = currentMerged.replace(
    "summaryNote: 'incoming-high-retry'",
    "summaryNote: 'incoming-high-retry' /* merged in Rei V2 */",
  );
  await resultEditor.fill(refinedMerged);
  await page.locator('.git-conflict-state-pill', { hasText: '手动已编辑' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('06-v2-merge-editor-and-ignore-breakthrough.png');

  // Complete merge & continue cherry-pick
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.locator('.git-inprogress-bar', { hasText: '冲突已全部解决' }).waitFor();
  await page.getByRole('button', { name: '继续完成', exact: true }).click();
  await page.locator('.git-inprogress-bar').waitFor({ state: 'hidden' });

  // Remove `processor.ts` from local ignore rules, keeping `scripts/local-debug.sh`
  await page.getByRole('button', { name: '本地忽略规则', exact: true }).click();
  await page.getByLabel('本地忽略规则内容').fill('scripts/local-debug.sh\n');
  await page.getByRole('button', { name: '保存规则', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  // ==================== Scenario 7: Stashes Peer Tab (2 Collapsible Lists + Spacing Check + Full-Height Diff) ====================
  writeFileSync(path.join(workDir, 'README.md'), '# Rei Core Engine\n\nUpdated README before stashing.\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.waitForFunction(() => document.body.textContent?.includes('README.md'));

  await page.getByRole('tab', { name: 'Stashes 暂存堆栈', exact: true }).click();
  assert.equal(await page.locator('.git-commit-box').count(), 0, 'Commit box must not appear on Stashes tab');

  // Verify spacing fix (user's red-arrow screenshot): input top must have >= 8px breathing gap below subpanel header!
  const stashSpacingGap = await page.evaluate(() => {
    const head = document.querySelector('.git-subpanel-head');
    const input = document.querySelector('.git-stash-note-input');
    if (!head || !input) return 0;
    return input.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
  });
  assert.ok(stashSpacingGap >= 8, `Expected >= 8px top breathing gap above Stash note input, got ${stashSpacingGap}px`);

  await page.getByLabel('Stash 备注').fill('wip: readme update');
  await page.getByRole('button', { name: '推入 Stash', exact: true }).click();
  await page.locator('.git-stash-row').waitFor();
  await page.locator('.git-diff-card', { hasText: 'README.md' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('07-v2-stashes-master-detail-and-spacing.png');

  await page.locator('.git-right-column').getByRole('button', { name: '弹出恢复 (Pop)', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('.git-view-tab[aria-selected="true"]')?.getAttribute('aria-label') === '文件变动',
  );
  // Discard restored README + local-debug.sh? No: Discard All skips `scripts/local-debug.sh`!
  await page.getByRole('button', { name: '放弃全部更改', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  // ==================== Scenario 8: Commits & Timeline Peer Tab + Searchable Branch Popover ====================
  await page.getByRole('button', { name: '分支管理', exact: true }).click();
  await page.getByRole('dialog', { name: '分支选择与管理' }).getByRole('button', { name: '新建分支' }).click();
  const branchDialog = page.getByRole('dialog', { name: '新建本地分支' });
  await branchDialog.getByLabel('分支名称').fill('feat/workbench-v2');
  await branchDialog.getByRole('button', { name: '创建分支', exact: true }).click();
  await branchDialog.waitFor({ state: 'hidden' });

  await page.getByRole('tab', { name: '提交历史', exact: true }).click();
  await page.locator('.git-history-item').first().waitFor();
  await page.locator('.git-history-item', { hasText: 'update processor retry policy' }).click();
  await page.locator('.git-change-select', { hasText: 'modern-service.ts' }).click();
  await page.locator('.git-diff-card').getByRole('button', { name: '文件历史', exact: true }).click();
  await page.locator('.git-timeline-filter-banner', { hasText: 'src/modern-service.ts' }).waitFor();
  await page.locator('.git-diff-card', { hasText: 'src/modern-service.ts' }).waitFor();

  await page.getByRole('button', { name: '分支管理', exact: true }).click();
  await page.getByRole('dialog', { name: '分支选择与管理' }).waitFor();
  await takeCleanScreenshot('08-v2-commits-timeline-and-branch-popover.png');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '退出单文件历史过滤', exact: true }).click();

  // ==================== Scenario 9: Dark Mode Workbench & Formatting Filter / Merge ====================
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.evaluate(() => {
    localStorage.setItem('reipanel.theme', 'dark');
    document.documentElement.dataset.theme = 'dark';
  });

  await page.getByRole('tab', { name: '摘取提交', exact: true }).click();
  await page.getByLabel('来源分支').selectOption('feature/dark-conflict');
  await page.locator('.git-commit-all input[type="checkbox"]').check();
  await page.getByRole('button', { name: '应用 1 个提交' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/engine/processor.ts' }).waitFor();
  await page.getByRole('group', { name: '冲突 #1 解决方案' }).getByRole('button', { name: '采用当前', exact: true }).click();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('09-v2-dark-mode-workbench-and-merge.png');

  await page.getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  // ==================== Scenario 10: Compact Viewport (980x720), Ellipsis, Keyboard Focus Ring & Output Tab ====================
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.evaluate(() => {
    localStorage.setItem('reipanel.theme', 'light');
    document.documentElement.dataset.theme = 'light';
  });
  await setWindowSize(980, 720);

  // Quick check of 5th peer tab (`Git 命令日志`)
  await page.getByRole('tab', { name: 'Git 命令日志', exact: true }).click();
  await page.getByRole('region', { name: 'Git 命令输出详情' }).waitFor();
  await page.getByRole('tab', { name: '文件变动', exact: true }).click();

  const longDir = path.join(workDir, 'packages/workspace-core/src/adapters/transport');
  mkdirSync(longDir, { recursive: true });
  writeFileSync(
    path.join(longDir, 'extremely-long-module-filename-for-ellipsis-and-focus-verification.ts'),
    'export const ADAPTER_VERSION = "2.1.0";\n',
  );
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-diff-card', { hasText: 'extremely-long-module-filename' }).waitFor();

  await page.mouse.move(8, 8);
  const firstRowBtn = page.locator('.git-change-select').first();
  await firstRowBtn.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');

  const layoutCheck = await page.evaluate(() => {
    const topbar = document.querySelector('.git-topbar');
    const scm = document.querySelector('.git-scm-card');
    const active = document.activeElement;
    const outlineStyle = active ? getComputedStyle(active).outlineStyle : 'none';
    return {
      topbarFits: topbar ? topbar.getBoundingClientRect().right <= window.innerWidth + 1 : false,
      scmFits: scm ? scm.getBoundingClientRect().right <= window.innerWidth + 1 : false,
      outlineStyle,
    };
  });
  assert.equal(layoutCheck.topbarFits, true, 'topbar must not overflow compact viewport');
  assert.equal(layoutCheck.scmFits, true, 'scm card must not overflow compact viewport');
  assert.equal(layoutCheck.outlineStyle, 'solid', 'expected visible keyboard focus outline on change row');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('10-v2-compact-viewport-focus-and-ellipsis.png', { keepFocus: true });

  // ==================== Scenario 11 (R-02 & R-03): Ignore-Whitespace Hunk Staging & Literal Pathspec Discard ====================
  await setWindowSize(1360, 860);
  const r02BaseLines = Array.from({ length: 22 }, (_, idx) => `  const slot${idx + 1} = ${idx + 1};`);
  writeFileSync(path.join(workDir, 'src/[id].tsx'), ['export function RouteView() {', ...r02BaseLines, '  return slot22;', '}'].join('\n') + '\n');
  writeFileSync(path.join(workDir, 'src/i.tsx'), 'export const siblingI = "v1";\n');
  git(workDir, '--literal-pathspecs', 'add', '--', 'src/[id].tsx', 'src/i.tsx');
  git(workDir, 'commit', '-qm', 'chore: add dynamic bracket route and sibling');

  const r02EditedLines = [...r02BaseLines];
  r02EditedLines[0] = '    const slot1 = 1;'; // Leading indentation-only hunk
  r02EditedLines[21] = '  const slot22 = 900;'; // Second logic hunk
  writeFileSync(path.join(workDir, 'src/[id].tsx'), ['export function RouteView() {', ...r02EditedLines, '  return slot22;', '}'].join('\n') + '\n');
  writeFileSync(path.join(workDir, 'src/i.tsx'), 'export const siblingI = "v2-keep";\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: '[id].tsx' }).click();
  await page.locator('.git-diff-card', { hasText: 'src/[id].tsx' }).waitFor();

  const ignoreWsBtn = page.locator('.git-diff-toolbar').getByRole('button', { name: '忽略空白', exact: true });
  if ((await ignoreWsBtn.getAttribute('aria-pressed')) !== 'true') {
    await ignoreWsBtn.click();
  }
  await page.waitForFunction(() => document.querySelectorAll('.git-diff-hunk-bar').length === 1);
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('11-r02-ignore-whitespace-hunk-staging.png');

  await page.locator('.git-diff-hunk-bar').getByRole('button', { name: '暂存此块', exact: true }).click();
  await page.getByText('已暂存改动块').waitFor();
  const stagedBracketText = git(workDir, 'show', ':0:src/[id].tsx');
  assert.match(stagedBracketText, /const slot22 = 900;/, 'R-02: displayed logic hunk must be staged');
  assert.match(stagedBracketText, /\n  const slot1 = 1;\n/, 'R-02: hidden leading indentation hunk must NOT be staged');

  // Turn off ignoreWhitespace so remaining indentation hunk on unstaged `[id].tsx` is visible, then discard `[id].tsx` via UI (R-03)
  await ignoreWsBtn.click();
  await page.locator('.git-diff-hunk-bar').first().waitFor();
  await page.locator('.git-diff-toolbar').getByRole('button', { name: '放弃文件更改', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('已放弃更改').waitFor();
  assert.equal(readFileSync(path.join(workDir, 'src/i.tsx'), 'utf8'), 'export const siblingI = "v2-keep";\n', 'R-03: discarding [id].tsx must not touch sibling i.tsx');

  // Clean up R-02/R-03 working changes before Scenario 12
  git(workDir, 'reset', '--hard', '-q', 'HEAD');
  rmSync(path.join(longDir, 'extremely-long-module-filename-for-ellipsis-and-focus-verification.ts'), { force: true });

  // ==================== Scenario 12 (R-07): Multi-Conflict File Switching Without Cross-File Overwrite ====================
  writeFileSync(path.join(workDir, 'src/conflict-a.ts'), 'export const alpha = "base";\n');
  writeFileSync(path.join(workDir, 'src/conflict-b.ts'), 'export const beta = "base";\n');
  git(workDir, 'add', 'src/conflict-a.ts', 'src/conflict-b.ts');
  git(workDir, 'commit', '-qm', 'chore: add conflict pair');

  git(workDir, 'switch', '-qc', 'feature/pair-conflict');
  writeFileSync(path.join(workDir, 'src/conflict-a.ts'), 'export const alpha = "incoming-A";\n');
  writeFileSync(path.join(workDir, 'src/conflict-b.ts'), 'export const beta = "incoming-B";\n');
  git(workDir, 'add', 'src/conflict-a.ts', 'src/conflict-b.ts');
  git(workDir, 'commit', '-qm', 'feat: incoming conflict pair');

  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  writeFileSync(path.join(workDir, 'src/conflict-a.ts'), 'export const alpha = "current-A";\n');
  writeFileSync(path.join(workDir, 'src/conflict-b.ts'), 'export const beta = "current-B";\n');
  git(workDir, 'add', 'src/conflict-a.ts', 'src/conflict-b.ts');
  git(workDir, 'commit', '-qm', 'feat: current conflict pair');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.getByRole('tab', { name: '摘取提交', exact: true }).click();
  await page.getByLabel('来源分支').selectOption('feature/pair-conflict');
  await page.locator('.git-commit-all input[type="checkbox"]').check();
  await page.getByRole('button', { name: '应用 1 个提交' }).click();

  await page.getByRole('region', { name: '三路合并解决器 src/conflict-a.ts' }).waitFor();
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();

  // Switch to conflict-b.ts and verify editor header & content belong strictly to conflict-b.ts
  await page.locator('.git-change-select', { hasText: 'conflict-b.ts' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/conflict-b.ts' }).waitFor();
  await page.getByRole('button', { name: '全部采用传入', exact: true }).click();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('12-r07-multi-conflict-switch.png');
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();

  // Finish resolving conflict-a.ts and verify zero cross-file overwrite
  await page.getByRole('region', { name: '三路合并解决器 src/conflict-a.ts' }).waitFor();
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-label^="三路合并解决器"]'));

  assert.equal(readFileSync(path.join(workDir, 'src/conflict-a.ts'), 'utf8'), 'export const alpha = "current-A";\n');
  assert.equal(readFileSync(path.join(workDir, 'src/conflict-b.ts'), 'utf8'), 'export const beta = "incoming-B";\n');

  // Finish the in-progress cherry-pick and remove Scenario 3's ignored file so G01 tests `locallyIgnoredPaths.size === 0`
  await page.getByRole('button', { name: '继续完成', exact: true }).click();
  await page.getByText('已完成操作').waitFor();
  rmSync(path.join(workDir, 'scripts/local-debug.sh'), { force: true });

  // ==================== Scenario 13 (G01, G02, G07 & G17): Merge Stage/Unstage Safety, Unparsed -merge Picker & Equal-Length External Guard ====================
  writeFileSync(path.join(workDir, '.gitattributes'), 'src/driver-nomarker.txt -merge\n');
  writeFileSync(path.join(workDir, 'src/merge-guard.ts'), '// header\nexport const mode = "base";\n');
  writeFileSync(path.join(workDir, 'src/driver-nomarker.txt'), 'driver-base\n');
  writeFileSync(path.join(workDir, 'src/regex-guard.ts'), 'export const re = /a b/g;\n');
  writeFileSync(path.join(workDir, 'src/reformat-only.ts'), 'export const clean=1\n');
  git(workDir, 'add', '.gitattributes', 'src/merge-guard.ts', 'src/driver-nomarker.txt', 'src/regex-guard.ts', 'src/reformat-only.ts');
  git(workDir, 'commit', '-qm', 'chore: seed merge and regex fixtures');

  git(workDir, 'switch', '-qc', 'feature/merge-safety');
  writeFileSync(path.join(workDir, 'src/merge-guard.ts'), '// header\nexport const mode = "incoming";\n');
  writeFileSync(path.join(workDir, 'src/driver-nomarker.txt'), 'driver-incoming-stage3\n');
  git(workDir, 'add', 'src/merge-guard.ts', 'src/driver-nomarker.txt');
  git(workDir, 'commit', '-qm', 'feat: incoming merge changes');

  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  writeFileSync(path.join(workDir, 'src/merge-guard.ts'), '// header\nexport const mode = "current";\n');
  writeFileSync(path.join(workDir, 'src/driver-nomarker.txt'), 'driver-current-stage2\n');
  git(workDir, 'add', 'src/merge-guard.ts', 'src/driver-nomarker.txt');
  git(workDir, 'commit', '-qm', 'feat: current merge changes');

  try {
    git(workDir, 'merge', 'feature/merge-safety');
  } catch {
    // Expected UU conflicts on merge-guard.ts and driver-nomarker.txt
  }
  writeFileSync(path.join(workDir, 'src/extra-feature.ts'), 'export const extra = true;\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'extra-feature.ts' }).waitFor();

  // G01: Click `全部暂存` during active merge -> only `extra-feature.ts` stages; conflicts remain unmerged!
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.getByText(/已全部暂存|已暂存 1 项更改/).waitFor();
  assert.match(git(workDir, 'ls-files', '-u'), /merge-guard\.ts/, 'G01: merge-guard.ts must remain unmerged in stages 1/2/3');
  assert.match(git(workDir, 'ls-files', '-u'), /driver-nomarker\.txt/, 'G01: driver-nomarker.txt must remain unmerged');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('13-g01-g02-merge-stage-unstage-safety.png');

  // G02: Click `全部取消暂存` during active merge -> MERGE_HEAD and unmerged stages survive intact!
  await page.getByRole('button', { name: '全部取消暂存', exact: true }).click();
  await page.getByText('已全部取消暂存').waitFor();
  assert.equal(existsSync(path.join(workDir, '.git/MERGE_HEAD')), true, 'G02: MERGE_HEAD must remain intact after Unstage All');
  assert.match(git(workDir, 'ls-files', '-u'), /merge-guard\.ts/, 'G02: unmerged stages must remain intact after Unstage All');

  // G17: Select `-merge` markerless conflict `driver-nomarker.txt` and choose incoming stage 3 version
  await page.locator('.git-change-select', { hasText: 'driver-nomarker.txt' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/driver-nomarker.txt' }).waitFor();
  await page.getByText('未解析到冲突标记 · 需选择版本').waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('14-g17-unparsed-conflict-picker.png');
  await page.getByRole('button', { name: '采用传入版本并暂存', exact: true }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/merge-guard.ts' }).waitFor();
  assert.equal(git(workDir, 'show', ':0:src/driver-nomarker.txt'), 'driver-incoming-stage3', 'G17: staged blob must match stage 3');

  // G07: Dirty draft on `merge-guard.ts` + equal-length external edit (`// header` -> `// HEADER`)
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();
  const rawMergeGuard = readFileSync(path.join(workDir, 'src/merge-guard.ts'), 'utf8');
  const updatedMergeGuard = rawMergeGuard.replace('// header', '// HEADER');
  assert.equal(rawMergeGuard.length, updatedMergeGuard.length, 'G07 fixture must be equal length');
  writeFileSync(path.join(workDir, 'src/merge-guard.ts'), updatedMergeGuard);
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.getByRole('alert').filter({ hasText: '检测到此冲突文件已在外部更新' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('15-g07-external-conflict-guard.png');
  await page.getByRole('button', { name: '加载最新外部内容', exact: true }).click();
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-label^="三路合并解决器"]'));
  assert.equal(git(workDir, 'show', ':0:src/merge-guard.ts'), '// HEADER\nexport const mode = "current";', 'G07: updated HEADER must be staged');

  // Abort merge cleanly to test G04 & G22 on clean working tree
  await page.getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('已中止').waitFor();
  rmSync(path.join(workDir, 'src/extra-feature.ts'), { force: true });

  // ==================== Scenario 14 (G04 & G22): JS Regex Preserved from Formatting Discard + Anchored/Escaped Local Ignore ====================
  writeFileSync(path.join(workDir, 'src/regex-guard.ts'), 'export const re = /a  b/g;\n');
  writeFileSync(path.join(workDir, 'src/reformat-only.ts'), 'export const clean = 1;\n');
  writeFileSync(path.join(workDir, '#local.env'), 'SECRET=1\n');
  writeFileSync(path.join(workDir, 'notes.md'), 'root private note\n');
  mkdirSync(path.join(workDir, 'docs'), { recursive: true });
  writeFileSync(path.join(workDir, 'docs/notes.md'), 'public docs note\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-fmt-only-pill', { hasText: '仅格式' }).waitFor();

  // G22: Ignore `#local.env` and root `notes.md` via per-file action
  const ignoreHashEnvBtn = page.getByRole('button', { name: '本地忽略 #local.env', exact: true });
  await ignoreHashEnvBtn.focus();
  await ignoreHashEnvBtn.click();
  await page.getByText('已加入本地忽略 #local.env').waitFor();

  const ignoreNotesBtn = page.getByRole('button', { name: '本地忽略 notes.md', exact: true });
  await ignoreNotesBtn.focus();
  await ignoreNotesBtn.click();
  await page.getByText('已加入本地忽略 notes.md').waitFor();

  // G04: Click `放弃全部纯格式更改` -> `reformat-only.ts` is reverted, while `regex-guard.ts` (`/a  b/g`) survives!
  await page.getByRole('button', { name: '放弃全部纯格式更改', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('已放弃更改').waitFor();
  assert.equal(readFileSync(path.join(workDir, 'src/regex-guard.ts'), 'utf8'), 'export const re = /a  b/g;\n', 'G04: regex edit must never be discarded as formatting-only');
  assert.equal(readFileSync(path.join(workDir, 'src/reformat-only.ts'), 'utf8'), 'export const clean=1\n', 'G04: pure reformat file is discarded');

  // Stage All -> `docs/notes.md` and `src/regex-guard.ts` stage, while `#local.env` and root `notes.md` stay ignored!
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.getByText('已暂存 2 项更改（已跳过本地忽略文件）').waitFor();
  const g22Staged = git(workDir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean).sort();
  assert.deepEqual(g22Staged, ['docs/notes.md', 'src/regex-guard.ts'], 'G22: #local.env and root notes.md must be excluded while docs/notes.md stages');
  await page.locator('.git-ignored-group .git-group-toggle').click();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('16-g04-g22-regex-and-local-ignore.png');

  // ==================== Scenario 15 (Round 3): Sparse Array / Mode Guards, Discard & Merge TOCTOU, Symlink Whole-File UI & Dual-Scope Stash ====================
  git(workDir, 'commit', '-qm', 'chore: commit scenario 14 staged files');
  rmSync(path.join(workDir, '#local.env'), { force: true });
  rmSync(path.join(workDir, 'notes.md'), { force: true });

  mkdirSync(path.join(workDir, 'scripts'), { recursive: true });
  writeFileSync(path.join(workDir, 'src/sparse.js'), 'export const arr = [];\n');
  writeFileSync(path.join(workDir, 'scripts/mode-reformat.sh'), '#!/bin/sh\necho  "hello"\n');
  writeFileSync(path.join(workDir, 'src/limit-guard.ts'), 'export const limit = 1;\n');
  writeFileSync(path.join(workDir, 'src/unfocus-merge.ts'), 'export const target = "base";\n');
  writeFileSync(path.join(workDir, 'src/current-link.txt'), 'regular-file-v1\n');
  writeFileSync(path.join(workDir, 'src/dual-stash.ts'), 'export const stage = "v1-head";\n');
  git(
    workDir,
    'add',
    'src/sparse.js',
    'scripts/mode-reformat.sh',
    'src/limit-guard.ts',
    'src/unfocus-merge.ts',
    'src/current-link.txt',
    'src/dual-stash.ts',
  );
  git(workDir, 'commit', '-qm', 'chore: round 3 baseline fixtures');

  // 15A (P1-1a, P1-1b, P1-1c & P1-2): Sparse array elision + mode change + discard dialog TOCTOU guard
  writeFileSync(path.join(workDir, 'src/sparse.js'), 'export const arr = [,];\n');
  writeFileSync(path.join(workDir, 'scripts/mode-reformat.sh'), '#!/bin/sh\necho "hello"\n');
  chmodSync(path.join(workDir, 'scripts/mode-reformat.sh'), 0o755);
  writeFileSync(path.join(workDir, 'src/limit-guard.ts'), 'export const limit = 1 ;\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'limit-guard.ts' }).locator('.git-fmt-only-pill', { hasText: '仅格式' }).waitFor();
  assert.equal(
    await page.locator('.git-change-row', { hasText: 'sparse.js' }).locator('.git-fmt-only-pill').count(),
    0,
    'P1-1a: sparse array elision [,].length must never be marked formatting-only',
  );
  assert.equal(
    await page.locator('.git-change-row', { hasText: 'mode-reformat.sh' }).locator('.git-fmt-only-pill').count(),
    0,
    'P1-1b: 100644 -> 100755 mode change must never be marked formatting-only',
  );
  await page.locator('.git-change-select', { hasText: 'mode-reformat.sh' }).click();
  await page.getByText('权限变更 100644 → 100755').waitFor();
  assert.equal(
    await page.getByRole('button', { name: '还原此纯格式文件' }).count(),
    0,
    'P1-1b/1c: mode-changed file must not offer pure-formatting revert banner',
  );

  await page.getByRole('button', { name: '放弃全部纯格式更改', exact: true }).click();
  const fmtDialog = page.getByRole('dialog');
  await fmtDialog.getByText('放弃 1 个仅包含格式化修改的文件？').waitFor();
  // Externally write semantic edit while confirmation dialog is open (P1-2 TOCTOU race)
  writeFileSync(path.join(workDir, 'src/limit-guard.ts'), 'export const limit = 500;\n');
  await fmtDialog.getByRole('button', { name: '确认放弃', exact: true }).click();
  await fmtDialog.waitFor({ state: 'hidden' });
  await page.getByText(/在确认期间索引或工作区已发生变化/).waitFor();
  assert.equal(
    readFileSync(path.join(workDir, 'src/limit-guard.ts'), 'utf8'),
    'export const limit = 500;\n',
    'P1-2: TOCTOU guard must preserve semantic edit made while discard dialog was open',
  );
  git(workDir, 'checkout', '--', 'src/sparse.js', 'scripts/mode-reformat.sh', 'src/limit-guard.ts');

  // 15B (P1-3): 3-way merge resolveConflict snapshotToken TOCTOU guard without window blur or refresh
  git(workDir, 'switch', '-qc', 'feature/r3-unfocus-conflict');
  writeFileSync(path.join(workDir, 'src/unfocus-merge.ts'), 'export const target = "incoming";\n');
  git(workDir, 'add', 'src/unfocus-merge.ts');
  git(workDir, 'commit', '-qm', 'feat: incoming unfocus merge');
  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  writeFileSync(path.join(workDir, 'src/unfocus-merge.ts'), 'export const target = "current";\n');
  git(workDir, 'add', 'src/unfocus-merge.ts');
  git(workDir, 'commit', '-qm', 'feat: current unfocus merge');
  try {
    git(workDir, 'merge', 'feature/r3-unfocus-conflict');
  } catch {
    // Expected UU conflict on src/unfocus-merge.ts
  }

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/unfocus-merge.ts' }).waitFor();
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();

  const rawUnfocus = readFileSync(path.join(workDir, 'src/unfocus-merge.ts'), 'utf8');
  writeFileSync(path.join(workDir, 'src/unfocus-merge.ts'), `// EXTERNAL-HEADER\n${rawUnfocus}`);
  // Click Complete Merge directly WITHOUT window blur or manual status reload!
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '检测到此冲突文件已在外部更新' }).waitFor();
  assert.match(
    readFileSync(path.join(workDir, 'src/unfocus-merge.ts'), 'utf8'),
    /^\/\/ EXTERNAL-HEADER\n/,
    'P1-3: external edit must survive resolveConflict when window never blurred',
  );
  assert.match(git(workDir, 'ls-files', '-u'), /unfocus-merge\.ts/, 'P1-3: conflict stages must remain intact');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('17-r3-merge-snapshot-toctou-guard.png');

  await page.getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('已中止').waitFor();

  // 15C (Report Line 33): Symlink 120000 hides partial hunk/line actions and shows whole-file badge
  rmSync(path.join(workDir, 'src/current-link.txt'));
  symlinkSync('dual-stash.ts', path.join(workDir, 'src/current-link.txt'));
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'current-link.txt' }).click();
  await page.getByText('符号链接 (120000) · 整文件操作').waitFor();
  assert.equal(await page.getByRole('button', { name: '暂存此块' }).count(), 0, 'Symlink must hide partial hunk stage action');
  assert.equal(await page.getByRole('button', { name: '放弃此块' }).count(), 0, 'Symlink must hide partial hunk discard action');
  assert.equal(await page.getByRole('button', { name: '暂存文件', exact: true }).isVisible(), true, 'Whole-file stage remains available');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('18-r3-symlink-whole-file-only.png');
  git(workDir, 'checkout', '--', 'src/current-link.txt');

  // 15D (P2-4 & P1-5): Dual-state MM Stash scope toggle (`工作区 | 已暂存`) + manual Stash Pop restoring `--index`
  writeFileSync(path.join(workDir, 'src/dual-stash.ts'), 'export const stage = "v2-staged-index";\n');
  git(workDir, 'add', 'src/dual-stash.ts');
  writeFileSync(path.join(workDir, 'src/dual-stash.ts'), 'export const stage = "v3-worktree-edit";\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'dual-stash.ts' }).first().waitFor();
  await page.getByRole('tab', { name: 'Stashes 暂存堆栈', exact: true }).click();
  await page.getByLabel('Stash 备注').fill('wip: dual index and worktree');
  await page.getByRole('button', { name: '推入 Stash', exact: true }).click();
  await page.locator('.git-stash-row', { hasText: 'wip: dual index and worktree' }).waitFor();
  await page.locator('.git-diff-card', { hasText: 'v3-worktree-edit' }).waitFor();

  const scopeGroup = page.getByRole('group', { name: '对比范围' });
  await scopeGroup.getByRole('button', { name: '已暂存', exact: true }).click();
  await page.locator('.git-diff-card', { hasText: 'v2-staged-index' }).waitFor();
  const stashBranchSingleLine = await page.evaluate(() => {
    const branchEl = document.querySelector('.git-stash-branch');
    return branchEl ? branchEl.getBoundingClientRect().height <= 22 : true;
  });
  assert.equal(stashBranchSingleLine, true, 'Stash branch label must stay single-line with ellipsis');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('19-r3-stash-dual-scope-index.png');

  await page.locator('.git-right-column').getByRole('button', { name: '弹出恢复 (Pop)', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('.git-view-tab[aria-selected="true"]')?.getAttribute('aria-label') === '文件变动',
  );
  assert.equal(
    git(workDir, 'show', ':0:src/dual-stash.ts'),
    'export const stage = "v2-staged-index";',
    'P1-5: manual Stash Pop must restore staged index tree via --index',
  );
  assert.equal(
    readFileSync(path.join(workDir, 'src/dual-stash.ts'), 'utf8'),
    'export const stage = "v3-worktree-edit";\n',
    'P1-5: manual Stash Pop must restore worktree content',
  );

  // ==================== Scenario 16 (Round 4): #1/#5/#6/#7/#8/#3 Guards & #15/#16 Stash Edge Cases ====================
  git(workDir, 'reset', '--hard', '-q', 'HEAD');
  writeFileSync(path.join(workDir, '.gitignore'), 'settings/local.private\n');
  writeFileSync(path.join(workDir, 'settings'), 'tracked-settings=1\n');
  writeFileSync(
    path.join(workDir, 'src/strict.js'),
    'export function checkStrict() {\n  "use strict";\n  return (function () { return typeof this; })();\n}\n',
  );
  writeFileSync(
    path.join(workDir, 'src/cond-semi.ts'),
    'export function countHits(ok: boolean) {\n  let n = 0;\n  if (ok);\n    n += 1;\n  return n;\n}\n',
  );
  writeFileSync(path.join(workDir, 'src/PreView.tsx'), 'export const PreView = () => <pre>hello world</pre>;\n');
  writeFileSync(path.join(workDir, 'src/idx-source.ts'), 'export const limit=1;\n');
  const twoFnBase = [
    'export function fn1() {',
    '  const pad = 1;',
    '  const val = 0;',
    '  return val;',
    '}',
    '// spacer 1',
    '// spacer 2',
    '// spacer 3',
    '// spacer 4',
    '// spacer 5',
    '// spacer 6',
    '// spacer 7',
    '// spacer 8',
    'export function fn2() {',
    '  const pad = 1;',
    '  const val = 0;',
    '  return val;',
    '}',
  ].join('\n') + '\n';
  writeFileSync(path.join(workDir, 'src/two-hunks.ts'), twoFnBase);
  writeFileSync(path.join(workDir, 'src/rm-keep.txt'), 'tracked-v1\n');
  writeFileSync(path.join(workDir, 'scripts/chmod-only.sh'), '#!/bin/sh\necho ok\n');
  git(
    workDir,
    'add',
    '.gitignore',
    'settings',
    'src/strict.js',
    'src/cond-semi.ts',
    'src/PreView.tsx',
    'src/idx-source.ts',
    'src/two-hunks.ts',
    'src/rm-keep.txt',
    'scripts/chmod-only.sh',
  );
  git(workDir, 'commit', '-qm', 'chore: round 4 baseline fixtures');

  // 16A (#1, #5, #6): JS/JSX semantic edits excluded from formatting-only + directory-occupant discard guard + index-source TOCTOU guard
  writeFileSync(
    path.join(workDir, 'src/strict.js'),
    'export function checkStrict() {\n  `use strict`;\n  return (function () { return typeof this; })();\n}\n',
  );
  writeFileSync(
    path.join(workDir, 'src/cond-semi.ts'),
    'export function countHits(ok: boolean) {\n  let n = 0;\n  if (ok)\n    n += 1;\n  return n;\n}\n',
  );
  writeFileSync(path.join(workDir, 'src/PreView.tsx'), 'export const PreView = () => <pre>hello   world</pre>;\n');
  writeFileSync(path.join(workDir, 'src/idx-source.ts'), 'export const limit=500;\n');
  git(workDir, 'add', 'src/idx-source.ts');
  writeFileSync(path.join(workDir, 'src/idx-source.ts'), 'export const limit = 500;\n');

  rmSync(path.join(workDir, 'settings'));
  mkdirSync(path.join(workDir, 'settings'));
  writeFileSync(path.join(workDir, 'settings/local.private'), 'KEEP-PRIVATE\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'idx-source.ts' }).locator('.git-fmt-only-pill', { hasText: '仅格式' }).waitFor();
  for (const semFile of ['strict.js', 'cond-semi.ts', 'PreView.tsx']) {
    assert.equal(
      await page.locator('.git-change-row', { hasText: semFile }).locator('.git-fmt-only-pill').count(),
      0,
      `#1: ${semFile} must never be marked formatting-only`,
    );
  }

  // #6: Attempting single-file discard on `settings` must refuse overwriting the replacing directory
  await page.locator('.git-change-select', { hasText: 'settings' }).click();
  await page.locator('.git-diff-toolbar').getByRole('button', { name: '放弃文件更改', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText(/已被同名目录占用/).waitFor();
  assert.equal(
    readFileSync(path.join(workDir, 'settings/local.private'), 'utf8'),
    'KEEP-PRIVATE\n',
    '#6: ignored file inside replacing directory must remain intact',
  );

  // #5: Open pure-format discard dialog (only 1 file `idx-source.ts`), unstage index in background, confirm -> must reject & keep 500!
  await page.getByRole('button', { name: '放弃全部纯格式更改', exact: true }).click();
  const r4FmtDialog = page.getByRole('dialog');
  await r4FmtDialog.getByText('放弃 1 个仅包含格式化修改的文件？').waitFor();
  git(workDir, 'reset', '-q', 'HEAD', '--', 'src/idx-source.ts');
  await r4FmtDialog.getByRole('button', { name: '确认放弃', exact: true }).click();
  await r4FmtDialog.waitFor({ state: 'hidden' });
  await page.getByText(/索引或工作区已发生变化/).waitFor();
  assert.equal(
    readFileSync(path.join(workDir, 'src/idx-source.ts'), 'utf8'),
    'export const limit = 500;\n',
    '#5: unstaging index while dialog was open must not revert worktree 500 to HEAD 1',
  );

  rmSync(path.join(workDir, 'settings'), { recursive: true, force: true });
  git(workDir, 'checkout', '--', 'settings', 'src/strict.js', 'src/cond-semi.ts', 'src/PreView.tsx', 'src/idx-source.ts');

  // 16B (#7, #8, #3): Hunk discard offset guard + Stage-All background local-ignore guard + Clean filter failure diagnostic
  const twoFnOneOne = twoFnBase.replace('  const val = 0;', '  const val = 1;').replace('  const val = 0;', '  const val = 1;');
  writeFileSync(path.join(workDir, 'src/two-hunks.ts'), twoFnOneOne);
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'two-hunks.ts' }).click();
  await page.locator('.git-diff-hunk-bar').first().getByRole('button', { name: '放弃此块', exact: true }).click();
  const hunkDlg = page.getByRole('dialog');
  await hunkDlg.getByText(/第 1 处改动块/).waitFor();
  const twoFnTwoOne = twoFnOneOne.replace('  const val = 1;', '  const val = 2;');
  writeFileSync(path.join(workDir, 'src/two-hunks.ts'), twoFnTwoOne);
  await hunkDlg.getByRole('button', { name: '确认放弃', exact: true }).click();
  await hunkDlg.waitFor({ state: 'hidden' });
  await page.getByText(/已阻止应用补丁以避免错改其他位置/).waitFor();
  assert.equal(readFileSync(path.join(workDir, 'src/two-hunks.ts'), 'utf8'), twoFnTwoOne, '#7: fn2 must stay 1 ([2, 1])');
  git(workDir, 'checkout', '--', 'src/two-hunks.ts');

  // #8: Save local ignore `/private.local`, refresh with only `public.txt`, create `private.local` in background without blur, click `全部暂存`
  await page.getByRole('button', { name: '本地忽略规则', exact: true }).click();
  await page.getByLabel('本地忽略规则内容').fill('/private.local\n');
  await page.getByRole('button', { name: '保存规则', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  writeFileSync(path.join(workDir, 'public.txt'), 'public-ok\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'public.txt' }).waitFor();
  writeFileSync(path.join(workDir, 'private.local'), 'secret-bg\n');
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.getByText(/已全部暂存|已暂存 1 项更改/).waitFor();
  assert.deepEqual(
    git(workDir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean),
    ['public.txt'],
    '#8: background-created locally-ignored file must never enter staged index',
  );
  git(workDir, 'commit', '-qm', 'chore: stage only public.txt');
  rmSync(path.join(workDir, 'private.local'), { force: true });

  // #3: Required clean filter failure shows Git diagnostic in diff view and blocks hunk staging
  writeFileSync(path.join(workDir, '.gitattributes'), 'src/driver-nomarker.txt -merge\n*.sec filter=mustclean\n');
  git(workDir, 'add', '.gitattributes');
  git(workDir, 'commit', '-qm', 'chore: add required mustclean filter');
  git(workDir, 'config', 'filter.mustclean.clean', 'false');
  git(workDir, 'config', 'filter.mustclean.required', 'true');
  writeFileSync(path.join(workDir, 'draft.sec'), 'raw-draft-secret\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'draft.sec' }).click();
  await page.getByText(/读取差异失败：Git clean 过滤器转换失败/).waitFor();
  assert.equal(await page.getByRole('button', { name: '暂存此块' }).count(), 0, '#3: hunk stage button must not render on failed clean filter');
  assert.equal(git(workDir, 'ls-files', '--', 'draft.sec'), '', '#3: index must not contain draft.sec');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('20-r4-clean-filter-error-diagnostic.png');
  rmSync(path.join(workDir, 'draft.sec'), { force: true });

  // 16C (#15 & #16): Stash `chmod +x` mode badge and `git rm --cached` + retained local file dual-scope preview
  git(workDir, 'rm', '-q', '--cached', 'src/rm-keep.txt');
  writeFileSync(path.join(workDir, 'src/rm-keep.txt'), 'retained-local-v2\n');
  chmodSync(path.join(workDir, 'scripts/chmod-only.sh'), 0o755);
  git(workDir, 'add', 'scripts/chmod-only.sh');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'chmod-only.sh' }).waitFor();
  await page.getByRole('tab', { name: 'Stashes 暂存堆栈', exact: true }).click();
  await page.getByLabel('Stash 备注').fill('wip: rm-cached and chmod');
  await page.getByRole('button', { name: '推入 Stash', exact: true }).click();
  await page.locator('.git-stash-row', { hasText: 'wip: rm-cached and chmod' }).waitFor();

  await page.locator('.git-change-select', { hasText: 'chmod-only.sh' }).click();
  await page.getByText('权限变更 100644 → 100755').waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('21-r4-stash-chmod-mode-badge.png');

  await page.locator('.git-change-select', { hasText: 'rm-keep.txt' }).click();
  await page.locator('.git-diff-card', { hasText: 'retained-local-v2' }).waitFor();
  await page.getByRole('group', { name: '对比范围' }).getByRole('button', { name: '已暂存', exact: true }).click();
  await page.locator('.git-diff-card', { hasText: 'tracked-v1' }).waitFor();
  assert.equal(await page.locator('.git-diff-card .git-status-badge').textContent(), 'D', '#15: staged scope in stash must show D');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('22-r4-stash-rm-cached-index-delete.png');

  // ==================== Scenario 17 (Round 5): #1/#6/#5/#11/#8/#7/#12/#2/#19 Guards & Tutorial Merge ====================
  await page.getByRole('tab', { name: '文件变动', exact: true }).click();
  git(workDir, 'stash', 'clear');
  git(workDir, 'reset', '--hard', '-q', 'HEAD');
  mkdirSync(path.join(workDir, 'docs'), { recursive: true });
  writeFileSync(path.join(workDir, '.gitignore'), '');
  writeFileSync(
    path.join(workDir, '.gitattributes'),
    'src/driver-nomarker.txt -merge\nsrc/lossy-cfg.ts filter=striplocal\nbig.b64 filter=b64expand\n',
  );
  git(workDir, 'config', 'filter.striplocal.clean', "sed '/^LOCAL_ONLY/d'");
  git(workDir, 'config', 'filter.b64expand.clean', 'base64');
  git(workDir, 'config', 'filter.b64expand.required', 'true');

  writeFileSync(
    path.join(workDir, 'src/counter.js'),
    'export function step(a, b) {\n  a++\n  b\n  return [a, b];\n}\n',
  );
  writeFileSync(
    path.join(workDir, 'src/NestedPre.tsx'),
    'export const NestedPre = ({ ok }: { ok: boolean }) => <div>{ok ? <pre>a b</pre> : null}</div>;\n',
  );
  writeFileSync(path.join(workDir, 'scripts/escaped-space.sh'), '#!/bin/sh\nprintf "%s" a\\ \n');
  writeFileSync(path.join(workDir, 'src/lossy-cfg.ts'), 'export const k=1;\n');
  writeFileSync(path.join(workDir, 'src/prefs.txt'), 'prefs=v1\n');
  writeFileSync(path.join(workDir, 'src/stage-conflict.txt'), 'Title\n=======\n\nBody: base\n');
  writeFileSync(
    path.join(workDir, 'docs/merge-guide.md'),
    '# Merge Guide\n=======\n\nTutorial markers:\n\n<<<<<<< HEAD\nalpha\n=======\nbeta\n>>>>>>> topic\n\nRule: base\n',
  );
  git(
    workDir,
    'add',
    '.gitignore',
    '.gitattributes',
    'src/counter.js',
    'src/NestedPre.tsx',
    'scripts/escaped-space.sh',
    'src/lossy-cfg.ts',
    'src/prefs.txt',
    'src/stage-conflict.txt',
    'docs/merge-guide.md',
  );
  git(workDir, 'commit', '-qm', 'chore: round 5 baseline fixtures');

  // 17A (#1, #6, #5, #11, #8): Semantic ++/-- & nested JSX <pre> & shell \ space + lossy clean filter + >1MiB clean filter + pinned discard kinds
  writeFileSync(
    path.join(workDir, 'src/counter.js'),
    'export function step(a, b) {\n  a\n  ++b\n  return [a, b];\n}\n',
  );
  writeFileSync(
    path.join(workDir, 'src/NestedPre.tsx'),
    'export const NestedPre = ({ ok }: { ok: boolean }) => <div>{ok ? <pre>a   b</pre> : null}</div>;\n',
  );
  writeFileSync(path.join(workDir, 'scripts/escaped-space.sh'), '#!/bin/sh\nprintf "%s" a\\\n');
  writeFileSync(path.join(workDir, 'src/lossy-cfg.ts'), 'LOCAL_ONLY = 500;\nexport const k = 1;\n');
  writeFileSync(path.join(workDir, 'src/prefs.txt'), 'prefs=v2-local\n');
  writeFileSync(path.join(workDir, 'draft-file'), 'draft-v1\n');
  writeFileSync(path.join(workDir, 'big.b64'), Buffer.alloc(900_001, 0x41));

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'lossy-cfg.ts' }).waitFor();
  for (const nonFmt of ['counter.js', 'NestedPre.tsx', 'escaped-space.sh', 'lossy-cfg.ts']) {
    assert.equal(
      await page.locator('.git-change-row', { hasText: nonFmt }).locator('.git-fmt-only-pill').count(),
      0,
      `R5 #1/#6: ${nonFmt} must never be marked formatting-only`,
    );
  }
  await page.locator('.git-change-select', { hasText: 'lossy-cfg.ts' }).click();
  await page.locator('.git-diff-card', { hasText: 'export const k = 1;' }).waitFor();
  assert.equal(
    await page.getByRole('button', { name: '还原此纯格式文件' }).count(),
    0,
    'R5 #6: lossy clean-filtered file must hide pure-formatting revert button',
  );
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('23-r5-semantic-and-lossy-filter-guard.png');

  await page.locator('.git-change-select', { hasText: 'big.b64' }).click();
  await page.getByText('文件体积超过 1 MiB 安全渲染上限').waitFor();
  assert.equal(await page.getByRole('button', { name: '暂存此块' }).count(), 0, 'R5 #5: >1MiB clean output must disable hunk actions');
  rmSync(path.join(workDir, 'big.b64'), { force: true });

  // #11: Tracked file `src/prefs.txt` turned untracked (`git rm --cached`) while discard confirmation dialog is open -> must preserve file!
  await page.locator('.git-change-row', { hasText: 'prefs.txt' }).hover();
  await page.getByRole('button', { name: '放弃更改 src/prefs.txt', exact: true }).click();
  const prefsDlg = page.getByRole('dialog');
  await prefsDlg.getByText('放弃所选文件的更改？').waitFor();
  git(workDir, 'rm', '-q', '--cached', 'src/prefs.txt');
  await prefsDlg.getByRole('button', { name: '确认放弃', exact: true }).click();
  await prefsDlg.waitFor({ state: 'hidden' });
  await page.getByText(/跟踪状态已在确认期间发生变化/).waitFor();
  assert.equal(
    readFileSync(path.join(workDir, 'src/prefs.txt'), 'utf8'),
    'prefs=v2-local\n',
    'R5 #11: tracked->untracked transition must abort discard and preserve file on disk',
  );
  git(workDir, 'add', 'src/prefs.txt');
  git(workDir, 'checkout', 'HEAD', '--', 'src/prefs.txt');

  // #8: Untracked file `draft-file` replaced by directory `draft-file/new-user-file` while dialog is open -> must preserve child!
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'draft-file' }).waitFor();
  await page.locator('.git-change-row', { hasText: 'draft-file' }).hover();
  await page.getByRole('button', { name: '放弃更改 draft-file', exact: true }).click();
  const draftDlg = page.getByRole('dialog');
  await draftDlg.getByText('放弃所选文件的更改？').waitFor();
  rmSync(path.join(workDir, 'draft-file'));
  mkdirSync(path.join(workDir, 'draft-file'));
  writeFileSync(path.join(workDir, 'draft-file/new-user-file'), 'KEEP-CHILD\n');
  await draftDlg.getByRole('button', { name: '确认放弃', exact: true }).click();
  await draftDlg.waitFor({ state: 'hidden' });
  await page.getByText(/已被同名目录占用/).waitFor();
  assert.equal(readFileSync(path.join(workDir, 'draft-file/new-user-file'), 'utf8'), 'KEEP-CHILD\n');
  rmSync(path.join(workDir, 'draft-file'), { recursive: true, force: true });
  git(workDir, 'checkout', '--', 'src/counter.js', 'src/NestedPre.tsx', 'scripts/escaped-space.sh', 'src/lossy-cfg.ts');

  // 17B (#7 & #12): Replacing tracked `settings` file with directory + local ignore, and `全部暂存` preserving newly arisen merge conflicts
  await page.getByRole('button', { name: '本地忽略规则', exact: true }).click();
  await page.getByLabel('本地忽略规则内容').fill('settings/local.private\n');
  await page.getByRole('button', { name: '保存规则', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  rmSync(path.join(workDir, 'settings'));
  mkdirSync(path.join(workDir, 'settings'));
  writeFileSync(path.join(workDir, 'settings/public.txt'), 'pub\n');
  writeFileSync(path.join(workDir, 'settings/local.private'), 'SECRET-LOCAL\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'public.txt' }).waitFor();
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.getByText(/已跳过本地忽略文件/).waitFor();
  assert.deepEqual(
    git(workDir, 'diff', '--cached', '--name-status').split('\n').filter(Boolean),
    ['D\tsettings', 'A\tsettings/public.txt'],
    'R5 #7: Stage-All on directory-replaced tracked file must never stage settings/local.private',
  );
  git(workDir, 'commit', '-qm', 'chore: replace settings file with public dir');
  rmSync(path.join(workDir, 'settings/local.private'), { force: true });

  // #12: Merge conflict arising right before `全部暂存` must NOT collapse conflict stages into stage 0
  git(workDir, 'switch', '-qc', 'feature/r5-stage-conflict');
  writeFileSync(path.join(workDir, 'src/stage-conflict.txt'), 'Title\n=======\n\nBody: incoming\n');
  writeFileSync(
    path.join(workDir, 'docs/merge-guide.md'),
    '# Merge Guide\n=======\n\nTutorial markers:\n\n<<<<<<< HEAD\nalpha\n=======\nbeta\n>>>>>>> topic\n\nRule: incoming\n',
  );
  git(workDir, 'add', 'src/stage-conflict.txt', 'docs/merge-guide.md');
  git(workDir, 'commit', '-qm', 'feat: incoming r5 conflicts');
  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  writeFileSync(path.join(workDir, 'src/stage-conflict.txt'), 'Title\n=======\n\nBody: current\n');
  writeFileSync(
    path.join(workDir, 'docs/merge-guide.md'),
    '# Merge Guide\n=======\n\nTutorial markers:\n\n<<<<<<< HEAD\nalpha\n=======\nbeta\n>>>>>>> topic\n\nRule: current\n',
  );
  git(workDir, 'add', 'src/stage-conflict.txt', 'docs/merge-guide.md');
  git(workDir, 'commit', '-qm', 'feat: current r5 conflicts');

  writeFileSync(path.join(workDir, 'src/stage-conflict.txt'), 'dirty-pre-merge\n');
  writeFileSync(path.join(workDir, 'src/clean-peer.txt'), 'peer-ok\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'clean-peer.txt' }).waitFor();

  git(workDir, 'checkout', '--', 'src/stage-conflict.txt');
  try {
    git(workDir, 'merge', 'feature/r5-stage-conflict');
  } catch {
    // Expected UU conflicts on src/stage-conflict.txt and docs/merge-guide.md
  }
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.locator('.git-group-title', { hasText: '合并冲突' }).waitFor();
  assert.equal(
    git(workDir, 'ls-files', '-u', '--', 'src/stage-conflict.txt').split('\n').filter(Boolean).length,
    3,
    'R5 #12: Stage-All must preserve all 3 unmerged stages for newly conflicted file',
  );
  assert.equal(
    git(workDir, 'ls-files', '-u', '--', 'docs/merge-guide.md').split('\n').filter(Boolean).length,
    3,
    'R5 #12: Stage-All must preserve all 3 unmerged stages for docs/merge-guide.md',
  );
  assert.equal(
    git(workDir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean).includes('src/clean-peer.txt'),
    true,
    'R5 #12: non-conflicted peer file still stages cleanly',
  );
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('24-r5-stage-all-conflict-preservation.png');

  // 17C (#2 & #19): Shared Markdown tutorial conflict block stays intact (`1` conflict block), and Setext `=======` saves without warning
  await page.locator('.git-change-select', { hasText: 'merge-guide.md' }).click();
  await page.getByRole('region', { name: '三路合并解决器 docs/merge-guide.md' }).waitFor();
  assert.equal(
    await page.locator('.git-conflict-block').count(),
    1,
    'R5 #2: shared Markdown tutorial conflict block must not be misparsed as an extra conflict',
  );
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('25-r5-markdown-tutorial-conflict-merge.png');

  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '仍然写回并暂存', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  await page.locator('.git-change-select', { hasText: 'stage-conflict.txt' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/stage-conflict.txt' }).waitFor();
  await page.getByRole('button', { name: '全部采用传入', exact: true }).click();
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.getByText('合并 进行中 · 冲突已全部解决').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0, 'R5 #19: Markdown Setext ======= must save without unresolved marker dialog');

  // ==================== Scenario 18 (Round 6): #7 Reopened Conflict Unstage, #3/#1 Lossy Hunk & JSX/YAML/Shell, #6/#8 Dir & Char-Class ====================
  // 18A (#7): Select staged `stage-conflict.txt`, reopen 3 conflict stages via `git checkout -m` in background, click `取消暂存` from stale detail!
  await page.locator('.git-change-select', { hasText: 'stage-conflict.txt' }).click();
  await page.locator('.git-diff-toolbar').getByRole('button', { name: '取消暂存', exact: true }).waitFor();
  git(workDir, 'checkout', '-m', '--', 'src/stage-conflict.txt');
  await page.locator('.git-diff-toolbar').getByRole('button', { name: '取消暂存', exact: true }).click();
  await page.getByText(/当前处于未解决的合并冲突状态/).waitFor();
  assert.equal(
    git(workDir, 'ls-files', '-u', '--', 'src/stage-conflict.txt').split('\n').filter(Boolean).length,
    3,
    'R6 #7: stale single-file unstage must preserve all 3 reopened conflict stages',
  );
  await page.getByText('合并 进行中 · 剩余 1 个冲突').waitFor();
  assert.equal(
    await page.getByRole('button', { name: '完成合并提交', exact: true }).isDisabled(),
    true,
    'R6 #7: commit button must remain disabled while conflict stages exist',
  );
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('26-r6-reopened-conflict-unstage-guard.png');
  git(workDir, 'merge', '--abort');

  // 18B (#3 & #1): Lossy clean filter hides partial hunk/line discard while preserving `暂存此块`, plus JSX/YAML/Shell semantic guards
  mkdirSync(path.join(workDir, 'config'), { recursive: true });
  writeFileSync(
    path.join(workDir, 'src/GreetJsx.tsx'),
    'export const Greet = () => (\n  <div>\n    Hello,\n    world\n  </div>\n);\n',
  );
  writeFileSync(path.join(workDir, 'config/service.yaml'), 'name: api\nnote: |\n  alpha   \n  beta\n');
  writeFileSync(path.join(workDir, 'scripts/multiline-quote.sh'), '#!/bin/sh\nmsg="hello   \nworld"\nprintf "%s" "$msg"\n');
  git(workDir, 'add', 'src/GreetJsx.tsx', 'config/service.yaml', 'scripts/multiline-quote.sh');
  git(workDir, 'commit', '-qm', 'chore: round 6 baseline fixtures');

  writeFileSync(path.join(workDir, 'src/GreetJsx.tsx'), 'export const Greet = () => (\n  <div>Hello,world</div>\n);\n');
  writeFileSync(path.join(workDir, 'config/service.yaml'), 'name: api\nnote: |\n  alpha\n  beta\n');
  writeFileSync(path.join(workDir, 'scripts/multiline-quote.sh'), '#!/bin/sh\nmsg="hello\nworld"\nprintf "%s" "$msg"\n');
  writeFileSync(path.join(workDir, 'src/lossy-cfg.ts'), 'LOCAL_ONLY = 500;\nexport const k = 1;\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'GreetJsx.tsx' }).waitFor();
  for (const r6File of ['GreetJsx.tsx', 'service.yaml', 'multiline-quote.sh', 'lossy-cfg.ts']) {
    assert.equal(
      await page.locator('.git-change-row', { hasText: r6File }).locator('.git-fmt-only-pill').count(),
      0,
      `R6 #1/#3: ${r6File} must never be marked formatting-only`,
    );
  }
  await page.locator('.git-change-select', { hasText: 'lossy-cfg.ts' }).click();
  await page.locator('.git-diff-card', { hasText: 'export const k = 1;' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '暂存此块' }).count(), 1, 'R6 #3: hunk stage remains available');
  assert.equal(await page.getByRole('button', { name: '放弃此块' }).count(), 0, 'R6 #3: hunk discard must be hidden on lossy clean filter');
  assert.equal(await page.getByRole('button', { name: '放弃此格式块' }).count(), 0, 'R6 #3: format-hunk discard must be hidden on lossy clean filter');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('27-r6-lossy-filter-hunk-discard-disabled.png');

  await page.getByRole('button', { name: '暂存此块', exact: true }).click();
  await page.getByText('已暂存改动块').waitFor();
  assert.equal(
    readFileSync(path.join(workDir, 'src/lossy-cfg.ts'), 'utf8'),
    'LOCAL_ONLY = 500;\nexport const k = 1;\n',
    'R6 #3: staging hunk preserves local line in worktree',
  );
  git(workDir, 'reset', '--hard', '-q', 'HEAD');

  // 18C (#6 & #8): Untracked file `draft` replaced by directory `draft/new.private` before `全部暂存`, plus `keys/[ab].local` & `build/`
  await page.getByRole('button', { name: '本地忽略规则', exact: true }).click();
  await page.getByLabel('本地忽略规则内容').fill('draft/new.private\nkeys/[ab].local\nbuild/\n');
  await page.getByRole('button', { name: '保存规则', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  mkdirSync(path.join(workDir, 'keys'), { recursive: true });
  writeFileSync(path.join(workDir, 'keys/a.local'), 'secret-a\n');
  writeFileSync(path.join(workDir, 'build'), 'regular-build-file\n');
  writeFileSync(path.join(workDir, 'draft'), 'untracked-draft-v1\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.waitForFunction(() => {
    const names = [...document.querySelectorAll('.git-change-row .git-change-name')].map((el) => el.textContent?.trim());
    return names.includes('draft') && names.includes('build');
  });

  // #8 (Round 7): Path 1 (Pinned stale UI snapshot) — replace `draft` with directory `draft/new.private` on disk
  // and synchronously invoke the DOM click on `全部暂存` inside `page.evaluate` so no OS window-focus event can refresh first!
  rmSync(path.join(workDir, 'draft'));
  mkdirSync(path.join(workDir, 'draft'), { recursive: true });
  writeFileSync(path.join(workDir, 'draft/new.private'), 'local-only\n');

  await page.evaluate(() => {
    const btn = document.querySelector('button[aria-label="全部暂存"]');
    if (!(btn instanceof HTMLButtonElement)) throw new Error('missing stage-all button');
    btn.click();
  });
  await page.getByText(/当前在磁盘上已变为目录/).waitFor();
  assert.equal(git(workDir, 'ls-files', '--', 'draft/new.private'), '', 'R6 #6: ignored child under new directory must never be staged');

  // Path 2: Explicitly refresh UI so `draft` row is gone (`draft/new.private` + `keys/a.local` hidden in local ignore), then Stage-All!
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('.git-change-row .git-change-name')].map((el) => el.textContent?.trim());
    return rows.includes('build') && !rows.includes('draft');
  });
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.locator('.git-change-group', { hasText: '暂存的更改' }).locator('.git-change-row', { hasText: 'build' }).waitFor();
  assert.deepEqual(
    git(workDir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean),
    ['build'],
    'R6 #8: regular file build stages while draft/new.private and keys/a.local stay ignored',
  );
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('28-r6-untracked-dir-stage-and-charclass-ignore.png');
  rmSync(path.join(workDir, 'draft'), { recursive: true, force: true });
  rmSync(path.join(workDir, 'keys'), { recursive: true, force: true });
  git(workDir, 'commit', '-qm', 'chore: stage regular build file');

  // ==================== Scenario 19 (Round 7): #4 Parent File Guard, #3/#1 Smudge Hunk & JSX/Go/YAML, #2/#11/#9/#10 ====================
  // 19A (#4): Tracked `cfg/original.txt` replaced by untracked regular file `cfg` -> discarding `cfg/original.txt` must protect `cfg`!
  mkdirSync(path.join(workDir, 'cfg'), { recursive: true });
  writeFileSync(path.join(workDir, 'cfg/original.txt'), 'tracked-cfg-v1\n');
  git(workDir, 'add', 'cfg/original.txt');
  git(workDir, 'commit', '-qm', 'chore: seed cfg/original.txt');

  rmSync(path.join(workDir, 'cfg'), { recursive: true, force: true });
  writeFileSync(path.join(workDir, 'cfg'), 'PRECIOUS-UNTRACKED-CFG-FILE\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'original.txt' }).click();
  await page.locator('.git-diff-toolbar').getByRole('button', { name: '放弃文件更改', exact: true }).click();
  const cfgDlg = page.getByRole('dialog');
  await cfgDlg.getByText('cfg/original.txt').waitFor();
  await cfgDlg.getByRole('button', { name: '确认放弃', exact: true }).click();
  await cfgDlg.waitFor({ state: 'hidden' });
  await page.getByText(/父路径 cfg 当前在磁盘上已被同名普通文件占用/).waitFor();
  assert.equal(
    readFileSync(path.join(workDir, 'cfg'), 'utf8'),
    'PRECIOUS-UNTRACKED-CFG-FILE\n',
    'R7 #4: untracked parent file cfg must survive child discard intact',
  );
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('29-r7-discard-parent-file-protected.png');

  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.locator('.git-change-group', { hasText: '暂存的更改' }).locator('.git-change-row', { hasText: 'cfg' }).first().waitFor();
  assert.deepEqual(
    git(workDir, 'diff', '--cached', '--name-status').split('\n').filter(Boolean).sort(),
    ['A\tcfg', 'D\tcfg/original.txt'],
    'R7 #4: Stage-All still stages directory->file replacement cleanly',
  );
  git(workDir, 'commit', '-qm', 'chore: replace cfg dir with file');

  // 19B (#3 & #1): Identity `clean` + mutating `smudge` hunk discard preserves unselected `owner=personal-draft`, plus JSX/Go/YAML guards
  writeFileSync(
    path.join(workDir, '.gitattributes'),
    'src/driver-nomarker.txt -merge\nsrc/lossy-cfg.ts filter=striplocal\nbig.b64 filter=b64expand\nsmudged.conf filter=ownersmudge\n',
  );
  git(workDir, 'config', 'filter.ownersmudge.clean', 'cat');
  git(workDir, 'config', 'filter.ownersmudge.smudge', "sed 's/^owner=.*/owner=DEFAULT/'");
  const smudgeBaseLines = Array.from({ length: 20 }, (_, idx) => (idx === 19 ? 'owner=base' : `item_${idx + 1}=v1`));
  writeFileSync(path.join(workDir, 'smudged.conf'), smudgeBaseLines.join('\n') + '\n');
  writeFileSync(path.join(workDir, 'src/QuoteCard.tsx'), "export const QuoteCard = () => <div>'hello'</div>;\n");
  writeFileSync(
    path.join(workDir, 'src/switch.go'),
    'package main\nfunc option() bool { return false }\nfunc main() {\n\tswitch option() {\n\tcase false:\n\t\tprintln("off")\n\tdefault:\n\t\tprintln("on")\n\t}\n}\n',
  );
  writeFileSync(path.join(workDir, 'config/anchor.yaml'), 'defaults: &shared |\n  alpha\n  beta\n');
  git(workDir, 'add', '.gitattributes', 'smudged.conf', 'src/QuoteCard.tsx', 'src/switch.go', 'config/anchor.yaml');
  git(workDir, 'commit', '-qm', 'chore: seed round 7 smudge & semantic fixtures');

  const smudgeEdited = [...smudgeBaseLines];
  smudgeEdited[0] = 'item_1=v2-revert-only-this';
  smudgeEdited[19] = 'owner=personal-draft';
  writeFileSync(path.join(workDir, 'smudged.conf'), smudgeEdited.join('\n') + '\n');
  writeFileSync(path.join(workDir, 'src/QuoteCard.tsx'), 'export const QuoteCard = () => <div>"hello"</div>;\n');
  writeFileSync(
    path.join(workDir, 'src/switch.go'),
    'package main\nfunc option() bool { return false }\nfunc main() {\n\tswitch option()\n\t{\n\tcase false:\n\t\tprintln("off")\n\tdefault:\n\t\tprintln("on")\n\t}\n}\n',
  );
  writeFileSync(path.join(workDir, 'config/anchor.yaml'), 'defaults: &shared |\n  alpha   \n  beta\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'smudged.conf' }).waitFor();
  for (const sem7 of ['QuoteCard.tsx', 'switch.go', 'anchor.yaml']) {
    assert.equal(
      await page.locator('.git-change-row', { hasText: sem7 }).locator('.git-fmt-only-pill').count(),
      0,
      `R7 #1: ${sem7} must never be classified as formatting-only`,
    );
  }

  await page.locator('.git-change-select', { hasText: 'smudged.conf' }).click();
  await page.locator('.git-diff-hunk-bar').first().getByRole('button', { name: '放弃此块', exact: true }).click();
  const smDlg = page.getByRole('dialog');
  await smDlg.getByText(/第 1 处改动块/).waitFor();
  await smDlg.getByRole('button', { name: '确认放弃', exact: true }).click();
  await smDlg.waitFor({ state: 'hidden' });
  await page.getByText('已放弃所选代码改动').waitFor();
  assert.equal(
    readFileSync(path.join(workDir, 'smudged.conf'), 'utf8'),
    [...smudgeBaseLines.slice(0, 19), 'owner=personal-draft'].join('\n') + '\n',
    'R7 #3: discarding hunk 0 must preserve unselected line 20 owner=personal-draft without smudge rewrite',
  );
  assert.equal(git(workDir, 'show', ':0:smudged.conf').endsWith('owner=base'), true, 'R7 #3: index stays owner=base');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('30-r7-smudge-hunk-discard-preserves-draft.png');
  git(workDir, 'config', '--unset', 'filter.ownersmudge.smudge');
  git(workDir, 'checkout', '-f', 'HEAD', '--', 'smudged.conf', 'src/QuoteCard.tsx', 'src/switch.go', 'config/anchor.yaml');

  // 19C (#2, #11, #9 & #10): One-sided added conflict-marker tutorial + 9-line exact base slice + POSIX/parent-dir ignore
  writeFileSync(path.join(workDir, 'docs/one-sided-tutorial.md'), '# Guide\n\nEnd: base\n');
  writeFileSync(
    path.join(workDir, 'src/nine-lines.ts'),
    ['L1-base', 'L2', 'L3', 'L4', 'L5-base', 'L6', 'L7', 'L8', 'L9-base'].join('\n') + '\n',
  );
  git(workDir, 'add', 'docs/one-sided-tutorial.md', 'src/nine-lines.ts');
  git(workDir, 'commit', '-qm', 'chore: seed r7 merge fixtures');

  git(workDir, 'switch', '-qc', 'feature/r7-merge');
  writeFileSync(path.join(workDir, 'docs/one-sided-tutorial.md'), '# Guide\n\nEnd: incoming\n');
  writeFileSync(
    path.join(workDir, 'src/nine-lines.ts'),
    ['L1-base', 'L2', 'L3', 'L4', 'L5-incoming', 'L6', 'L7', 'L8', 'L9-incoming'].join('\n') + '\n',
  );
  git(workDir, 'add', 'docs/one-sided-tutorial.md', 'src/nine-lines.ts');
  git(workDir, 'commit', '-qm', 'feat: incoming r7 merge');

  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  const oursTutorialFull =
    '# Guide\n\n## Added Tutorial\n<<<<<<< HEAD\nsample-left\n=======\nsample-right\n>>>>>>> topic\n\nEnd: current\n';
  writeFileSync(path.join(workDir, 'docs/one-sided-tutorial.md'), oursTutorialFull);
  writeFileSync(
    path.join(workDir, 'src/nine-lines.ts'),
    ['L1-current', 'L2', 'L3', 'L4', 'L5-current', 'L6', 'L7', 'L8', 'L9-base'].join('\n') + '\n',
  );
  git(workDir, 'add', 'docs/one-sided-tutorial.md', 'src/nine-lines.ts');
  git(workDir, 'commit', '-qm', 'feat: current r7 merge with one-sided tutorial');

  try {
    git(workDir, 'merge', 'feature/r7-merge');
  } catch {
    // Expected conflicts on docs/one-sided-tutorial.md and src/nine-lines.ts
  }

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'one-sided-tutorial.md' }).click();
  await page.getByRole('region', { name: '三路合并解决器 docs/one-sided-tutorial.md' }).waitFor();
  assert.equal(
    await page.locator('.git-conflict-block').count(),
    1,
    'R7 #2: one-sided added tutorial must not be parsed as an extra conflict',
  );
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '仍然写回并暂存', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('已完成合并并暂存该冲突文件').waitFor();
  assert.equal(
    git(workDir, 'show', ':0:docs/one-sided-tutorial.md') + '\n',
    oursTutorialFull,
    'R7 #2: staged result must match native git merge-file --ours byte-for-byte',
  );

  await page.locator('.git-change-select', { hasText: 'nine-lines.ts' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/nine-lines.ts' }).waitFor();
  await page.getByRole('button', { name: 'Base 对照', exact: true }).click();
  await page.locator('.git-conflict-side', { hasText: '共同祖先 (Base)' }).getByText('1 行').waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('31-r7-onesided-tutorial-and-exact-base.png');
  git(workDir, 'merge', '--abort');

  // #9 & #10 in UI: `private/\n!private/key.env\nkeys/[[:digit:]].local\n` excludes both `private/key.env` and `keys/7.local`
  await page.getByRole('button', { name: '本地忽略规则', exact: true }).click();
  await page.getByLabel('本地忽略规则内容').fill('private/\n!private/key.env\nkeys/[[:digit:]].local\n');
  await page.getByRole('button', { name: '保存规则', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  mkdirSync(path.join(workDir, 'private'), { recursive: true });
  mkdirSync(path.join(workDir, 'keys'), { recursive: true });
  writeFileSync(path.join(workDir, 'private/key.env'), 'blocked-by-parent-dir\n');
  writeFileSync(path.join(workDir, 'keys/7.local'), 'blocked-by-posix-digit\n');
  writeFileSync(path.join(workDir, 'keys/a.local'), 'allowed-alpha\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'a.local' }).waitFor();
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.locator('.git-change-group', { hasText: '暂存的更改' }).locator('.git-change-row', { hasText: 'a.local' }).waitFor();
  assert.deepEqual(
    git(workDir, 'diff', '--cached', '--name-only').split('\n').filter(Boolean),
    ['keys/a.local'],
    'R7 #9/#10: Stage-All must exclude both private/key.env and keys/7.local',
  );
  git(workDir, 'reset', '-q', 'HEAD', '--', 'keys/a.local');
  rmSync(path.join(workDir, 'private'), { recursive: true, force: true });
  rmSync(path.join(workDir, 'keys'), { recursive: true, force: true });

  // ==================== Scenario 20 (Round 8): #6/#14/#9 D/F Merge AU & Unstage-All, #5/#12/#1/#7 Hardlink/BOM/JSX/Copy, #2/#10 ====================
  // 20A (#6, #14 & #9): Normal D/F merge (`dfdir` file vs `dfdir/old` modified) + `core.ignorecase=true` `Private/token.env`
  git(workDir, 'config', 'core.ignorecase', 'true');
  await page.getByRole('button', { name: '本地忽略规则', exact: true }).click();
  await page.getByLabel('本地忽略规则内容').fill('/private/\n');
  await page.getByRole('button', { name: '保存规则', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  mkdirSync(path.join(workDir, 'dfdir'), { recursive: true });
  writeFileSync(path.join(workDir, 'dfdir/old'), 'base-df\n');
  git(workDir, 'add', 'dfdir/old');
  git(workDir, 'commit', '-qm', 'chore: seed dfdir/old for r8');

  git(workDir, 'switch', '-qc', 'feature/r8-df-incoming');
  writeFileSync(path.join(workDir, 'dfdir/old'), 'incoming-df\n');
  git(workDir, 'add', 'dfdir/old');
  git(workDir, 'commit', '-qm', 'feat: incoming modifies dfdir/old');

  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  rmSync(path.join(workDir, 'dfdir'), { recursive: true, force: true });
  writeFileSync(path.join(workDir, 'dfdir'), 'ours\n');
  git(workDir, 'add', '-A');
  git(workDir, 'commit', '-qm', 'feat: ours replaces dfdir with regular file');

  try {
    git(workDir, 'merge', 'feature/r8-df-incoming');
  } catch {
    // Expected D/F merge conflict (`AU` on `dfdir~feat/workbench-v2` + `UD`/`DU` on `dfdir/old`, plus `D dfdir` in staged)
  }
  const unmergedBefore20A = git(workDir, 'ls-files', '-u');
  assert.match(unmergedBefore20A, /dfdir\/old/, 'R8 #6: dfdir/old must be conflicted before unstage-all');

  mkdirSync(path.join(workDir, 'Private'), { recursive: true });
  writeFileSync(path.join(workDir, 'Private/token.env'), 'case-variant-secret\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-group', { hasText: '合并冲突' }).locator('.git-change-row', { hasText: 'old' }).waitFor();
  assert.equal(
    await page.locator('.git-change-row', { hasText: 'token.env' }).count(),
    0,
    'R8 #9: Private/token.env must be hidden by /private/ when core.ignorecase=true',
  );

  // Clicking `全部取消暂存` must NOT wipe `dfdir/old` conflict stages 1 & 3!
  await page.getByRole('button', { name: '全部取消暂存', exact: true }).click();
  await page.getByText(/与未解决的合并冲突存在父子路径耦合/).waitFor();
  assert.equal(git(workDir, 'ls-files', '-u'), unmergedBefore20A, 'R8 #6: unstage-all must preserve dfdir/old conflict stages');

  // Select `AU` entry (`dfdir~...`) and verify `#14` badge, notice, preview title, and keep button!
  await page.locator('.git-change-group', { hasText: '合并冲突' }).locator('.git-change-select', { hasText: 'dfdir~' }).click();
  await page.getByText('AU · 当前分支新增').waitFor();
  await page.getByText(/当前分支新增（或保留）了此文件/).waitFor();
  await page.getByText('当前分支文件内容预览').waitFor();
  assert.equal(await page.getByText(/当前分支删除了此文件/).count(), 0, 'R8 #14: AU must never claim current branch deleted the file');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('32-r8-df-merge-au-and-unstage-guard.png');
  rmSync(path.join(workDir, 'Private'), { recursive: true, force: true });
  git(workDir, 'reset', '--hard', '-q', 'HEAD');
  git(workDir, 'clean', '-fd', '-q');

  // 20B (#5 Hardlink, #12 UTF-8 BOM, #1 JSX entity/comma/export-default, #7 Copy C100 unstage)
  const settingsBase20 = Array.from({ length: 20 }, (_, idx) => (idx === 19 ? 'mode=base' : `cfg_${idx + 1}=v1`)).join('\n') + '\n';
  const bomMidLines = Array.from({ length: 18 }, (_, idx) => `ctx_${idx + 1}=ok`).join('\n');
  writeFileSync(path.join(workDir, 'settings.conf'), settingsBase20);
  writeFileSync(path.join(workDir, 'bom-note.txt'), `\uFEFFtitle=base\n${bomMidLines}\ndraft=base\n`, 'utf8');
  writeFileSync(path.join(workDir, 'src/EntityFooter.tsx'), 'export const EntityFooter = () => <footer>&copy; 2026 [one,]</footer>;\n');
  writeFileSync(path.join(workDir, 'src/DefaultPrompt.tsx'), 'export default <p>Open "Settings"</p>;\n');
  writeFileSync(path.join(workDir, 'copy-src.txt'), 'identical-copy-source-content-line\n');
  git(workDir, 'add', 'settings.conf', 'bom-note.txt', 'src/EntityFooter.tsx', 'src/DefaultPrompt.tsx', 'copy-src.txt');
  git(workDir, 'commit', '-qm', 'chore: seed r8 20B fixtures');

  git(workDir, 'config', 'status.renames', 'copies');
  writeFileSync(path.join(workDir, 'copy-dst.txt'), 'identical-copy-source-content-line\n');
  writeFileSync(path.join(workDir, 'copy-src.txt'), 'only staged version\n');
  git(workDir, 'add', 'copy-dst.txt', 'copy-src.txt');
  writeFileSync(path.join(workDir, 'copy-src.txt'), 'worktree version\n');

  const settingsDraft20 = settingsBase20.replace('cfg_1=v1', 'cfg_1=v2-revert-hunk0').replace('mode=base', 'mode=personal-draft');
  writeFileSync(path.join(workDir, 'settings.conf'), settingsDraft20);
  linkSync(path.join(workDir, 'settings.conf'), path.join(workDir, 'settings.bak'));
  writeFileSync(path.join(workDir, 'bom-note.txt'), `\uFEFFtitle=edited\n${bomMidLines}\ndraft=keep-bom-draft\n`, 'utf8');
  writeFileSync(path.join(workDir, 'src/EntityFooter.tsx'), 'export const EntityFooter = () => <footer>&copy 2026 [one]</footer>;\n');
  writeFileSync(path.join(workDir, 'src/DefaultPrompt.tsx'), "export default <p>Open 'Settings'</p>;\n");

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'EntityFooter.tsx' }).waitFor();
  for (const jsxFile of ['EntityFooter.tsx', 'DefaultPrompt.tsx']) {
    assert.equal(
      await page.locator('.git-change-row', { hasText: jsxFile }).locator('.git-fmt-only-pill').count(),
      0,
      `R8 #1: ${jsxFile} must NOT be classified as formatting-only`,
    );
  }

  // #7: Unstage copy target `copy-dst.txt` without resetting `copy-src.txt`'s independent staged version!
  await page
    .locator('.git-change-group', { hasText: '暂存的更改' })
    .locator('.git-change-select', { hasText: 'copy-dst.txt' })
    .click();
  await page.locator('.git-diff-toolbar').getByRole('button', { name: '取消暂存', exact: true }).click();
  await page.waitForFunction(() => {
    const groups = [...document.querySelectorAll('.git-change-group')];
    const stagedGroup = groups.find((g) => g.textContent?.includes('暂存的更改'));
    if (!stagedGroup) return true;
    const names = [...stagedGroup.querySelectorAll('.git-change-name')].map((e) => e.textContent?.trim());
    return !names.includes('copy-dst.txt');
  });
  assert.equal(git(workDir, 'show', ':0:copy-src.txt'), 'only staged version', 'R8 #7: copy-src.txt staged content must remain intact');

  // #5: Discard hunk 0 of `settings.conf` while keeping hardlink `settings.bak` untouched!
  await page.locator('.git-change-select', { hasText: 'settings.conf' }).click();
  await page.locator('.git-diff-path', { hasText: 'settings.conf' }).waitFor();
  await page.locator('.git-diff-hunk-bar').first().getByRole('button', { name: '放弃此块', exact: true }).click();
  await page.getByRole('dialog').getByText('settings.conf').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !document.body.innerText.includes('cfg_1=v2-revert-hunk0'));
  assert.equal(readFileSync(path.join(workDir, 'settings.bak'), 'utf8'), settingsDraft20, 'R8 #5: hardlink settings.bak must keep original bytes');

  // #12: Discard hunk 0 of UTF-8 BOM `bom-note.txt` while keeping BOM and `draft=keep-bom-draft`!
  await page.locator('.git-change-select', { hasText: 'bom-note.txt' }).click();
  await page.locator('.git-diff-path', { hasText: 'bom-note.txt' }).waitFor();
  await page.locator('.git-diff-hunk-bar').first().getByRole('button', { name: '放弃此块', exact: true }).click();
  await page.getByRole('dialog').getByText('bom-note.txt').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('draft=keep-bom-draft') &&
      !document.body.innerText.includes('title=edited'),
  );
  assert.equal(
    readFileSync(path.join(workDir, 'bom-note.txt')).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
    true,
    'R8 #12: UTF-8 BOM preserved after hunk 0 discard',
  );
  assert.equal(
    readFileSync(path.join(workDir, 'bom-note.txt'), 'utf8'),
    `\uFEFFtitle=base\n${bomMidLines}\ndraft=keep-bom-draft\n`,
  );
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('33-r8-hardlink-bom-discard-and-jsx-semantic.png');
  rmSync(path.join(workDir, 'settings.bak'), { force: true });
  rmSync(path.join(workDir, 'copy-dst.txt'), { force: true });
  git(workDir, 'reset', '--hard', '-q', 'HEAD');

  // 20C (#2 Manual 1st conflict edit + 48B tutorial & #10 4-line repeated-anchor Base preview)
  const tutorial48 = '<<<<<<< A\nleft-dem!\n=======\nright-dem\n>>>>>>> B\n';
  writeFileSync(path.join(workDir, 'docs/manual-tutorial.md'), `TOP: base\nMID\n${tutorial48}END: base\n`);
  writeFileSync(
    path.join(workDir, 'src/repeat-brace.ts'),
    ['function run() {', '  if (old) {', '    step1()', '  }', '  fallback()', '}'].join('\n') + '\n',
  );
  git(workDir, 'add', 'docs/manual-tutorial.md', 'src/repeat-brace.ts');
  git(workDir, 'commit', '-qm', 'chore: seed r8 20C merge fixtures');

  git(workDir, 'switch', '-qc', 'feature/r8-20c');
  writeFileSync(path.join(workDir, 'docs/manual-tutorial.md'), `TOP: theirs\nMID\n${tutorial48}END: theirs\n`);
  writeFileSync(path.join(workDir, 'src/repeat-brace.ts'), ['function run() {', '  modernTheirs()', '}'].join('\n') + '\n');
  git(workDir, 'add', 'docs/manual-tutorial.md', 'src/repeat-brace.ts');
  git(workDir, 'commit', '-qm', 'feat: r8 20c incoming');

  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  writeFileSync(path.join(workDir, 'docs/manual-tutorial.md'), `TOP: ours\nMID\n${tutorial48}END: ours\n`);
  writeFileSync(path.join(workDir, 'src/repeat-brace.ts'), ['function run() {', '  modernOurs()', '}'].join('\n') + '\n');
  git(workDir, 'add', 'docs/manual-tutorial.md', 'src/repeat-brace.ts');
  git(workDir, 'commit', '-qm', 'feat: r8 20c current');

  try {
    git(workDir, 'merge', 'feature/r8-20c');
  } catch {
    // Expected conflicts on docs/manual-tutorial.md and src/repeat-brace.ts
  }
  // Simulate user manually resolving the 1st conflict in worktree before opening the merge editor
  writeFileSync(
    path.join(workDir, 'docs/manual-tutorial.md'),
    `TOP: manual-merged\nMID\n${tutorial48}<<<<<<< HEAD\nEND: ours\n=======\nEND: theirs\n>>>>>>> feature/r8-20c\n`,
  );

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-select', { hasText: 'manual-tutorial.md' }).click();
  await page.getByRole('region', { name: '三路合并解决器 docs/manual-tutorial.md' }).waitFor();
  assert.equal(await page.locator('.git-conflict-block').count(), 1, 'R8 #2: 48B tutorial must NOT be listed as a conflict');
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '仍然写回并暂存', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText('已完成合并并暂存该冲突文件').waitFor();
  assert.equal(
    git(workDir, 'show', ':0:docs/manual-tutorial.md') + '\n',
    `TOP: manual-merged\nMID\n${tutorial48}END: ours\n`,
    'R8 #2: manual first resolution + full 48B tutorial + resolved second conflict must be preserved intact',
  );

  await page.locator('.git-change-select', { hasText: 'repeat-brace.ts' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/repeat-brace.ts' }).waitFor();
  await page.getByRole('button', { name: 'Base 对照', exact: true }).click();
  await page.locator('.git-conflict-side', { hasText: '共同祖先 (Base)' }).getByText('4 行').waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('34-r8-manual-tutorial-and-diff3-base.png');
  git(workDir, 'merge', '--abort');

  // ==================== Scenario 21 (Round 9): Mark-Resolved Conflict Row (#4), AU List Hint (#14), Multiline JSX Attr (#1), Local-Ignore Single Stage (#13) & Hidden Child Guard (#12) ====================
  // 21A (#4 & #14): Manual UU conflict row `标记已解决并暂存` + real `AU` conflict list hint (`当前分支新增 · 传入无此路径`)
  writeFileSync(path.join(workDir, 'r9-uu.md'), 'line=base\n');
  writeFileSync(path.join(workDir, 'r9-sibling.md'), 'sib=base\n');
  git(workDir, 'add', 'r9-uu.md', 'r9-sibling.md');
  git(workDir, 'commit', '-qm', 'chore: seed r9 21A base');

  git(workDir, 'switch', '-qc', 'feature/r9-21a');
  writeFileSync(path.join(workDir, 'r9-uu.md'), 'line=theirs\n');
  writeFileSync(path.join(workDir, 'r9-sibling.md'), 'sib=theirs\n');
  mkdirSync(path.join(workDir, 'r9-df'), { recursive: true });
  writeFileSync(path.join(workDir, 'r9-df/child.txt'), 'theirs-child\n');
  git(workDir, 'add', 'r9-uu.md', 'r9-sibling.md', 'r9-df/child.txt');
  git(workDir, 'commit', '-qm', 'feat: r9 21a incoming');

  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  writeFileSync(path.join(workDir, 'r9-uu.md'), 'line=ours\n');
  writeFileSync(path.join(workDir, 'r9-sibling.md'), 'sib=ours\n');
  writeFileSync(path.join(workDir, 'r9-df'), 'ours-df-file\n');
  git(workDir, 'add', 'r9-uu.md', 'r9-sibling.md', 'r9-df');
  git(workDir, 'commit', '-qm', 'feat: r9 21a current');

  try {
    git(workDir, 'merge', 'feature/r9-21a');
  } catch {
    // Expected UU on r9-uu.md & r9-sibling.md, plus AU on r9-df
  }
  const r9SiblingStagesBefore = git(workDir, 'ls-files', '-u', '--', 'r9-sibling.md');
  writeFileSync(path.join(workDir, 'r9-uu.md'), 'line=manual-resolved-final\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  const auRow = page.locator('.git-change-group', { hasText: '合并冲突' }).locator('.git-change-row', { hasText: 'r9-df' });
  await auRow.waitFor();
  const auSelectTitle = (await auRow.locator('.git-change-select').getAttribute('title')) ?? '';
  const auBadgeHint = (await auRow.locator('.git-status-badge').getAttribute('data-hint')) ?? '';
  assert.match(auSelectTitle, /当前分支新增.*传入无此路径/, `R9 #14: AU row title must show ours-only stage, got: ${auSelectTitle}`);
  assert.doesNotMatch(auSelectTitle, /传入修改/, `R9 #14: AU row title must NEVER claim incoming modification: ${auSelectTitle}`);
  assert.match(auBadgeHint, /当前分支新增.*传入无此路径/, `R9 #14: AU badge hint must show ours-only stage, got: ${auBadgeHint}`);
  assert.doesNotMatch(auBadgeHint, /传入修改/, `R9 #14: AU badge hint must NEVER claim incoming modification: ${auBadgeHint}`);

  const markResolvedBtn = page.getByRole('button', { name: '标记已解决并暂存 r9-uu.md', exact: true });
  await markResolvedBtn.focus();
  await markResolvedBtn.click();
  await page
    .locator('.git-change-group', { hasText: '暂存的更改' })
    .locator('.git-change-row', { hasText: 'r9-uu.md' })
    .waitFor();
  assert.equal(git(workDir, 'ls-files', '-u', '--', 'r9-uu.md'), '', 'R9 #4: conflict stages cleared for r9-uu.md');
  assert.equal(git(workDir, 'show', ':0:r9-uu.md') + '\n', 'line=manual-resolved-final\n', 'R9 #4: stage 0 equals exact manual body');
  assert.equal(git(workDir, 'ls-files', '-u', '--', 'r9-sibling.md'), r9SiblingStagesBefore, 'R9 #4: sibling conflict stages preserved');

  await auRow.locator('.git-change-select').click();
  await page.getByText('AU · 当前分支新增').waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('35-r9-mark-resolved-and-au-list-hint.png');
  git(workDir, 'merge', '--abort');
  git(workDir, 'reset', '--hard', '-q', 'HEAD');
  git(workDir, 'clean', '-fd', '-q');

  // 21B (#1, #12, #13): Multiline JSX `title` attribute excluded from format-only discard + Local-Ignore single stage & hidden child guard
  const jsxMultilineBase = 'export function Notice() {\n  return <p title="first line\nsecond line">Copyright &copy; [end,]</p>;\n}\n';
  const jsxMultilineEdited = 'export function Notice() {\n  return <p title="first line\nsecond line">Copyright &copy [end]</p>;\n}\n';
  writeFileSync(path.join(workDir, 'src/MultilineTitle.tsx'), jsxMultilineBase);
  writeFileSync(path.join(workDir, 'src/fmt-r9-clean.ts'), 'export const fmtR9=1\n');
  mkdirSync(path.join(workDir, 'r9-repo'), { recursive: true });
  writeFileSync(path.join(workDir, 'r9-repo/settings.local'), 'precious-hidden-local\n');
  git(workDir, 'add', 'src/MultilineTitle.tsx', 'src/fmt-r9-clean.ts', 'r9-repo/settings.local');
  git(workDir, 'commit', '-qm', 'chore: seed r9 21B fixtures');
  const origR9SettingsSha = git(workDir, 'rev-parse', ':0:r9-repo/settings.local');

  writeFileSync(path.join(workDir, 'src/MultilineTitle.tsx'), jsxMultilineEdited);
  writeFileSync(path.join(workDir, 'src/fmt-r9-clean.ts'), 'export const fmtR9 = 1;\n');
  writeFileSync(path.join(workDir, 'local.cfg'), 'explicit-local-cfg-content\n');
  writeFileSync(path.join(workDir, 'r9-repo/settings.local'), 'edited-hidden-local\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'fmt-r9-clean.ts' }).locator('.git-fmt-only-pill', { hasText: '仅格式' }).waitFor();
  assert.equal(
    await page.locator('.git-change-row', { hasText: 'MultilineTitle.tsx' }).locator('.git-fmt-only-pill').count(),
    0,
    'R9 #1: multiline JSX attribute file with visible text change must NEVER be marked formatting-only',
  );

  // Locally ignore `local.cfg` and `r9-repo/settings.local`
  const ignoreLocalCfgBtn = page.getByRole('button', { name: '本地忽略 local.cfg', exact: true });
  await ignoreLocalCfgBtn.focus();
  await ignoreLocalCfgBtn.click();
  await page.getByText('已加入本地忽略 local.cfg').waitFor();

  const ignoreSettingsLocalBtn = page.getByRole('button', { name: '本地忽略 r9-repo/settings.local', exact: true });
  await ignoreSettingsLocalBtn.focus();
  await ignoreSettingsLocalBtn.click();
  await page.getByText('已加入本地忽略 r9-repo/settings.local').waitFor();

  // #1: Click `放弃全部纯格式更改` -> only `fmt-r9-clean.ts` is discarded; `MultilineTitle.tsx` keeps `[end]` and `&copy`!
  await page.getByRole('button', { name: '放弃全部纯格式更改', exact: true }).click();
  const r9FmtDialog = page.getByRole('dialog');
  await r9FmtDialog.getByText('放弃 1 个仅包含格式化修改的文件？').waitFor();
  await r9FmtDialog.getByRole('button', { name: '确认放弃', exact: true }).click();
  await r9FmtDialog.waitFor({ state: 'hidden' });
  await page.getByText('已放弃更改').waitFor();
  assert.equal(readFileSync(path.join(workDir, 'src/MultilineTitle.tsx'), 'utf8'), jsxMultilineEdited, 'R9 #1: visible JSX text preserved');
  assert.equal(readFileSync(path.join(workDir, 'src/fmt-r9-clean.ts'), 'utf8'), 'export const fmtR9=1\n');

  // #13: Expand `已本地忽略` and click single-item `暂存 local.cfg` -> `local.cfg` MUST enter index!
  const ignoredToggle = page.locator('.git-ignored-group .git-group-toggle');
  if ((await ignoredToggle.getAttribute('aria-expanded')) === 'false') {
    await ignoredToggle.click();
  }
  const localCfgIgnoredRow = page.locator('.git-ignored-group .git-change-row', { hasText: 'local.cfg' });
  await localCfgIgnoredRow.waitFor();
  const stageLocalCfgBtn = page.getByRole('button', { name: '暂存 local.cfg', exact: true });
  await stageLocalCfgBtn.focus();
  await stageLocalCfgBtn.click();
  await page
    .locator('.git-change-group', { hasText: '暂存的更改' })
    .locator('.git-change-row', { hasText: 'local.cfg' })
    .waitFor();
  assert.equal(git(workDir, 'ls-files', '--', 'local.cfg'), 'local.cfg', 'R9 #13: local.cfg staged into index');

  // #12: Replace `r9-repo/` directory with regular file `r9-repo` -> Stage-All MUST stop and protect `:0:r9-repo/settings.local`!
  rmSync(path.join(workDir, 'r9-repo'), { recursive: true, force: true });
  writeFileSync(path.join(workDir, 'r9-repo'), 'replacement-regular-file\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'r9-repo' }).first().waitFor();
  await page.getByRole('button', { name: '全部暂存', exact: true }).click();
  await page.getByText(/连带从索引中删除已本地忽略的跟踪项 r9-repo\/settings\.local/).first().waitFor();
  assert.equal(
    git(workDir, 'rev-parse', ':0:r9-repo/settings.local'),
    origR9SettingsSha,
    'R9 #12: hidden ignored child blob SHA in index must remain untouched',
  );

  await page.locator('.git-change-select', { hasText: 'MultilineTitle.tsx' }).click();
  await page.locator('.git-diff-path', { hasText: 'MultilineTitle.tsx' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('36-r9-jsx-multiline-attr-and-local-ignore-stage.png');

  rmSync(path.join(workDir, 'r9-repo'), { force: true });
  git(workDir, 'reset', '--hard', '-q', 'HEAD');
  rmSync(path.join(workDir, 'local.cfg'), { force: true });

  // ==================== Scenario 22 (Round 10 Option A): Cross-File Merge Draft Cache (#6), Stale Mark-Resolved Guard (#5), JSX Backslash Attr (#1) & Tree Directory Stage Guard (#11) ====================
  // 22A (#6 & #5): Preserve manual merge draft across `alpha.txt` <-> `beta.txt` file switches + protect externally resolved conflict stage-0 SHA from stale row button
  writeFileSync(path.join(workDir, 'alpha.txt'), 'alpha=base\n');
  writeFileSync(path.join(workDir, 'beta.txt'), 'beta=base\n');
  git(workDir, 'add', 'alpha.txt', 'beta.txt');
  git(workDir, 'commit', '-qm', 'chore: seed r10 22A conflicts');

  git(workDir, 'switch', '-qc', 'feature/r10-22a');
  writeFileSync(path.join(workDir, 'alpha.txt'), 'alpha=theirs\n');
  writeFileSync(path.join(workDir, 'beta.txt'), 'beta=theirs\n');
  git(workDir, 'add', 'alpha.txt', 'beta.txt');
  git(workDir, 'commit', '-qm', 'feat: r10 22a incoming');

  git(workDir, 'switch', '-q', 'feat/workbench-v2');
  writeFileSync(path.join(workDir, 'alpha.txt'), 'alpha=ours\n');
  writeFileSync(path.join(workDir, 'beta.txt'), 'beta=ours\n');
  git(workDir, 'add', 'alpha.txt', 'beta.txt');
  git(workDir, 'commit', '-qm', 'feat: r10 22a current');

  try {
    git(workDir, 'merge', 'feature/r10-22a');
  } catch {
    // Expected UU conflicts on alpha.txt and beta.txt
  }
  const alphaUnmergedStages = git(workDir, 'ls-files', '-u', '--', 'alpha.txt');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-group', { hasText: '合并冲突' }).locator('.git-change-select', { hasText: 'alpha.txt' }).click();
  await page.getByRole('region', { name: '三路合并解决器 alpha.txt' }).waitFor();
  await page.getByRole('button', { name: '全部采用当前', exact: true }).click();
  await page.getByLabel('合并结果代码编辑器').fill('alpha=manual-preserved-across-switch\n');
  await page.locator('.git-conflict-state-pill', { hasText: '手动已编辑' }).waitFor();

  // Switch to `beta.txt`, then switch back to `alpha.txt` -> manual draft and `手动已编辑` pill MUST remain intact, and index conflict stages untouched!
  await page.locator('.git-change-group', { hasText: '合并冲突' }).locator('.git-change-select', { hasText: 'beta.txt' }).click();
  await page.getByRole('region', { name: '三路合并解决器 beta.txt' }).waitFor();
  await page.locator('.git-change-group', { hasText: '合并冲突' }).locator('.git-change-select', { hasText: 'alpha.txt' }).click();
  await page.getByRole('region', { name: '三路合并解决器 alpha.txt' }).waitFor();
  await page.locator('.git-conflict-state-pill', { hasText: '手动已编辑' }).waitFor();
  assert.equal(
    await page.getByLabel('合并结果代码编辑器').inputValue(),
    'alpha=manual-preserved-across-switch\n',
    'R10 #6: manual merge draft must survive switching between conflict files',
  );
  assert.equal(
    git(workDir, 'ls-files', '-u', '--', 'alpha.txt'),
    alphaUnmergedStages,
    'R10 #6: switching files must keep all 3 conflict stages in index',
  );

  // #5: Externally resolve & stage `beta.txt`, then write `unfinished follow-up` in worktree WITHOUT refreshing UI -> click stale `标记已解决并暂存 beta.txt`!
  writeFileSync(path.join(workDir, 'beta.txt'), 'beta=clean-external-resolution\n');
  git(workDir, 'add', 'beta.txt');
  const betaResolvedSha = git(workDir, 'rev-parse', ':0:beta.txt');
  writeFileSync(path.join(workDir, 'beta.txt'), 'unfinished follow-up\n');

  const staleBetaBtn = page.getByRole('button', { name: '标记已解决并暂存 beta.txt', exact: true });
  await staleBetaBtn.focus();
  await staleBetaBtn.click();
  await page.getByText(/已在外部解决/).first().waitFor();
  assert.equal(git(workDir, 'rev-parse', ':0:beta.txt'), betaResolvedSha, 'R10 #5: externally staged SHA preserved');
  assert.equal(readFileSync(path.join(workDir, 'beta.txt'), 'utf8'), 'unfinished follow-up\n', 'R10 #5: worktree follow-up draft preserved');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('37-r10-cross-file-merge-draft-and-stale-stage.png');
  git(workDir, 'checkout', '--', 'beta.txt');
  git(workDir, 'merge', '--abort');
  git(workDir, 'reset', '--hard', '-q', 'HEAD');

  // 22B (#1 & #11): JSX backslash attribute `<input data-dir="C:\\" defaultValue="Code: [end,]" />` excluded from batch format discard + tree-view `暂存目录` hidden child guard
  const jsxInputBase = 'export const PathField = () => <input data-dir="C:\\" defaultValue="Code: [end,]" />;\n';
  const jsxInputEdited = 'export const PathField = () => <input data-dir="C:\\" defaultValue="Code: [end]" />;\n';
  writeFileSync(path.join(workDir, 'src/PathField.tsx'), jsxInputBase);
  writeFileSync(path.join(workDir, 'src/fmt-r10-only.ts'), 'export const r10Fmt=1\n');
  mkdirSync(path.join(workDir, 'pkg/cfg'), { recursive: true });
  writeFileSync(path.join(workDir, 'pkg/cfg/local.cfg'), 'hidden-pkg-cfg\n');
  git(workDir, 'add', 'src/PathField.tsx', 'src/fmt-r10-only.ts', 'pkg/cfg/local.cfg');
  git(workDir, 'commit', '-qm', 'chore: seed r10 22B fixtures');
  const origPkgCfgSha = git(workDir, 'rev-parse', ':0:pkg/cfg/local.cfg');

  writeFileSync(path.join(workDir, 'src/PathField.tsx'), jsxInputEdited);
  writeFileSync(path.join(workDir, 'src/fmt-r10-only.ts'), 'export const r10Fmt = 1;\n');
  writeFileSync(path.join(workDir, 'pkg/cfg/local.cfg'), 'edited-hidden-pkg-cfg\n');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.locator('.git-change-row', { hasText: 'fmt-r10-only.ts' }).locator('.git-fmt-only-pill', { hasText: '仅格式' }).waitFor();
  assert.equal(
    await page.locator('.git-change-row', { hasText: 'PathField.tsx' }).locator('.git-fmt-only-pill').count(),
    0,
    'R10 #1: JSX backslash attribute with defaultValue edit must NEVER be marked formatting-only',
  );

  // Locally ignore `pkg/cfg/local.cfg`
  const ignorePkgCfgBtn = page.getByRole('button', { name: '本地忽略 pkg/cfg/local.cfg', exact: true });
  await ignorePkgCfgBtn.focus();
  await ignorePkgCfgBtn.click();
  await page.getByText('已加入本地忽略 pkg/cfg/local.cfg').waitFor();

  // #1: Batch pure-format discard reverts `fmt-r10-only.ts` while keeping `PathField.tsx`'s `Code: [end]` intact!
  await page.getByRole('button', { name: '放弃全部纯格式更改', exact: true }).click();
  const r10FmtDlg = page.getByRole('dialog');
  await r10FmtDlg.getByText('放弃 1 个仅包含格式化修改的文件？').waitFor();
  await r10FmtDlg.getByRole('button', { name: '确认放弃', exact: true }).click();
  await r10FmtDlg.waitFor({ state: 'hidden' });
  await page.getByText('已放弃更改').waitFor();
  assert.equal(readFileSync(path.join(workDir, 'src/PathField.tsx'), 'utf8'), jsxInputEdited, 'R10 #1: defaultValue preserved');

  // #11: Replace `pkg/cfg/` with regular file `pkg/cfg`, switch to Tree view, click `暂存目录 pkg` -> MUST block deleting `:0:pkg/cfg/local.cfg`!
  rmSync(path.join(workDir, 'pkg/cfg'), { recursive: true, force: true });
  writeFileSync(path.join(workDir, 'pkg/cfg'), 'replaced-pkg-cfg-file\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.getByRole('button', { name: '目录树视图', exact: true }).click();
  const stagePkgDirBtn = page.getByRole('button', { name: '暂存目录 pkg', exact: true });
  await stagePkgDirBtn.focus();
  await stagePkgDirBtn.click();
  await page.getByText(/连带从索引中删除已本地忽略的跟踪项 pkg\/cfg\/local\.cfg/).first().waitFor();
  assert.equal(
    git(workDir, 'rev-parse', ':0:pkg/cfg/local.cfg'),
    origPkgCfgSha,
    'R10 #11: tree directory stage must preserve hidden child blob SHA in index',
  );
  await page.getByRole('button', { name: '列表视图', exact: true }).click();
  await page.locator('.git-change-select', { hasText: 'PathField.tsx' }).click();
  await page.locator('.git-diff-path', { hasText: 'PathField.tsx' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('38-r10-tree-dir-stage-and-jsx-backslash.png');

  rmSync(path.join(workDir, 'pkg'), { recursive: true, force: true });
  git(workDir, 'reset', '--hard', '-q', 'HEAD');

  // ==================== Scenario 23 (GIT-R38): Stash 3-Way Sync Pills, Diff-Only Filter, Current Compare & Clean Synced ====================
  writeFileSync(
    path.join(workDir, 'src/stash-sync-svc.ts'),
    ['export const appTitle = "Rei";', 'export const authMode = "legacy";', 'export const footerVersion = "1.0";'].join('\n') + '\n',
  );
  writeFileSync(
    path.join(workDir, 'src/stash-sync-extra.ts'),
    ['export const cacheEnabled = true;', 'export const cacheTtl = 60;'].join('\n') + '\n',
  );
  git(workDir, 'add', 'src/stash-sync-svc.ts', 'src/stash-sync-extra.ts');
  git(workDir, 'commit', '-qm', 'chore: seed stash sync scenario');

  // Stash 1 (`stash@{2}`): absorbed changes + untracked helper
  writeFileSync(
    path.join(workDir, 'src/stash-sync-svc.ts'),
    ['export const appTitle = "Rei";', 'export const authMode = "oauth2";', 'export const footerVersion = "1.0";'].join('\n') + '\n',
  );
  writeFileSync(path.join(workDir, 'src/stash-sync-helper.ts'), 'export const oauthReady = true;\n');
  git(workDir, 'stash', 'push', '-u', '-m', 'feat: 已还原的登录逻辑');

  // Stash 2 (`stash@{1}`): partial (`stash-sync-svc.ts` synced + `stash-sync-extra.ts` still pending)
  writeFileSync(
    path.join(workDir, 'src/stash-sync-svc.ts'),
    ['export const appTitle = "Rei";', 'export const authMode = "oauth2";', 'export const footerVersion = "1.0";'].join('\n') + '\n',
  );
  writeFileSync(
    path.join(workDir, 'src/stash-sync-extra.ts'),
    ['export const cacheEnabled = true;', 'export const cacheTtl = 3600;'].join('\n') + '\n',
  );
  git(workDir, 'stash', 'push', '-m', 'wip: 半完成的缓存改造');

  // Stash 3 (`stash@{0}`): conflicting edit at `authMode`
  writeFileSync(
    path.join(workDir, 'src/stash-sync-svc.ts'),
    ['export const appTitle = "Rei";', 'export const authMode = "basic-token";', 'export const footerVersion = "1.0";'].join('\n') + '\n',
  );
  git(workDir, 'stash', 'push', '-m', 'exp: 冲突的认证尝试');

  // Land Stash 1's changes AND evolve `footerVersion = "2.0"` in a newer commit
  writeFileSync(
    path.join(workDir, 'src/stash-sync-svc.ts'),
    ['export const appTitle = "Rei";', 'export const authMode = "oauth2";', 'export const footerVersion = "2.0";'].join('\n') + '\n',
  );
  writeFileSync(path.join(workDir, 'src/stash-sync-helper.ts'), 'export const oauthReady = true;\n');
  git(workDir, 'add', 'src/stash-sync-svc.ts', 'src/stash-sync-helper.ts');
  git(workDir, 'commit', '-qm', 'feat: land oauth2 and bump footer to 2.0');

  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.getByRole('tab', { name: 'Stashes 暂存堆栈', exact: true }).click();

  await page.locator('.git-stash-row', { hasText: '已还原的登录逻辑' }).locator('.git-stash-sync-pill', { hasText: '已一致' }).waitFor();
  await page.locator('.git-stash-row', { hasText: '半完成的缓存改造' }).locator('.git-stash-sync-pill', { hasText: '剩 1 项不同' }).waitFor();
  await page.locator('.git-stash-row', { hasText: '冲突的认证尝试' }).locator('.git-stash-sync-pill', { hasText: '冲突差异' }).waitFor();
  await page.getByRole('button', { name: '清理已一致 (1)', exact: true }).waitFor();

  // Inspect synced `stash@{2}`: zero remaining diff in `对比当前`, original diff in `原始暂存`
  await page.locator('.git-stash-row', { hasText: '已还原的登录逻辑' }).locator('.git-stash-main-btn').click();
  await page.getByText('该文件的暂存改动已在当前工作区生效，无剩余差异').waitFor();
  await page.getByRole('button', { name: '丢弃此项', exact: true }).waitFor();
  await page.getByRole('button', { name: '查看原始暂存改动', exact: true }).click();
  await page.locator('.git-diff-card', { hasText: 'oauth2' }).waitFor();
  await page.getByRole('group', { name: 'Stash 对比基准' }).getByRole('button', { name: '对比当前', exact: true }).click();
  await page.getByText('该文件的暂存改动已在当前工作区生效，无剩余差异').waitFor();

  // Inspect partial `stash@{1}`: per-file `已一致` pill + `只看差异 (1)` filter auto-focuses differing file `stash-sync-extra.ts`
  await page.locator('.git-stash-row', { hasText: '半完成的缓存改造' }).locator('.git-stash-main-btn').click();
  await page.locator('.git-change-row', { hasText: 'stash-sync-svc.ts' }).locator('.git-stash-file-pill', { hasText: '已一致' }).waitFor();
  await page.getByRole('button', { name: '只看差异 (1)', exact: true }).click();
  assert.equal(await page.locator('.git-change-row', { hasText: 'stash-sync-svc.ts' }).count(), 0, 'Synced file hidden under diff-only filter');
  await page.locator('.git-diff-card', { hasText: 'cacheTtl = 3600' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('39-r38-stash-sync-pills-and-partial-diff.png');

  // Inspect conflicting `stash@{0}` + batch clean synced confirmation dialog
  await page.getByRole('button', { name: '只看差异 (1)', exact: true }).click();
  await page.locator('.git-stash-row', { hasText: '冲突的认证尝试' }).locator('.git-stash-main-btn').click();
  await page.locator('.git-stash-conflict-notice', { hasText: '同一位置存在不同修改' }).waitFor();
  await page.locator('.git-diff-card', { hasText: 'basic-token' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('40-r38-conflict-compare-banner.png');

  await page.getByRole('button', { name: '清理已一致 (1)', exact: true }).click();
  const cleanSyncedDlg = page.getByRole('dialog');
  await cleanSyncedDlg.getByText('清理 1 条已一致的 Stash？').waitFor();
  await cleanSyncedDlg.getByText(/stash@\{2\} · .*已还原的登录逻辑/).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('41-r38-clean-synced-dialog.png');

  await cleanSyncedDlg.getByRole('button', { name: '确认清理 (1)', exact: true }).click();
  await cleanSyncedDlg.waitFor({ state: 'hidden' });
  await page.getByText('已清理 1 条已一致的 Stash').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.git-stash-row').length === 2);
  assert.equal(await page.locator('.git-stash-row').count(), 2, 'Only the 2 unsynced stashes remain after batch clean');
  assert.equal(await page.locator('.git-stash-row', { hasText: '已还原的登录逻辑' }).count(), 0, 'Synced stash removed');

  git(workDir, 'stash', 'clear');
  await page.getByRole('tab', { name: '文件变动', exact: true }).click();

  assert.deepEqual(cspViolations, [], `Expected zero CSP violations, got: ${cspViolations.join('\n')}`);
  assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('\n')}`);
  console.log('Git Workbench V2 23-scenario packaged E2E passed with 0 CSP violations and 41 screenshots.');
} finally {
  await app?.close().catch(() => {});
  rmSync(tempRoot, { recursive: true, force: true });
}
