import {openTerminalTool} from './terminal-tool-picker.mjs';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import {once} from 'node:events';

export async function banner(port) {
  const socket=net.connect(port,'127.0.0.1');
  socket.once('end',()=>socket.destroy(new Error('Connection closed before the banner')));
  socket.setTimeout(5000,()=>socket.destroy(new Error('SSH banner timeout')));
  try {return String((await once(socket,'data'))[0]);}
  finally {socket.destroy();}
}
export async function checkTunnels({page,editor,shots}) {
  const listener=net.createServer();
  listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;
  try {
    await editor.fill('echo tunnel-draft');
    const open=()=>openTerminalTool(page,'SSH 隧道');
    await open();
    const dialog=page.getByRole('dialog',{name:'SSH 隧道'});
    const btn=label=>dialog.getByRole('button',{name:label,exact:true});
    await dialog.getByLabel('本机端口').fill(String(port));await dialog.getByLabel('远端端口').fill('22');
    await btn('开启转发').click();await dialog.getByRole('alert').waitFor();
    assert.equal(await dialog.getByText('监听中',{exact:true}).count(),0);
    await new Promise(resolve=>listener.close(resolve));
    await btn('开启转发').click();await dialog.getByText('监听中',{exact:true}).waitFor();
    assert.match(await banner(port),/^SSH-2\.0-/);
    await dialog.screenshot({path:path.join(shots,'forward.png')});
    await btn('关闭').click();assert.equal(await editor.inputValue(),'echo tunnel-draft');
    assert.match(await banner(port),/^SSH-2\.0-/);
    await open();await btn('停止').click();await dialog.getByText('已停止',{exact:true}).waitFor();
    await assert.rejects(banner(port),{code:'ECONNREFUSED'});
    await btn('启动').click();await dialog.getByText('监听中',{exact:true}).waitFor();
    assert.match(await banner(port),/^SSH-2\.0-/);
    await btn('停止').click();await btn('移除').click();await dialog.getByText('当前连接尚无端口转发。').waitFor();
    await btn('关闭').click();
    console.log('PASS: SSH tunnel conflict, real forwarded SSH banner, independent draft, stop/restart/remove');
  } finally {if(listener.listening)listener.close();}
}
