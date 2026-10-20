import assert from 'node:assert/strict';
import test from 'node:test';
import { envTextSchema, envChangedSchema } from '../src/contracts/env';
import { validateEnvInput, parseEnvReply } from '../src/contracts/env-wire';
import { taskErrorSchema } from '../src/contracts/result';

const id = (n: number) => `e1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
test('env inputs are strict, require source revisions and never accept arbitrary write paths', () => {
  const input = { targetId: id(1), configs: [{ id: id(2), revision: 1 }], preferenceRevision: 1, choices: [] };
  assert.equal(validateEnvInput('env.prepareApply', input).ok, true);
  for (const changes of [{ path: '/tmp/env' }, { configs: [...input.configs, ...input.configs] },
    { configs: [{ id: id(2) }] }, { preferenceRevision: 0 }])
    assert.equal(validateEnvInput('env.prepareApply', { ...input, ...changes }).ok, false);
  assert.equal(validateEnvInput('env.commit', { operationId: id(1), preparationId: id(2), text: 'bad' }).ok, false);
  assert.equal(envTextSchema.safeParse('中文🐈\uFEFF\r\n').success, true);
  assert.equal(envTextSchema.safeParse('\uD800').success, false);
  assert.equal(envChangedSchema.safeParse({ type: 'env.changed', targetId: id(1), revision: 1, reason: 'config', text: 'secret' }).success, false);
});
test('env replies associate IDs and unknown operations with the originating request', () => {
  const request = { operationId: id(1), preparationId: id(2) };
  const operation = { id: id(1), preparationId: id(2), targetId: id(3), kind: 'apply', outcome: 'committed',
    changed: true, current: 'matchesIntended' };
  assert.ok(parseEnvReply('env.commit', { ok: true, value: operation }, request));
  assert.equal(parseEnvReply('env.commit', { ok: true, value: { ...operation, id: id(4) } }, request), undefined);
  const error = { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'query', operationId: id(1) };
  assert.equal(taskErrorSchema.safeParse(error).success, true);
  assert.ok(parseEnvReply('env.commit', { ok: false, error }, request));
  assert.equal(parseEnvReply('env.commit', { ok: false, error: { ...error, operationId: id(4) } }, request), undefined);
  assert.equal(parseEnvReply('env.createConfig', { ok: true, value: {
    id: id(2), targetId: id(3), name: 'A', text: '', revision: 1,
  } }, { id: id(1), targetId: id(3), name: 'A', text: '' }), undefined);
});
