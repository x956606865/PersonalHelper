import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { cpus } from 'node:os';
import { promisify } from 'node:util';
import type { Capacity, SystemSample } from '../contracts/terminal-performance';

const run = promisify(execFile);
type Counters = Map<string, { received: number; sent: number }>;
export interface Reading {
  cpuPercent?: number;
  cpu: { busy: number; total: number } | null;
  memory: Capacity | null;
  disk: Capacity | null;
  diskPath?:string;
  interfaces: Counters;
}

async function localInterfaces(): Promise<Counters> {
  const {stdout} = await run('/usr/sbin/netstat', ['-ibn'], {timeout: 2000});
  const interfaces: Counters = new Map();
  for (const line of stdout.split('\n')) {
    const parts = line.trim().split(/\s+/);
    // Link rows report a single counter pair per Ethernet/Wi-Fi interface; IP rows repeat it.
    if (!/^en\d+$/.test(parts[0]!) || !parts[2]?.startsWith('<Link#')) continue;
    const received = Number(parts.at(-5)), sent = Number(parts.at(-2));
    if (Number.isFinite(received) && Number.isFinite(sent)) interfaces.set(parts[0]!, {received, sent});
  }
  return interfaces;
}

export async function readMac(): Promise<Reading> {
  const [fs, interfaces] = await Promise.all([
    statfs('/System/Volumes/Data').catch(() => null),
    localInterfaces().catch(() => new Map()),
  ]);
  let busy = 0, total = 0;
  for (const {times} of cpus()) {
    const active = times.user + times.nice + times.sys + times.irq;
    busy += active;
    total += active + times.idle;
  }
  const mem = process.getSystemMemoryInfo();
  return {
    cpu: {busy, total},
    memory: { total: mem.total * 1024, used: Math.max(0, mem.total - mem.free - mem.fileBacked) * 1024 },
    diskPath:'/System/Volumes/Data',
    disk: fs && {total: fs.blocks * fs.bsize, used: (fs.blocks - fs.bfree) * fs.bsize},
    interfaces,
  };
}

// Renderers request snapshots only while visible. All callers share the cache and pending read.
export class PerformanceSampler {
  private cached?: SystemSample;
  private previous?: Reading;
  private pending?: Promise<SystemSample>;

  sample(seconds: number, read: () => Promise<Reading>): Promise<SystemSample> {
    const last = this.cached;
    const lifetime = last?.warming ? 1000 : seconds * 1000;
    if (this.pending) return this.pending;
    if (last && Date.now() - last.sampledAt < lifetime) return Promise.resolve(last);
    this.pending = read().then(next => {
      const sampledAt = Date.now();
      const elapsed = last ? sampledAt - last.sampledAt : 0;
      const prev = elapsed > 0 && elapsed <= Math.max(10_000, seconds * 2000) ? this.previous : undefined;
      let cpu = next.cpuPercent ?? null, network = null;
      if (next.cpu && prev?.cpu) {
        const ticks = next.cpu.total - prev.cpu.total;
        if (ticks > 0) cpu = Math.max(0, Math.min(100, 100 * (next.cpu.busy - prev.cpu.busy) / ticks));
      }
      if (prev) {
        let down = 0, up = 0, matched = false;
        for (const [id, value] of next.interfaces) {
          const old = prev.interfaces.get(id);
          if (!old || value.received < old.received || value.sent < old.sent) continue;
          down += value.received - old.received;
          up += value.sent - old.sent;
          matched = true;
        }
        if (matched) network = {down: down * 1000 / elapsed, up: up * 1000 / elapsed};
      }
      this.previous = next;
      return this.cached = {sampledAt, warming: !prev, cpu, memory: next.memory, disk: next.disk, diskPath:next.diskPath, network};
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }
}
