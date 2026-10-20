import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeEnvConfigs } from '../src/core/env-merge';
import { parseEnvText } from '../src/core/env-text';

const id = (n: number) => `e1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const config = (n: number, text: string) => ({ id: id(n), targetId: id(9), revision: 1, name: `C${n}`, text });

test('merge binds conflict choices to source revisions and effective occurrences, including identical values', () => {
  const a = config(1, '# first\r\nX=1\r\nX=2');
  const b = config(2, '\uFEFF# second\nX=2\nY=3\n');
  const unresolved = mergeEnvConfigs([a, b], false, []);
  assert.ok(unresolved.ok);
  if (!unresolved.ok) return;
  assert.equal(unresolved.value.text, null);
  assert.equal(unresolved.value.conflicts.length, 1);
  const source = unresolved.value.conflicts[0]!.sources[0]!;
  const merged = mergeEnvConfigs([a, b], false, [{ key: 'X', ...source }]);
  assert.ok(merged.ok);
  if (!merged.ok) return;
  assert.equal(merged.value.text, '# first\r\nX=2\r\n# second\nY=3\n');
  assert.equal(mergeEnvConfigs([a, b], false, [{ key: 'X', ...source, revision: 2 }]).ok, false);
  assert.equal(mergeEnvConfigs([a, b], false, [{ key: 'Y', ...source }]).ok, false);
  assert.equal(mergeEnvConfigs([a, a], true, []).ok, false);
  assert.equal(mergeEnvConfigs([a, { ...b, targetId: id(8) }], true, []).ok, false);
});

test('single raw application preserves unsupported syntax; multi merge keeps only winning assignments', () => {
  const raw = config(1, 'source other.env\nA=`literal`');
  const single = mergeEnvConfigs([raw], false, []);
  assert.equal(single.ok && single.value.text, raw.text);
  assert.equal(mergeEnvConfigs([raw, config(2, 'B=1')], true, []).ok, false);
  const a = config(1, '\uFEFFA=1');
  const b = config(2, '\uFEFFA=2');
  for (const [configs, expected] of [[[a, b], '2'], [[b, a], '1']] as const) {
    const merged = mergeEnvConfigs([...configs], true, []);
    assert.ok(merged.ok);
    if (!merged.ok) continue;
    assert.equal(parseEnvText(merged.value.text!).assignments[0]?.rawValue, expected);
    assert.equal(merged.value.text!.split('\uFEFF').length, 2);
  }
  assert.equal(mergeEnvConfigs([], false, []).ok, false);
});
