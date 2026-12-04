import { useState } from 'react';
import type { SshFileKind } from '../../contracts/ssh';
import { api } from '../lib/bridge';
import { Icon } from './icon';

export function SshFileField({kind,label,value,change,optional}:{kind:SshFileKind;label:string;value:string;change:(path:string)=>void;optional?:boolean}) {
  const [error,setError] = useState('');
  return <label className="ssh-field">{label}<span className="ssh-file">
    <input className="input" aria-label={label} placeholder={optional ? '可选' : '选择文件或输入绝对路径'} value={value} onChange={e=>change(e.target.value)}/>
    <button className="btn btn-secondary btn-sm" type="button" aria-label={'选择'+label} onClick={async () => {
      try { const selected=await api.terminal!.chooseSshFile(kind); if (selected) change(selected); setError(''); }
      catch { setError('无法打开文件选择器。'); }
    }}><Icon name="folder" size={14}/>选择</button>
  </span>{error && <span role="alert">{error}</span>}</label>;
}
