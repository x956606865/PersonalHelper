import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-project-ws-e2e-'));
const reposParent = await mkdtemp(path.join(tmpdir(), 'rei-project-ws-repos-'));
const feDir = path.join(reposParent, 'mall-frontend');
const beDir = path.join(reposParent, 'mall-backend');
const solidBeEnvDir = path.join(reposParent, 'solidcore-backend');
const solidFeConfigDir = path.join(feDir, 'config');
const shots = process.env.REI_TEST_SCREENSHOTS ?? path.resolve('.cache/project-workspace-screenshots');
const executablePath = path.resolve(
  `out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`,
);

let app;
let page;
const cspViolations = [];

async function initGitRepo(dir, fileName, initialContent, modifiedContent) {
  await mkdir(dir, { recursive: true });
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Rei Dev',
    GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Rei Dev',
    GIT_COMMITTER_EMAIL: 'dev@example.com',
  };
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { env: gitEnv });
  await writeFile(path.join(dir, fileName), initialContent, 'utf8');
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: path.basename(dir), scripts: { dev: 'node -e "setInterval(()=>{}, 1000)"' } }, null, 2),
    'utf8',
  );
  execFileSync('git', ['-C', dir, 'add', '.'], { env: gitEnv });
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'chore: initial commit'], { env: gitEnv });
  await writeFile(path.join(dir, fileName), modifiedContent, 'utf8');
}

async function setWindowSize(width, height) {
  const win = await app.browserWindow(page);
  await win.evaluate((w, [bw, bh]) => w.setContentSize(bw, bh), [width, height]);
}

async function launchApp(colorScheme = 'light') {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    executablePath,
    env,
    args: [`--core-user-data=${profile}`, '--use-mock-keychain'],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await setWindowSize(1360, 840);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme });
  await page.evaluate(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      if (e.violatedDirective.startsWith('style-src') || e.violatedDirective.startsWith('img-src')) {
        window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
      }
    });
  });
}

async function checkNoCspViolations() {
  const found = await page.evaluate(() => window.__cspViolations ?? []);
  cspViolations.push(...found);
  assert.deepEqual(cspViolations, [], `Expected zero CSP violations, got: ${cspViolations.join(', ')}`);
}

async function dismissToasts() {
  await page.evaluate(() => {
    document.querySelectorAll('.toast-dismiss').forEach((btn) => btn.click());
  });
}

async function closeAppCleanly() {
  if (!app) return;
  const currentApp = app;
  app = undefined;
  const proc = currentApp.process();
  const exited = currentApp.waitForEvent('close', { timeout: 15000 }).catch(() => {});
  void currentApp.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => {});
  try {
    const quitStop = page?.locator('#quit-stop');
    if (quitStop) {
      await quitStop.waitFor({ state: 'visible', timeout: 2500 });
      await quitStop.click();
    }
  } catch {
    /* no active PTY quit prompt */
  }
  await exited;
  if (proc && proc.exitCode === null) proc.kill('SIGKILL');
}

