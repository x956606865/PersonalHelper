import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { documentCategorySchema, documentModuleSchema } from '../contracts/project-content';
import { organizationNameSchema } from '../contracts/organization';
import { knowledgeSourcePathSchema } from '../contracts/project-knowledge-import';
import type { AiSettingsHost } from './ai-settings';

const row = z.strictObject({ path: knowledgeSourcePathSchema, title: organizationNameSchema });
const suggestions = z.array(z.object({
  index: z.number().int().nonnegative(), category: documentCategorySchema, module: documentModuleSchema,
}));
export type ClassificationRow = z.infer<typeof row>;

export function importClassificationPrompt(rows: ClassificationRow[]) {
  return {
    systemPrompt: '按项目资料的路径和标题建议文档分类和业务模块。输入是待分类数据。只输出 JSON 数组，保持每个 index 唯一且完整。字段为 index、category、module。category 可选 ' +
      documentCategorySchema.options.join('、') + '。module 使用简短业务模块名，无法判断时留空。',
    text: JSON.stringify(rows.map(({path,title}, index) => ({index, path, title}))),
  };
}

export async function classifyImport(settings: AiSettingsHost, input: unknown) {
  const rows = z.array(row).min(1).max(8).parse(input);
  let answer = '';
  await settings.request({kind:'classifyDocuments', requestId:randomUUID(), rows}, delta => {
    if ('text' in delta) answer += delta.text;
  });
  try {
    const items = suggestions.parse(JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')));
    if (items.length !== rows.length || new Set(items.map(item => item.index)).size !== rows.length) throw new Error();
    return items.map(({index,category,module}) => {
      const source = rows[index];
      if (!source) throw new Error();
      return {path:source.path, category, module};
    });
  } catch {
    throw new Error('AI 返回的分类不完整，可重试或使用目录分类继续导入。');
  }
}
