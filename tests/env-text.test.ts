import assert from 'node:assert/strict';
import test from 'node:test';
import { editVisibleSource, hiddenValue, parseEnv, serialize } from '../src/renderer/lib/env-display';
import { parseEnvText, editEnvText } from '../src/core/env-text';

test('env document preserves BOM, CRLF, comments and duplicate occurrence spans', () => {
  const text = '\uFEFF# header\r\nexport A = "one" # first\r\n\r\nA=two';
  const doc = parseEnvText(text);
  assert.equal(doc.text, text);
  assert.equal(doc.newline, '\r\n');
  assert.equal(doc.assignments.length, 2);
  assert.equal(doc.assignments[0]?.rawValue, '"one"');
  assert.equal(doc.diagnostics.filter(d => d.severity === 'error').length, 0);
  const changed = editEnvText(text, { kind: 'update', occurrenceId: doc.assignments[1]!.id, key: 'A', rawValue: "'three'" });
  assert.equal(changed.ok && changed.value, '\uFEFF# header\r\nexport A = "one" # first\r\n\r\nA=\'three\'');
  const removed = editEnvText(text, { kind: 'delete', occurrenceId: doc.assignments[0]!.id });
  assert.equal(removed.ok && removed.value, '\uFEFF# header\r\n\r\nA=two');
  assert.equal(editEnvText(text, { kind: 'update', occurrenceId: 'stale', key: 'A', rawValue: 'x' }).ok, false);
  assert.equal(editEnvText(text + '\r\n', { kind: 'delete', occurrenceId: doc.assignments[0]!.id }).ok, false);
  assert.ok(!doc.assignments[0]!.id.includes('one'));
});

test('env values remain literal and unsupported syntax prevents table edits', () => {
  const text = 'A="a#b\nc"\nB=${VAR}$(cmd)\\n # note\nC=\nD=\'x\r\ny\'';
  const doc = parseEnvText(text);
  assert.deepEqual(doc.assignments.map(a => a.rawValue), ['"a#b\nc"', '${VAR}$(cmd)\\n', '', "'x\r\ny'"]);
  assert.equal(doc.diagnostics.length, 0);
  for (const bad of ['A: value', 'A=`command`', 'A="a\\"b"', 'x-y=1', 'garbage', 'A="unterminated', 'A=\0']) {
    assert.ok(parseEnvText(bad).diagnostics.some(d => d.severity === 'error'), bad);
    assert.equal(editEnvText(bad, { kind: 'append', key: 'B', rawValue: '2' }).ok, false);
  }
  assert.equal(editEnvText('A=1', { kind: 'append', key: 'B', rawValue: '"two"' }).ok, true);
  assert.equal(editEnvText('A=1', { kind: 'append', key: 'BAD-KEY', rawValue: '2' }).ok, false);
  assert.equal(editEnvText('A=1', { kind: 'append', key: 'B', rawValue: '2\nINJECT=1' }).ok, false);
});

test('hidden env values stay out of previews and survive edits to adjacent raw text byte for byte', () => {
  const draft = '\uFEFFexport TOKEN = "first\r\nINNER=secret"\r\nPORT=4200\r\nTOKEN=another';
  const hidden = new Set(['TOKEN']);
  const lines = parseEnv(draft);
  assert.deepEqual(lines.map(l => l.key), ['TOKEN', 'PORT', 'TOKEN']);
  assert.equal(serialize(lines), draft);
  const shown = serialize(lines, hidden).replace(/\r\n/g, '\n');
  assert.equal(shown, `\uFEFFexport TOKEN = ${hiddenValue}\nPORT=4200\nTOKEN=${hiddenValue}`);
  assert.equal(editVisibleSource(draft, hidden, shown.replace('4200', '4300')), draft.replace('4200', '4300'));
  assert.equal(editVisibleSource(draft, hidden, shown.replace(hiddenValue, 'replacement')), null);
  assert.equal(editVisibleSource(draft, hidden, shown.replace('\nTOKEN=', 'TOKEN=')), null);
});
