import assert from 'node:assert/strict';
import test from 'node:test';
import { ServiceLineAssembler, ServiceLogBuffer, utf8Length } from '../src/core/service-log-buffer';

const runId = '5e000000-0000-4000-8000-000000000001';

test('lines split across chunks, drop CR before LF and keep ANSI escapes', () => {
  const lines = new ServiceLineAssembler('stdout');
  assert.deepEqual(lines.push('\u001b[32mready'), []);
  assert.deepEqual(lines.push(' 中文\r\nnext\nhalf'), [
    { stream: 'stdout', text: '\u001b[32mready 中文', lineTruncated: false },
    { stream: 'stdout', text: 'next', lineTruncated: false },
  ]);
  assert.deepEqual(lines.flush(), [{ stream: 'stdout', text: 'half', lineTruncated: false }]);
  assert.deepEqual(lines.flush(), []);
  assert.deepEqual(lines.push('a\rb\n'), [{ stream: 'stdout', text: 'a\rb', lineTruncated: false }]);
});

test('a line over the byte cap keeps a whole-code-point head and drops the rest until newline', () => {
  const lines = new ServiceLineAssembler('stderr', 10);
  assert.deepEqual(lines.push('123456789'), []);
  assert.deepEqual(lines.push('中文 tail without end'), []);
  const [long, next] = lines.push(' still\nok\n');
  assert.ok(long);
  assert.equal(long.text, '123456789');
  assert.equal(long.lineTruncated, true);
  assert.deepEqual(next, { stream: 'stderr', text: 'ok', lineTruncated: false });
  assert.equal(utf8Length('中🐈a'), 3 + 4 + 1);
});

test('the buffer evicts oldest entries by line count and by bytes, and marks the snapshot truncated', () => {
  const byLines = new ServiceLogBuffer(runId, { lines: 3, bytes: 1000, lineBytes: 100 });
  byLines.append(['a', 'b', 'c'].map(text => ({ stream: 'stdout' as const, text, lineTruncated: false })));
  assert.equal(byLines.snapshot().truncated, false);
  const added = byLines.append([{ stream: 'stderr', text: 'd', lineTruncated: false }]);
  assert.deepEqual(added.map(entry => entry.seq), [4]);
  assert.deepEqual(byLines.snapshot(), { runId, truncated: true, entries: [
    { seq: 2, stream: 'stdout', text: 'b', lineTruncated: false },
    { seq: 3, stream: 'stdout', text: 'c', lineTruncated: false },
    { seq: 4, stream: 'stderr', text: 'd', lineTruncated: false },
  ] });

  const byBytes = new ServiceLogBuffer(runId, { lines: 100, bytes: 6, lineBytes: 100 });
  byBytes.append(['中', '文', 'x'].map(text => ({ stream: 'stdout' as const, text, lineTruncated: false })));
  assert.deepEqual(byBytes.snapshot().entries.map(entry => entry.text), ['文', 'x']);
});

test('heavy output stays bounded and sequence numbers keep increasing', () => {
  const buffer = new ServiceLogBuffer(runId);
  for (let batch = 0; batch < 30; batch++)
    buffer.append(Array.from({ length: 500 }, (_, i) => ({ stream: 'stdout' as const, text: `line ${batch}-${i}`, lineTruncated: false })));
  const { entries, truncated } = buffer.snapshot();
  assert.equal(entries.length, 5000);
  assert.equal(truncated, true);
  assert.equal(entries[0]?.seq, 10_001);
  assert.equal(entries.at(-1)?.text, 'line 29-499');
});
