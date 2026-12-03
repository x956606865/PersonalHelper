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
const shots = path.resolve('docs/plans/assets/service-autostart');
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
  const ids = await page.evaluate(async occupied => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
    const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '开发环境', category: 'software' }));
    const selection = take(await api.projectDirectory.choose({ projectId: project.id }));
    take(await api.projectDirectory.set({ id: project.id, expectedRevision: project.revision, selectionId: selection.selectionId }));
    const add = async (name, config) => take(await api.services.create({ id: crypto.randomUUID(), projectId: project.id, name,
      directorySelectionId: null, stopCommand: null, actions: [], ports: [], ...config }));
    await add('本地索引', { kind: 'background', autoStart: true, startCommand: 'echo start >> starts.log && touch index.running && echo "本地索引已就绪"',
      statusCommand: 'test -f index.running', stopCommand: 'unlink index.running' });
    await add('开发代理', { autoStart: true, startCommand: 'touch duplicate', ports: [occupied] });
    await add('手动同步', { startCommand: 'touch unwanted' });
    return { projectId: project.id };
  }, reserved.address().port);

  const directoryButton = () => page.getByRole('button', { name: '后台服务', exact: true });
  await directoryButton().click();
  await page.getByRole('button', { name: '新建服务', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: '新建服务' });
  await dialog.getByLabel('名称', { exact: true }).fill('开发环境 SSH 隧道');
  await dialog.getByLabel('随软件启动').check();
  await dialog.getByRole('button', { name: 'SSH 隧道模板' }).click();
  await dialog.getByLabel('SSH 主机').fill('dev-gateway');
  await dialog.getByLabel('本地端口').fill(String(localPort));
  await dialog.getByLabel('目标端口').fill('22');
  await dialog.getByRole('button', { name: '填入命令和端口' }).focus();
  await page.screenshot({ path: path.join(shots, 'ssh-template.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '填入命令和端口' }).click();
  const commandBox = dialog.getByLabel('启动命令', { exact: true });
  const command = await commandBox.inputValue();
  assert.match(command, new RegExp('127.0.0.1:' + localPort + ':127.0.0.1:22 dev-gateway$'));
  // Point OpenSSH at the disposable client's keys and pinned host key.
  await commandBox.fill(command.replace('ssh ', 'ssh -F ssh_config '));
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await close();

  await launch();
  await until(async () => (await readFile(path.join(project, 'starts.log'), 'utf8')) === 'start\n');
  await until(() => new Promise(resolve => {
    const socket = net.connect(localPort, '127.0.0.1');
    const done = ok => { socket.destroy(); resolve(ok); };
    socket.setTimeout(1200, () => done(false));
    socket.once('error', () => done(false));
    socket.once('data', data => done(data.toString().startsWith('SSH-2.0-')));
  }));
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
  await page.getByRole('button', {name:'停止',exact:true}).click();
  await service('开发环境 SSH 隧道').getByText(/已停止/).waitFor();
  await service('开发环境 SSH 隧道').click();
  await page.getByRole('button', {name:'编辑服务'}).click();
  const edit = page.getByRole('dialog', { name:'编辑服务' });
  await edit.getByLabel('随软件启动').uncheck();
  await edit.getByRole('button', {name:'保存',exact:true}).click();
  await edit.waitFor({state:'hidden'});
  await close();

  await launch();
  await directoryButton().click();
  await service('本地索引').click();
  await page.getByText('启动检查发现服务已在运行，已跳过启动。').waitFor();
  assert.equal(await readFile(path.join(project,'starts.log'),'utf8'), 'start\n');
  for (const file of ['unwanted','duplicate']) await assert.rejects(readFile(path.join(project,file)), {code:'ENOENT'});
  const states = await page.evaluate(async projectId => (await window.reiPanel.services.getRuntime({projectId})).value, ids.projectId);
  assert.equal(states.filter(s => s.startupMessage).length, 2);
  console.log('Verified cold start, live SSH forwarding, log output, occupied port, opt-out and no duplicate daemon start.');
} finally {
  await close();
  reserved?.close();
  if (container) docker('stop', '-t', '1', container);
  await rm(root, { recursive: true, force: true });
}
