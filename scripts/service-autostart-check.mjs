import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import electron from 'electron';

// The local SSH fixture image is built from scripts/fixtures/ssh-zsh/Dockerfile.
const root = await mkdtemp(path.join(os.tmpdir(), 'rei-autostart-'));
const profile = path.join(root, 'profile'), project = path.join(root, '开发服务');
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/service-autostart');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const env = { ...process.env, ZDOTDIR: root };
delete env.ELECTRON_RUN_AS_NODE;
let app, page, container, reserved;
async function launch() {
  app = await _electron.launch({ executablePath: electron, args: ['.', '--core-user-data=' + profile, '--use-mock-keychain'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1160, 780));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.waitForFunction(() => !!window.reiPanel?.services);
}
async function close() {
  if (!app) return;
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
  await app.close();
  app = undefined;
}
async function until(read) {
  const end = Date.now() + 20000;
  let last;
  while (Date.now() < end) {
    try { if (await read()) return; } catch (error) { last = error; }
    await delay(150);
  }
  throw new Error('Startup condition timed out', { cause: last });
}
function forwarded(port) {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    const done = ok => { socket.destroy(); resolve(ok); };
    socket.setTimeout(1200, () => done(false));
    socket.once('error', () => done(false));
    socket.once('data', data => done(data.toString().startsWith('SSH-2.0-')));
  });
}
async function listen() {
  const server = net.createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}
