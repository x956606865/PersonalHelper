import {useMemo} from 'react';
import {structuredPatch} from 'diff';

export function FileDiff({before,after,beforeLabel,afterLabel}:{before:string;after:string;beforeLabel:string;afterLabel:string}) {
  const patch=useMemo(()=>structuredPatch('','',before,after,undefined,undefined,{context:3,timeout:300}),[before,after]);
  if(!patch)return <div className="ssh-text-comparison"><label>{beforeLabel}<pre>{before}</pre></label><label>{afterLabel}<pre>{after}</pre></label></div>;
  return <pre className="ssh-text-diff" aria-label="文件差异" tabIndex={0}>{patch.hunks.map(hunk=>{
    const groups:{kind:string;lines:string[]}[]=[];
    for(const line of hunk.lines){
      const kind=line[0] ?? ' ';
      if(groups.at(-1)?.kind!==kind)groups.push({kind,lines:[]});
      groups.at(-1)!.lines.push(line);
    }
    return <span key={hunk.oldStart+'-'+hunk.newStart}><span className="ssh-diff-range">{'@@ -'+hunk.oldStart+','+hunk.oldLines+' +'+hunk.newStart+','+hunk.newLines+' @@\n'}</span>
      {groups.map((g,i)=><span key={i} data-change={g.kind}>{g.lines.join('\n')+'\n'}</span>)}</span>;
  })}</pre>;
}
