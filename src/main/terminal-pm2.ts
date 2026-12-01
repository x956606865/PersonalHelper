import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import {
  pm2Channels,
  pm2RequestSchema,
  type Pm2Channel,
  type Pm2LogTarget,
  type Pm2Process,
  type Pm2Request,
  type Pm2View,
} from '../contracts/terminal-pm2';
import { localToolEnvironment } from './terminal-agent-tools';
import type { RemoteShell } from './terminal-remote-shell';
import { softwarePath } from './terminal-software';

const framePrefix = '\x02REI_PM2\t';

// Executed inside the persistent Node bridge on the target host (local Mac or remote SSH).
// Holds a live rpc.sock connection via require('pm2').custom and reads log tails directly from disk,
// eliminating repeated SSH channel creation, .bashrc/nvm sourcing, and heavy PM2 CLI cold starts.
const pm2BridgeNodeScript = String.raw`
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { execFile } = require('node:child_process');

const pm2Bin = process.argv[1];
const PREFIX = '\x02REI_PM2\t';
const writeFrame = obj => process.stdout.write(PREFIX + JSON.stringify(obj) + '\n');

let PM2Custom = null;
try {
  const realBin = fs.realpathSync(pm2Bin);
  for (const rel of ['..', '../..']) {
    const dir = path.resolve(path.dirname(realBin), rel);
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath) && JSON.parse(fs.readFileSync(pkgPath, 'utf8')).name === 'pm2') {
      const mod = require(dir);
      if (mod && typeof mod.custom === 'function') {
        PM2Custom = mod.custom;
        break;
      }
    }
  }
} catch {}

let active = null;
function closeActive() {
  if (!active) return;
  const prev = active;
  active = null;
  try { prev.client.disconnect(() => {}); } catch {}
}

function resolveHome(explicitHome) {
  const raw = explicitHome || process.env.PM2_HOME || path.join(os.homedir(), '.pm2');
  return path.resolve(raw);
}

function checkDaemonPid(home) {
  try {
    const raw = fs.readFileSync(path.join(home, 'pm2.pid'), 'utf8').trim();
    if (!/^[1-9]\d*$/.test(raw)) return 0;
    const pid = Number(raw);
    const st = fs.statSync(path.join(home, 'rpc.sock'));
    if (!st.isSocket()) return 0;
    process.kill(pid, 0);
    return pid;
  } catch {
    return 0;
  }
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label + ' 超时。')), ms);
    promise.then(
      val => { clearTimeout(t); resolve(val); },
      err => { clearTimeout(t); reject(err); }
    );
  });
}

async function getClient(home, pid) {
  if (active && active.home === home && active.pid === pid) return active.client;
  closeActive();
  const client = new PM2Custom({ pm2_home: home });
  await withTimeout(
    new Promise((resolve, reject) => client.connect(err => (err ? reject(err) : resolve()))),
    15000,
    '连接 PM2 守护进程'
  );
  active = { home, pid, client };
  return client;
}

function rpcList(client) {
  return withTimeout(
    new Promise((resolve, reject) => client.list((err, list) => (err ? reject(err) : resolve(list || [])))),
    15000,
    '读取 PM2 进程列表'
  );
}

function rpcAction(client, verb, id) {
  return withTimeout(
    new Promise((resolve, reject) => client[verb](id, err => (err ? reject(err) : resolve()))),
    20000,
    'PM2 ' + verb
  );
}

function execPm2Cli(home, args) {
  return new Promise((resolve, reject) => {
    execFile(
      pm2Bin,
      args,
      { env: { ...process.env, PM2_HOME: home, NO_COLOR: '1' }, timeout: 25000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message || '').trim().slice(0, 300) || ('PM2 ' + args[0] + ' 失败。')));
        else resolve(stdout);
      }
    );
  });
}

function readTailLines(filePath, maxLines) {
  if (!filePath) return [];
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size <= 0) return [];
    const chunk = Math.min(size, 65536);
    const offset = size - chunk;
    const buf = Buffer.allocUnsafe(chunk);
    const bytes = fs.readSync(fd, buf, 0, chunk, offset);
    const text = buf.subarray(0, bytes).toString('utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
    if (!text) return [];
    const lines = text.split('\n');
    if (offset > 0 && lines.length > 1) lines.shift();
    return lines.slice(-maxLines);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

function isSameLogFile(a, b) {
  if (!a || !b) return false;
  if (path.resolve(a) === path.resolve(b)) return true;
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    return sa.dev === sb.dev && sa.ino === sb.ino && sa.ino > 0;
  } catch {
    return false;
  }
}

function readProcessLogs(home, row, channel) {
  const env = (row && row.pm2_env) || {};
  const name = (row && row.name) || 'app';
  const outPath = env.pm_out_log_path || path.join(home, 'logs', name + '-out.log');
  const errPath = env.pm_err_log_path || path.join(home, 'logs', name + '-error.log');
  if (channel === 'out') return readTailLines(outPath, 100).join('\n');
  if (channel === 'err') return readTailLines(errPath, 100).join('\n');
  if (isSameLogFile(outPath, errPath)) return readTailLines(outPath, 100).join('\n');
  return [...readTailLines(outPath, 100), ...readTailLines(errPath, 100)].join('\n');
}

function mapProcess(row) {
  return {
    id: row.pm_id,
    name: row.name,
    status: (row.pm2_env && row.pm2_env.status) || 'unknown',
    restarts: (row.pm2_env && row.pm2_env.restart_time) || 0,
    cpu: (row.monit && row.monit.cpu) || 0,
    memory: (row.monit && row.monit.memory) || 0,
  };
}

async function rawListForHome(home, pid) {
  if (PM2Custom) {
    try {
      const client = await getClient(home, pid);
      return await rpcList(client);
    } catch (err) {
      closeActive();
      throw err;
    }
  }
  const out = await execPm2Cli(home, ['jlist']);
  return JSON.parse(out);
}

function whichRuntime(name) {
  if (name.includes('/')) {
    try { fs.accessSync(name, fs.constants.X_OK); return name; } catch { return null; }
  }
  const dirs = (process.env.PATH || '').split(':').filter(Boolean);
  for (const d of dirs) {
    const cand = path.join(d, name);
    try {
      if (fs.statSync(cand).isFile()) { fs.accessSync(cand, fs.constants.X_OK); return cand; }
    } catch {}
  }
  return null;
}

async function handleRequest(req) {
  const home = resolveHome(req.home);
  if (!home.startsWith('/')) throw new Error('PM2_HOME 无效。');

  if (req.op === 'start') {
    const cwdOk = fs.existsSync(req.cwd) && fs.statSync(req.cwd).isDirectory();
    const entryOk = fs.existsSync(req.entry) && fs.statSync(req.entry).isFile();
    let readable = false;
    if (entryOk) { try { fs.accessSync(req.entry, fs.constants.R_OK); readable = true; } catch {} }
    if (!cwdOk || !entryOk || !readable) throw new Error('工作目录或入口文件不可读。');

    let cmdArgs;
    if (req.runtime === 'exec') {
      try { fs.accessSync(req.entry, fs.constants.X_OK); } catch { throw new Error('入口文件没有执行权限。'); }
      cmdArgs = [req.entry];
    } else {
      if (!whichRuntime(req.runtime)) throw new Error('找不到运行环境 ' + req.runtime + '。');
      cmdArgs = [req.runtime, req.entry];
    }

    const pid = checkDaemonPid(home);
    if (pid) {
      const existing = await rawListForHome(home, pid);
      if (existing.some(p => p.name === req.name)) {
        throw new Error('同一 PM2_HOME 中已有这个进程名，请选择已有进程或换一个名称。');
      }
    }
    await execPm2Cli(home, ['start', '/usr/bin/env', '--interpreter', 'none', '--cwd', req.cwd, '--name', req.name, '--', ...cmdArgs]);
    return { kind: 'changed', home };
  }

  const pid = checkDaemonPid(home);
  if (!pid) {
    if (active && active.home === home) closeActive();
    if (req.op === 'restart' || req.op === 'stop') throw new Error('PM2 守护进程已停止。');
    return { kind: 'inactive', home };
  }

  if (req.op === 'list') {
    const raw = await rawListForHome(home, pid);
    const processes = raw.map(mapProcess);
    let logOutput;
    if (req.logs) {
      const targetRow = raw.find(r => r.pm_id === req.logs.id && r.name === req.logs.name);
      if (targetRow) {
        logOutput = PM2Custom
          ? readProcessLogs(home, targetRow, req.logs.channel)
          : await execPm2Cli(home, ['logs', String(req.logs.id), '--nostream', '--lines', '100', ...(req.logs.channel === 'all' ? [] : ['--' + req.logs.channel])]).catch(() => '');
      }
    }
    return { kind: 'list', home, processes, ...(logOutput !== undefined ? { logOutput } : {}) };
  }

  if (req.op === 'logs') {
    const raw = await rawListForHome(home, pid);
    const targetRow = raw.find(r => r.pm_id === req.id && r.name === req.name);
    const output = PM2Custom && targetRow
      ? readProcessLogs(home, targetRow, req.channel)
      : await execPm2Cli(home, ['logs', String(req.id), '--nostream', '--lines', '100', ...(req.channel === 'all' ? [] : ['--' + req.channel])]);
    return { kind: 'logs', home, output };
  }

  if (req.op === 'restart' || req.op === 'stop') {
    const raw = await rawListForHome(home, pid);
    if (!raw.some(r => r.pm_id === req.id && r.name === req.name)) {
      throw new Error('目标进程已变化，请刷新后再试。');
    }
    if (PM2Custom) {
      try {
        const client = await getClient(home, pid);
        await rpcAction(client, req.op, req.id);
      } catch (err) {
        closeActive();
        throw err;
      }
    } else {
      await execPm2Cli(home, [req.op, String(req.id)]);
    }
    return { kind: 'changed', home };
  }

  throw new Error('未知 PM2 请求。');
}

writeFrame({ boot: 'ready' });

let chain = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  chain = chain.then(async () => {
    try {
      const result = await handleRequest(req);
      writeFrame({ reqId: req.reqId, ok: true, result });
    } catch (err) {
      writeFrame({ reqId: req.reqId, ok: false, error: (err && err.message) ? String(err.message) : String(err) });
    }
  });
});

function shutdown() {
  closeActive();
  setTimeout(() => process.exit(0), 50).unref();
}
rl.on('close', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
`;

