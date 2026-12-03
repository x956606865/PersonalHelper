// Both ReiPanel MCP endpoints use stateless HTTP POST requests with JSON responses.
const {readFile, realpath} = require('node:fs/promises');
const path = require('node:path');
const {createInterface} = require('node:readline');

async function start() {
  const binding = JSON.parse(await readFile(process.argv[2], 'utf8'));
  const workspace = process.env.REI_MCP_WORKSPACE;
  const cwd = await realpath(workspace && path.isAbsolute(workspace) ? workspace : process.cwd());
  const relative = path.relative(binding.repository, cwd);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('请从绑定的项目仓库启动该连接。');
  }
  // Codex merges trusted ancestor configs. A nested ReiPanel project owns its own MCP scope.
  if (binding.client === 'codex') {
    for (let directory = cwd; directory !== binding.repository; directory = path.dirname(directory)) {
      let config;
      try { config = await readFile(path.join(directory,'.codex','config.toml'),'utf8'); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (/^# ReiPanel MCP (?:rei-project-[0-9a-f]{12}|rei-database) begin\r?$/m.test(config)) {
        throw new Error('当前子目录已接入自己的项目 MCP。');
      }
    }
  }
  const url = new URL(binding.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/mcp') throw new Error('工作台服务地址无效。');
  let version;
  const lines = createInterface({input:process.stdin, crlfDelay:Infinity});
  async function relay(line) {
    let message;
    try {
      message = JSON.parse(line);
      const response = await fetch(url, {method:'POST', redirect:'error', headers:{
        Authorization: binding.headers.Authorization,
        'Content-Type':'application/json', Accept:'application/json, text/event-stream',
        ...(version && {'Mcp-Protocol-Version':version}),
      }, body:line});
      if (!response.ok) throw new Error('工作台拒绝访问或服务已停用 (' + response.status + ')。');
      if (response.status === 202 || response.status === 204) return;
      const reply = await response.json();
      if (message.method === 'initialize') version = reply.result?.protocolVersion;
      process.stdout.write(JSON.stringify(reply)+'\n');
    } catch (error) {
      if (message && 'id' in message) process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,
        error:{code:-32000,message:'无法访问本机工作台 MCP，请检查服务和凭据。'}})+'\n');
    }
  }
  lines.on('line', line => { if (line.trim()) void relay(line); });
}
start().catch(error=>{console.error(error.message);process.exitCode=1;});
