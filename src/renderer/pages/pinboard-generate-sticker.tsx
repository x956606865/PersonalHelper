import { useEffect, useRef, useState } from 'react';
import { Dialog, Spinner } from '../components/ui';
import { api } from '../lib/bridge';
import type { ModelBinding } from '../../contracts/ai';
import { stickerCutout } from './sticker-cutout';

function message(error:unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '生成失败，请重试。';
}

export function GenerateStickerDialog({onClose,onBind,onAdd}:{onClose:()=>void; onBind:()=>void; onAdd:(png:string)=>Promise<void>}) {
  const [binding,setBinding] = useState<ModelBinding | null>();
  const [brief,setBrief] = useState('');
  const [preview,setPreview] = useState('');
  const [collected,setCollected] = useState(false);
  const [error,setError] = useState('');
  const [working,setWorking] = useState(false);
  const [saving,setSaving] = useState(false);
  const active = useRef<string | null>(null);
  useEffect(() => {
    let mounted = true;
    void api.ai.request({kind:'status'}).then(reply => { if (mounted) setBinding(reply.settings.image ?? null); },
      err => { if (mounted) setError(message(err)); });
    return () => {
      mounted = false;
      if (active.current) void api.ai.request({kind:'cancelSticker',requestId:active.current}).catch(() => {});
      active.current = null;
    };
  },[]);
  async function generate() {
    if (active.current || !brief.trim()) return;
    const id = active.current = crypto.randomUUID();
    setWorking(true); setError('');
    try {
      const reply = await api.ai.request({kind:'generateSticker', requestId:id, description:brief.trim()});
      if (active.current !== id) return;
      if (!reply.stickerImage) throw new Error('生图服务没有返回图片。');
      const png = await stickerCutout(reply.stickerImage);
      if (active.current === id) { setPreview(png); setCollected(false); }
    } catch (err) { if (active.current === id) setError(message(err)); }
    finally { if (active.current === id) { active.current=null; setWorking(false); } }
  }
  async function save(to: 'wall' | 'library') {
    setSaving(true); setError('');
    try {
      if (to === 'wall') { await onAdd(preview); onClose(); }
      else { await api.pinboard.saveSticker(preview); setCollected(true); }
    } catch (err) { setError(message(err)); }
    finally { setSaving(false); }
  }
  function dismiss() {
    if (!working && !saving && (!preview || collected)) onClose();
  }
  return <Dialog title="生成贴纸" onClose={onClose} onDismiss={dismiss} footer={<>
    <button className="btn btn-secondary" disabled={saving} onClick={onClose}>{working ? '停止并关闭' : collected && preview ? '关闭' : '取消'}</button>
    {binding === null && <button className="btn btn-primary" onClick={onBind}>去绑定</button>}
    {binding && <button className={'btn ' + (preview ? 'btn-secondary' : 'btn-primary')} disabled={!brief.trim() || saving || working} onClick={generate}>
      {working && <Spinner/>}{working ? '正在生成' : preview ? '重新生成' : '生成'}</button>}
    {preview && <button className="btn btn-secondary" disabled={collected || saving || working} onClick={() => save('library')}>
      {collected ? '已保存到贴纸库' : '保存到贴纸库'}</button>}
    {preview && <button className="btn btn-primary" disabled={saving || working} onClick={() => save('wall')}>贴到墙上</button>}
  </>}>
    {binding === undefined && !error && <Spinner/>}
    {binding === null && <p>先绑定图像生成提供商，就能用一句描述制作贴纸。</p>}
    {binding && <div className="sticker-generator">
      <label>贴纸描述<textarea autoFocus className="textarea" maxLength={2000} value={brief} disabled={working || saving}
        placeholder="例如，一只抱着咖啡杯打瞌睡的橘猫" onChange={e => { setBrief(e.target.value); setPreview(''); setError(''); }}/></label>
      {preview && <div className="generated-sticker-preview"><img src={preview} alt="生成的贴纸预览"/></div>}
      <span className="muted caption">{binding.provider} · {binding.model}</span>
    </div>}
    {error && <p role="alert" data-selectable className="danger-text sticker-error">{error}</p>}
  </Dialog>;
}
