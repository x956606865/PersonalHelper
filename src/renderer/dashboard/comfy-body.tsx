import { useEffect, useState } from 'react';
import type { DashboardCard } from '../../contracts/dashboard';
import type { ComfySnapshot } from '../../contracts/comfy-monitor';
import { api, errorText } from '../lib/bridge';
import { Skeleton } from '../components/ui';

function capacity(memory: { used: number; total: number }) {
  const gib = (bytes: number) => Number((bytes / 2 ** 30).toFixed(1));
  return gib(memory.used) + ' / ' + gib(memory.total) + ' GiB';
}

export function ComfyBody({ card }: { card: Extract<DashboardCard, { type: 'comfyui' }> }) {
  const [snapshot, setSnapshot] = useState<ComfySnapshot>();
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await api.dashboard.comfySnapshot({ cardId: card.id });
      if (!active) return;
      setSnapshot(result.ok ? result.value : { state: 'unavailable', message: errorText(result.error) });
      timer = setTimeout(() => void refresh(), 3000);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [card.id]);
  if (!snapshot) return <Skeleton rows={2} />;
  if (snapshot.state === 'unavailable') return <div className="comfy-body"><strong>无法读取</strong><span className="muted">{snapshot.message}</span></div>;
  const { running, pending, task, node, steps, vram, ram, cpu, gpu, device, latest } = snapshot;
  const status = running ? '运行中' : pending ? '等待执行' : '空闲';
  if (card.size === 's') return <div className="dash-figure">
    <strong className="comfy-state">{status}</strong>
    <span className="dash-figure-label">{running} 运行 · {pending} 排队</span>
  </div>;
  const large = card.size === 'l';
  return <div className={'comfy-body' + (large ? ' comfy-large' : '')}>
    <div className="comfy-row"><strong className="comfy-status"><i className={'status-dot ' + (running ? 'ok' : '')} />
      {status}{running > 1 ? ' ' + running : ''}</strong><span className="muted">{pending} 排队</span></div>
    {task && <div className="comfy-row"><span className="ellipsis" title={node}>{task}{node && ' · ' + node}</span>
      {steps && <span className="num">{steps.value} / {steps.max} 步</span>}</div>}
    {steps && <progress className="comfy-progress" aria-label="当前节点进度" value={steps.value} max={steps.max} />}
    {large && device && <strong className="comfy-device ellipsis" title={device}>{device}</strong>}
    {vram && <div className="comfy-row"><span className="muted">显存</span><span className="num">{capacity(vram)}</span></div>}
    {large && ram && <div className="comfy-row"><span className="muted">系统内存</span><span className="num">{capacity(ram)}</span></div>}
    {(cpu !== undefined || gpu !== undefined) && <div className="comfy-util num">
      {cpu !== undefined && <span>CPU {cpu}%</span>}{gpu !== undefined && <span>GPU {gpu}%</span>}</div>}
    {large && <div className="comfy-history"><span className="caption muted">最近任务</span>
      {latest ? <div className="comfy-row"><span>{latest.name}</span><span>{latest.status}{latest.seconds !== undefined && ' · ' + latest.seconds + ' 秒'}</span></div>
        : <span className="muted">{snapshot.historyUnavailable ? '暂时读不到历史记录' : '暂无记录'}</span>}</div>}
  </div>;
}
