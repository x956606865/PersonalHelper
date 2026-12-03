import { useState } from 'react';
import { documentCategoryLabels, documentCategorySchema, type DocumentCategory } from '../../contracts/project-content';
import './project-knowledge-docs.css';

export function DocumentCategoryOptions() {
  return <>{documentCategorySchema.options.map(category =>
    <option key={category} value={category}>{documentCategoryLabels[category]}</option>)}</>;
}

export function useDocumentFilters() {
  const [category, setCategory] = useState<DocumentCategory | ''>('');
  const [module, setModule] = useState('');
  return { category, setCategory, module, setModule };
}

export function DocumentFilters({ filters }: { filters: ReturnType<typeof useDocumentFilters> }) {
  return <div className="document-filters">
    <select className="input" aria-label="筛选文档分类" value={filters.category}
      onChange={e => filters.setCategory(e.target.value as DocumentCategory | '')}>
      <option value="">全部分类</option><DocumentCategoryOptions />
    </select>
    <input className="input" aria-label="筛选文档模块" placeholder="按模块筛选" maxLength={120}
      value={filters.module} onChange={e => filters.setModule(e.target.value)} />
  </div>;
}
