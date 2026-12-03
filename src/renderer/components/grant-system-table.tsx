import {useMemo,useState} from 'react';
import type {TableDocument} from '../../contracts/tables';
import {Icon} from './icon';
import './grant-system-table.css';

export function GrantSystemTable({doc,onOpen,busy=false}:{doc:TableDocument;onOpen:(id:string)=>void;busy?:boolean}){
  const [search,setSearch]=useState(''),[cleanup,setCleanup]=useState(false),[index,setIndex]=useState(0);
  const [status,connection,database,source,role,project,time]=doc.columns.map(c=>c.id) as [string,string,string,string,string,string,string];
  const rows=useMemo(()=>{
    const term=search.trim().toLocaleLowerCase();
    return doc.rows.filter(r=>(!cleanup || r.cells[role]==='待清理') && (!term || [r.note,...Object.values(r.cells)].join(' ').toLocaleLowerCase().includes(term)));
  },[doc,role,search,cleanup]);
  const count=20,pages=Math.max(1,Math.ceil(rows.length/count)),page=Math.min(index,pages-1);
  return <section className="grant-system" aria-label="数据库临时授权">
    <div className="grant-system-tools"><label><Icon name="search" size={14}/><input type="search" aria-label="搜索用途" placeholder="搜索用途、项目或连接" value={search} onChange={e=>{setSearch(e.target.value);setIndex(0);}}/></label>
      <button className="btn btn-secondary btn-sm" aria-pressed={cleanup} onClick={()=>{setCleanup(!cleanup);setIndex(0);}}><Icon name={cleanup?'check':'filter'} size={14}/>待清理</button></div>
    <div className="grant-system-scroll"><table aria-label="全部临时授权"><colgroup><col className="grant-purpose"/><col className="grant-db"/><col/><col/></colgroup>
      <thead><tr><th>用途 / 来源</th><th>连接 / 库名</th><th>授权状态</th><th>角色状态</th></tr></thead>
      <tbody>{rows.slice(page*count,(page+1)*count).map(row=><tr key={row.id} onClick={()=>{if(!busy)onOpen(row.id);}}>
        <td><button className="grant-open" disabled={busy} title={row.note} onClick={e=>{e.stopPropagation();onOpen(row.id);}}>{row.note}</button>
          <small><span>{String(row.cells[source])}</span> · {String(row.cells[time])}</small></td>
        <td><span title={String(row.cells[project])}>{String(row.cells[connection])}</span><small>{String(row.cells[database])}</small></td>
        <td><span className="grant-status" data-active={row.cells[status]==='已授权'}>{String(row.cells[status])}</span></td>
        <td>{String(row.cells[role])}</td></tr>)}</tbody>
    </table>{rows.length===0&&<p className="grant-empty">{doc.rows.length?'没有符合条件的授权。':'尚无临时授权。'}</p>}</div>
    <footer><span>{rows.length} 条记录</span>{pages>1&&<div><button className="btn btn-ghost btn-sm" disabled={page===0} onClick={()=>setIndex(page-1)}>上一页</button>
      <span>{page+1} / {pages}</span><button className="btn btn-ghost btn-sm" disabled={page+1===pages} onClick={()=>setIndex(page+1)}>下一页</button></div>}</footer>
  </section>;
}
