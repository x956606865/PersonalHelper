import {useState} from 'react';
import type {NginxView} from '../../contracts/terminal-nginx';
import type {NginxCertificateOperation,NginxCertificateStatus} from '../../contracts/terminal-nginx-certificate';
import {Icon} from '../components/icon';
import {api} from '../lib/bridge';

type Site=Extract<NginxView,{kind:'site'}>;

export function NginxCertificatePage({site,info,blocked,refresh,run,useCertificate}:{
  site:Site;info?:NginxCertificateStatus;blocked:boolean;refresh:()=>void;
  run:(action:NginxCertificateOperation)=>void;useCertificate:(certificate:string,key:string)=>void;
}) {
  const [email,setEmail]=useState(''),[accepted,setAccepted]=useState(false);
  const httpReady=site.port===80 || Boolean(site.tls);
  const usesPaths=info?.available && site.tls?.certificate===info.certificate && site.tls.key===info.key;
  return <section className="nginx-certificate">
    <header><h4>{site.tls?'站点正在提供的证书':"Let's Encrypt"}</h4>
      <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="刷新证书" title="刷新证书" disabled={blocked} onClick={refresh}><Icon name="refresh" size={14}/></button></header>
    {!info ? <p role="status">{blocked?'正在读取证书…':'无法读取证书信息。'}</p> : <>
      {site.tls && <>{info.served && <dl className="nginx-cert-info" aria-label="站点正在提供的证书">
        <dt>连接目标</dt><dd><code>{site.domain}:{site.port}</code></dd>
        <dt>签发机构</dt><dd>{info.served.issuer}</dd>
        <dt>到期时间</dt><dd>{info.served.expires}</dd>
      </dl>}{info.servedIssue && <p role="status">{info.servedIssue}</p>}<h4>Let's Encrypt</h4></>}
      {info.inspectionIssue && <p role="status">{info.inspectionIssue}</p>}
      {info.available && <dl className="nginx-cert-info" aria-label="Certbot 管理的证书">
        {info.issuer && <><dt>签发机构</dt><dd>{info.issuer}</dd></>}
        {info.expires && <><dt>到期时间</dt><dd>{info.expires}</dd></>}
        <dt>证书路径</dt><dd><code>{info.certificate}</code></dd>
        <dt>私钥路径</dt><dd><code>{info.key}</code></dd>
      </dl>}
      {info.available && <div className="nginx-cert-actions">
        {usesPaths ? <span className="nginx-cert-bound"><Icon name="circleCheck" size={14}/>站点已配置此路径</span> :
          <button type="button" className="btn btn-primary btn-sm" disabled={blocked} onClick={()=>useCertificate(info.certificate,info.key)}>用于此站点</button>}
        {info.installed && <button type="button" className="btn btn-secondary btn-sm" disabled={blocked} title="检查有效期并按需续期。已绑定的证书更新后，检查配置并重载 Nginx。" onClick={()=>run({action:'renew',domain:site.domain})}>续期证书</button>}
      </div>}
      {!info.installed ? <div className="nginx-cert-install"><p>{info.installCommand?'在当前主机安装 Certbot 后可申请与续期证书。':'未检测到 Certbot。请在当前主机安装后刷新。'}</p>
        {info.installCommand && <><code>{info.installCommand}</code>
          <button type="button" className="btn btn-secondary btn-sm" disabled={blocked} onClick={()=>run({action:'install',domain:site.domain})}><Icon name="download" size={14}/>安装 Certbot</button></>}
      </div> : !info.available && <form className="nginx-form" onSubmit={e=>{
        e.preventDefault();
        if(accepted && httpReady)run({action:'issue',domain:site.domain,email:email.trim()});
      }}>
        <p>{httpReady?'申请前，请确认域名已解析到此主机，且公网可访问 80 端口。签发后可在配置中启用 HTTPS。':'请先为此域名应用监听 80 端口的 HTTP 站点，确保域名解析到此主机且公网可访问。'}</p>
        {httpReady && <><label>联系邮箱<input type="email" required className="input" autoComplete="email" value={email} placeholder="admin@example.com" disabled={blocked} onChange={e=>setEmail(e.target.value)}/></label>
          <div className="nginx-cert-terms"><label className="nginx-checkbox"><input type="checkbox" checked={accepted} disabled={blocked} onChange={e=>setAccepted(e.target.checked)}/>同意 Let's Encrypt 服务条款</label>
            <a href="https://letsencrypt.org/repository/" onClick={e=>{e.preventDefault();void api.terminal!.openWebLink(e.currentTarget.href);}}>查看条款</a></div>
          <div className="nginx-form-actions"><button type="submit" className="btn btn-primary" disabled={blocked || !accepted || !email.trim()}>申请证书</button></div></>}
      </form>}
    </>}
  </section>;
}
