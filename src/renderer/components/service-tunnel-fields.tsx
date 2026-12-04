import { serviceTunnelSchema, type ServiceTunnel } from '../../contracts/service-tunnel';
import { SshFileField } from './ssh-file-field';

export function tunnelDraft(t?: ServiceTunnel) {
  return { host: t?.host ?? '', user: t?.user ?? '', port: t?.port?.toString() ?? '',
    method: t?.identity ? 'key' : 'config', config: t?.config ?? '', identity: t?.identity ?? '',
    localPort: t?.localPort.toString() ?? '', targetHost: t?.targetHost ?? '127.0.0.1', targetPort: t?.targetPort.toString() ?? '' };
}
type Draft = ReturnType<typeof tunnelDraft>;
const labels = { host: 'SSH 主机', user: '用户名', port: 'SSH 端口', identity: '私钥文件', config: 'SSH 配置文件',
  localPort: '本地转发端口', targetHost: '目标主机', targetPort: '目标端口' } as const;

export function parseTunnelDraft(d: Draft): ServiceTunnel | string {
  if (d.method === 'key' && !d.identity.trim()) return '请选择私钥文件，或填写文件的绝对路径。';
  const checked = serviceTunnelSchema.safeParse({ host: d.host.trim(), user: d.user.trim() || undefined,
    port: d.port ? Number(d.port) : undefined, identity: d.method === 'key' ? d.identity.trim() : undefined,
    config: d.config.trim() || undefined, localPort: Number(d.localPort), targetHost: d.targetHost.trim(), targetPort: Number(d.targetPort) });
  if (checked.success) return checked.data;
  const field = checked.error.issues[0]?.path[0] as keyof typeof labels;
  if (field === 'port' || field === 'targetPort' || field === 'localPort') return labels[field] + '需要填写 1 至 65535 的整数。';
  if (field === 'identity' || field === 'config') return '请填写' + labels[field] + '的绝对路径。';
  return '请填写有效的' + labels[field] + '。';
}

export function ServiceTunnelFields({ draft, change }: { draft: Draft; change: (draft: Draft) => void }) {
  const set = (key: keyof Draft, value: string) => change({ ...draft, [key]: value });
  function field(key: keyof typeof labels, placeholder: string, numeric = false) {
    return <label className="field">{labels[key]}<input className="input full" value={draft[key]} placeholder={placeholder}
      inputMode={numeric ? 'numeric' : 'text'} autoComplete="off" spellCheck={false} onChange={e => set(key, e.target.value)} /></label>;
  }
  return <>
    <div className="tunnel-address">{field('host', '主机地址或 SSH 别名')}{field('port', 'SSH 默认', true)}</div>
    <div className="tunnel-pair">{field('user', 'SSH 默认用户')}
      <label className="field">认证方式<select className="select" value={draft.method} onChange={e => set('method', e.target.value)}>
        <option value="config">OpenSSH 配置 / SSH Agent</option><option value="key">指定私钥</option>
      </select></label></div>
    {draft.method === 'key' && <SshFileField label="私钥文件" kind="identity" value={draft.identity} change={v => set('identity', v)} />}
    <details className="tunnel-config" open={draft.config ? true : undefined}><summary>自定义 SSH 配置文件</summary>
      <SshFileField label="SSH 配置文件" kind="config" optional value={draft.config} change={v => set('config', v)} /></details>
    <fieldset className="tunnel-forward"><legend>本地端口转发</legend>
      <div className="tunnel-forward-fields">{field('localPort', '例如 15432', true)}{field('targetHost', '目标地址')}{field('targetPort', '例如 5432', true)}</div>
      <span className="caption muted">通过本地转发端口检测监听状态。</span>
    </fieldset>
  </>;
}
