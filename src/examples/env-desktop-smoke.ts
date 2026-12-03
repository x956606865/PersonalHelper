import type { ReiPanelBridge } from '../contracts/desktop';
import { ENV_CONTRACT_VERSION } from '../contracts/env';
import type { EnvChanged, EnvConfig } from '../contracts/env';
import type { Result } from '../contracts/result';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import { createEnvExample } from './env-client';

type Bridge = Pick<Extract<ReiPanelBridge, { mode: 'tasks' }>, 'env' | 'projects'>;
const id = (n: number) => `98400000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const projectId = id(1), targetId = id(2);
const original = '\uFEFF# First env\r\nX=original\r\nY=old\r\n';
const first = 'X=first\n', updated = 'X=updated\n', second = 'X=second\n', external = 'EXTERNAL=imported\n';
// Smoke errors contain codes and check labels, never configuration text or path values.
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(`env: ${result.error.code}`); return result.value; };
const refs = (configs: EnvConfig[]) => configs.map(({ id, revision }) => ({ id, revision }));

export async function runEnvDesktopSmoke(c: Bridge, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], events: EnvChanged[] = [];
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error(`env: ${name}`); checks.push(`env: ${name}`); };
  let wake = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (predicate: () => boolean, timeoutMs = 12_000) => new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('env: notification timed out')), timeoutMs);
    wake = () => { if (predicate()) { clearTimeout(timer); resolve(); } }; wake();
  });
  const off = c.env.subscribe(event => { events.push(event); wake(); });
  const count = (reason: EnvChanged['reason']) => events.filter(event => event.targetId === targetId && event.reason === reason).length;
  const configs = async () => take(await c.env.listConfigs({ targetId }));
  const observe = async () => take(await c.env.observe({ targetId }));
  const verifyUnknown = async (name = 'persisted unknown receipt stays unknown and query-only') => {
    const receipt = take(await c.env.getOperation({ operationId: id(92) }));
    const again = take(await c.env.getOperation({ operationId: id(92) }));
    check(name,
      receipt.targetId === id(91) && receipt.outcome === 'unknown' && receipt.changed === null
      && receipt.current === 'different' && JSON.stringify(again) === JSON.stringify(receipt));
  };
  const verifySaved = async () => {
    const observed = await observe(), saved = await configs(), preference = take(await c.env.getPreferences());
    check('first original and exact BOM CRLF contents remain recoverable',
      observed.text === original && observed.target.initialization === 'ready' && !observed.target.externalChange
      && observed.target.original.state === 'present' && observed.target.observed.state === 'present'
      && observed.target.original.digest === observed.target.observed.digest
      && observed.target.original.bytes === new TextEncoder().encode(original).length);
    check('original, edited and imported configurations remain separate',
      saved.length === 4 && saved.find(config => config.id === targetId)?.text === original
      && saved.find(config => config.id === id(3))?.text === updated
      && saved.find(config => config.id === id(3))?.revision === 2
      && saved.find(config => config.id === id(4))?.text === second
      && saved.find(config => config.id === id(5))?.text === external);
    check('global ordered overwrite preference persists', preference.laterWins && preference.revision === 2);
    const applied = take(await c.env.getOperation({ operationId: id(10) }));
    const replyLost = take(await c.env.getOperation({ operationId: id(12) }));
    const restored = take(await c.env.getOperation({ operationId: id(11) }));
    check('known operation receipts remain committed after later file changes',
      applied.outcome === 'committed' && applied.changed === true && applied.current === 'matchesBefore'
      && replyLost.outcome === 'committed' && replyLost.changed === true && replyLost.current === 'different'
      && restored.outcome === 'committed' && restored.changed === true && restored.current === 'matchesIntended');
  };
  try {
    check('public contract version is 0.1.0', ENV_CONTRACT_VERSION === '0.1.0');
    await verifyUnknown();
    if (testing.run === 2) {
      await verifySaved();
      check('saved environment state survives full process restart', true);
      if (testing.role === 'observer') await testing.observerReady('env-restarted');
      else {
        await testing.waitForObserver('env-restarted');
        const view = createEnvExample(c.env, targetId);
        try {
          await view.ready;
          const prepared = await view.prepareRestore();
          check('same client controller prepares restore over real IPC', !!prepared?.ok && prepared.value.ready);
          const result = await view.commit();
          check('restart restore recognizes exact original as a no-op',
            !!result?.ok && result.value.outcome === 'committed' && result.value.changed === false);
          const query = await view.queryOperation();
          check('same client controller queries its receipt over real IPC',
            !!query?.ok && query.value.outcome === 'committed' && query.value.changed === false
            && view.getState().phase === 'saved');
        } finally { view.dispose(); }
      }
    } else if (testing.role === 'observer') {
      await testing.observerReady('env');
      await wait(() => count('registered') > 0 && count('config') >= 2, 110_000);
      const captured = await configs(), a = captured.find(config => config.id === id(3))!, b = captured.find(config => config.id === id(4))!;
      const preference = take(await c.env.getPreferences());
      check('observer reads registered target and original configuration', (await observe()).text === original
        && captured.find(config => config.id === targetId)?.text === original && !preference.laterWins && preference.revision === 1);
      const request = { targetId, configs: refs([a, b]), preferenceRevision: preference.revision, choices: [] };
      const conflict = take(await c.env.prepareApply(request));
      check('ordered multi-config application requires manual conflict choice',
        !conflict.ready && conflict.text === null && conflict.conflicts.length === 1 && conflict.conflicts[0]?.key === 'X');
      const selected = take(await c.env.prepareApply({ ...request,
        choices: [{ key: 'X', ...conflict.conflicts[0]!.sources[0]! }] }));
      check('manual source choice prepares without modifying the target', selected.ready && selected.text === first && (await observe()).text === original);
      await testing.observerReady('env-captured');
      await wait(() => count('config') >= 3 && events.some(event => event.targetId === null && event.reason === 'preferences' && event.revision === 2));
      const staleConfig = await c.env.updateConfig({ id: a.id, expectedRevision: a.revision, changes: { text: first } });
      check('observer stale configuration revision is rejected', !staleConfig.ok && staleConfig.error.code === 'ENV_CONFLICT');
      const stalePreparation = await c.env.commit({ operationId: id(13), preparationId: selected.id });
      check('configuration and preference changes invalidate prepared writes',
        !stalePreparation.ok && stalePreparation.error.code === 'ENV_PREPARATION_STALE' && (await observe()).text === original);
      const stalePreference = await c.env.prepareApply({ ...request, configs: refs((await configs()).filter(config => config.id === a.id || config.id === b.id)) });
      check('observer stale global preference revision is rejected', !stalePreference.ok && stalePreference.error.code === 'ENV_CONFLICT');
      await testing.observerReady('env-stale');
      await wait(() => count('applied') >= 1 && count('applied-record') >= 1);
      check('first write and applied record are distinct notifications', count('applied') === 1);
      check('observer sees full replacement remove target-only keys', (await observe()).text === second);
      await testing.observerReady('env-applied');
      await wait(() => count('imported') >= 1);
      const imported = await configs(), externalRead = await observe();
      check('external import adds a configuration and preserves first original',
        imported.length === 4 && imported.find(config => config.id === id(5))?.text === external
        && imported.find(config => config.id === targetId)?.text === original
        && externalRead.text === external && !externalRead.target.externalChange);
      await testing.observerReady('env-imported');
      await wait(() => count('applied') >= 2);
      const recovered = take(await c.env.getOperation({ operationId: id(12) }));
      check('observer queries the committed receipt after reply loss',
        recovered.outcome === 'committed' && recovered.current === 'matchesIntended' && (await observe()).text === updated);
      await testing.observerReady('env-replied');
      await wait(() => count('restored') >= 1);
      await verifySaved();
      await verifyUnknown('unknown receipt remains unchanged after normal-target writes');
      await testing.observerReady('env-final');
    } else {
      await testing.waitForObserver('env');
      take(await c.projects.create({ id: projectId, name: '环境桌面验证' }));
      const selected = take(await c.env.chooseTarget({ mode: 'existing' }));
      check('desktop chooser grants an existing local target', !selected.canceled && selected.selectionId !== null);
      const target = take(await c.env.registerTarget({ id: targetId, projectId, selectionId: selected.selectionId! }));
      check('registration captures first original before configurations change', target.initialization === 'ready'
        && target.original.state === 'present' && (await observe()).text === original);
      take(await c.env.createConfig({ id: id(3), targetId, name: 'First', text: first }));
      take(await c.env.createConfig({ id: id(4), targetId, name: 'Second', text: second }));
      await testing.waitForObserver('env-captured');
      take(await c.env.updateConfig({ id: id(3), expectedRevision: 1, changes: { text: updated } }));
      take(await c.env.setPreferences({ expectedRevision: 1, laterWins: true }));
      await testing.waitForObserver('env-stale');
      const saved = await configs(), a = saved.find(config => config.id === id(3))!, b = saved.find(config => config.id === id(4))!;
      const request = { targetId, configs: refs([a, b]), preferenceRevision: 2, choices: [] };
      const reversed = take(await c.env.prepareApply({ ...request, configs: refs([b, a]) }));
      const prepared = take(await c.env.prepareApply(request));
      check('global preference respects explicit configuration order', reversed.ready && reversed.text === updated && prepared.ready && prepared.text === second);
      const applied = take(await c.env.commit({ operationId: id(10), preparationId: prepared.id }));
      check('apply fully replaces the local file', applied.outcome === 'committed' && applied.changed === true && (await observe()).text === second);
      await testing.waitForObserver('env-applied');
      await testing.envAction('write-external');
      const changed = await observe();
      check('external file edit is observed before import', changed.text === external && changed.target.externalChange);
      const imported = take(await c.env.importObserved({ targetId, observationRevision: changed.target.observationRevision, configId: id(5) }));
      check('external import creates an additional configuration', imported.text === external && (await configs()).length === 4);
      await testing.waitForObserver('env-imported');
      const lossPreparation = take(await c.env.prepareApply({ ...request, configs: refs([a]) }));
      await testing.envAction('lose-next-commit-reply');
      const lost = await c.env.commit({ operationId: id(12), preparationId: lossPreparation.id });
      check('lost successful commit reply carries the operation ID',
        !lost.ok && lost.error.code === 'OUTCOME_UNKNOWN' && lost.error.operationId === id(12));
      const receipt = take(await c.env.getOperation({ operationId: id(12) }));
      check('query reconciles lost reply without resubmitting the write',
        receipt.outcome === 'committed' && receipt.changed === true && receipt.current === 'matchesIntended');
      await testing.waitForObserver('env-replied');
      const restore = take(await c.env.prepareRestore({ targetId }));
      take(await c.env.commit({ operationId: id(11), preparationId: restore.id }));
      await testing.waitForObserver('env-final');
      await verifySaved();
      await verifyUnknown('unknown receipt remains unchanged after normal-target writes');
    }
    return { passed: true, checks };
  } catch (error) {
    return { passed: false, checks, error: error instanceof Error && error.message.startsWith('env: ') ? error.message : 'env: desktop flow failed' };
  } finally { clearTimeout(timer); off(); }
}
