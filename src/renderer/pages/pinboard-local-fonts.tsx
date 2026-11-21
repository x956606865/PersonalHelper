import { useEffect, useState } from 'react';

type FontWindow = Window & { queryLocalFonts?: () => Promise<{ family: string }[]> };
let cached: string[] | undefined;

export function LocalFontSelect({ value, change, disabled, defaultLabel }: {
  value: string; change: (name: string) => void; disabled: boolean; defaultLabel?: string;
}) {
  const [families, setFamilies] = useState(cached);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (cached) return;
    let active = true;
    async function load() {
      try {
        const fonts = await (window as FontWindow).queryLocalFonts?.();
        if (!fonts?.length) throw new Error('No local fonts returned');
        cached = [...new Set(fonts.map(f => f.family).filter(name => name && name.length <= 128))].sort((a,b) => a.localeCompare(b));
        if (active) setFamilies(cached);
      } catch { if (active) setFailed(true); }
    }
    void load();
    return () => { active = false; };
  }, [attempt]);
  return <label className="note-font-local">本机字体
    <select className="input" aria-label="本机字体列表" disabled={disabled || !families?.length} value={value} onChange={e => change(e.target.value)}>
      <option value="" disabled={!defaultLabel}>{families ? defaultLabel ?? '选择已安装的字体' : failed ? '字体列表读取失败' : '正在读取字体…'}</option>
      {value && !families?.includes(value) && <option value={value}>{value}</option>}
      {families?.map(name => <option key={name} value={name}>{name}</option>)}
    </select>
    {failed && <button className="btn btn-secondary" type="button" onClick={() => { setFailed(false); setAttempt(n => n+1); }}>重新读取字体</button>}
  </label>;
}
