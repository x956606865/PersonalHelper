import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import electron from 'electron';
import {startRoutingFixture,verifyDatabaseRouting} from './project-agent-database-routing.mjs';
import { _electron } from 'playwright-core';

/** Run on the project details page with a newly bound, disposable directory. */
export async function verifyAgentFileDialog(page, { directory, projectId, connections, shots, setWindowSize }) {
  const file = path.join(directory, 'AGENTS.md');
  await assert.rejects(access(file), { code: 'ENOENT' });
  const open = async () => {
    await page.getByRole('button', { name: '注入项目 Agent', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '注入项目 Agent', exact: true });
    await dialog.getByRole('region', { name: '代码差异 AGENTS.md' }).waitFor();
    return dialog;
  };
  const cancel = async dialog => {
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
  };
  async function chooseTargets(dialog) {
    await dialog.getByRole('combobox', {name:'注入内容'}).selectOption('database');
    assert.equal(await dialog.getByRole('button', {name:'确认写入'}).isDisabled(), true);
    assert.equal(await dialog.getByRole('checkbox',{name:/inventory_qa/}).count(),0);
    for (const target of connections.slice(0,2)) await dialog.getByRole('checkbox',{name:new RegExp(target.name)}).check();
  }
  let dialog = await open();
  assert.match(await dialog.locator('.git-diff-scroll').innerText(), /search_documents/);
  await cancel(dialog);
  await assert.rejects(access(file), { code: 'ENOENT' });

  dialog = await open();
  await dialog.getByRole('button', { name: '启用项目 MCP' }).click();
  await dialog.getByRole('button', { name: '复制 MCP 配置' }).click();
  await page.getByText('已复制项目 MCP 配置', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '停用', exact: true }).click();
  await dialog.getByRole('button', { name: '启用项目 MCP' }).waitFor();
  await dialog.getByRole('button', { name: '确认写入' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const created = await readFile(file, 'utf8');
  assert.ok(created.includes('save_document'));
  assert.match(created, /双写项目资料.*INDEX\.md.*工作台/);
  assert.ok(created.includes('sourcePath'));
  assert.ok(!created.includes('rei-database'));
  const accessScope = operation => page.evaluate(op => window.reiPanel.database.request({kind:'agentAccess', operation:op}),operation);
  await accessScope({action:'start',profiles:connections.map(c => c.id)});
  await accessScope({action:'createCredential',name:'QA 客户端',profiles:[connections[0].id]});
  await accessScope({action:'createCredential',name:'开发与测试',profiles:connections.slice(0,2).map(c=>c.id)});
  const original = '# 仓库约定\n\n提交前运行项目测试。\n';
  await writeFile(file, original);
  dialog = await open();
  await chooseTargets(dialog);
  await dialog.locator('.git-diff-row.is-add').filter({ hasText: connections[1].id }).first().waitFor();
  assert.equal(await readFile(file, 'utf8'), original);
  const scope = dialog.getByRole('region',{name:'数据库凭据范围'});
  const picker = scope.getByLabel('核对数据库客户端凭据');
  await scope.getByText(/本项目外.*inventory_qa/).waitFor();
  assert.match(await scope.innerText(), /orders_prod/);
  await picker.selectOption({label:'QA 客户端'});
  await scope.getByText(/已勾选但不可申请.*orders_dev/).waitFor();
  assert.doesNotMatch(await scope.innerText(), /orders_prod|inventory_qa/);
  await picker.selectOption({label:'开发与测试'});
  await scope.getByText('规则与可申请范围一致').waitFor();
  await accessScope({action:'unshareDatabase',profile:connections[1].id});
  await scope.getByText(/已勾选但不可申请.*orders_dev/).waitFor();
  await accessScope({action:'shareDatabase',profile:connections[1].id});
  await scope.getByText('规则与可申请范围一致').waitFor();
  await picker.selectOption({label:'默认客户端'});
  await scope.getByText(/本项目外.*inventory_qa/).waitFor();
  if (shots) {
    await page.waitForFunction(() => !document.querySelector('.toast'));
    await page.screenshot({ path: path.join(shots, 'agent-injection.png') });
    {
      const dbLine = dialog.locator('.git-diff-row.is-add').filter({ hasText: connections[1].id }).first();
      await dbLine.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, 'agent-injection-database.png') });
      await dialog.locator('.git-diff-scroll').evaluate(el => { el.scrollTop = 0; });
    }
    if (setWindowSize) {
      await setWindowSize(960, 600);
      await page.waitForFunction(() => innerHeight === 600);
      const confirm = dialog.getByRole('button', { name: '确认写入' });
      await dialog.getByRole('button', { name: '取消' }).focus();
      await page.keyboard.press('Tab');
      assert.ok(await confirm.evaluate(el => document.activeElement === el));
      const box = await confirm.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 600,
        JSON.stringify(await dialog.evaluate(el => [innerHeight, ...[el,...el.children].map(item => {
          const b=item.getBoundingClientRect(); return [item.className,b.y,b.height,getComputedStyle(item).maxHeight];
        })])));
      await page.screenshot({ path: path.join(shots, 'agent-injection-narrow.png') });
      await setWindowSize(1280, 820);
    }
  }

  const edited = original + '\n## 他人补充\n使用项目内的测试数据。\n';
  await writeFile(file, edited);
  const confirm = dialog.getByRole('button', { name: '确认写入', exact: true });
  await confirm.click();
  await dialog.getByRole('alert').filter({ hasText: '刷新差异' }).waitFor();
  assert.equal(await readFile(file, 'utf8'), edited);
  await dialog.locator('.git-diff-row').filter({ hasText: '使用项目内的测试数据。' }).first().waitFor();
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  const saved = await readFile(file, 'utf8');
  assert.ok(saved.startsWith(edited));
  assert.ok(saved.includes(projectId));
  assert.ok(saved.includes('rei-database'));
  for (const target of connections.slice(0,2)) assert.ok(saved.includes(target.id));
  assert.ok(!saved.includes(connections[2].id));
  assert.ok(!saved.includes(connections[3].id));
  assert.equal(saved.split('reipanel:project-agent:start').length, 2);

  dialog = await open();
  for (const target of connections.slice(0,2)) assert.ok(await dialog.getByRole('checkbox',{name:new RegExp(target.name)}).isChecked());
  await dialog.getByText('当前项目规则已是最新。').waitFor();
  assert.ok(await confirm.isDisabled());
  if (shots) {
    await page.waitForFunction(() => !document.querySelector('.toast'));
    await page.screenshot({ path: path.join(shots, 'agent-injection-written.png') });
  }
  await dialog.getByRole('checkbox', {name:/订单 QA/}).uncheck();
  const diff = dialog.locator('.git-diff-row.is-del').filter({hasText:connections[0].id});
  await diff.first().waitFor();
  await cancel(dialog);
  assert.equal(await readFile(file,'utf8'),saved);
  await accessScope({action:'stop'});
}

