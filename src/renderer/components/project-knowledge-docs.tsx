import { useState } from 'react';
import { documentCategoryLabels, documentCategorySchema, type DocumentCategory } from '../../contracts/project-content';
import { Icon } from './icon';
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

export function DocumentSearch({query,setQuery,filters}:{query:string;setQuery:(value:string)=>void;filters:ReturnType<typeof useDocumentFilters>}) {
  const [open,setOpen]=useState(false);
  const filtered=Boolean(filters.category || filters.module);
  return <><div className="doc-search">
    <label className="search full"><Icon name="search"/><input className="input" aria-label="搜索文档" placeholder="搜索标题或正文" value={query}
      maxLength={200} onChange={event=>setQuery(event.target.value)}/></label>
    <button type="button" className={'btn btn-sm btn-icon '+(filtered?'btn-secondary':'btn-ghost')}
      aria-label={filtered?'文档筛选（已启用）':'文档筛选'} aria-expanded={open} title="文档筛选" onClick={()=>setOpen(!open)}><Icon name="filter" size={16}/></button>
  </div>{open && <div className="document-filters">
    <select className="input" aria-label="筛选文档分类" value={filters.category}
      onChange={e => filters.setCategory(e.target.value as DocumentCategory | '')}>
      <option value="">全部分类</option><DocumentCategoryOptions />
    </select>
    <input className="input" aria-label="筛选文档模块" placeholder="按模块筛选" maxLength={120}
      value={filters.module} onChange={e => filters.setModule(e.target.value)} />
  </div>}</>;
}

export function DocumentActions({onCreate,onImport}:{onCreate:()=>void;onImport?:()=>void}) {
  return <div className="doc-directory-actions">
    <button type="button" className="btn btn-sm btn-secondary" onClick={onCreate}><Icon name="plus" size={14}/>新建文档</button>
    {onImport && <button type="button" className="btn btn-sm btn-ghost" onClick={onImport} aria-label="导入仓库文档" title="导入仓库文档"><Icon name="folderInput" size={14}/>导入</button>}
  </div>;
}
