import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electron from 'electron';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(os.tmpdir(),'rei-project-rules-'));
const shots='docs/plans/assets/database-project-rules';
let app;
try{
  app=await _electron.launch({executablePath:electron,args:['.','--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('数据库').click();
  await button('AI 访问').click();
  await button('启用 MCP').click();
  await button('复制客户端配置').focus();
  await page.keyboard.press('Tab');
  assert.equal(await button('复制项目规则').evaluate(el=>el===document.activeElement),true);
  await mkdir(shots,{recursive:true});
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  await dialog.screenshot({path:path.join(shots,'project-rules.png')});
  await page.keyboard.press('Enter');
  await button('已复制规则').waitFor();
  const rules=await app.evaluate(({clipboard})=>clipboard.readText());
  assert.ok(rules.startsWith('## 业务数据库访问\n\n'));
  assert.equal(rules.split('\n').filter(line=>line.startsWith('- ')).length,5);
  for(const phrase of ['`rei-database`','先请用户选择','默认只读','等待工作台审批','`.env`','被拒后停止','`release_access`'])assert.ok(rules.includes(phrase),phrase);
  assert.doesNotMatch(rules,/Bearer|postgres(?:ql)?:\/\/|https?:\/\/|mcpServers|\x60{3}/i);
  console.log('PASS: keyboard focus, Markdown clipboard content and copy feedback.');
}finally{
  await app?.close();
  await rm(profile,{recursive:true,force:true});
}
