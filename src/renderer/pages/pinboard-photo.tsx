import { useLayoutEffect, useRef, useState } from 'react';
import { api } from '../lib/bridge';
import { Icon } from '../components/icon';

export function PhotoPreview({ id, close }: { id: number; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let active = true;
    api.pinboard.originalPhoto(id).then(image => { if (active) setSrc(image); }, () => { if (active) setFailed(true); });
    return () => { active = false; element.close(); };
  }, [id]);
  return <dialog className="wall-photo-preview" ref={dialog} aria-label="照片预览"
    onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    {src ? <img src={src} alt="照片原图" /> : <span role="status">{failed ? '无法读取照片原图' : '正在读取原图…'}</span>}
    <button className="btn btn-icon" type="button" aria-label="关闭照片预览" onClick={close}><Icon name="x" /></button>
  </dialog>;
}
