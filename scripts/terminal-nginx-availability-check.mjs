import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function verifySiteAvailability({panel,page,backend,https,domain,file}) {
  const peer='00-peer.test';
  const keys='/tmp/server-keys';
  const shots=path.resolve('docs/plans/assets/macos-terminal/nginx-availability');
  await mkdir(shots,{recursive:true});
  const button=name=>panel.getByRole('button',{name,exact:true});
  const capture=name=>panel.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
  const hash=file=>backend('sha256sum',file).split(' ')[0];
  const fingerprint=()=>backend('sh','-ec','openssl s_client -connect 127.0.0.1:443 -servername "$1" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256','--',domain);
  const peerResponse=()=>backend('curl','--cacert',keys+'/peer.crt','--resolve',peer+':443:127.0.0.1','-fsS','https://'+peer+'/');
  backend('openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-subj','/CN='+peer,
    '-addext','subjectAltName=DNS:'+peer,'-days','2','-keyout',keys+'/peer.key','-out',keys+'/peer.crt');
  await button('新增站点').click();
  await panel.getByLabel('域名',{exact:true}).fill(peer);
  await panel.getByLabel('站点类型').selectOption('static');await panel.getByLabel('站点目录').fill('/srv/www/frontend');
  await panel.getByLabel('协议').selectOption('https');await panel.getByLabel('证书路径').fill(keys+'/peer.crt');await panel.getByLabel('私钥路径').fill(keys+'/peer.key');
  await button('预览配置').click();await button('检查并应用').click();await button(peer).waitFor();
  assert.equal(peerResponse(),'SPA-B');assert.equal(https('/health'),'NODE-B /health|200');
  const before=hash(file),peerFile='/etc/nginx/http.d/reipanel-'+peer+'.conf',peerBefore=hash(peerFile),originalLeaf=fingerprint();
  await button(domain).click();await panel.getByLabel('上游地址').fill('http://127.0.0.1:3001');
  await button('停用站点').click();await button('启用站点').waitFor();
  assert.equal(await panel.getByLabel('上游地址').inputValue(),'http://127.0.0.1:3001');
  await button('测试请求').click();await panel.getByLabel('测试结果').filter({hasText:'503 Service Temporarily Unavailable'}).waitFor();
  const down=https('/health');assert.match(down,/\|503$/);assert.doesNotMatch(down,/NODE-B|SPA-B/);
  assert.equal(backend('curl','-s','--resolve',domain+':80:127.0.0.1','-o','/dev/null','-w','%{http_code}','http://'+domain+'/'), '503');
  assert.equal(fingerprint(),originalLeaf);assert.equal(peerResponse(),'SPA-B');await capture('disabled');
  await button('关闭').click();await openTerminalTool(page,'Nginx 管理');await button(domain).click();
  await button('启用站点').waitFor();assert.equal(await panel.getByLabel('上游地址').inputValue(),'http://127.0.0.1:3000');
  await button('启用站点').click();await button('停用站点').waitFor();
  assert.equal(hash(file),before);assert.equal(hash(peerFile),peerBefore);assert.equal(fingerprint(),originalLeaf);
  assert.equal(https('/health'),'NODE-B /health|200');assert.equal(peerResponse(),'SPA-B');
  await capture('enabled');
  await button(peer).click();await button('停用站点').click();await button('启用站点').waitFor();
  const disabledPeer=hash(peerFile);
  backend('mv','/srv/www/frontend/index.html','/srv/www/frontend/index.saved');
  await button('启用站点').click();await panel.getByRole('alert').filter({hasText:'缺少 index.html'}).waitFor();
  assert.equal(hash(peerFile),disabledPeer);assert.equal(https('/health'),'NODE-B /health|200');
  backend('mv','/srv/www/frontend/index.saved','/srv/www/frontend/index.html');
  await button('启用站点').click();await button('停用站点').waitFor();
  assert.equal(peerResponse(),'SPA-B');assert.equal(hash(peerFile),peerBefore);
  console.log(JSON.stringify({domain,peer,disabledHttp:503,disabledHttps:503,enabled:'NODE-B /health|200',peerResponse:peerResponse(),peerConfig:peerBefore,restoredConfig:before,certificate:originalLeaf}));
}