try {
  await mkdir(shots, { recursive: true });

  // Pre-enable all navigation modules so both Feature and Project perspectives have full module sets.
  await writeFile(
    path.join(profile, 'navigation.json'),
    JSON.stringify([
      'today',
      'dashboard',
      'calendar',
      'todo',
      'projects',
      'tables',
      'pinboard',
      'tools',
      'terminal',
      'database',
      'http',
      'rss',
    ]),
    'utf8',
  );

  await initGitRepo(
    feDir,
    'App.tsx',
    'export function App() {\n  return <div>Mall Home v1</div>;\n}\n',
    'export function App() {\n  return <main className="mall">Mall Checkout v2</main>;\n}\n',
  );
  await initGitRepo(
    beDir,
    'server.ts',
    'export const PORT = 3000;\n',
    'export const PORT = 4000;\nexport const ENABLE_ORDER_SYNC = true;\n',
  );
  await mkdir(solidBeEnvDir, { recursive: true });
  await mkdir(solidFeConfigDir, { recursive: true });
  const solidBeEnvFile = path.join(solidBeEnvDir, '.env');
  const solidFeEnvFile = path.join(solidFeConfigDir, '.env.local');
  await writeFile(solidBeEnvFile, 'DATABASE_URL=postgres://localhost:5432/solidcore\nAWS_REGION=ap-northeast-1\n', 'utf8');
  await writeFile(solidFeEnvFile, 'VITE_API_BASE=https://api.solidcore.local\n', 'utf8');

  await launchApp('light');

  // 1. Open global terminal in Feature Perspective and run a marker command to verify background isolation later!
  await page.getByRole('button', { name: '终端', exact: true }).click();
  await page.locator('.terminal-page').waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  await page.keyboard.type('echo GLOBAL_SCOPE_MARKER_77');
  await page.keyboard.press('Enter');
  await page.getByText('GLOBAL_SCOPE_MARKER_77').first().waitFor();

  // 2. Navigate to Projects page and create Frontend & Backend software projects (with real directories & auto-registered Git repos!)
  await page.getByRole('button', { name: '项目', exact: true }).click();

  // Create Frontend project
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, feDir);
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  let createProjDlg = page.getByRole('dialog', { name: '新建项目' });
  await createProjDlg.getByRole('button', { name: '选择目录' }).click();
  await page.waitForFunction(() => document.querySelector('#project-name')?.value === 'mall-frontend');
  await createProjDlg.getByLabel('名称', { exact: true }).fill('商城前端');
  await createProjDlg.getByRole('button', { name: '创建项目' }).click();
  await createProjDlg.waitFor({ state: 'hidden' });

  // Return to all projects and create Backend project
  await page.getByRole('button', { name: '全部项目' }).click();
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, beDir);
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  createProjDlg = page.getByRole('dialog', { name: '新建项目' });
  await createProjDlg.getByRole('button', { name: '选择目录' }).click();
  await page.waitForFunction(() => document.querySelector('#project-name')?.value === 'mall-backend');
  await createProjDlg.getByLabel('名称', { exact: true }).fill('商城后端');
  await createProjDlg.getByRole('button', { name: '创建项目' }).click();
  await createProjDlg.waitFor({ state: 'hidden' });

  // Seed realistic services, tasks, docs, Milestone, DB connection, and linked Table via typed window.reiPanel APIs!
  const seeded = await page.evaluate(async ([fePath, bePath]) => {
    const listed = await window.reiPanel.projects.list({ status: 'active', category: null, limit: 50 });
    if (!listed.ok) throw new Error('Failed to list projects');
    const fe = listed.value.items.find((p) => p.name === '商城前端');
    const be = listed.value.items.find((p) => p.name === '商城后端');
    if (!fe || !be) throw new Error('Missing created projects');

    // Tasks across both projects
    await window.reiPanel.tasks.create({
      id: crypto.randomUUID(),
      title: '重构结算页优惠券抽屉交互',
      projectId: fe.id,
      listIds: [],
    });
    await window.reiPanel.tasks.create({
      id: crypto.randomUUID(),
      title: '订单幂等锁与库存预扣减接口联调',
      projectId: be.id,
      listIds: [],
    });

    // Milestones & Docs
    await window.reiPanel.milestones.create({
      id: crypto.randomUUID(),
      projectId: be.id,
      title: '双十二大促全链路压测达标',
      targetDate: '2026-12-10',
    });
    const docRes = await window.reiPanel.projectContent.createDocument({
      id: crypto.randomUUID(),
      projectId: be.id,
      title: '商城前后端鉴权与错误码规范',
    });
    if (docRes.ok) {
      await window.reiPanel.projectContent.updateDocument({
        id: docRes.value.id,
        expectedRevision: docRes.value.revision,
        changes: { markdown: '## 鉴权头约定\n\n统一使用 `Authorization: Bearer <token>` 传递会话令牌。' },
      });
    }
    await window.reiPanel.projectContent.createDocument({
      id: crypto.randomUUID(),
      projectId: fe.id,
      title: '前端组件主题变量清单',
    });

    const ensureOk = (res, label) => {
      if (!res.ok) throw new Error(`${label} failed: ${JSON.stringify(res.error)}`);
      return res.value;
    };

    // Local Services (without starting background daemons)
    ensureOk(
      await window.reiPanel.services.create({
        id: crypto.randomUUID(),
        projectId: fe.id,
        name: 'Web Vite 开发服',
        kind: 'foreground',
        directorySelectionId: null,
        startCommand: 'npm run dev',
        stopCommand: null,
        statusCommand: null,
        ports: [5173],
        environment: { variables: [], path: [] },
        actions: [],
      }),
      'fe service',
    );
    ensureOk(
      await window.reiPanel.services.create({
        id: crypto.randomUUID(),
        projectId: be.id,
        name: 'Order API 服务',
        kind: 'foreground',
        directorySelectionId: null,
        startCommand: 'npm run dev',
        stopCommand: null,
        statusCommand: null,
        ports: [4000],
        environment: { variables: [], path: [] },
        actions: [],
      }),
      'be service',
    );

    // Linked Multi-level Table on Backend project
    await window.reiPanel.tables.create({
      name: '大促接口联调核对表',
      projectId: be.id,
      template: 'breakdown',
    });

    // Unassociated DB profile (to test 1-click binding in Project Perspective!) + Backend DB profile
    await window.reiPanel.database.request({
      kind: 'save',
      profile: {
        id: crypto.randomUUID(),
        projectId: be.id,
        name: '商城订单主库（只读）',
        host: '127.0.0.1',
        port: 54329,
        database: 'mall_orders',
        user: 'readonly_app',
        tls: false,
      },
    });

    return { feId: fe.id, beId: be.id, fePath, bePath };
  }, [feDir, beDir]);

  // 3. Go back to All Projects -> open "新建项目组" dialog -> create "商城全栈系统" (FE + BE, primary = 商城后端)
  await dismissToasts();
  await page.getByRole('button', { name: '全部项目' }).click();
  await page.getByRole('button', { name: '新建项目组' }).click();
  const groupDlg = page.getByRole('dialog', { name: '新建项目组' });
  await groupDlg.getByLabel('项目组名称').fill('商城全栈系统');
  await groupDlg.getByRole('button', { name: /商城前端/ }).click();
  await groupDlg.getByRole('button', { name: /商城后端/ }).click();
  // Set 商城后端 as Primary project
  const beSelectedRow = groupDlg.locator('.ws-selected-row').filter({ hasText: '商城后端' });
  await beSelectedRow.getByRole('button', { name: '设为主项目' }).click();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '01-project-group-dialog-light.png') });

  // Save group -> automatically enters Project Perspective on Overview!
  await groupDlg.getByRole('button', { name: '创建项目组' }).click();
  await groupDlg.waitFor({ state: 'hidden' });

  // 4. Verify Project Perspective Overview!
  const wsNav = page.getByRole('navigation', { name: '项目导航：商城全栈系统' });
  await wsNav.waitFor();
  await page.getByRole('heading', { name: '商城全栈系统' }).waitFor();
  await page.getByText('双十二大促全链路压测达标').waitFor();
  await page.getByText('商城前后端鉴权与错误码规范').waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '02-workspace-overview-light.png') });

  // Also test returning to Feature Perspective -> Projects page to verify Project Group Card UI!
  await wsNav.getByRole('button', { name: '功能视角' }).click();
  await page.getByRole('navigation', { name: '主导航' }).waitFor();
  const groupSection = page.getByRole('region', { name: '项目组' });
  await groupSection.getByText('商城全栈系统').waitFor();
  await groupSection.getByText('主 · 商城后端').waitFor();
  await page.screenshot({ path: path.join(shots, '03-projects-page-with-group-card-light.png') });

  // Re-enter Project Perspective via 1-click "项目视角" pill on the top of Left Rail!
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '项目视角' }).click();
  await wsNav.waitFor();

  // 5. Switch to Tasks module in Project Perspective -> verify merged tasks, subproject badges, filter chips, and default primary creation!
  await wsNav.getByRole('button', { name: '任务', exact: true }).click();
  await page.getByText('重构结算页优惠券抽屉交互').waitFor();
  await page.getByText('订单幂等锁与库存预扣减接口联调').waitFor();
  // Add a new task without changing target -> defaults to primary project (商城后端)!
  await page.getByLabel('添加任务').fill('补充支付回调签名验签单测');
  await page.getByLabel('添加任务').press('Enter');
  await page.getByText('补充支付回调签名验签单测').first().waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '04-workspace-tasks-aggregated-light.png') });

  // Filter by 商城前端 chip -> only frontend task shows!
  await page.getByRole('group', { name: '按子项目筛选' }).getByRole('button', { name: '商城前端' }).click();
  assert.equal(await page.getByText('订单幂等锁与库存预扣减接口联调').count(), 0, 'Backend task filtered out when 商城前端 selected');
  await page.getByRole('group', { name: '按子项目筛选' }).getByRole('button', { name: /全部/ }).click();

  // 6. Switch to Git module -> verify both mall-frontend and mall-backend repos appear in full-screen workbench!
  await wsNav.getByRole('button', { name: 'Git', exact: true }).click();
  const repoTabs = page.getByRole('tablist', { name: '已登记仓库' });
  await repoTabs.waitFor();
  await repoTabs.getByRole('button', { name: /mall-frontend/ }).waitFor();
  await repoTabs.getByRole('button', { name: /mall-backend/ }).waitFor();
  await repoTabs.getByRole('button', { name: /mall-backend/ }).click();
  await page.getByText('server.ts').first().waitFor();
  await page.getByText('server.ts').first().click();
  await page.getByText('ENABLE_ORDER_SYNC').first().waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '05-workspace-git-multi-repo-light.png') });

  // 7. Switch to Services module -> verify both frontend & backend services are listed together!
  await wsNav.getByRole('button', { name: '服务', exact: true }).click();
  await page.getByText('Web Vite 开发服').first().waitFor();
  await page.getByText('Order API 服务').first().waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '06-workspace-services-light.png') });

  // 7b. Register long-named .env targets (`solidcore-backend/.env` + `config/.env.local`) and verify zero sidebar overflow!
  await app.evaluate(({ dialog }, targetFile) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetFile] });
  }, solidBeEnvFile);
  await page.evaluate(async (beProjectId) => {
    const pick = await window.reiPanel.env.chooseTarget({ mode: 'existing', projectId: beProjectId });
    if (!pick.ok || !pick.value.selectionId) throw new Error('chooseTarget backend env failed');
    const reg = await window.reiPanel.env.registerTarget({
      id: crypto.randomUUID(),
      projectId: beProjectId,
      selectionId: pick.value.selectionId,
    });
    if (!reg.ok) throw new Error('registerTarget backend env failed');
  }, seeded.beId);

  await app.evaluate(({ dialog }, targetFile) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetFile] });
  }, solidFeEnvFile);
  await page.evaluate(async (feProjectId) => {
    const pick = await window.reiPanel.env.chooseTarget({ mode: 'existing', projectId: feProjectId });
    if (!pick.ok || !pick.value.selectionId) throw new Error('chooseTarget frontend env failed');
    const reg = await window.reiPanel.env.registerTarget({
      id: crypto.randomUUID(),
      projectId: feProjectId,
      selectionId: pick.value.selectionId,
    });
    if (!reg.ok) throw new Error('registerTarget frontend env failed');
  }, seeded.feId);

  // Temporarily rename projects to exact user reproduction length (`solidcore-backend` & `solidcore-fe`), inspect Env tab geometry, then restore names!
  await page.evaluate(async ([feId, beId]) => {
    const fe = await window.reiPanel.projects.get({ id: feId });
    const be = await window.reiPanel.projects.get({ id: beId });
    if (fe.ok) await window.reiPanel.projects.update({ id: feId, expectedRevision: fe.value.revision, changes: { name: 'solidcore-fe' } });
    if (be.ok) await window.reiPanel.projects.update({ id: beId, expectedRevision: be.value.revision, changes: { name: 'solidcore-backend' } });
  }, [seeded.feId, seeded.beId]);

  await wsNav.getByRole('button', { name: 'env', exact: true }).click();
  await page.getByText('solidcore-backend/.env').waitFor();
  await page.getByText('config/.env.local').waitFor();
  await page.locator('.ws-target-btn').filter({ hasText: 'config/.env.local' }).click();

  const envGeometry = await page.evaluate(() => {
    const side = document.querySelector('.ws-split-side').getBoundingClientRect();
    const main = document.querySelector('.ws-split-main').getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll('.ws-target-btn')).map((btn) => {
      const btnRect = btn.getBoundingClientRect();
      const badge = btn.querySelector('.ws-subproject-tag');
      const badgeRect = badge ? badge.getBoundingClientRect() : null;
      return {
        text: btn.textContent,
        btnRight: Math.round(btnRect.right),
        sideRight: Math.round(side.right),
        mainLeft: Math.round(main.left),
        badgeRight: badgeRect ? Math.round(badgeRect.right) : null,
      };
    });
    return { sideRight: Math.round(side.right), mainLeft: Math.round(main.left), buttons };
  });

  assert.ok(
    envGeometry.sideRight <= envGeometry.mainLeft - 16,
    `Sidebar right (${envGeometry.sideRight}) must keep gap before main column left (${envGeometry.mainLeft})`,
  );
  for (const b of envGeometry.buttons) {
    assert.ok(b.btnRight <= b.sideRight + 1, `Target button must not overflow sidebar: ${JSON.stringify(b)}`);
    if (b.badgeRight !== null) {
      assert.ok(b.badgeRight <= b.btnRight - 8, `Subproject badge must stay inside button padding: ${JSON.stringify(b)}`);
    }
  }
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '06b-workspace-env-long-names-light.png') });

  // Restore project names (`商城前端` & `商城后端`) for subsequent assertions
  await page.evaluate(async ([feId, beId]) => {
    const fe = await window.reiPanel.projects.get({ id: feId });
    const be = await window.reiPanel.projects.get({ id: beId });
    if (fe.ok) await window.reiPanel.projects.update({ id: feId, expectedRevision: fe.value.revision, changes: { name: '商城前端' } });
    if (be.ok) await window.reiPanel.projects.update({ id: beId, expectedRevision: be.value.revision, changes: { name: '商城后端' } });
  }, [seeded.feId, seeded.beId]);

  // 8. Switch to Docs module -> verify aggregated docs from both projects!
  await wsNav.getByRole('button', { name: '文档', exact: true }).click();
  await page.getByText('前端组件主题变量清单').waitFor();
  await page.getByText('商城前后端鉴权与错误码规范').waitFor();

  // 9. Switch to Dark Theme to verify HTTP, Database, Tables, Switcher Dialog, and Isolated Terminal in Dark Mode!
  await page.evaluate(() => {
    localStorage.setItem('reipanel.theme', 'dark');
    document.documentElement.dataset.theme = 'dark';
  });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });

  // HTTP module scoped to group (defaults to primary project 商城后端)
  await wsNav.getByRole('button', { name: '接口', exact: true }).click();
  const httpPicker = page.getByLabel('接口所属项目');
  await httpPicker.waitFor();
  assert.equal(await httpPicker.inputValue(), seeded.beId, 'HTTP defaults to primary project 商城后端');
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '07-workspace-http-dark.png') });

  // Database module scoped to group (shows 商城订单主库)
  await wsNav.getByRole('button', { name: '数据库', exact: true }).click();
  await page.getByRole('heading', { name: '商城全栈系统 · 数据库' }).waitFor();
  await page.getByRole('navigation', { name: '数据库连接' }).getByRole('button', { name: /商城订单主库/ }).waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '08-workspace-database-dark.png') });

  // Tables module scoped to group (shows 大促接口联调核对表)
  await wsNav.getByRole('button', { name: '表格', exact: true }).click();
  await page.getByRole('heading', { name: '大促接口联调核对表' }).waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '08b-workspace-tables-dark.png') });

  // 10. Terminal module isolation & directory quick launch!
  // Go to Overview -> click "打开终端" on 商城前端 directory card!
  await wsNav.getByRole('button', { name: '概览', exact: true }).click();
  const feDirCard = page.locator('.ws-dir-card').filter({ hasText: '商城前端' });
  await feDirCard.getByRole('button', { name: '打开终端' }).click();
  await page.locator('.terminal-page').waitFor({ state: 'visible' });
  await page.getByRole('tab', { name: /商城前端/ }).waitFor();
  // Ensure global marker is NOT visible in the group's isolated terminal tablist, and run a group marker!
  assert.equal(
    await page.getByRole('tablist', { name: '终端标签' }).getByRole('tab').count(),
    1,
    'Project group starts with its own isolated terminal tab',
  );
  await page.waitForTimeout(500);
  await page.keyboard.type('pwd && echo GROUP_FE_MARKER_99');
  await page.keyboard.press('Enter');
  await page.getByText('GROUP_FE_MARKER_99').first().waitFor();

  // Also test opening Backend directory tab from the quick-launch dropdown next to '+'!
  await page.getByLabel('新标签起始目录').selectOption('dir:1');
  await page.getByRole('tab', { name: /商城后端/ }).waitFor();
  assert.equal(
    await page.getByRole('tablist', { name: '终端标签' }).getByRole('tab').count(),
    2,
    'Project group now has 2 tabs (商城前端 + 商城后端)',
  );
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '09-workspace-terminal-isolated-dark.png') });

  // Open Workspace Switcher dialog from top of left rail and capture screenshot!
  await wsNav.getByRole('button', { name: /切换工作空间/ }).click();
  const switcherDlg = page.getByRole('dialog', { name: '选择项目工作空间' });
  await switcherDlg.waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '10-workspace-switcher-dialog-dark.png') });
  await switcherDlg.getByRole('button', { name: '关闭' }).click();
  await switcherDlg.waitFor({ state: 'hidden' });

  // Return to Feature Perspective -> Global Terminal -> verify GLOBAL_SCOPE_MARKER_77 is STILL ALIVE and isolated!
  await wsNav.getByRole('button', { name: '功能视角' }).click();
  await page.getByRole('button', { name: '终端', exact: true }).click();
  assert.equal(
    await page.getByRole('tablist', { name: '终端标签' }).getByRole('tab').count(),
    1,
    'Global terminal still has only its 1 global tab',
  );
  await page.getByText('GLOBAL_SCOPE_MARKER_77').first().waitFor();

  // Switch back to Project Perspective -> Terminal -> verify both 商城前端 & 商城后端 tabs stayed alive!
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '项目视角' }).click();
  assert.equal(
    await page.getByRole('tablist', { name: '终端标签' }).getByRole('tab').count(),
    2,
    'Project group terminal tabs stayed alive in background',
  );

  await page.getByRole('button', { name: '终端设置', exact: true }).click();
  await page.getByLabel('下次打开时恢复布局').check();
  await page.keyboard.press('Escape');
  await page.waitForFunction(async () => (await window.reiPanel.terminal.getWorkspace())?.visible);

  // Restore the saved terminal under the project perspective that owned it.
  await closeAppCleanly();

  await launchApp('dark');
  await page.getByRole('navigation', { name: '项目导航：商城全栈系统' }).waitFor();
  await checkNoCspViolations();

  const groupNav = page.getByRole('navigation', { name: '项目导航：商城全栈系统' });
  await page.getByRole('tab', { name: /商城后端/ }).waitFor();
  assert.equal(await page.getByRole('tablist', { name: '终端标签' }).getByRole('tab').count(), 2);

  async function switchGroup(name) {
    await page.getByRole('button', { name: /切换工作空间/ }).click();
    const dialog = page.getByRole('dialog', { name: '选择项目工作空间' });
    await dialog.getByRole('region', { name: '项目组列表' }).locator('.ws-switcher-main').filter({ hasText: name }).click();
    const nav = page.getByRole('navigation', { name: '项目导航：' + name });
    await nav.waitFor();
    return nav;
  }

  const frontendGroup = '商城前端维护';
  await page.evaluate(async ([projectId, name]) => {
    const res = await window.reiPanel.projectGroups.create({
      id: crypto.randomUUID(), projectIds: [projectId], primaryProjectId: projectId, name,
    });
    if (!res.ok) throw Error(JSON.stringify(res.error));
  }, [seeded.feId, frontendGroup]);
  const feNav = await switchGroup(frontendGroup);
  const firstTab = page.getByRole('tablist', { name: '终端标签' }).getByRole('tab').first();
  await firstTab.waitFor();
  const pane = (await firstTab.getAttribute('id')).slice('tab-'.length);
  await page.waitForFunction(async ({ pane, cwd }) => {
    return await window.reiPanel.terminal.workingDirectory(pane).catch(() => null) === cwd;
  }, { pane, cwd: await realpath(feDir) });
  assert.match(await firstTab.innerText(), /商城前端/);
  const activePane = page.locator('.terminal-pane[data-focused=true]:visible');
  await activePane.locator('.terminal-prompt-bar').filter({ hasText: 'mall-frontend' }).waitFor();
  const editor = activePane.getByRole('textbox', { name: '命令编辑器' });
  await editor.fill('pwd');
  await editor.press('Enter');
  await activePane.getByText('pwd', { exact: true }).first().waitFor();
  await page.screenshot({ path: path.join(shots, '11-switched-terminal-cwd.png') });

  await page.getByRole('button', { name: '终端工具', exact: true }).click();
  await page.getByRole('dialog', { name: '终端工具' }).getByRole('button', { name: 'SSH 主机', exact: true }).click();
  await page.getByRole('button', { name: '新增连接' }).click();
  await page.getByLabel('连接名称').fill('前端集成环境');
  await page.getByLabel('项目（可选）').selectOption(seeded.feId);
  await page.getByLabel('主机地址或 SSH 别名').fill('frontend.test');
  await page.getByRole('radio', { name: 'SSH 配置' }).check();
  await page.getByRole('button', { name: '保存连接' }).click();
  await page.getByRole('button', { name: '连接 前端集成环境' }).waitFor();
  await page.getByRole('button', { name: '关闭', exact: true }).last().click();
  assert.match(await page.getByLabel('新标签起始目录').innerText(), /前端集成环境/);

  // The source module wins over a target group's saved tab on direct group switches.
  await feNav.getByRole('button', { name: 'Git', exact: true }).click();
  await switchGroup('商城全栈系统');
  await page.getByRole('tablist', { name: '已登记仓库' }).waitFor();
  await groupNav.getByRole('button', { name: '任务', exact: true }).click();
  await page.getByRole('group', { name: '按子项目筛选' }).getByRole('button', { name: '商城前端', exact: true }).click();
  await groupNav.getByRole('button', { name: /切换工作空间/ }).click();
  await page.getByRole('button', { name: '编辑项目组 商城全栈系统' }).click();
  await page.locator('.ws-member-option').filter({ hasText: '商城前端' }).click();
  await page.getByRole('button', { name: '保存修改' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const quickAdd = page.getByLabel('添加任务');
  assert.match(await quickAdd.getAttribute('placeholder'), /商城后端/);
  const title = '移除前端后复核后端发布清单';
  await quickAdd.fill(title);
  await quickAdd.press('Enter');
  await page.getByText(title, { exact: true }).first().waitFor();
  const actualOwner = await page.evaluate(async ([projectId, title]) => {
    const result = await window.reiPanel.tasks.list({ status: 'open', view: { kind: 'project', projectId } });
    if (!result.ok) throw Error(JSON.stringify(result.error));
    return result.value.items.find(task => task.title === title)?.projectId;
  }, [seeded.beId, title]);
  assert.equal(actualOwner, seeded.beId);
  await page.screenshot({ path: path.join(shots, '12-task-after-member-removal.png') });

  // Force both original records beyond the first page of their live queries.
  await groupNav.getByRole('button', { name: '概览', exact: true }).click();
  await page.evaluate(async projectId => {
    for (let i = 0; i < 200; i++) {
      const project = await window.reiPanel.projects.create({ id: crypto.randomUUID(), name: '归档前审核 ' + i });
      const task = await window.reiPanel.tasks.create({ id: crypto.randomUUID(), projectId, listIds: [], title: '订单复核 ' + i });
      if (!project.ok || !task.ok) throw Error(JSON.stringify({ project, task }));
    }
  }, seeded.beId);
  await groupNav.getByRole('button', { name: '任务', exact: true }).click();
  await page.getByLabel('搜索任务').fill(title);
  await page.getByText(title, { exact: true }).waitFor();
  await groupNav.getByRole('button', { name: /切换工作空间/ }).click();
  const picker = page.getByRole('dialog', { name: '选择项目工作空间' });
  await picker.getByLabel('搜索项目组或项目名称').fill('商城前端');
  await picker.locator('.ws-switcher-name').filter({ hasText: /^商城前端$/ }).waitFor();
  await checkNoCspViolations();
  console.log('Project Workspace E2E smoke test passed. Screenshots saved to:', shots);
} finally {
  await closeAppCleanly();
  await rm(profile, { recursive: true, force: true });
  await rm(reposParent, { recursive: true, force: true });
}
