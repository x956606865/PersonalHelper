import type {BackgroundTask} from '../../contracts/terminal-background';

export function TransferProgress({task}:{task:BackgroundTask}){
  const transfer=task.transfer!;
  const {done,total,file,bytes}=transfer;
  const amount=bytes>=1048576?(bytes/1048576).toFixed(1)+' MiB':bytes>=1024?(bytes/1024).toFixed(1)+' KiB':bytes+' B';
  return <div className="ssh-transfer-progress">
    <div><strong>{done} / {total} 项已完成</strong>{file && <span title={bytes+' 字节'}>{amount}</span>}</div>
    {file && <code>{file}</code>}
  </div>;
}
