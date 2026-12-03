import { z } from 'zod';
import { documentCategorySchema, documentModuleSchema, type DocumentCategory } from './project-content';

export const isKnowledgeDirectory = (name: string) => /^(?:ai-wiki|aiwiki|docs?)$/i.test(name);
export const isKnowledgeMarkdown = (name: string) => /\.(?:md|markdown)$/i.test(name);
export const knowledgeSourcePathSchema = z.string().max(4096).refine(value => {
  const parts = value.split('/');
  return parts.length >= 2 && isKnowledgeDirectory(parts[0]!) && isKnowledgeMarkdown(parts.at(-1)!) &&
    parts.every(part => part.length > 0 && !part.startsWith('.') && !/[\\\x00-\x1f]/.test(part));
}, '请选择 ai-wiki、aiwiki、doc 或 docs 目录内的 Markdown 文件。');

export interface KnowledgeImportRow {
  path: string;
  id: string;
  title: string;
  category: DocumentCategory;
  module: string;
  status: 'new' | 'update' | 'unchanged' | 'conflict' | 'unavailable';
  token: string;
  reason?: string;
}
export interface KnowledgeImportPreview { rows: KnowledgeImportRow[] }
const entrySchema = z.strictObject({ path: knowledgeSourcePathSchema, token: z.string().regex(/^[a-f0-9]{64}$/),
  category: documentCategorySchema.optional(), module: documentModuleSchema.optional() });
export const knowledgeImportEntriesSchema = z.array(entrySchema).min(1)
  .refine(entries => new Set(entries.map(entry => entry.path)).size === entries.length, '请选择不同的文件。');
export type KnowledgeImportEntry = z.infer<typeof entrySchema>;
export interface KnowledgeImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: { path: string; message: string }[];
}
