import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const shotsDir = path.resolve(process.env.REI_GIT_AI_SCREENSHOTS ?? '.cache/git-ai-commit-shots');
const tempRoot = realpathSync(mkdtempSync(path.join(tmpdir(), 'rei-git-ai-commit-')));
const profileDir = path.join(tempRoot, 'profile');
const homeDir = path.join(tempRoot, 'home');
const workDir = path.join(tempRoot, 'rei-pm2-engine');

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

function seedRepository() {
  mkdirSync(path.join(workDir, 'src'), { recursive: true });
  git(workDir, 'init', '-q');
  git(workDir, 'config', 'diff.noprefix', 'true');
  writeFileSync(
    path.join(workDir, 'src/pm2-log-merger.ts'),
    [
      'export interface LogLine {',
      '  ts: string;',
      '  stream: "out" | "err";',
      '  text: string;',
      '}',
      '',
      'export function mergeLogStreams(out: LogLine[], err: LogLine[]): LogLine[] {',
      '  return [...out, ...err].sort((a, b) => a.ts.localeCompare(b.ts));',
      '}',
    ].join('\n') + '\n',
  );
  writeFileSync(path.join(workDir, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\npackages:\n  foo@1.0.0:\n    resolution: {integrity: sha512-old}\n');
  git(workDir, 'add', '.');
  git(workDir, 'commit', '-qm', 'feat(pm2): add initial log stream merger');

  // Create unstaged modifications (both code and noisy lockfile)
  writeFileSync(
    path.join(workDir, 'src/pm2-log-merger.ts'),
    [
      'export interface LogLine {',
      '  ts: string;',
      '  seq: number;',
      '  stream: "out" | "err";',
      '  text: string;',
      '}',
      '',
      'export function mergeLogStreams(out: LogLine[], err: LogLine[]): LogLine[] {',
      '  const seen = new Set<string>();',
      '  return [...out, ...err]',
      '    .filter((item) => {',
      '      const key = `${item.ts}:${item.stream}:${item.text}`;',
      '      if (seen.has(key)) return false;',
      '      seen.add(key);',
      '      return true;',
      '    })',
      '    .sort((a, b) => a.ts.localeCompare(b.ts) || a.seq - b.seq);',
      '}',
    ].join('\n') + '\n',
  );
  const bigLockBody = Array.from(
    { length: 40 },
    (_, i) => `  pkg-${i}@2.1.${i}:\n    resolution: {integrity: sha512-LOCK_NOISE_MARKER_${i}}`,
  ).join('\n');
  writeFileSync(path.join(workDir, 'pnpm-lock.yaml'), `lockfileVersion: "9.0"\npackages:\n${bigLockBody}\n`);
}

// Local loopback OpenAI-compatible SSE server
const capturedCompletionRequests = [];
let textModel = { id: 'local-chat', object: 'model' };
let mockBehavior = {
  chunks: ['feat(pm2): default response'],
  holdAfterFirstChunk: false,
};
let releaseHeldResponse = null;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [
      { id: 'local-image', architecture: { output_modalities: ['image'] } }, textModel,
    ] }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const parsed = JSON.parse(raw);
    capturedCompletionRequests.push(parsed);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    const writeChunk = (delta, finishReason = null) => {
      const payload = {
        id: `chatcmpl-${capturedCompletionRequests.length}`,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: parsed.model ?? 'gpt-4o-mini',
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      };
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const currentBehavior = { ...mockBehavior, chunks: [...mockBehavior.chunks] };
    writeChunk({ role: 'assistant', content: '' });

    for (let i = 0; i < currentBehavior.chunks.length; i++) {
      if (res.writableEnded || res.destroyed) return;
      writeChunk({ content: currentBehavior.chunks[i] });
      await new Promise((r) => setTimeout(r, 25));
      if (i === 0 && currentBehavior.holdAfterFirstChunk) {
        await new Promise((resolve) => {
          releaseHeldResponse = resolve;
          req.on('close', resolve);
        });
        if (res.writableEnded || res.destroyed) return;
      }
    }

    writeChunk({}, 'stop');
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const mockBaseUrl = `http://127.0.0.1:${port}/v1`;

let app;
let page;
const cspViolations = [];
const pageErrors = [];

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
      '.git-commit-composer',
      '.git-ai-commit-btn',
      '.git-ai-restore-btn',
      '.git-view-tab',
      '.git-change-row',
      '.git-scm-card',
    ];
    const issues = [];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        const st = getComputedStyle(el);
        const widths = [
          parseFloat(st.borderTopWidth) || 0,
          parseFloat(st.borderRightWidth) || 0,
          parseFloat(st.borderBottomWidth) || 0,
          parseFloat(st.borderLeftWidth) || 0,
        ];
        const nonZero = widths.filter((w) => w > 0);
        if (nonZero.length > 0 && nonZero.length < 4) {
          issues.push(`${sel} has unilateral border widths: ${widths.join(',')}`);
        }
      }
    }
    return issues;
  });
  assert.deepEqual(offending, [], `Single-side border violation: ${offending.join('; ')}`);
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
  page.setDefaultTimeout(15_000);

  page.on('console', (msg) => {
    const text = msg.text();
    if (/Content Security Policy|Refused to apply inline style/i.test(text)) {
      cspViolations.push(text);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });

  await (await app.browserWindow(page)).evaluate((win) => win.setContentSize(1360, 860));
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.waitForFunction(() => Boolean(window.reiPanel?.navigation && window.reiPanel?.ai));

  // Configure local loopback OpenAI-compatible provider via real IPC
  await page.evaluate(async (baseUrl) => {
    await window.reiPanel.navigation.set('projects', true);
    localStorage.setItem('reipanel.theme', 'light');
    document.documentElement.dataset.theme = 'light';
    await window.reiPanel.ai.request({ kind: 'saveProvider', baseUrl, key: 'e2e-test-key' });
  }, mockBaseUrl);

  await page.addStyleTag({
    content: 'html[data-e2e-shot="1"] .toasts { display: none !important; visibility: hidden !important; }',
  });

  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, workDir);

  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  const createDialog = page.getByRole('dialog', { name: '新建项目' });
  await createDialog.getByLabel('名称', { exact: true }).fill('PM2 日志引擎');
  await createDialog.getByRole('button', { name: '创建项目', exact: true }).click();
  await createDialog.waitFor({ state: 'hidden' });

  const collapseBtn = page.getByRole('button', { name: '收起项目列表' });
  if (await collapseBtn.isVisible()) await collapseBtn.click();

  await page.getByRole('tab', { name: 'Git', exact: true }).click();
  await page.getByRole('button', { name: '登记仓库' }).click();
  await page.locator('.git-scm-card').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.git-change-row').length === 2);

  // ==================== Scenario 1: Empty Staged Area -> AI Button Disabled + Tooltip ====================
  const aiBtn = page.locator('.git-ai-commit-btn');
  await aiBtn.waitFor();
  assert.equal(await aiBtn.isDisabled(), true, 'AI button must be disabled when staged area is empty');
  assert.equal(capturedCompletionRequests.length, 0, 'Must not call AI server while staged is empty');

  const aiSlot = page.locator('.git-ai-btn-slot');
  await aiSlot.hover();
  await aiSlot.evaluate((el) => {
    el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const hint = document.querySelector('.icon-button-hint');
    return Boolean(hint && hint.matches(':popover-open') && hint.textContent?.includes('暂存区为空'));
  });
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('01-empty-staged-disabled.png', { keepHover: true });

  // ==================== Scenario 2: Stage Changes -> Stream English Conventional Commit ====================
  mockBehavior = {
    chunks: [
      '```text\n',
      'feat(pm2): deduplicate overlapping stdout and stderr log lines',
      '\n\n- track seen timestamp and stream keys before sorting',
      '\n- refresh pnpm lockfile dependencies\n```',
    ],
    holdAfterFirstChunk: false,
  };

  await page.getByRole('button', { name: '全部暂存' }).click();
  await page.waitForFunction(() => {
    const btn = document.querySelector('.git-ai-commit-btn');
    return Boolean(btn && !btn.hasAttribute('disabled'));
  });

  await aiBtn.click();
  const commitTextarea = page.getByLabel('提交说明');
  await page.waitForFunction(() => {
    const val = document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '';
    const btn = document.querySelector('.git-ai-commit-btn');
    return (
      val.includes('feat(pm2): deduplicate overlapping stdout and stderr log lines') &&
      val.includes('- refresh pnpm lockfile dependencies') &&
      !val.includes('```') &&
      btn &&
      !btn.classList.contains('is-generating')
    );
  });

  assert.equal(capturedCompletionRequests.length, 1);
  assert.equal(capturedCompletionRequests[0].model, 'local-chat');
  assert.equal(Object.hasOwn(capturedCompletionRequests[0], 'reasoning_effort'), false);
  const firstPromptJson = JSON.stringify(capturedCompletionRequests[0].messages);
  assert.match(firstPromptJson, /English/, 'System prompt must enforce English output');
  assert.match(firstPromptJson, /Conventional Commits/, 'System prompt must enforce Conventional Commits');
  assert.match(firstPromptJson, /src\/pm2-log-merger\.ts/, 'Prompt must include staged code diff');
  assert.match(firstPromptJson, /pnpm-lock\.yaml/, 'Prompt must keep lockfile in summary/numstat');
  assert.doesNotMatch(firstPromptJson, /LOCK_NOISE_MARKER_/, 'Prompt must omit noisy lockfile patch body');
  assert.match(firstPromptJson, /seen\.has\(key\)/, 'Code patch survives a diff.noprefix repository setting');

  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('02-staged-generated-english.png');

  // ==================== Scenario 3: Chinese User Hint -> English Expansion + Draft Restore ====================
  const chineseHint = '修复 PM2 合并日志同毫秒时间戳顺序不稳定问题';
  await commitTextarea.fill(chineseHint);
  textModel = { ...textModel, output_modalities: ['image', 'text'], supported_reasoning_efforts: ['minimal', 'low'] };

  mockBehavior = {
    chunks: [
      'fix(pm2): stabilize tie-breaking for identical log timestamps',
      '\n\n- fall back to sequence index when stdout and stderr timestamps match',
    ],
    holdAfterFirstChunk: false,
  };

  await aiBtn.click();
  await page.waitForFunction(() => {
    const val = document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '';
    return val.startsWith('fix(pm2): stabilize tie-breaking');
  });

  assert.equal(capturedCompletionRequests.length, 2);
  assert.equal(capturedCompletionRequests[1].model, 'local-chat');
  assert.equal(capturedCompletionRequests[1].reasoning_effort, 'minimal');
  const secondPromptJson = JSON.stringify(capturedCompletionRequests[1].messages);
  assert.match(secondPromptJson, /修复 PM2 合并日志同毫秒时间戳顺序不稳定问题/, 'Must forward user draft hint to AI');

  const restoreBtn = page.locator('.git-ai-restore-btn');
  await restoreBtn.waitFor({ state: 'visible' });
  await commitTextarea.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await assertZeroSingleSideBorders();
  await takeCleanScreenshot('03-hint-expanded-with-restore.png', { keepFocus: true });

  // Click Restore -> restores exact Chinese draft and hides Restore button
  await restoreBtn.click();
  assert.equal(await commitTextarea.inputValue(), chineseHint);
  await restoreBtn.waitFor({ state: 'hidden' });

  // Keep a completed generation's non-empty backup, then start the next one with an empty draft.
  await aiBtn.click();
  await restoreBtn.waitFor({ state: 'visible' });

  // ==================== Scenario 4: Dark Mode + Mid-Stream Stop ====================
  await commitTextarea.fill('');
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.evaluate(() => {
    localStorage.setItem('reipanel.theme', 'dark');
    document.documentElement.dataset.theme = 'dark';
  });

  mockBehavior = {
    chunks: [
      'refactor(pm2): deduplicate merged log stream entries',
      '\n\n- this second chunk must never arrive after clicking stop',
    ],
    holdAfterFirstChunk: true,
  };

  await aiBtn.click();
  await page.waitForFunction(() => {
    const btn = document.querySelector('.git-ai-commit-btn');
    const val = document.querySelector('textarea[aria-label="提交说明"]')?.value ?? '';
    return Boolean(btn?.classList.contains('is-generating') && val.includes('refactor(pm2): deduplicate'));
  });

  await assertZeroSingleSideBorders();
  assert.equal(await commitTextarea.isEditable(), false);
  const firstChunk = await commitTextarea.inputValue();
  await commitTextarea.focus();
  await page.keyboard.type('manual edit');
  assert.equal(await commitTextarea.inputValue(), firstChunk);
  await takeCleanScreenshot('04-dark-generating-stop.png');

  // Click Stop (`停止`) while stream is held open
  await aiBtn.click();
  if (releaseHeldResponse) releaseHeldResponse();
  await page.waitForFunction(() => {
    const btn = document.querySelector('.git-ai-commit-btn');
    return Boolean(btn && !btn.classList.contains('is-generating'));
  });
  const stoppedText = await commitTextarea.inputValue();
  assert.equal(stoppedText, 'refactor(pm2): deduplicate merged log stream entries');
  assert.equal(await commitTextarea.isEditable(), true);
  await restoreBtn.click();
  assert.equal(await commitTextarea.inputValue(), '', 'Restore recovers the most recent empty draft');
  await takeCleanScreenshot('05-restored-empty-draft.png');

  // ==================== Scenario 5: Clean Index + Amend Checked -> Enabled ====================
  await page.getByRole('button', { name: '全部取消暂存' }).click();
  await page.waitForFunction(() => document.querySelector('.git-ai-commit-btn')?.hasAttribute('disabled'));
  await page.locator('.git-amend-toggle input[type="checkbox"]').check();
  await page.waitForFunction(() => !document.querySelector('.git-ai-commit-btn')?.hasAttribute('disabled'));

  // Amend against a real root commit with enough staged paths to exceed 4,000 characters per summary.
  const batchPaths = Array.from({ length: 131 }, (_, i) => `business-feature-for-staged-summary-${String(i).padStart(3, '0')}.ts`);
  for (const file of batchPaths) writeFileSync(path.join(workDir, file), 'export const enabled = true;\n');
  git(workDir, 'add', '--', ...batchPaths);
  mockBehavior = { chunks: ['feat: add business features'], holdAfterFirstChunk: false };
  await aiBtn.click();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="提交说明"]')?.value === 'feat: add business features');
  const largePrompt = capturedCompletionRequests.at(-1).messages.find(message => message.role === 'user').content;
  assert.ok(largePrompt.includes(`A\t${batchPaths.at(-1)}`));
  assert.ok(largePrompt.includes(`1\t0\t${batchPaths.at(-1)}`));

  assert.deepEqual(cspViolations, [], `Unexpected CSP violations: ${cspViolations.join('\n')}`);
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`);
  console.log('git-ai-commit-smoke: all scenarios passed, including mixed model catalogs, draft protection and full staged summaries');
} finally {
  if (releaseHeldResponse) releaseHeldResponse();
  if (app) await app.close().catch(() => {});
  server.close();
  rmSync(tempRoot, { recursive: true, force: true });
}
