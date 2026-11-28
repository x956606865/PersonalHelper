import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const shotsDir = process.env.REI_GIT_SCREENSHOTS ?? path.resolve('docs/plans/assets/git-workbench');
const tempRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'rei-git-wb-')));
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

function buildProcessorSource({ headerMode, retryLimit, batchNote }) {
  const lines = [
    'import type { TaskContext, BatchOutcome } from "./types";',
    '',
    `// Mode: ${headerMode}`,
    'export async function runPipeline(ctx: TaskContext, items: string[]): Promise<BatchOutcome> {',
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
    `  const maxRetries = ${retryLimit};`,
    `  const summaryNote = "${batchNote}";`,
    '  return { processed, metrics, maxRetries, summaryNote };',
    '}',
  ];
  return lines.join('\n') + '\n';
}

function seedRepository() {
  execFileSync('git', ['init', '-q', '--bare', remoteDir], { env: gitEnv });
  execFileSync('git', ['clone', '-q', remoteDir, workDir], { env: gitEnv, stdio: 'ignore' });

  mkdirSync(path.join(workDir, 'src/engine'), { recursive: true });
  writeFileSync(path.join(workDir, 'README.md'), '# Rei Core Engine\n\nLocal-first desktop workspace runtime.\n');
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

  // Branch 1: 2 commits for cherry-pick 3-way merge & continue flow (Scenarios 5 & 6)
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

  // Branch 2: dark mode conflict showcase (Scenario 9)
  git(workDir, 'switch', '-q', 'main');
  git(workDir, 'switch', '-qc', 'feature/dark-conflict');
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({ headerMode: 'night-batch', retryLimit: 6, batchNote: 'dark-branch-profile' }),
  );
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'feat: configure night batch profile');

  // Advance main so cherry-picking feature branches triggers 2-block UU conflict on processor.ts
  git(workDir, 'switch', '-q', 'main');
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({ headerMode: 'main-strict', retryLimit: 3, batchNote: 'main-verified' }),
  );
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'feat: enforce strict mode on main');

  // Working tree + Staged changes for Scenarios 1, 2, 3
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

  // Two-hunk unstaged edit on processor.ts
  writeFileSync(
    path.join(workDir, 'src/engine/processor.ts'),
    buildProcessorSource({ headerMode: 'main-turbo', retryLimit: 5, batchNote: 'worktree-draft' }),
  );
  mkdirSync(path.join(workDir, 'docs'), { recursive: true });
  writeFileSync(path.join(workDir, 'docs/quickstart.md'), '# Quickstart\n\nRun `npm start` to launch.\n');
  mkdirSync(path.join(workDir, 'assets'), { recursive: true });
  writeFileSync(path.join(workDir, 'assets/logo.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a]));
}

let app;
let page;
const cspViolations = [];
const pageErrors = [];

async function setWindowSize(w, h) {
  await (await app.browserWindow(page)).evaluate((win, [width, height]) => win.setContentSize(width, height), [w, h]);
}

async function takeCleanScreenshot(fileName, { keepFocus = false } = {}) {
  if (!keepFocus) {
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
      '.git-change-row',
      '.git-scm-card',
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
        // Allow structural 1px hairlines between layout sections (like header/footer dividers on cards),
        // but forbid accent/selection single-side bars on rows, cells, pills, or blocks!
        if (
          (sel === '.git-change-row' ||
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

  // Mock native open dialog to select our seeded repository
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, workDir);

  // Navigate to Projects -> Create Project -> Open Git Workbench
  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  const createDialog = page.getByRole('dialog', { name: '新建项目' });
  await createDialog.getByLabel('名称', { exact: true }).fill('Rei 核心引擎');
  await createDialog.getByRole('button', { name: '创建项目', exact: true }).click();
  await createDialog.waitFor({ state: 'hidden' });

  // Collapse left project switcher sidebar so Git Workbench gets full horizontal canvas
  const collapseBtn = page.getByRole('button', { name: '收起项目列表' });
  if (await collapseBtn.isVisible()) await collapseBtn.click();

  await page.getByRole('tab', { name: 'Git', exact: true }).click();
  await page.getByRole('button', { name: '登记仓库' }).click();
  await page.locator('.git-scm-card').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.git-change-row').length === 5);

  // ==================== Scenario 1: Source Control List & Compact Tree + Badge Alignment ====================
  await assertBadgeRightAlignment();
  await page.getByRole('button', { name: '目录树视图', exact: true }).click();
  await page.locator('.git-tree-dir-label', { hasText: 'ui/widgets/deep' }).waitFor();
  await assertBadgeRightAlignment();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('01-source-control-list-and-tree.png');
  await page.getByRole('button', { name: '列表视图', exact: true }).click();

  // ==================== Scenario 2: Side-by-Side Diff + Word Diff + Syntax + Fold Expand ====================
  await page.locator('.git-change-select', { hasText: 'processor.ts' }).click();
  await page.getByRole('table', { name: '左右并排代码对比' }).waitFor();
  assert.ok((await page.locator('.git-word-add').count()) > 0, 'expected word-level diff chips');
  assert.ok((await page.locator('.git-tok-keyword').count()) > 0, 'expected syntax tokens');
  await page.locator('.git-fold-btn').first().click();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('02-diff-side-by-side.png');

  // ==================== Scenario 3: Inline Diff + Multi-line Selection Stage + Single Hunk Stage ====================
  await page.getByRole('button', { name: '行内', exact: true }).click();
  await page.getByRole('table', { name: '行内代码对比' }).waitFor();
  const firstDelRow = page.locator('.git-diff-row.is-del').first();
  const firstAddRow = page.locator('.git-diff-row.is-add').first();
  await firstDelRow.click();
  await firstAddRow.click({ modifiers: ['Shift'] });
  await page.getByRole('region', { name: '已选代码行操作' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('03-diff-inline-hunk-and-line-stage.png');

  // Stage selected lines from hunk 1, then stage hunk 2
  await page.locator('.git-line-selection-bar button.btn-primary').click();
  await page.waitForFunction(() => {
    const groups = Array.from(document.querySelectorAll('.git-change-group'));
    return groups.some((g) => g.textContent?.includes('暂存的更改') && g.textContent?.includes('processor.ts'));
  });
  // Stage remaining hunk #2 via Hunk pill
  await page.locator('.git-hunk-pill.is-primary').last().click();
  await page.waitForTimeout(300);
  const cachedAfterPartial = git(workDir, 'diff', '--cached', 'src/engine/processor.ts');
  assert.match(cachedAfterPartial, /\+  const maxRetries = 5;/, 'expected hunk 2 staged in git index');

  // ==================== Scenario 4: Commit & Amend Workflow ====================
  const commitInput = page.getByLabel('提交说明');
  await commitInput.fill('feat: stage processor partial enhancements');
  await page.locator('.git-commit-primary').click();
  await page.waitForFunction(
    () => (document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '') === '',
  );
  assert.equal(git(workDir, 'log', '-1', '--format=%s'), 'feat: stage processor partial enhancements');

  // Stage remaining edit on processor.ts, select staged processor.ts, toggle Amend -> verify HEAD message prefills!
  await page.getByRole('button', { name: '暂存 src/engine/processor.ts', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.git-change-group').length >= 2);
  await page.locator('.git-change-select', { hasText: 'processor.ts' }).first().click();
  await page.locator('.git-diff-card', { hasText: 'src/engine/processor.ts' }).waitFor();
  await page.getByLabel('修正上次提交 (Amend)').check();
  await page.waitForFunction(
    () =>
      (document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '') ===
      'feat: stage processor partial enhancements',
  );
  await commitInput.fill('feat: stage processor partial enhancements (amended)');
  await takeCleanScreenshot('04-commit-and-amend.png');
  await page.locator('.git-commit-primary').click();
  await page.waitForFunction(
    () => (document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '') === '',
  );
  assert.equal(git(workDir, 'log', '-1', '--format=%s'), 'feat: stage processor partial enhancements (amended)');

  // Discard remaining untracked files via confirmation dialog so worktree is clean for cherry-pick
  await page.getByRole('button', { name: '放弃全部更改', exact: true }).click();
  const discardDialog = page.getByRole('dialog');
  await discardDialog.getByRole('button', { name: '确认放弃', exact: true }).click();
  await discardDialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelectorAll('.git-change-row').length === 0);

  // ==================== Scenario 5: 3-Way Merge Editor (4-state pills + Live Result Manual Edit) ====================
  await page.locator('summary.git-drawer-summary', { hasText: 'cherry-pick' }).click();
  await page.getByLabel('来源分支').selectOption('feature/conflict-suite');
  await page.locator('.git-commit-all input[type="checkbox"]').check();
  await page.getByRole('button', { name: '应用 2 个提交' }).click();

  await page.getByRole('region', { name: '三路合并解决器 src/engine/processor.ts' }).waitFor();
  // Conflict #1 -> Keep Both (Current First); Conflict #2 -> Accept Incoming
  const c1Group = page.getByRole('group', { name: '冲突 #1 解决方案' });
  const c2Group = page.getByRole('group', { name: '冲突 #2 解决方案' });
  await c1Group.getByRole('button', { name: '保留双方 (当前在前)', exact: true }).click();
  await c2Group.getByRole('button', { name: '采用传入', exact: true }).click();

  // Manually refine a line in the bottom Result editor and verify '手动已编辑' + 0 remaining conflicts
  const resultEditor = page.getByLabel('合并结果代码编辑器');
  const currentMerged = await resultEditor.inputValue();
  const refinedMerged = currentMerged.replace(
    'const summaryNote = "incoming-high-retry";',
    'const summaryNote = "incoming-high-retry"; // manually verified in Rei merge editor',
  );
  await resultEditor.fill(refinedMerged);
  await page.locator('.git-conflict-state-pill', { hasText: '手动已编辑' }).waitFor();
  await page.locator('.git-merge-header .badge', { hasText: '全部冲突已解决' }).waitFor();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('05-merge-editor-three-way.png');

  // ==================== Scenario 6: Complete Merge (Auto-stage) & Continue Sequencer ====================
  await page.getByRole('button', { name: '完成合并并暂存', exact: true }).click();
  await page.locator('.git-inprogress-bar', { hasText: '冲突已全部解决' }).waitFor();
  await page.locator('.git-diff-card', { hasText: 'src/engine/processor.ts' }).waitFor();
  const continueBtn = page.getByRole('button', { name: '继续完成', exact: true });
  assert.equal(await continueBtn.isEnabled(), true);
  await takeCleanScreenshot('06-merge-editor-complete-and-continue.png');

  await continueBtn.click();
  await page.locator('.git-inprogress-bar').waitFor({ state: 'hidden' });
  assert.equal(existsSync(path.join(workDir, 'docs/release-notes.md')), true, '2nd cherry-picked commit must apply');
  assert.match(readFileSync(path.join(workDir, 'src/engine/processor.ts'), 'utf8'), /manually verified in Rei merge editor/);

  // ==================== Scenario 7: Stash Push (-u), Stash Diff Preview & Pop ====================
  writeFileSync(path.join(workDir, 'README.md'), '# Rei Core Engine\n\nUpdated README before stashing.\n');
  mkdirSync(path.join(workDir, 'notes'), { recursive: true });
  writeFileSync(path.join(workDir, 'notes/stash-draft.md'), '# Stash Draft\n\nUntracked note inside stash.\n');
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.git-change-row').length === 2);

  await page.locator('summary.git-drawer-summary', { hasText: 'Stashes 暂存堆栈' }).click();
  await page.getByLabel('Stash 备注').fill('wip: draft notes and readme');
  await page.getByRole('button', { name: '推入 Stash', exact: true }).click();
  await page.locator('.git-stash-row').waitFor();
  await page.locator('.git-stash-main-btn').first().click();
  await page.locator('.git-file-pill', { hasText: 'notes/stash-draft.md' }).click();
  await page.locator('.git-diff-card', { hasText: 'notes/stash-draft.md' }).waitFor();
  await takeCleanScreenshot('07-stash-push-preview-pop.png');

  await page.getByRole('button', { name: '弹出恢复 (Pop)', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.git-change-row').length === 2);
  assert.equal(existsSync(path.join(workDir, 'notes/stash-draft.md')), true);
  // Clean up restored draft changes
  await page.getByRole('button', { name: '放弃全部更改', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '确认放弃', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  // ==================== Scenario 8: Searchable Branch Popover, Commit Inspector & File Timeline ====================
  await page.getByRole('button', { name: '分支管理', exact: true }).click();
  await page.getByRole('dialog', { name: '分支选择与管理' }).getByRole('button', { name: '新建分支' }).click();
  const branchDialog = page.getByRole('dialog', { name: '新建本地分支' });
  await branchDialog.getByLabel('分支名称').fill('feat/workbench-v2');
  await branchDialog.getByRole('button', { name: '创建分支', exact: true }).click();
  await branchDialog.waitFor({ state: 'hidden' });
  await page.locator('.git-branch-trigger', { hasText: 'feat/workbench-v2' }).waitFor();

  await page.locator('summary.git-drawer-summary', { hasText: '提交历史 (Commits)' }).click();
  await page.locator('.git-history-item').first().waitFor();
  // Select the commit that renamed legacy-name.ts -> modern-service.ts
  await page.locator('.git-history-item', { hasText: 'stage processor partial enhancements' }).click();
  await page.locator('.git-file-pill', { hasText: 'src/modern-service.ts' }).click();
  await page.getByRole('button', { name: '文件历史', exact: true }).click();
  await page.locator('.git-inspector-card', { hasText: '单文件演进历史 (--follow · 2)' }).waitFor();

  // Open searchable branch popover to showcase branch management + ref badges + timeline together
  await page.getByRole('button', { name: '分支管理', exact: true }).click();
  await page.getByRole('dialog', { name: '分支选择与管理' }).waitFor();
  await takeCleanScreenshot('08-branch-popover-and-commit-inspector.png');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '返回工作区', exact: true }).click();

  // ==================== Scenario 9: Dark Mode Workbench & 3-Way Merge Editor ====================
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.evaluate(() => {
    localStorage.setItem('reipanel.theme', 'dark');
    document.documentElement.dataset.theme = 'dark';
  });

  // Trigger conflict in dark mode via cherry-pick of feature/dark-conflict
  await page.getByLabel('来源分支').selectOption('feature/dark-conflict');
  await page.locator('.git-commit-all input[type="checkbox"]').check();
  await page.getByRole('button', { name: '应用 1 个提交' }).click();
  await page.getByRole('region', { name: '三路合并解决器 src/engine/processor.ts' }).waitFor();
  await page.getByRole('group', { name: '冲突 #1 解决方案' }).getByRole('button', { name: '采用当前', exact: true }).click();
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('09-dark-mode-workbench-and-merge.png');

  // Abort temporary dark-mode conflict cleanly
  await page.getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '中止', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });

  // ==================== Scenario 10: Compact Viewport, Long-Path Ellipsis & Keyboard Focus Ring ====================
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.evaluate(() => {
    localStorage.setItem('reipanel.theme', 'light');
    document.documentElement.dataset.theme = 'light';
  });
  await setWindowSize(980, 720);

  const longDir = path.join(workDir, 'packages/workspace-core/src/adapters/transport');
  mkdirSync(longDir, { recursive: true });
  writeFileSync(
    path.join(longDir, 'extremely-long-module-filename-for-ellipsis-and-focus-verification.ts'),
    'export const ADAPTER_VERSION = "2.0.0";\n',
  );
  await page.getByRole('button', { name: '重新读取状态' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.git-change-row').length === 1);
  await page.locator('.git-diff-card', { hasText: 'extremely-long-module-filename' }).waitFor();

  // Trigger real keyboard :focus-visible outline inside scrollable change list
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
      focusedClass: active?.className ?? '',
      outlineStyle,
    };
  });
  assert.equal(layoutCheck.topbarFits, true, 'topbar must not overflow compact viewport');
  assert.equal(layoutCheck.scmFits, true, 'scm card must not overflow compact viewport');
  assert.equal(layoutCheck.outlineStyle, 'solid', 'expected visible keyboard focus outline on change row');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('10-compact-viewport-focus-and-ellipsis.png', { keepFocus: true });

  assert.deepEqual(cspViolations, [], `Expected zero CSP violations, got: ${cspViolations.join('\n')}`);
  assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('\n')}`);
  console.log('Git Workbench 10-scenario packaged E2E passed with 0 CSP violations and 10 screenshots.');
} finally {
  await app?.close().catch(() => {});
  rmSync(tempRoot, { recursive: true, force: true });
}
