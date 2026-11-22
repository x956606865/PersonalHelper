import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {emitKeypressEvents, createInterface} from 'node:readline';
import {stdin, stdout} from 'node:process';

if (!stdin.isTTY || !stdout.isTTY) throw new Error('This wizard requires a terminal.');
appendFileSync(process.env.REI_WIZARD_STARTS, process.pid + '\n');
const templates = ['JavaScript', 'TypeScript'];
let selected = 0;
function draw() {
  stdout.write('\r\x1b[2K' + templates.map((t,i) => i === selected ? '❯ ' + t : '  ' + t).join('    '));
}
function cancel() {
  stdout.write('\r\n已取消\r\n');
  process.exit(130);
}
stdout.write('创建本地项目\r\n选择模板（↑↓ 选择，回车确认）\r\n');
emitKeypressEvents(stdin);
stdin.setRawMode(true);
stdin.resume();
draw();
await new Promise(resolve => {
  function choose(_, key) {
    if (key?.ctrl && key.name === 'c') cancel();
    if (key?.name === 'up' || key?.name === 'down') { selected = 1 - selected; draw(); }
    if (key?.name === 'return') { stdin.off('keypress', choose); resolve(); }
  }
  stdin.on('keypress', choose);
});
stdin.setRawMode(false);
stdout.write('\r\n');
const form = createInterface({input:stdin, output:stdout});
form.on('SIGINT', cancel);
const name = await new Promise(resolve => form.question('项目名称：',resolve));
form.close();
if (!/^[a-z][a-z0-9-]+$/.test(name)) throw new Error('Invalid project name');
mkdirSync(name);
writeFileSync(name + '/package.json', JSON.stringify({name,template:templates[selected],buildId:randomUUID()},null,2) + '\n');
writeFileSync(name + (selected ? '/index.ts' : '/index.js'), 'console.log("Hello");\n');
stdout.write('已创建 ' + name + '\n');
