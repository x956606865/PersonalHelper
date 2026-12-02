import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

// Requires local PostgreSQL server tools on PATH. All DB writes use the disposable cluster's Unix socket.
const profile = await mkdtemp(path.join(tmpdir(), 'rei-record-ui-'));
const cluster = path.join(profile, 'pg');
const shots = path.resolve('.cache/table-database-record');
const socketDir = await mkdtemp('/tmp/rei-record-pg-');
const env = { ...process.env, LC_ALL: 'C' };
delete env.ELECTRON_RUN_AS_NODE;
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));
const sql = input => execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', socketDir, '-p', String(port), '-U', 'fixture_admin', 'postgres'], { input, env });
const password = randomUUID();
let started = false;
let app;
try {
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['tables','database']));
  execFileSync('initdb', ['-D', cluster, '-U', 'fixture_admin', '--encoding=UTF8', '--auth-local=trust', '--auth-host=scram-sha-256'], { env });
  execFileSync('pg_ctl', ['-D', cluster, '-l', path.join(profile, 'pg.log'), '-o', `-h 127.0.0.1 -p ${port} -k ${socketDir}`, '-w', 'start'], { env });
  started = true;
  sql(`create schema ops;
    create table ops.deliveries (team text, code text, title text, status text, primary key (team,code));
    create table ops.inbox (title text);
    insert into ops.deliveries select 'A',lpad(n::text,3,'0'),'日常回归 '||n,'已归档' from generate_series(1,50) n;
    insert into ops.deliveries values ('B','001','十二月交付验收','待复核');
    create role fixture_reader login password '${password}';
    grant usage on schema ops to fixture_reader;
    grant select on all tables in schema ops to fixture_reader;`);
  app = await _electron.launch({ executablePath: path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`),
    args: ['--core-user-data=' + profile, '--use-mock-keychain'], env });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1320, 900));
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  const profileId = randomUUID();
  const button = (label, area = page) => area.getByRole('button', { name: label, exact: true });
  const shot = name => page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' });
  await button('表格').click();
  const ids = await page.evaluate(async () => {
    const result = await window.reiPanel.tables.create({name:'交付跟进', csvImport:{hasHeader:true,csvText:'事项,负责人\n核对发布记录,苏夏'}});
    if (!result.ok) throw Error(JSON.stringify(result.error));
    return {table:result.value.id,row:result.value.rows[0].id};
  });
  await page.getByRole('button', { name: /交付跟进/ }).first().click();
  const expand = button('展开 核对发布记录 详情');
  await expand.click();
  const section = page.getByRole('region', { name: '数据库记录', exact: true });
  const picker = page.getByRole('dialog', { name: '关联数据库记录' });
  await button('关联数据库记录', section).click();
  await picker.getByText(/暂无可用连接/).waitFor();
  await button('关闭', picker).click();
  await page.evaluate(async ({ id, port, password }) => {
    await window.reiPanel.database.request({kind:'save',profile:{id,name:'交付数据库',host:'127.0.0.1',port,database:'postgres',user:'fixture_reader',schema:'ops',tls:false},password});
  }, {id:profileId,port,password});
  await button('关联数据库记录', section).click();
  await picker.getByRole('combobox', {name:'数据表',exact:true}).selectOption({label:'ops.inbox'});
  await picker.getByText(/此表没有主键/).waitFor();
  await picker.getByRole('combobox', {name:'数据表',exact:true}).selectOption({label:'ops.deliveries'});
  await button('下一页', picker).click();
  await picker.getByText('十二月交付验收',{exact:true}).waitFor();
  await picker.getByRole('combobox', {name:'查找字段'}).selectOption('title');
  await picker.getByRole('searchbox', {name:'字段包含'}).fill('不存在的交付');
  await button('查找', picker).click();
  await picker.getByText('此页没有可读取的记录。').waitFor();
  assert.equal(await button('关联此记录', picker).isDisabled(), true);
  await picker.getByRole('searchbox', {name:'字段包含'}).fill('十二月');
  await picker.getByRole('searchbox', {name:'字段包含'}).press('Enter');
  await picker.getByText('十二月交付验收',{exact:true}).waitFor();
  await button('关联此记录', picker).focus();
  await shot('choose-record');
  await button('关联此记录', picker).click();
  const expected = {profileId, schema:'ops', table:'deliveries', keys:[{column:'team',value:'B'},{column:'code',value:'001'}]};
  const stored = () => page.evaluate(async ({table,row}) => (await window.reiPanel.tables.get(table)).value.rows.find(r=>r.id===row).databaseRecord, ids);
  await button('ops.deliveries', section).waitFor();
  await page.waitForFunction(async ({table,row}) => (await window.reiPanel.tables.get(table)).value.rows.find(r=>r.id===row).databaseRecord, ids);
  assert.deepEqual(await stored(), expected);
  await button('收起详情抽屉').click();
  await expand.click();
  await button('ops.deliveries', section).focus();
  await shot('linked-row');
  await button('ops.deliveries', section).click();
  const viewer = page.getByRole('dialog', {name:'查看数据库记录'});
  await viewer.getByText('待复核', {exact:true}).waitFor();
  sql("update ops.deliveries set status='验收通过' where team='B' and code='001'");
  await button('刷新记录',viewer).click();
  await viewer.getByText('验收通过',{exact:true}).waitFor();
  await shot('live-record');
  sql("delete from ops.deliveries where team='B' and code='001'");
  await button('刷新记录',viewer).click();
  await viewer.getByText(/未找到记录/).waitFor();
  await button('关闭',viewer).click();
  await button('解除关联',section).click();
  await button('关联数据库记录',section).waitFor();
  await button('撤销上一步').click();
  await button('ops.deliveries',section).waitFor();
  assert.deepEqual(await stored(), expected);
  assert.deepEqual(errors, []);
  console.log('Passed real PostgreSQL browse, composite key binding, live refresh, missing record, unlink and undo. ' + shots);
} catch (error) {
  if (app) console.error(await (await app.firstWindow()).getByRole('dialog').allInnerTexts());
  throw error;
} finally {
  try { await app?.close(); }
  finally {
    if (started) execFileSync('pg_ctl', ['-D',cluster,'-m','fast','-w','stop'], {env});
    await rm(socketDir, { recursive: true, force: true });
    await rm(profile, { recursive: true, force: true });
  }
}
