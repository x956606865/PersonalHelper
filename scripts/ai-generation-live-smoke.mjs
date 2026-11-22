// Opt-in: sends the fixed settings sample to each configured service using the packaged app.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';

if (!process.argv.includes('--live')) {
  console.error('Real model validation requires --live. For daily tests use npm run test:ai:packaged.');
  process.exit(2);
}
const output = path.resolve('.cache/ai-generation');
await mkdir(output, { recursive: true });
const executablePath = path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`);
const app = await _electron.launch({ executablePath, args: [] });
try {
  const page = await app.firstWindow();
  await page.getByRole('button', {name:'设置', exact:true}).click();
  await page.getByRole('button', {name:'AI 服务', exact:true}).click();
  await page.getByRole('heading', {name:'ChatGPT 账号'}).waitFor();
  for (const [kind, label] of [['chat','测试账号连接'], ['provider','测试连接']]) {
    const load = page.getByRole('button', {name:label, exact:true});
    if (!await load.count() || !await load.isEnabled()) { console.log(kind, 'unconfigured'); continue; }
    await load.click();
    const panel = page.locator('.ai-generation');
    await Promise.race([panel.waitFor(),page.getByRole('alert').waitFor().then(() => {throw new Error(kind + ' model list failed');})]);
    const start = panel.getByRole('button', {name:'用示例日志测试生成'});
    await start.click();
    await page.getByText('生成完成。', {exact:true}).waitFor({timeout:95000});
    assert.ok((await panel.locator('.ai-sample-answer').innerText()).trim());
    await panel.screenshot({path:path.join(output,kind+'-sample.png')});
    await start.click();
    await panel.locator('.ai-sample-answer').waitFor();
    await panel.getByRole('button', {name:'停止生成'}).click();
    await page.getByText('已停止生成。', {exact:true}).waitFor();
    console.log(kind, 'packaged live stream, completion and cancellation passed');
  }
} finally { await app.close(); }
