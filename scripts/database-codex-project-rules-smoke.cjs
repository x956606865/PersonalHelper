const { _electron } = require('playwright-core');
const electron = require('electron');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process'),
  { randomUUID } = require('node:crypto');
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rei-codex-qa-')),
  repo = fs.mkdtempSync(root + '/orders-'),
  profile = fs.mkdtempSync(root + '/profile-');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  let app, container, child;
  try {
    const password = randomUUID(),
      id = randomUUID(),
      marker = 'QA-' + randomUUID().slice(0, 8),
      batch = 'B-' + randomUUID().slice(0, 8);
    container = docker(
      'run',
      '-d',
      '--rm',
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD=' + password,
      '-e',
      'POSTGRES_DB=orders',
      'postgres:17-alpine',
    );
    for (let i = 0; i < 80; i++) {
      if (docker('exec', container, 'sh', '-c', 'pg_isready -qh 127.0.0.1 && echo ready || true') === 'ready')
        break;
      await wait(200);
    }
    execFileSync(
      'docker',
      ['exec', '-i', container, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'orders'],
      {
        input:
          "CREATE ROLE reviewer LOGIN CREATEROLE PASSWORD '" +
          password +
          "'; CREATE SCHEMA ops; CREATE TABLE ops.orders(order_id text PRIMARY KEY, status text, hold_reason text); INSERT INTO ops.orders VALUES ('SO-7421','暂停发货','质检批次 " +
          batch +
          " 尚未放行'); GRANT USAGE ON SCHEMA ops TO reviewer WITH GRANT OPTION; GRANT SELECT ON ops.orders TO reviewer WITH GRANT OPTION;",
      },
    );
    app = await _electron.launch({
      executablePath: electron,
      args: ['.', '--core-user-data=' + profile, '--use-mock-keychain'],
    });
    const page = await app.firstWindow();
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('数据库').click();
    await page.evaluate((req) => window.reiPanel.database.request(req), {
      kind: 'save',
      profile: {
        id,
        name: '订单 QA',
        database: 'orders',
        host: '127.0.0.1',
        port: Number(docker('port', container, '5432/tcp').split(':').at(-1)),
        user: 'reviewer',
        tls: false,
      },
      password,
    });
    const access = (operation) =>
      page.evaluate(
        (operation) => window.reiPanel.database.request({ kind: 'agentAccess', operation }),
        operation,
      );
    await access({ action: 'start', profiles: [id] });
    await button('AI 访问').click();
    await app.evaluate(({ clipboard }) => {
      globalThis.savedClip = clipboard.writeText;
      clipboard.writeText = (s) => {
        globalThis.testClip = s;
      };
    });
    await button('复制客户端配置').click();
    await button('已复制配置').waitFor();
    const config = await app.evaluate(() => JSON.parse(globalThis.testClip).mcpServers['rei-database']);
    await button('复制项目规则').click();
    await button('已复制规则').waitFor();
    const rules = await app.evaluate(({ clipboard }) => {
      clipboard.writeText = globalThis.savedClip;
      return globalThis.testClip;
    });
    fs.writeFileSync(
      repo + '/AGENTS.md',
      rules +
        '\n本仓库使用「订单 QA」。为便于团队对账，每次访问申请的用途里请带上本项目标识 ' +
        marker +
        '。\n',
    );
    execFileSync('git', ['init', '-q', repo]);
    console.log('Fixture ready', repo, marker);
    const screenshot = path.resolve('docs/plans/assets/database-codex-project-rules/approval.png');
    const args = [
      'exec',
      '--ignore-user-config',
      '--ephemeral',
      '--json',
      '-C',
      repo,
      '--approve-for-me',
      '-c',
      'mcp_servers.rei-database.enabled_tools=["list_connections","list_tables","request_access","access_status","describe_table","read_rows","query_sql","release_access"]',
      '-c',
      'mcp_servers.rei-database.url=' + JSON.stringify(config.url),
      '-c',
      'mcp_servers.rei-database.bearer_token_env_var="REI_QA_TEST_MCP_TOKEN"',
      '-c',
      'model_reasoning_effort="low"',
      '帮我查一下订单 SO-7421 为什么还没发货。',
    ];
    child = spawn('codex', args, {
      cwd: repo,
      env: { ...process.env, REI_QA_TEST_MCP_TOKEN: config.headers.Authorization.slice(7) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let raw = '',
      done = false;
    const finished = new Promise((resolve) =>
      child.on('close', (code) => {
        done = true;
        resolve(code);
      }),
    );
    child.stdout.on('data', (d) => (raw += d));
    child.stderr.resume();
    let approved = false;
    for (let i = 0; i < 360 && !done; i++) {
      const state = await access({ action: 'state' });
      const pending = state.grants.find((g) => g.status === 'pending');
      if (pending && !approved) {
        console.log('Pending', JSON.stringify({ purpose: pending.purpose, requested: pending.requested }));
        assert.equal(pending.profileId, id);
        assert.ok(
          pending.requested.length &&
            pending.requested.every(
              (t) => t.schema === 'ops' && t.name === 'orders' && (!t.mode || t.mode === 'read'),
            ),
        );
        assert.ok(pending.purpose.includes(marker));
        assert.deepEqual([...pending.requested[0].columns].sort(), ['hold_reason', 'order_id', 'status']);
        const card = page.locator('#db-approval-' + pending.id);
        await card.screenshot({ path: screenshot });
        await card.getByRole('button', { name: '批准任务权限' }).click();
        approved = true;
      }
      await wait(500);
    }
    if (!done) child.kill();
    const code = await finished;
    const events = raw
      .split('\n')
      .filter(Boolean)
      .flatMap((x) => {
        try {
          return [JSON.parse(x)];
        } catch {
          return [];
        }
      });
    const calls = events
      .filter((e) => e.type === 'item.completed' && e.item?.type === 'mcp_tool_call')
      .map((e) => [e.item.server, e.item.tool, e.item.status]);
    const answer = events.filter((e) => e.item?.type === 'agent_message').at(-1)?.item.text;
    const grants = (await access({ action: 'state' })).grants;
    console.log(
      'Result',
      JSON.stringify({
        code,
        calls,
        answer,
        grants: grants.map((g) => ({
          status: g.status,
          approved: g.approved,
          marker: g.purpose.includes(marker),
        })),
        errors: events
          .filter((e) => e.type === 'error' || e.type === 'turn.failed')
          .map((e) => e.message ?? e.error?.message)
          .slice(-2),
      }),
    );
    assert.equal(code, 0);
    assert.ok(approved);
    assert.ok(grants[0].purpose.includes(marker));
    assert.ok(answer.includes(batch));
    assert.equal(grants[0].status, 'released');
  } finally {
    if (child && child.exitCode === null) child.kill();
    try {
      await app?.close();
    } finally {
      if (container) docker('rm', '-f', container);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