const pm2BootstrapShell =
  softwarePath +
  `
default_home="\${PM2_HOME:-$HOME/.pm2}"
pm2_bin=$(command -v pm2 2>/dev/null) || pm2_bin=''
node_bin=$(command -v node 2>/dev/null) || node_bin=''
if [ -z "$pm2_bin" ] || [ -z "$node_bin" ]; then
  printf '\\002REI_PM2\\t{"boot":"missing","home":"%s"}\\n' "$default_home"
  exit 0
fi
exec "$node_bin" -e "$1" "$pm2_bin"
`;

const processListSchema = z.array(
  z.object({
    id: z.number().int(),
    name: z.string(),
    status: z.string(),
    restarts: z.number(),
    cpu: z.number(),
    memory: z.number(),
  })
);

function cleanLogOutput(raw: string) {
  return stripVTControlCharacters(raw)
    .replace(/^\[TAILING\][^\n]*\n/, '')
    .trimEnd()
    .slice(-65536);
}

interface Frame {
  revision: string;
  label: string;
  id: string;
  output: string;
}

type WorkerReply =
  | { kind: 'missing' | 'inactive'; home: string }
  | { kind: 'list'; home: string; processes: Pm2Process[]; logOutput?: string }
  | { kind: 'logs'; home: string; output: string }
  | { kind: 'changed'; home: string };