async function verifySharedRules(page, directory, consumer, source) {
  await page.evaluate(async ({consumer,source}) => {
    const folder = await window.reiPanel.httpForProject(source).createFolder(null,'订单查询');
    const result = await window.reiPanel.projectGroups.create({id:crypto.randomUUID(),name:'商城交付',
      primaryProjectId:source,projectIds:[source,consumer],apiShares:[{sourceProjectId:source,
        consumerProjectId:consumer,folderIds:[folder.id]}]});
    if (!result.ok) throw Error(result.error.message);
  },{source,consumer});
  const open = page.getByRole('button',{name:'注入项目 Agent',exact:true});
  await open.click();
  const dialog = page.getByRole('dialog',{name:'注入项目 Agent'});
  const selector = dialog.getByRole('combobox',{name:'注入内容'});
  await selector.selectOption('documents');
  await dialog.getByText('库存服务 · 订单查询',{exact:true}).waitFor();
  const diff = dialog.getByRole('region',{name:'代码差异 AGENTS.md'});
  await diff.getByText(/search_shared_apis/).first().waitFor();
  await selector.focus();
  const evidence = path.resolve('docs/plans/assets/project-group-sharing');
  await mkdir(evidence,{recursive:true});
  await dialog.screenshot({path:path.join(evidence,'frontend-rules.png'),animations:'disabled'});
  await dialog.getByRole('button',{name:'确认写入'}).click();
  await dialog.waitFor({state:'hidden'});
  const rules = await readFile(path.join(directory,'AGENTS.md'),'utf8');
  assert.match(rules,/get_shared_api_document/);
  assert.ok(rules.includes(source));
  assert.doesNotMatch(rules,/save_project_api|request_script_run/);
  await open.click();
  await page.waitForFunction(() => document.querySelector('#agent-rules-scope')?.value === 'documents');
  await dialog.getByText('当前项目规则已是最新。').waitFor();
  assert.ok(await dialog.getByRole('button',{name:'确认写入'}).isDisabled());
  await dialog.getByRole('button',{name:'取消'}).click();
}

