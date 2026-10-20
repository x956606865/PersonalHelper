import type { EnvChoice, EnvConfig, EnvConflict, EnvDiagnostic } from '../contracts/env';
import type { Result } from '../contracts/result';
import { success } from '../contracts/result';
import { envInvalid, parseEnvText } from './env-text';

export interface EnvMerge { text: string | null; conflicts: EnvConflict[]; diagnostics: EnvDiagnostic[] }
export function mergeEnvConfigs(configs: EnvConfig[], laterWins: boolean, choices: EnvChoice[]): Result<EnvMerge> {
  if (!configs.length || new Set(configs.map(c => c.id)).size !== configs.length
    || configs.some(c => c.targetId !== configs[0]!.targetId)) return envInvalid('configs', '选择同一目标内不重复的配置。');
  const docs = configs.map(c => parseEnvText(c.text));
  const diagnostics = docs.flatMap(d => d.diagnostics);
  if (configs.length === 1) return choices.length ? envInvalid('choices', '单配置不接受冲突选择。')
    : success({ text: configs[0]!.text, conflicts: [], diagnostics });
  if (diagnostics.some(d => d.severity === 'error')) return envInvalid('configs', '多配置合并前需要修正不支持的语法。');
  const sources = new Map<string, EnvChoice[]>();
  docs.forEach((doc, index) => {
    const config = configs[index]!;
    const effective = new Map(doc.assignments.map(a => [a.key, a]));
    for (const a of effective.values()) sources.set(a.key, [...sources.get(a.key) ?? [], {
      key: a.key, configId: config.id, revision: config.revision, occurrenceId: a.id,
    }]);
  });
  const conflicts = [...sources].filter(([, items]) => items.length > 1)
    .map(([key, items]) => ({ key, sources: items.map(({ key: _key, ...source }) => source) }));
  if (new Set(choices.map(c => c.key)).size !== choices.length || (laterWins && choices.length))
    return envInvalid('choices', '冲突选择重复或与后者覆盖偏好不符。');
  const conflictsByKey = new Map(conflicts.map(c => [c.key, c]));
  const choicesByKey = new Map(choices.map(c => [c.key, c]));
  for (const choice of choices) {
    const conflict = conflictsByKey.get(choice.key);
    if (!conflict?.sources.some(s => s.configId === choice.configId && s.revision === choice.revision && s.occurrenceId === choice.occurrenceId))
      return envInvalid('choices', '冲突来源已过期或不存在。');
  }
  if (!laterWins && choices.length !== conflicts.length) return success({ text: null, conflicts, diagnostics });
  const winners = new Map<string, EnvChoice>();
  for (const [key, items] of sources) winners.set(key, items.length === 1 || laterWins ? items.at(-1)! : choicesByKey.get(key)!);
  const pieces = docs.map((doc, index) => {
    let text = doc.text;
    for (const a of [...doc.assignments].reverse()) {
      const winner = winners.get(a.key)!;
      if (winner.configId !== configs[index]!.id || winner.occurrenceId !== a.id) text = text.slice(0, a.start) + text.slice(a.end);
    }
    return index > 0 && text.startsWith('\uFEFF') ? text.slice(1) : text;
  });
  let text = '';
  for (const piece of pieces) {
    if (text && text !== '\uFEFF' && !text.endsWith('\n') && piece) text += docs[0]!.newline;
    text += piece;
  }
  return success({ text, conflicts, diagnostics });
}