try {
  await Promise.all([project, profile, shots].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(profile, 'navigation.json'), '["today","projects"]');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(project, 'key')]);
  container = docker('run', '--rm', '-d', '-p', '127.0.0.1::22', 'reipanel-ssh-smoke:local', 'sh', '-ec',
    'ssh-keygen -A; exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o AllowTcpForwarding=local -o PermitOpen=127.0.0.1:22');
  const sshPort = docker('port', container, '22/tcp').split(':').at(-1);
  docker('cp', path.join(project, 'key.pub'), container + ':/home/tester/.ssh/authorized_keys');
  docker('exec', container, 'chown', 'tester:tester', '/home/tester/.ssh/authorized_keys');
  const hostKey = docker('exec', container, 'sh', '-ec', 'for i in $(seq 1 100); do test -s /etc/ssh/ssh_host_ed25519_key.pub && break; sleep .1; done; cat /etc/ssh/ssh_host_ed25519_key.pub');
  await writeFile(path.join(project, 'known_hosts'), '[127.0.0.1]:' + sshPort + ' ' + hostKey + '\n');
  await writeFile(path.join(project, 'ssh_config'), [
    'Host dev-gateway', ' HostName 127.0.0.1', ' User tester', ' Port ' + sshPort, ' IdentityFile "' + project + '/key"',
    ' IdentitiesOnly yes', ' StrictHostKeyChecking yes', ' UserKnownHostsFile "' + project + '/known_hosts"', '',
  ].join('\n'));
  reserved = await listen();
  const free = await listen(), localPort = free.address().port;
  await new Promise(resolve => free.close(resolve));

  await launch();
  await app.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] }); }, project);
  const directoryButton = () => page.getByRole('button', { name: '后台服务', exact: true });
  await directoryButton().click();
  await page.getByRole('button', {name:'新建服务',exact:true}).first().click();
  const standalone = page.getByRole('dialog', {name:'新建服务'});
  assert.equal(await standalone.getByLabel('关联项目').inputValue(), '');
  await standalone.getByLabel('名称', {exact:true}).fill('手动同步');
  await standalone.getByRole('button', {name:'选择目录'}).click();
  await standalone.getByLabel('启动命令', {exact:true}).fill('touch unwanted');
  await standalone.getByRole('button', {name:'创建',exact:true}).click();
  await standalone.waitFor({state:'hidden'});
  const ids = await page.evaluate(async occupied => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
    const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '开发环境', category: 'software' }));
    const selection = take(await api.projectDirectory.choose({ projectId: project.id }));
    take(await api.projectDirectory.set({ id: project.id, expectedRevision: project.revision, selectionId: selection.selectionId }));
    const add = async (name, config) => take(await api.services.create({ id: crypto.randomUUID(), projectId: null, linkedProjectId: project.id, name,
      directorySelectionId: null, stopCommand: null, actions: [], ports: [], ...config }));
    await add('本地索引', { kind: 'background', autoStart: true, startCommand: 'echo start >> starts.log && touch index.running && echo "本地索引已就绪"',
      statusCommand: 'test -f index.running', stopCommand: 'unlink index.running' });
    await add('开发代理', { autoStart: true, startCommand: 'touch duplicate', ports: [occupied] });
    const preset = 'ssh -NTv -o BatchMode=yes -o ExitOnForwardFailure=yes -L 127.0.0.1:15432:127.0.0.1:5432 tester@dev-gateway';
    await add('旧模板隧道', {startCommand:preset, ports:[15432]});
    await add('手写隧道脚本', {startCommand:preset + ' -v', ports:[15432]});
    await add('项目开发服务', { projectId: project.id, linkedProjectId: null, startCommand: 'echo project' });
    return { projectId: project.id };
  }, reserved.address().port);

  await page.getByRole('button',{name:/本地索引/}).waitFor();
  assert.equal(await page.getByRole('button',{name:/项目开发服务/}).count(), 0);
  await page.getByRole('button', { name: '新建服务', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建服务' });
  await dialog.getByLabel('关联项目').selectOption(ids.projectId);
  await dialog.getByLabel('名称', { exact: true }).fill('开发环境 SSH 隧道');
  await dialog.getByLabel('随软件启动').check();
  await dialog.getByRole('button', { name: 'SSH 隧道', exact:true }).click();
  for (const label of ['前台', '后台', '启动命令', '停止命令（可选）', '端口（可选）', '运行目录', 'package.json 脚本'])
    assert.equal(await dialog.getByText(label, {exact:true}).count(), 0);
  await dialog.getByLabel('关联项目').selectOption('');
  await dialog.getByLabel('SSH 主机', { exact:true }).fill('dev-gateway');
  await dialog.getByLabel('SSH 端口', {exact:true}).fill(sshPort);
  await dialog.getByLabel('用户名', {exact:true}).fill('tester');
  await dialog.getByLabel('本地转发端口', {exact:true}).fill('65536');
  await dialog.getByLabel('目标端口', {exact:true}).fill('22');
  await dialog.getByRole('button', {name:'创建',exact:true}).click();
  await dialog.getByText('本地转发端口需要填写 1 至 65535 的整数。').waitFor();
  await dialog.getByLabel('本地转发端口', {exact:true}).fill(String(localPort));
  await dialog.getByRole('button', { name: '脚本服务' }).click();
  await dialog.getByRole('button', { name: 'SSH 隧道', exact:true }).click();
  assert.equal(await dialog.getByLabel('SSH 主机',{exact:true}).inputValue(), 'dev-gateway');
  await dialog.screenshot({ path: path.join(shots, 'ssh-template.png'), animations: 'disabled' });
  await dialog.getByLabel('认证方式').selectOption('key');
  await dialog.getByRole('button', {name:'创建',exact:true}).click();
  await dialog.getByText('请选择私钥文件，或填写文件的绝对路径。').waitFor();
  await dialog.getByLabel('私钥文件',{exact:true}).fill(path.join(project,'key'));
  await dialog.getByText('自定义 SSH 配置文件',{exact:true}).click();
  await dialog.getByLabel('SSH 配置文件',{exact:true}).fill(path.join(project,'ssh_config'));
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await close();

  await launch();
  await until(async () => (await readFile(path.join(project, 'starts.log'), 'utf8')) === 'start\n');
  await until(() => forwarded(localPort));
  await directoryButton().click();
  const service = name => page.getByRole('complementary', { name: '本地服务列表' }).getByRole('button', { name: new RegExp(name) });
  await service('本地索引').click();
  await page.locator('.log-view').getByText('本地索引已就绪', { exact: true }).waitFor();
  await page.getByText('本次已自动执行启动命令。', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(shots, 'services.png'), animations: 'disabled' });
  await service('开发代理').click();
  await page.getByText('启动检查发现端口已在监听，已跳过启动。').waitFor();
  await service('开发环境 SSH 隧道').click();
  await page.locator('.log-view').getByText(/Local forwarding listening on/).first().waitFor();
  const tunnelRuntime = () => page.evaluate(async () => {
    const api = window.reiPanel.services;
    const tunnel = (await api.list({projectId:null})).value.find(d => d.name === '开发环境 SSH 隧道');
    return (await api.getRuntime({projectId:null})).value.find(r => r.serviceId === tunnel.id);
  });
  const firstPid = (await tunnelRuntime()).run.pid;
  process.kill(firstPid, 'SIGTERM');
  await until(async () => {
    const {run} = await tunnelRuntime();
    return run.state === 'running' && run.pid !== firstPid && await forwarded(localPort);
  });
  await page.getByRole('button', {name:'停止',exact:true}).click();
  await service('开发环境 SSH 隧道').getByText(/已停止/).waitFor();
  await service('开发环境 SSH 隧道').click();
  await page.getByRole('button', {name:'编辑服务'}).click();
  const edit = page.getByRole('dialog', { name:'编辑服务' });
  assert.equal(await edit.getByLabel('SSH 主机',{exact:true}).inputValue(),'dev-gateway');
  assert.equal(await edit.getByLabel('认证方式').inputValue(),'key');
  assert.equal(await edit.getByLabel('SSH 配置文件',{exact:true}).inputValue(),path.join(project,'ssh_config'));
  assert.equal(await edit.getByLabel('私钥文件',{exact:true}).inputValue(),path.join(project,'key'));
  assert.equal(await edit.getByLabel('SSH 端口',{exact:true}).inputValue(),sshPort);
  const newSocket = await listen(), secondPort = newSocket.address().port;
  await new Promise(resolve=>newSocket.close(resolve));
  await edit.getByLabel('本地转发端口',{exact:true}).fill(String(secondPort));
  await edit.getByLabel('认证方式').selectOption('config');
  await edit.getByLabel('随软件启动').uncheck();
  await edit.getByRole('button', {name:'保存',exact:true}).click();
  await edit.waitFor({state:'hidden'});
  const updated = await page.evaluate(async () => (await window.reiPanel.services.list({projectId:null})).value.find(s=>s.name==='开发环境 SSH 隧道'));
  assert.deepEqual(updated.ports,[secondPort]);
  assert.equal(updated.tunnel.localPort,secondPort);
  await page.getByRole('button',{name:'启动',exact:true}).click();
  await until(() => forwarded(secondPort));
  await page.getByRole('button',{name:'停止',exact:true}).click();
  await service('开发环境 SSH 隧道').getByText(/已停止/).waitFor();
  await close();

  await launch();
  await directoryButton().click();
  await service('本地索引').click();
  await page.getByText('启动检查发现服务已在运行，已跳过启动。').waitFor();
  assert.equal(await readFile(path.join(project,'starts.log'),'utf8'), 'start\n');
  for (const file of ['unwanted','duplicate']) await assert.rejects(readFile(path.join(project,file)), {code:'ENOENT'});
  const states = await page.evaluate(async () => (await window.reiPanel.services.getRuntime({projectId:null})).value);
  const scoped = await page.evaluate(async projectId => (await window.reiPanel.services.list({projectId})).value.map(s=>s.name), ids.projectId);
  assert.deepEqual(scoped, ['项目开发服务']);
  await page.getByRole('button',{name:'编辑服务'}).click();
  const relink = page.getByRole('dialog',{name:'编辑服务'});
  await relink.getByLabel('关联项目').selectOption('');
  await relink.getByRole('button',{name:'保存',exact:true}).click();
  await relink.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(async () => (await window.reiPanel.services.list({projectId:null})).value.find(s=>s.name==='本地索引').linkedProjectId ?? null), null);
  assert.equal(states.filter(s => s.startupMessage).length, 2);
  for (const [name, legacy] of [['旧模板隧道',true],['手写隧道脚本',false]]) {
    await service(name).click();
    await page.getByRole('button',{name:'编辑服务'}).click();
    const form = page.getByRole('dialog',{name:'编辑服务'});
    if (legacy) {
      assert.equal(await form.getByLabel('SSH 主机',{exact:true}).inputValue(),'dev-gateway');
      assert.equal(await form.getByLabel('用户名',{exact:true}).inputValue(),'tester');
      assert.equal(await form.getByLabel('本地转发端口',{exact:true}).inputValue(),'15432');
      await form.getByRole('button',{name:'保存',exact:true}).click();
    } else {
      assert.match(await form.getByLabel('启动命令',{exact:true}).inputValue(), / -v$/);
      await form.getByRole('button',{name:'取消',exact:true}).click();
    }
    await form.waitFor({state:'hidden'});
  }
  console.log('Verified old presets, custom scripts, changing the forwarded port, both authentication modes, cold start, live SSH forwarding, log output, occupied port, opt-out and no duplicate daemon start.');
} finally {
  await close();
  reserved?.close();
  if (container) docker('stop', '-t', '1', container);
  await rm(root, { recursive: true, force: true });
}
