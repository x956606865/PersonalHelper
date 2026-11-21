import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { ClipboardLan } from './clipboard-lan';
import { ClipboardStore, type Clip } from './clipboard-store';
import { systemClipboard, type ClipSystem } from './clipboard-system';
import type { ClipboardState, HistoryQuery, SendResult } from '../contracts/shared-clipboard';

const fingerprint = (clip: Clip) => clip.kind + createHash('sha256').update(clip.bytes).digest('hex');

export class SharedClipboard {
  private readonly store: ClipboardStore;
  private readonly lan: ClipboardLan;
  private readonly name = hostname();
  private auto: boolean;
  private serial: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private cleanup?: ReturnType<typeof setInterval>;
  private last: string | null = null;
  private baseline = true;
  private stopped = false;
  private error: string | null = null;
  private lastSend: SendResult | null = null;

  constructor(file: string, private changed: () => void, private system: ClipSystem = systemClipboard,
    network?: ConstructorParameters<typeof ClipboardLan>[3]) {
    this.store = new ClipboardStore(file);
    this.auto = this.store.auto;
    this.last = this.store.digest;
    this.lan = new ClipboardLan(this.store.deviceId, (clip, device) => this.enqueue(async () => {
      const preview = this.system.preview(clip);
      const key = await this.write(clip);
      this.store.add(clip, preview, device, false, key);
      this.changed();
    }), changed, network);
  }

  start() {
    this.lan.start();
    this.cleanup = setInterval(() => { if (this.store.prune()) this.changed(); }, 60_000);
    const poll = async () => {
      try { await this.enqueue(() => this.sample(true)); }
      catch (error) { if (!this.stopped) this.setError(error instanceof Error ? error.message : '无法读取系统剪贴板'); }
      if (!this.stopped) this.timer = setTimeout(poll, 850);
    };
    void poll();
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.serial.then(() => {
      if (this.stopped) throw new Error('共享剪贴板已关闭');
      return work();
    });
    this.serial = next.catch(() => {});
    return next;
  }
  private setError(value: string | null) {
    if (this.error !== value) { this.error = value; this.changed(); }
  }
  private async write(clip: Clip) {
    await this.system.write(clip);
    this.last = fingerprint(clip);
    this.baseline = false;
    // The system may normalize line endings or re-encode a PNG on write.
    try {
      const actual = await this.system.read();
      if (actual) this.last = fingerprint(actual);
    } catch { /* The write succeeded. The next poll retries reading. */ }
    this.setError(null);
    return this.last;
  }

  private async sample(allowAuto: boolean) {
    const clip = await this.system.read();
    const initial = this.baseline;
    this.baseline = false;
    if (!clip) {
      if (this.last !== null) this.store.observe(null);
      this.last = null;
      this.setError(null);
      return null;
    }
    const key = fingerprint(clip);
    if (key !== this.last) {
      this.store.add(clip, this.system.preview(clip), this.name, true, key);
      this.changed();
      this.last = key;
      // Network I/O must not hold the clipboard queue while another peer waits for its receipt.
      if (allowAuto && this.auto && !initial && this.lan.names.length) void this.deliver(clip);
    }
    this.setError(null);
    return clip;
  }
  private async deliver(clip: Clip) {
    const result = await this.lan.send(clip);
    if (!this.stopped) { this.lastSend = result; this.changed(); }
    return result;
  }
  async send() {
    const clip = await this.enqueue(() => this.sample(false));
    if (!clip) throw new Error('当前剪贴板没有可分享的文字或图片');
    return this.deliver(clip);
  }
  setAuto(enabled: boolean) {
    return this.enqueue(async () => {
      if (enabled && !this.auto) {
        // Establish a fresh baseline even if the current clipboard is unreadable.
        this.baseline = true;
        try { await this.sample(false); } catch { /* Polling reports unsupported or oversized content. */ }
      }
      this.store.setAuto(enabled); this.auto = enabled; this.changed();
    });
  }
  state(): ClipboardState {
    return {auto:this.auto,peers:this.lan.names,networkError:this.lan.error,clipboardError:this.error,lastSend:this.lastSend};
  }
  list(query: number | HistoryQuery) { return this.store.list(query); }
  entry(id: number) { return this.store.get(id); }
  restore(id: number) {
    return this.enqueue(async () => {
      this.store.observe(await this.write(this.store.get(id)));
    });
  }
  remove(id: number) { this.store.remove(id); this.changed(); }
  clear() { this.store.clear(); this.changed(); }
  async close() {
    this.stopped = true; clearTimeout(this.timer); clearInterval(this.cleanup); this.lan.close();
    await this.serial; this.store.close();
  }
}