interface PendingRequest {
  resolve: (reply: WorkerReply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PanePm2 {
  private frames: Frame[] = [];
  private selection?: { revision: string; label: string; id: string; line: number; lines: string[] };
  private trusted = new Set<string>();
  private workerProc?: ChildProcessWithoutNullStreams;
  private workerBooting?: Promise<'ready' | { missingHome: string }>;
  private workerSeq = 0;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(private remote?: RemoteShell) {}

  dispose() {
    const proc = this.workerProc;
    this.workerProc = undefined;
    this.workerBooting = undefined;
    if (proc) {
      try { proc.stdin.end(); } catch { /* Ignore closed pipe. */ }
      try { proc.kill(); } catch { /* Ignore exited process. */ }
    }
    for (const [id, item] of this.pending) {
      this.pending.delete(id);
      clearTimeout(item.timer);
      item.reject(new Error('PM2 面板连接已关闭。'));
    }
  }

  logEvidence(revision: string) {
    const selection = this.selection;
    if (selection?.revision !== revision || !this.trusted.has(selection.id)) {
      throw new Error('请先信任选中的 PM2 日志。');
    }
    return selection;
  }

  private recordFrame(home: string, id: number, name: string, channel: Pm2Channel, raw: string) {
    const output = cleanLogOutput(raw);
    const revision = randomUUID();
    const frameId = JSON.stringify([home, id, name, channel]);
    const label = [this.remote?.label ?? '本机 Mac', home, name + ' #' + id, pm2Channels[channel]].join(' · ');
    this.frames = [...this.frames.slice(-1), { id: frameId, revision, output, label }];
    return { revision, output };
  }

  private async ensureWorker(): Promise<'ready' | { missingHome: string }> {
    if (this.workerProc && !this.workerProc.killed && this.workerProc.exitCode === null && this.workerBooting) {
      return this.workerBooting;
    }
    this.dispose();
    const env = this.remote?.env ?? (await localToolEnvironment());
    const args = this.remote
      ? this.remote.transferArgs(pm2BootstrapShell, [pm2BridgeNodeScript], false)
      : ['-c', pm2BootstrapShell, '--', pm2BridgeNodeScript];
    const proc = spawn(this.remote?.binary ?? '/bin/sh', args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.workerProc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');

    let stdoutBuf = '';
    let stderrBuf = '';
    let settledBoot = false;

    const bootPromise = new Promise<'ready' | { missingHome: string }>((resolveBoot, rejectBoot) => {
      const bootTimer = setTimeout(() => {
        if (settledBoot) return;
        settledBoot = true;
        this.dispose();
        rejectBoot(new Error('连接 PM2 运行环境超时，请检查主机连接。'));
      }, 25000);

      proc.stdout.on('data', (chunk: string) => {
        stdoutBuf += chunk;
        let nl: number;
        while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, nl).replace(/\r$/, '');
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (!line.startsWith(framePrefix)) continue;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(line.slice(framePrefix.length)) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (msg.boot === 'ready') {
            if (!settledBoot) {
              settledBoot = true;
              clearTimeout(bootTimer);
              resolveBoot('ready');
            }
            continue;
          }
          if (msg.boot === 'missing') {
            if (!settledBoot) {
              settledBoot = true;
              clearTimeout(bootTimer);
              const missingHome = typeof msg.home === 'string' && msg.home.startsWith('/') ? msg.home : '/.pm2';
              this.workerProc = undefined;
              this.workerBooting = undefined;
              resolveBoot({ missingHome });
            }
            continue;
          }
          const reqId = typeof msg.reqId === 'number' ? msg.reqId : -1;
          const waiter = this.pending.get(reqId);
          if (!waiter) continue;
          this.pending.delete(reqId);
          clearTimeout(waiter.timer);
          if (msg.ok) {
            waiter.resolve(msg.result as WorkerReply);
          } else {
            waiter.reject(new Error(typeof msg.error === 'string' ? msg.error : 'PM2 操作失败。'));
          }
        }
      });

      proc.stderr.on('data', (chunk: string) => {
        stderrBuf = (stderrBuf + chunk).slice(-1200);
      });

      const onClosed = () => {
        const reason = stderrBuf.trim().slice(0, 300) || '请刷新进程列表并检查连接和路径。';
        if (!settledBoot) {
          settledBoot = true;
          clearTimeout(bootTimer);
          if (this.workerProc === proc) {
            this.workerProc = undefined;
            this.workerBooting = undefined;
          }
          rejectBoot(new Error('PM2 连接失败。' + reason));
          return;
        }
        if (this.workerProc !== proc) return;
        this.workerProc = undefined;
        this.workerBooting = undefined;
        for (const [id, waiter] of this.pending) {
          this.pending.delete(id);
          clearTimeout(waiter.timer);
          waiter.reject(new Error('PM2 连接已中断。' + reason));
        }
      };

      proc.on('error', onClosed);
      proc.on('close', onClosed);
    });

    this.workerBooting = bootPromise;
    return bootPromise;
  }

  private async callBridge(payload: Record<string, unknown>): Promise<WorkerReply> {
    const boot = await this.ensureWorker();
    if (boot !== 'ready') {
      const home = typeof payload.home === 'string' && payload.home.startsWith('/') ? payload.home : boot.missingHome;
      return { kind: 'missing', home };
    }
    const proc = this.workerProc;
    if (!proc || proc.killed || proc.exitCode !== null) {
      throw new Error('PM2 通道未就绪，请重试。');
    }
    const reqId = ++this.workerSeq;
    return new Promise<WorkerReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(reqId)) return;
        this.dispose();
        reject(new Error('PM2 请求超时，请刷新重试。'));
      }, 30000);
      this.pending.set(reqId, { resolve, reject, timer });
      proc.stdin.write(JSON.stringify({ ...payload, reqId }) + '\n', err => {
        if (err && this.pending.delete(reqId)) {
          clearTimeout(timer);
          reject(new Error('PM2 请求发送失败，请刷新重试。'));
        }
      });
    });
  }

  private async list(home?: string, logTarget?: Pm2LogTarget): Promise<Pm2View> {
    const reply = await this.callBridge({
      op: 'list',
      ...(home ? { home } : {}),
      ...(logTarget ? { logs: logTarget } : {}),
    });
    if (reply.kind !== 'list') {
      if (reply.kind === 'missing' || reply.kind === 'inactive') return reply;
      throw new Error('无法识别 PM2 响应。');
    }
    let processes: Pm2Process[];
    try {
      processes = processListSchema.parse(reply.processes);
    } catch {
      throw new Error('无法解析 PM2 进程列表。');
    }
    const logs =
      logTarget && reply.logOutput !== undefined
        ? this.recordFrame(reply.home, logTarget.id, logTarget.name, logTarget.channel, reply.logOutput)
        : undefined;
    return { kind: 'list', home: reply.home, processes, ...(logs ? { logs } : {}) };
  }

  async request(input: Pm2Request): Promise<Pm2View> {
    const req = pm2RequestSchema.parse(input);
    if (req.kind === 'list') return this.list(req.home, req.logs);
    if (req.kind === 'selectLog') {
      const frame = this.frames.find(f => f.revision === req.revision);
      if (!frame) throw new Error('日志已刷新，请重新选择。');
      const lines = frame.output.split('\n');
      if (!frame.output || req.line > lines.length) throw new Error('日志行不存在。');
      this.selection = { revision: frame.revision, label: frame.label, id: frame.id, line: req.line, lines };
      return { kind: 'logSelection', label: frame.label, trusted: this.trusted.has(frame.id) };
    }
    if (req.kind === 'trustLog') {
      if (this.selection?.revision !== req.revision) throw new Error('请选择要分析的日志。');
      this.trusted.add(this.selection.id);
      return { kind: 'logSelection', label: this.selection.label, trusted: true };
    }
    if (req.kind === 'start') {
      const reply = await this.callBridge({
        op: 'start',
        home: req.home,
        cwd: req.cwd,
        entry: posix.resolve(req.cwd, req.script),
        name: req.name,
        runtime: req.runtime,
      });
      if (reply.kind === 'missing') throw new Error('当前环境未安装 PM2。');
      return { kind: 'changed' };
    }
    if (req.kind === 'logs') {
      const reply = await this.callBridge({
        op: 'logs',
        home: req.home,
        id: req.id,
        name: req.name,
        channel: req.channel,
      });
      if (reply.kind === 'missing' || reply.kind === 'inactive') return reply;
      if (reply.kind !== 'logs') throw new Error('无法读取 PM2 日志。');
      const { revision, output } = this.recordFrame(req.home, req.id, req.name, req.channel, reply.output);
      return { kind: 'logs', revision, output };
    }
    const reply = await this.callBridge({
      op: req.kind,
      home: req.home,
      id: req.id,
      name: req.name,
    });
    if (reply.kind === 'missing') throw new Error('当前环境未安装 PM2。');
    if (reply.kind === 'inactive') throw new Error('PM2 守护进程已停止。');
    return { kind: 'changed' };
  }
}
