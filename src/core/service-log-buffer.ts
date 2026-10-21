import type { ServiceLogEntry, ServiceLogSnapshot } from '../contracts/services';

// SERVICE-R33: in-memory only, newest 5000 lines or 2 MB per run; single lines capped at 64 KB.
export const SERVICE_LOG_LIMITS = { lines: 5000, bytes: 2 * 1024 * 1024, lineBytes: 64 * 1024 } as const;
export type ServiceLogLimits = { lines: number; bytes: number; lineBytes: number };
type Stream = ServiceLogEntry['stream'];
export type ServiceLogLine = Omit<ServiceLogEntry, 'seq'>;

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

/** Cuts at the last whole code point within `maxBytes` bytes. */
function truncateUtf8(text: string, maxBytes: number): string {
  let bytes = 0, end = 0;
  while (end < text.length) {
    const code = text.charCodeAt(end), pair = code >= 0xd800 && code < 0xdc00 && end + 1 < text.length;
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : pair ? 4 : 3;
    if (bytes + size > maxBytes) break;
    bytes += size; end += pair ? 2 : 1;
  }
  return text.slice(0, end);
}

/**
 * Splits already-decoded text of one stream into lines. A CR before LF is dropped; other control
 * characters, including ANSI escapes, stay as written. Lines over the byte cap keep their head and
 * discard the rest up to the next newline.
 */
export class ServiceLineAssembler {
  private pending = '';
  private dropping = false;
  constructor(private readonly stream: Stream, private readonly lineBytes = SERVICE_LOG_LIMITS.lineBytes) {}

  push(text: string): ServiceLogLine[] {
    const lines: ServiceLogLine[] = [];
    let start = 0;
    for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', start)) {
      this.add(text.slice(start, index));
      const line = this.pending.endsWith('\r') && !this.dropping ? this.pending.slice(0, -1) : this.pending;
      lines.push({ stream: this.stream, text: line, lineTruncated: this.dropping });
      this.pending = ''; this.dropping = false; start = index + 1;
    }
    this.add(text.slice(start));
    return lines;
  }

  /** Emits an unterminated line (a prompt, a progress dot); later text starts a new entry. */
  flush(): ServiceLogLine[] {
    if (this.pending === '' && !this.dropping) return [];
    const line = { stream: this.stream, text: this.pending, lineTruncated: this.dropping };
    this.pending = ''; this.dropping = false;
    return [line];
  }

  private add(text: string): void {
    if (this.dropping || text === '') return;
    const joined = this.pending + text;
    if (utf8Length(joined) <= this.lineBytes) { this.pending = joined; return; }
    this.pending = truncateUtf8(joined, this.lineBytes);
    this.dropping = true;
  }
}

/** Ring buffer for one run. Sequence numbers keep increasing after old entries are evicted. */
export class ServiceLogBuffer {
  private entries: ServiceLogEntry[] = [];
  private head = 0;
  private bytes = 0;
  private nextSeq = 1;
  private evicted = false;
  constructor(readonly runId: string, private readonly limits: ServiceLogLimits = SERVICE_LOG_LIMITS) {}

  append(lines: readonly ServiceLogLine[]): ServiceLogEntry[] {
    const added = lines.map(line => ({ ...line, seq: this.nextSeq++ }));
    for (const entry of added) { this.entries.push(entry); this.bytes += utf8Length(entry.text); }
    while (this.entries.length - this.head > this.limits.lines || (this.bytes > this.limits.bytes && this.entries.length - this.head > 1)) {
      this.bytes -= utf8Length(this.entries[this.head]!.text);
      this.head++;
      this.evicted = true;
    }
    if (this.head > 1024 && this.head * 2 > this.entries.length) { this.entries = this.entries.slice(this.head); this.head = 0; }
    return added;
  }

  snapshot(): ServiceLogSnapshot {
    return { runId: this.runId, entries: this.entries.slice(this.head).map(entry => ({ ...entry })), truncated: this.evicted };
  }
}
