import { api } from '../lib/bridge';
import { SharedClipboardTool } from './shared-clipboard';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import {
  HASH_ALGORITHMS, UUID_BATCH_LIMIT, base64Decode, base64Encode, convertLocalTime, decodeJwt, fromTimestamp, generateUuids, hash,
  hexDecode, hexEncode, hmac, listTimeZones, parseUuid, toTimestamp, urlDecode, urlEncode, zonesAt,
} from '../../tools';
import type { Digest, HashAlgorithm, ToolError, ToolResult, ZoneTime } from '../../tools';
import { Icon } from '../components/icon';
import { Notice, useToast } from '../components/ui';

type ToolId = 'shared-clipboard' | 'uuid' | 'encoding' | 'hash' | 'jwt' | 'time' | 'zones';
const TOOLS: Array<{ id: ToolId; label: string; hint: string }> = [
  { id: 'shared-clipboard', label: '共享剪贴板', hint: '局域网收发文字与图片' },
  { id: 'uuid', label: 'UUID', hint: '生成与解析 v4、v7' },
  { id: 'encoding', label: '编码', hint: 'Base64、URL、Hex' },
  { id: 'hash', label: '哈希', hint: 'MD5、SHA、HMAC' },
  { id: 'jwt', label: 'JWT 解码', hint: '查看头部与载荷' },
  { id: 'time', label: '时间戳', hint: '秒、毫秒与日期互转' },
  { id: 'zones', label: '时区', hint: '世界时钟与时间换算' },
];

/** Long local times, e.g. 2026/10/21 17:00:00, in the Mac's zone. */
const localTime = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function relative(ms: number): string {
  const abs = Math.abs(ms), past = ms < 0;
  const [n, unit] = abs < 60_000 ? [Math.round(abs / 1000), '秒'] : abs < 3_600_000 ? [Math.round(abs / 60_000), '分钟']
    : abs < 86_400_000 ? [Math.round(abs / 3_600_000), '小时'] : abs < 60 * 86_400_000 ? [Math.round(abs / 86_400_000), '天']
    : abs < 730 * 86_400_000 ? [Math.round(abs / (30.44 * 86_400_000)), '个月'] : [Math.round(abs / (365.25 * 86_400_000)), '年'];
  return past ? `${n} ${unit}前` : `${n} ${unit}后`;
}

export function ToolsPage({ zone }: { zone: string }) {
  const [tool, setTool] = useState<ToolId>('uuid');
  return <div className="page">
    <div className="page-inner">
      <header className="page-head">
        <div>
          <h1 className="page-title">工具</h1>
        </div>
      </header>
      <div className="columns">
        <aside aria-label="工具" className="tool-nav">
          {TOOLS.map((t) => <button key={t.id} type="button" className="target-btn" aria-current={tool === t.id} onClick={() => setTool(t.id)}>
            <span style={{ fontSize: 13, fontWeight: 500 }}>{t.label}</span>
            <span className="caption muted">{t.hint}</span>
          </button>)}
        </aside>
        {/* Tools stay mounted so switching back keeps what was typed; hidden panels replay the fade-in when shown. */}
        <div className="tool-body">
          {tool === 'shared-clipboard' && <SharedClipboardTool client={api.sharedClipboard} copy={entry => api.sharedClipboard.restore(entry.id)} />}
          <div hidden={tool !== 'uuid'} className="swap-in stack-16"><UuidTool /></div>
          <div hidden={tool !== 'encoding'} className="swap-in stack-16"><EncodingTool /></div>
          <div hidden={tool !== 'hash'} className="swap-in stack-16"><HashTool /></div>
          <div hidden={tool !== 'jwt'} className="swap-in stack-16"><JwtTool /></div>
          <div hidden={tool !== 'time'} className="swap-in stack-16"><TimeTool zone={zone} /></div>
          <div hidden={tool !== 'zones'} className="swap-in stack-16"><ZoneTool zone={zone} active={tool === 'zones'} /></div>
        </div>
      </div>
    </div>
  </div>;
}

function Card({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="card tool-card">
    <div className="card-head"><h2 className="card-title">{title}</h2>{actions && <div className="field-row">{actions}</div>}</div>
    {children}
  </section>;
}

function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
  const toast = useToast();
  return <button type="button" className="btn btn-xs btn-ghost" disabled={!text} onClick={() => {
    navigator.clipboard.writeText(text).then(() => toast('success', '已复制'), () => toast('error', '没有复制成功'));
  }}><Icon name="copy" size={12} />{label}</button>;
}

