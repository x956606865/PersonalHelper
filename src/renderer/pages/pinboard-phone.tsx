import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Dialog } from '../components/ui';
import { api } from '../lib/bridge';

export function PhoneShare({ wallId, wallName, close }: {wallId:number; wallName:string; close:()=>void}) {
  const [urls,setUrls] = useState<string[]>([]);
  const [base,setBase] = useState('');
  const [error,setError] = useState('');
  const [code,setCode] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api.lanWeb.access().then(access => {
      if (!active) return;
      const addresses = access.urls.filter(value => !['127.0.0.1','localhost','[::1]'].includes(new URL(value).hostname));
      setUrls(addresses);
      setBase(addresses[0] ?? '');
      setCode(access.code);
      if (!addresses.length) setError(access.error ?? '请先连接局域网，再打开手机投放。');
    }, () => { if (active) setError('无法读取局域网地址'); });
    return () => { active = false; };
  }, []);
  const url = base && base + '/?wall=' + wallId;
  const image = useMemo(() => {
    if (!url) return;
    const qr = qrcode(0,'M');
    qr.addData(url); qr.make();
    return qr.createDataURL(7);
  },[url]);
  return <Dialog title="手机投放" description={'手机连接同一局域网，扫码打开「' + wallName + '」。'} onClose={close}
    footer={<button className="btn btn-secondary" onClick={close}>完成</button>}>
    <div className="wall-phone-qr">
      {image ? <img src={image} alt={'打开「' + wallName + '」的二维码'}/> : <span role="status">{error || '正在读取地址…'}</span>}
      {urls.length > 1 && <select className="input" aria-label="局域网地址" value={base} onChange={e => setBase(e.target.value)}>
        {urls.map(address => <option key={address}>{address}</option>)}</select>}
      {url && <code>{url}</code>}{code && <span>访问码 <code>{code}</code></span>}
    </div>
  </Dialog>;
}