async function main() {
  const parent = await mkdtemp(path.join(tmpdir(), 'rei-agent-file-'));
  const directory = path.join(parent, '订单服务');
  const profile = path.join(parent, 'profile');
  const shots = path.resolve('docs/plans/assets/project-agent-multi-database');
  const packaged = process.argv.includes('--packaged');
  let app, fixture;
  try {
    await Promise.all([directory, profile, shots].map(folder => mkdir(folder, { recursive: true })));
    await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects']));
    if (process.argv.includes('--postgres')) fixture = await startRoutingFixture(parent);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({
      executablePath: packaged ? path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel') : electron,
      args: [...(packaged ? [] : ['.']), '--core-user-data=' + profile, '--use-mock-keychain'], env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const win = await app.browserWindow(page);
    const setWindowSize = (width, height) => win.evaluate((w, [x, y]) => w.setContentSize(x, y), [width, height]);
    await setWindowSize(1280, 820);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await app.evaluate(({ clipboard, dialog }, directory) => {
      let clipboardText = '';
      clipboard.writeText = value => { clipboardText = value; };
      clipboard.readText = () => clipboardText;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, directory);
    const { projectId, connections } = await page.evaluate(async ({port,password}) => {
      const api = window.reiPanel;
      const take = result => { if (!result.ok) throw Error(JSON.stringify(result.error)); return result.value; };
      const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '订单服务', category: 'study' }));
      const selection = take(await api.projectDirectory.choose({ projectId: project.id }));
      take(await api.projectDirectory.set({ id: project.id, expectedRevision: project.revision, selectionId: selection.selectionId }));
      const other = take(await api.projects.create({id:crypto.randomUUID(), name:'库存服务',category:'software'}));
      const connections = [];
      for (const [name, database, projectId] of [['订单 QA','orders_qa',project.id],['订单 Dev','orders_dev',project.id],
        ['订单生产','orders_prod',project.id],['订单 QA','inventory_qa',other.id]]) {
        const connection = {id:crypto.randomUUID(),name,database,projectId};
        await api.database.request({kind:'save',profile:{...connection,host:'127.0.0.1',port,user:'reviewer',tls:false,aiReadonlyAccount:true},
          password});
        connections.push(connection);
      }
      return { projectId: project.id, connections };
    }, {port:fixture?.port ?? 5432,password:fixture?.password});
    await page.locator('.rail').getByRole('button', { name: '项目', exact: true }).click();
    await page.locator('.project-card-head').filter({ hasText: '订单服务' }).click();
    await verifyAgentFileDialog(page, { directory, projectId, connections, shots, setWindowSize });
    const validClientConfig = await app.evaluate(({ clipboard }, projectId) => {
      const server = JSON.parse(clipboard.readText()).mcpServers['rei-project-' + projectId.replaceAll('-', '').slice(0, 12)];
      return server?.type === 'http' && server.url.startsWith('http://127.0.0.1:') && server.headers.Authorization.startsWith('Bearer ');
    }, projectId);
    assert.ok(validClientConfig);
    await assert.rejects(page.evaluate(({projectId,id}) => window.reiPanel.projectAgent.preview(projectId,{includeDatabase:true,connectionIds:[id]}),
      {projectId,id:connections[3].id}),/重新选择/);
    await verifySharedRules(page,directory,projectId,connections[3].projectId);
    if (fixture) {
      await page.evaluate(async ({projectId,connectionIds}) => {
        const agent = window.reiPanel.projectAgent, options = {includeDatabase:true,connectionIds};
        const preview = await agent.preview(projectId,options);
        await agent.apply(projectId,options,preview.hash);
      },{projectId,connectionIds:connections.slice(0,2).map(connection=>connection.id)});
      await verifyDatabaseRouting(page,app,directory,projectId,connections);
    }
    assert.deepEqual(errors, []);
    console.log('PASS project AGENTS.md injection, MCP controls, scope selection, stale preview and narrow/wide layouts:', shots);
  } finally {
    await app?.close();
    await fixture?.close();
    await rm(parent, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
