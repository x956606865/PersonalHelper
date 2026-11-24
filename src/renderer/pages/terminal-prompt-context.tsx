import { useState } from 'react';
import { Icon } from '../components/icon';
import { useToast } from '../components/ui';
import { api } from '../lib/bridge';
import type { useEditorRequest } from './terminal-editor-bridge';
import { quoteShellArgument } from '../../contracts/terminal-shell-argument';

export function TerminalPromptContext({ remote, paneId, directory, branch, ready, notice, request, run, focusEditor }: {
  remote?:string; paneId: string; directory: string; branch?: string; ready: boolean; notice: string;
  request: ReturnType<typeof useEditorRequest>; run: (command: string) => void; focusEditor: () => void;
}) {
  const [query, setQuery] = useState<string>();
  const [branches, setBranches] = useState<string[]>();
  const toast = useToast();
  const chooseDirectory = async () => {
    try {
      const selected = await api.terminal?.chooseDirectory(paneId);
      if (selected) run('cd -- ' + quoteShellArgument(selected));
      else focusEditor();
    } catch (error) { toast('error', String(error)); focusEditor(); }
  };
  const openBranches = () => {
    if (query !== undefined) { setQuery(undefined); focusEditor(); return; }
    setQuery(''); setBranches(undefined);
    request('b', '', 0, ({ rows, count }) => {
      if (count < 0) { setQuery(undefined); toast('error', '无法读取当前仓库的本地分支。'); focusEditor(); }
      else setBranches(rows);
    });
  };
  const visible = branches?.filter(name => name.toLowerCase().includes(query?.toLowerCase() ?? ''));
  return <div className="entry-directory" onClick={e => e.stopPropagation()}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setQuery(undefined); }}
    onKeyDown={e => {
      if (query !== undefined && e.key === 'Escape' && !e.nativeEvent.isComposing) {
        e.preventDefault(); e.stopPropagation(); setQuery(undefined); focusEditor();
      }
    }}>
    <>{remote ? <span title={remote+' · '+directory}>{remote} · {directory}</span> : <button type="button" disabled={!ready} title={directory} aria-label={'选择工作目录 · ' + directory} onClick={chooseDirectory}>
      <Icon name="folder" size={14}/><span>{directory}</span>
    </button>}</>
    {branch && <button type="button" disabled={!ready} title={'Git 分支 · ' + branch} aria-expanded={query !== undefined}
      onClick={openBranches}><Icon name="branch" size={14}/><span className="entry-branch">{branch}</span></button>}
    {notice && <output>{notice}</output>}
    {query !== undefined && <div className="entry-history entry-branch-picker" role="dialog" aria-label="切换本地分支">
      <div className="entry-history-query"><Icon name="search" size={14}/>
        <input autoFocus value={query} aria-label="搜索本地分支" placeholder="搜索本地分支" onChange={e => setQuery(e.target.value)}/>
      </div>
      <div className="entry-history-list">
        {visible?.map(name => <button type="button" key={name} aria-current={name === branch ? 'true' : undefined}
          onClick={() => { setQuery(undefined); run('git switch -- ' + quoteShellArgument(name)); }}>
          {name}{name === branch && <Icon name="check" size={14}/>}
        </button>)}
        {!visible?.length && <span>{branches ? '无匹配分支' : '正在读取分支…'}</span>}
      </div>
    </div>}
  </div>;
}