/** One labelled result line with its own copy button. */
function Out({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  return <div className="tool-out">
    <span className="caption muted tool-out-label">{label}</span>
    <span className={`tool-out-value${mono ? ' mono' : ''}`} data-selectable>{value}</span>
    <CopyButton text={value} label="" />
  </div>;
}

/** Errors with a position offer to jump there instead of moving the caret while the user types. */
function ToolErrorNotice({ error, input }: { error: ToolError; input?: RefObject<HTMLTextAreaElement | HTMLInputElement | null> }) {
  const at = error.position;
  return <Notice tone="error" actions={at !== undefined && input ? <button type="button" className="btn btn-sm btn-ghost" onClick={() => {
    const el = input.current; if (!el) return;
    el.focus(); el.setSelectionRange(at, at + 1);
  }}>定位</button> : undefined}>{error.message}</Notice>;
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return <div className="segmented" role="group" aria-label={label}>
    {options.map(([v, text]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>{text}</button>)}
  </div>;
}

function useNow(stepMs: number, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), stepMs);
    return () => clearInterval(id);
  }, [stepMs, active]);
  return now;
}

function UuidTool() {
  const [version, setVersion] = useState<'4' | '7'>('7');
  const [count, setCount] = useState('5');
  const [uppercase, setUppercase] = useState(false);
  const [hyphens, setHyphens] = useState(true);
  const [result, setResult] = useState<ToolResult<string[]>>();
  const [text, setText] = useState('');
  const generate = () => setResult(generateUuids({ version: Number(version) as 4 | 7, count: Number(count), uppercase, hyphens }));
  useEffect(generate, [version, uppercase, hyphens]);
  const parsed = useMemo(() => text.trim() ? parseUuid(text) : undefined, [text]);
  const output = result?.ok ? result.value.join('\n') : '';
  return <>
    <Card title="生成" actions={<CopyButton text={output} label="全部复制" />}>
      <div className="field-row">
        <Segmented label="版本" value={version} options={[['7', 'v7（按时间有序）'], ['4', 'v4（随机）']]} onChange={setVersion} />
        <label className="caption muted" htmlFor="uuid-count">数量</label>
        <input id="uuid-count" className="input num" style={{ width: 72 }} type="number" min={1} max={UUID_BATCH_LIMIT} value={count}
          onChange={(e) => setCount(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') generate(); }} />
        <label className="checkbox-label"><input type="checkbox" checked={uppercase} onChange={(e) => setUppercase(e.target.checked)} />大写</label>
        <label className="checkbox-label"><input type="checkbox" checked={hyphens} onChange={(e) => setHyphens(e.target.checked)} />连字符</label>
        <span className="grow" />
        <button type="button" className="btn btn-sm btn-primary" onClick={generate}><Icon name="refresh" size={14} />生成</button>
      </div>
      {result && !result.ok && <ToolErrorNotice error={result.error} />}
      {result?.ok && <textarea className="textarea code-area tool-output" readOnly value={output} aria-label="生成的 UUID" rows={Math.min(result.value.length, 10)} />}
    </Card>
    <Card title="解析">
      <input className="input full mono" placeholder="粘贴 UUID，大小写、无连字符、{…}、urn:uuid: 都可以" value={text} onChange={(e) => setText(e.target.value)} aria-label="要解析的 UUID" spellCheck={false} />
      {parsed && !parsed.ok && <ToolErrorNotice error={parsed.error} />}
      {parsed?.ok && <div className="tool-outs">
        <Out label="标准格式" value={parsed.value.canonical} />
        <Out label="版本" value={`v${parsed.value.version}`} />
        <Out label="变体" value={{ ncs: 'NCS（保留）', rfc9562: 'RFC 9562', microsoft: 'Microsoft（保留）', future: '保留给未来' }[parsed.value.variant]} mono={false} />
        {parsed.value.timestamp && <Out label="生成时间" value={`${localTime(parsed.value.timestamp)}（${parsed.value.timestamp}）`} />}
      </div>}
    </Card>
  </>;
}

type Codec = 'base64' | 'url' | 'hex';
function EncodingTool() {
  const [codec, setCodec] = useState<Codec>('base64');
  const [direction, setDirection] = useState<'encode' | 'decode'>('encode');
  const [urlSafe, setUrlSafe] = useState(false);
  const [padding, setPadding] = useState(true);
  const [plusAsSpace, setPlusAsSpace] = useState(false);
  const [text, setText] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const result = useMemo((): ToolResult<string> | undefined => {
    if (!text) return undefined;
    if (codec === 'base64') return direction === 'encode' ? base64Encode(text, { urlSafe, padding }) : base64Decode(text);
    if (codec === 'url') return direction === 'encode' ? urlEncode(text) : urlDecode(text, { plusAsSpace });
    return direction === 'encode' ? hexEncode(text) : hexDecode(text);
  }, [codec, direction, urlSafe, padding, plusAsSpace, text]);
  const output = result?.ok ? result.value : '';
  const swap = () => { setText(output); setDirection((d) => d === 'encode' ? 'decode' : 'encode'); };
  return <Card title="编码与解码">
    <div className="field-row">
      <Segmented label="格式" value={codec} options={[['base64', 'Base64'], ['url', 'URL'], ['hex', 'Hex']]} onChange={setCodec} />
      <Segmented label="方向" value={direction} options={[['encode', '编码'], ['decode', '解码']]} onChange={setDirection} />
      {codec === 'base64' && direction === 'encode' && <>
        <label className="checkbox-label"><input type="checkbox" checked={urlSafe} onChange={(e) => setUrlSafe(e.target.checked)} />URL 安全</label>
        <label className="checkbox-label"><input type="checkbox" checked={padding} onChange={(e) => setPadding(e.target.checked)} />补 =</label>
      </>}
      {codec === 'url' && direction === 'decode' && <label className="checkbox-label"><input type="checkbox" checked={plusAsSpace} onChange={(e) => setPlusAsSpace(e.target.checked)} />+ 视为空格（表单查询串）</label>}
    </div>
    <div className="tool-pair">
      <div className="field"><span className="field-label tool-pair-head">{direction === 'encode' ? '原文' : codec === 'base64' ? 'Base64' : codec === 'url' ? '编码后的文本' : 'Hex'}</span>
        <textarea ref={input} className="textarea code-area" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label="输入"
          placeholder={direction === 'encode' ? '输入要编码的文本（按 UTF-8）' : codec === 'base64' ? '两种字母表都可以，可省略 =，忽略空白' : codec === 'hex' ? '忽略空白和 0x，大小写都可以' : '粘贴要解码的文本'} /></div>
      <div className="field"><span className="field-label tool-pair-head">结果
        <span className="field-row" style={{ gap: 4 }}>
          <button type="button" className="btn btn-xs btn-ghost" disabled={!output} onClick={swap}><Icon name="swap" size={12} />交换</button>
          <CopyButton text={output} /></span></span>
        <textarea className="textarea code-area" readOnly value={output} aria-label="结果" placeholder="结果会在这里显示" /></div>
    </div>
    {result && !result.ok && <ToolErrorNotice error={result.error} input={input} />}
  </Card>;
}

function HashTool() {
  const [text, setText] = useState('');
  const [useHmac, setUseHmac] = useState(false);
  const [key, setKey] = useState('');
  const [keyHex, setKeyHex] = useState(false);
  const [format, setFormat] = useState<'hex' | 'base64'>('hex');
  const [digests, setDigests] = useState<{ value?: Record<HashAlgorithm, Digest>; error?: ToolError; field?: 'text' | 'key' }>({});
  const generation = useRef(0);
  const keyInput = useRef<HTMLInputElement>(null);
  // Digests are async; only the newest input may land.
  useEffect(() => {
    const mine = ++generation.current;
    if (!text && !(useHmac && key)) { setDigests({}); return; }
    void Promise.all(HASH_ALGORITHMS.map((a) => useHmac ? hmac(text, { value: key, encoding: keyHex ? 'hex' : 'utf8' }, a) : hash(text, a))).then((results) => {
      if (mine !== generation.current) return;
      const failed = results.find((r) => !r.ok);
      if (failed && !failed.ok) { setDigests({ error: failed.error, field: useHmac && failed.error.code === 'invalid-input' ? 'key' : 'text' }); return; }
      setDigests({ value: Object.fromEntries(HASH_ALGORITHMS.map((a, i) => [a, (results[i] as { ok: true; value: Digest }).value])) as Record<HashAlgorithm, Digest> });
    });
  }, [text, useHmac, key, keyHex]);
  return <Card title={useHmac ? 'HMAC' : '哈希'} actions={<Segmented label="输出格式" value={format} options={[['hex', 'Hex'], ['base64', 'Base64']]} onChange={setFormat} />}>
    <textarea className="textarea code-area" style={{ minHeight: 140 }} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
      aria-label="要计算的文本" placeholder="输入文本（按 UTF-8 计算）" />
    <div className="field-row">
      <label className="checkbox-label"><input type="checkbox" checked={useHmac} onChange={(e) => setUseHmac(e.target.checked)} />HMAC</label>
      {useHmac && <>
        <input ref={keyInput} className="input mono grow" style={{ minWidth: 160 }} placeholder={keyHex ? '密钥（Hex）' : '密钥（文本）'} value={key}
          onChange={(e) => setKey(e.target.value)} aria-label="HMAC 密钥" spellCheck={false} autoComplete="off" />
        <Segmented label="密钥格式" value={keyHex ? 'hex' : 'utf8'} options={[['utf8', '文本'], ['hex', 'Hex']]} onChange={(v) => setKeyHex(v === 'hex')} />
      </>}
    </div>
    {digests.error && <ToolErrorNotice error={digests.error} input={digests.field === 'key' ? keyInput : undefined} />}
    {digests.value && <div className="tool-outs">{HASH_ALGORITHMS.map((a) => <Out key={a} label={a} value={digests.value![a][format]} />)}</div>}
    {!digests.value && !digests.error && <p className="caption muted">输入后自动计算 MD5、SHA-1、SHA-256、SHA-512。MD5 和 SHA-1 已不适合安全用途，只用于校验。</p>}
  </Card>;
}

function JwtTool() {
  const [token, setToken] = useState('');
  const now = useNow(1000, !!token.trim());
  const decoded = useMemo(() => token.trim() ? decodeJwt(token, () => now) : undefined, [token, now]);
  const d = decoded?.ok ? decoded.value : undefined;
  const claim = (name: 'exp' | 'iat' | 'nbf', label: string) => {
    const t = d?.times[name];
    return t && <div className="tool-out"><span className="caption muted tool-out-label">{label}</span>
      <span className="tool-out-value" data-selectable>{localTime(t.instant)} <span className="muted">（{relative(t.seconds * 1000 - now)}，<span className="mono">{t.seconds}</span>）</span></span></div>;
  };
  return <Card title="JWT 解码">
    <textarea className="textarea code-area" style={{ minHeight: 120 }} value={token} onChange={(e) => setToken(e.target.value)} spellCheck={false}
      aria-label="JWT" placeholder="粘贴 JWT，可带 Bearer 前缀" />
    <Notice tone="warning">只解码头部和载荷，<b>没有验证签名</b>。内容可能被篡改，不能据此判断令牌可信。</Notice>
    {decoded && !decoded.ok && <ToolErrorNotice error={decoded.error} />}
    {d && <>
      <div className="field-row">
        {d.expired === true && <span className="badge badge-danger">已过期</span>}
        {d.expired === false && <span className="badge badge-outline">未过期</span>}
        {d.notYetValid === true && <span className="badge badge-warning">尚未生效</span>}
        {typeof d.header.alg === 'string' && <span className="badge badge-outline mono">{d.header.alg}</span>}
      </div>
      {(d.times.exp || d.times.iat || d.times.nbf) && <div className="tool-outs">{claim('exp', '过期 exp')}{claim('iat', '签发 iat')}{claim('nbf', '生效 nbf')}</div>}
      <div className="tool-pair">
        <JsonBlock title="头部" value={d.header} />
        <JsonBlock title="载荷" value={d.payload} />
      </div>
      <div className="tool-outs"><Out label="签名（未验证）" value={d.signature || '（空）'} /></div>
    </>}
  </Card>;
}

function JsonBlock({ title, value }: { title: string; value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return <div className="field"><span className="field-label tool-pair-head">{title}<CopyButton text={text} /></span>
    <pre className="tool-json" data-selectable>{text}</pre></div>;
}

function ZoneSelect({ id, value, onChange, label }: { id: string; value: string; onChange: (z: string) => void; label: string }) {
  const listed = useMemo(listTimeZones, []);
  const zones = listed.includes(value) ? listed : [value, ...listed];
  return <select id={id} className="select tool-zone" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
    {zones.map((z) => <option key={z} value={z}>{z}</option>)}
  </select>;
}

function TimeTool({ zone: systemZone }: { zone: string }) {
  const now = useNow(1000);
  const [zone, setZone] = useState(systemZone);
  const [stamp, setStamp] = useState('');
  const [unit, setUnit] = useState<'auto' | 's' | 'ms'>('auto');
  const [date, setDate] = useState('');
  const stampInput = useRef<HTMLInputElement>(null);
  const fromStamp = useMemo(() => stamp.trim() ? fromTimestamp(stamp, { unit, timeZone: zone }) : undefined, [stamp, unit, zone]);
  const toStamp = useMemo(() => date.trim() ? toTimestamp(date, { timeZone: zone }) : undefined, [date, zone]);
  const nowLocal = zonesAt(now, [zone]);
  return <>
    <Card title="现在" actions={<>
      <label className="caption muted" htmlFor="time-zone">时区</label>
      <ZoneSelect id="time-zone" label="时区" value={zone} onChange={setZone} />
    </>}>
      <div className="tool-outs">
        <Out label="秒" value={String(Math.floor(now / 1000))} />
        <Out label="毫秒" value={String(now)} />
        {nowLocal.ok && <Out label="本地时间" value={`${nowLocal.value[0]!.local}（${nowLocal.value[0]!.offset}）`} />}
      </div>
    </Card>
    <Card title="时间戳 → 时间">
      <div className="field-row">
        <input ref={stampInput} className="input mono grow" style={{ minWidth: 180 }} placeholder="1700000000 或 1700000000000，可带小数" value={stamp}
          onChange={(e) => setStamp(e.target.value)} aria-label="时间戳" spellCheck={false} />
        <Segmented label="单位" value={unit} options={[['auto', '自动'], ['s', '秒'], ['ms', '毫秒']]} onChange={setUnit} />
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setStamp(String(Math.floor(Date.now() / 1000)))}>填入现在</button>
      </div>
      {fromStamp && !fromStamp.ok && <ToolErrorNotice error={fromStamp.error} />}
      {fromStamp?.ok && <div className="tool-outs">
        <Out label="识别为" value={fromStamp.value.unit === 's' ? '秒' : '毫秒'} mono={false} />
        <Out label="本地时间" value={fromStamp.value.local} />
        <Out label="ISO（带偏移）" value={fromStamp.value.offsetIso} />
        <Out label="ISO（UTC）" value={fromStamp.value.iso} />
        <Out label="相对现在" value={relative(fromStamp.value.epochMilliseconds - now)} mono={false} />
      </div>}
    </Card>
    <Card title="时间 → 时间戳">
      <div className="field-row">
        <input className="input mono grow" style={{ minWidth: 180 }} placeholder="2026-10-21 17:30:00，或带 Z／+08:00 的 ISO 时间" value={date}
          onChange={(e) => setDate(e.target.value)} aria-label="时间" spellCheck={false} />
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => { const z = zonesAt(Date.now(), [zone]); if (z.ok) setDate(z.value[0]!.local); }}>填入现在</button>
      </div>
      <p className="caption muted">不带偏移时按上方选择的时区 {zone} 理解。</p>
      {toStamp && !toStamp.ok && <ToolErrorNotice error={toStamp.error} />}
      {toStamp?.ok && <>
        <AdjustedNotice adjusted={toStamp.value.adjusted} />
        <div className="tool-outs">
          <Out label="秒" value={String(toStamp.value.epochSeconds)} />
          <Out label="毫秒" value={String(toStamp.value.epochMilliseconds)} />
          <Out label="ISO（带偏移）" value={toStamp.value.offsetIso} />
          <Out label="ISO（UTC）" value={toStamp.value.iso} />
        </div>
      </>}
    </Card>
  </>;
}

function AdjustedNotice({ adjusted }: { adjusted: 'gap' | 'overlap' | null }) {
  if (adjusted === 'gap') return <Notice tone="warning">这个时间因夏令时调整不存在，已顺延到调整之后。</Notice>;
  if (adjusted === 'overlap') return <Notice tone="info">这个时间因夏令时结束出现两次，取较早的一次。</Notice>;
  return null;
}

// Intl lists some zones under legacy names (Asia/Calcutta) yet accepts the current ones (Asia/Kolkata).
const isZone = (z: string) => !!z && zonesAt(0, [z]).ok;

const DEFAULT_ZONES = ['UTC', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'America/Los_Angeles'];

function ZoneTool({ zone: systemZone, active }: { zone: string; active: boolean }) {
  const [zones, setZones] = useState(() => [systemZone, ...DEFAULT_ZONES.filter((z) => z !== systemZone)]);
  const [mode, setMode] = useState<'now' | 'at'>('now');
  const [local, setLocal] = useState('');
  const [from, setFrom] = useState(systemZone);
  const [adding, setAdding] = useState('');
  const all = useMemo(listTimeZones, []);
  // The world clock only ticks while this tool is on screen.
  const now = useNow(1000, active && mode === 'now');
  const rows = useMemo((): ToolResult<{ list: ZoneTime[]; base: ZoneTime | undefined; adjusted: 'gap' | 'overlap' | null }> | undefined => {
    if (mode === 'now') { const r = zonesAt(now, zones); return r.ok ? { ok: true, value: { list: r.value, base: r.value.find((z) => z.timeZone === systemZone), adjusted: null } } : r; }
    if (!local.trim()) return undefined;
    const r = convertLocalTime(local, from, zones);
    return r.ok ? { ok: true, value: { list: r.value.targets, base: r.value.source, adjusted: r.value.adjusted } } : r;
  }, [mode, now, zones, local, from, systemZone]);
  const base = rows?.ok ? rows.value.base : undefined;
  const add = (z: string) => { if (isZone(z) && !zones.includes(z)) setZones([...zones, z]); setAdding(''); };
  const valid = isZone(adding.trim());

  return <Card title="时区" actions={<Segmented label="时间" value={mode} options={[['now', '现在'], ['at', '指定时间']]} onChange={setMode} />}>
    {mode === 'at' && <div className="field-row">
      <input className="input mono grow" style={{ minWidth: 180 }} placeholder="2026-10-21 09:00" value={local} onChange={(e) => setLocal(e.target.value)} aria-label="本地时间" spellCheck={false} />
      <span className="caption muted">在</span>
      <ZoneSelect id="zone-from" label="所在时区" value={from} onChange={setFrom} />
    </div>}
    {rows && !rows.ok && <ToolErrorNotice error={rows.error} />}
    {rows?.ok && <AdjustedNotice adjusted={rows.value.adjusted} />}
    {mode === 'at' && !local.trim() && <p className="caption muted">输入某个时区的本地时间，看它在下面各时区是几点。</p>}
    {rows?.ok && <div className="zone-list">
      {rows.value.list.map((z) => {
        const [day, time] = z.local.split(' ');
        const diff = base ? (z.offsetMinutes - base.offsetMinutes) / 60 : 0;
        const dayShift = base && day !== base.local.split(' ')[0] ? (day! > base.local.split(' ')[0]! ? '次日' : '前一日') : '';
        return <div key={z.timeZone} className="zone-row">
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="ellipsis" style={{ fontSize: 13, fontWeight: 500 }}>{z.timeZone}{z.timeZone === systemZone && <span className="caption muted">（本机）</span>}</div>
            <div className="caption muted">UTC{z.offset}{z.abbreviation && !/^(GMT|UTC)/.test(z.abbreviation) ? ` · ${z.abbreviation}` : ''}
              {z.dst && <span className="badge badge-outline" style={{ marginLeft: 6 }}>夏令时</span>}
              {base && base.timeZone !== z.timeZone && <span> · {diff === 0 ? '时间相同' : `${diff > 0 ? '快' : '慢'} ${Math.abs(diff)} 小时`}</span>}</div>
          </div>
          <div className="zone-time" data-selectable>
            <span className="mono num">{mode === 'now' ? time : time!.slice(0, 5)}</span>
            <span className="caption muted">{day}{dayShift && ` · ${dayShift}`}</span>
          </div>
          <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`移除 ${z.timeZone}`} disabled={zones.length <= 1}
            onClick={() => setZones(zones.filter((x) => x !== z.timeZone))}><Icon name="x" size={14} /></button>
        </div>;
      })}
    </div>}
    <div className="field-row">
      <input className="input grow" style={{ minWidth: 200 }} list="tool-zone-list" placeholder="添加时区，如 Asia/Shanghai、Europe/Paris" value={adding}
        onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && valid) add(adding.trim()); }} aria-label="添加时区" />
      <datalist id="tool-zone-list">{all.filter((z) => !zones.includes(z)).map((z) => <option key={z} value={z} />)}</datalist>
      <button type="button" className="btn btn-sm btn-secondary" disabled={!valid || zones.includes(adding.trim())} onClick={() => add(adding.trim())}><Icon name="plus" size={14} />添加</button>
    </div>
    <p className="caption muted">列表只在本次打开期间保留。时区缩写来自系统数据，没有通用缩写的只显示偏移。</p>
  </Card>;
}
