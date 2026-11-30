import {useEffect, useRef, useState} from 'react';
import type {NginxRequest,NginxView} from '../../contracts/terminal-nginx';
import type {NginxCertificateOperation,NginxCertificateStatus} from '../../contracts/terminal-nginx-certificate';
import {Icon} from '../components/icon';
import {Dialog} from '../components/ui';
import {api} from '../lib/bridge';
import {useToolInstaller} from './use-tool-installer';
import {NginxCertificatePage} from './terminal-nginx-certificate';
import './terminal-nginx.css';

type Status = Extract<NginxView, {kind:'status'}>;
type Site = Extract<NginxView, {kind:'site'}>;
type Apply = Extract<NginxRequest,{kind:'apply'}>;
type Preview = Extract<NginxView, {kind:'preview'}>;
type Page = 'config' | 'certificate' | 'probe' | 'access' | 'error';
const actions: Record<Page,string> = {config:'配置', certificate:'证书', probe:'测试请求', access:'访问日志', error:'错误日志'};
const blankSite = {domain:'',port:'80',type:'proxy',https:false,upstream:'',root:'',spa:false,pathProxy:undefined as Site['pathProxy'],certificate:'',key:''};

function displayError(reason:unknown) {
  return String(reason).replace(/^(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/, '').replace(/^Error: /,'');
}

function ConfigDiff({before,after}:Preview) {
  const lines = (text:string) => text ? text.replace(/\n$/, '').split('\n') : [];
  const oldLines = lines(before), newLines = lines(after);
  let start=0, suffix=0;
  while (start<oldLines.length && start<newLines.length && oldLines[start]===newLines[start]) start++;
  while (suffix<oldLines.length-start && suffix<newLines.length-start && oldLines.at(-1-suffix)===newLines.at(-1-suffix)) suffix++;
  const rows = (values:string[], mark:string) => values.map((line,index)=><div data-mark={mark} key={mark+index}><span aria-hidden="true">{mark}</span>{line}</div>);
  return <div className="nginx-diff" aria-label="配置差异"><strong>配置差异</strong>{before===after ? <p>配置未改变</p> : <div className="nginx-diff-lines">
    {rows(oldLines.slice(0,start),' ')}{rows(oldLines.slice(start,oldLines.length-suffix),'−')}
    {rows(newLines.slice(start,newLines.length-suffix),'+')}{rows(suffix ? newLines.slice(-suffix) : [],' ')}
  </div>}</div>;
}

export function TerminalNginx({pane,host,close}:{pane:string;host:string;close:()=>void}) {
  const [status,setStatus]=useState<Status>();
  const [site,setSite]=useState<Site>();
  const [draft,setDraft]=useState(blankSite);
  const [preview,setPreview]=useState<Preview>();
  const [certificate,setCertificate]=useState<NginxCertificateStatus>();
  const pendingApply=useRef<Apply>(undefined);
  const certificateAction=useRef<NginxCertificateOperation>(undefined);
  const [page,setPage]=useState<Page>('config');
  const [logAuth,setLogAuth]=useState(false),password=useRef<HTMLInputElement>(null);
  const [output,setOutput]=useState(''), [message,setMessage]=useState(''), [error,setError]=useState('');
  const [busy,setBusy]=useState(false), lock=useRef(false), mounted=useRef(false);
  const request=(input:NginxRequest,secret?:string)=>api.terminal!.nginxRequest(pane,input,secret);

  async function perform<T>(action:()=>Promise<T>) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setMessage('');
    try {return await action();}
    catch(reason){if(mounted.current)setError(displayError(reason));}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  }
  function showSite(next?:Site,keepDraft=false) {
    setSite(next);if(!keepDraft)setDraft(next ? {
      domain:next.domain,port:String(next.port),type:next.root?'static':'proxy',https:!!next.tls,upstream:next.upstream,
      root:next.root??'',spa:next.spa??false,pathProxy:next.pathProxy,certificate:next.tls?.certificate??'',key:next.tls?.key??'',
    } : blankSite);setCertificate(undefined);
    setPreview(undefined);setLogAuth(false);setPage('config');setOutput('');setError('');setMessage('');
  }
  async function readSite(domain:string,keepDraft=false) {
    const next=await request({kind:'site',domain});
    if(mounted.current && next.kind==='site')showSite(next,keepDraft);
  }
  async function readStatus(initial=false) {
    const next=await request({kind:'status'});
    if(!mounted.current || next.kind!=='status')return;
    setStatus(next);
    if(initial && !next.managementIssue && next.sites.length){
      if(next.initialSite)showSite(next.initialSite);
      else await readSite(next.sites[0]!);
    }
    else if(!next.installed || (site && !next.sites.includes(site.domain)))showSite();
    return next;
  }
  useEffect(()=>{
    mounted.current=true;void perform(()=>readStatus(true).then(()=>{}));
    return ()=>{mounted.current=false;};
  },[pane]);
  async function applied(change:Apply,feedback:string) {
    const state=change.availability;
    await readStatus();await readSite(change.domain,Boolean(state));
    if(state)feedback=state==='disable'?'站点已停用，业务请求返回 503。':'站点已启用。';
    if(mounted.current)setMessage(feedback || '配置已应用');
  }
  async function readCertificate(domain:string) {
    const next=await api.terminal!.nginxCertificate(pane,domain);
    if(mounted.current)setCertificate(next);
    return next;
  }
  const installer=useToolInstaller(pane,(tool,code)=>{void perform(async()=>{
    if(tool==='nginx-certificate'){
      const op=certificateAction.current;
      if(!op)return;
      const next=await readCertificate(op.domain);
      if(code!==0)throw new Error('证书操作退出，退出码 '+code+'。请查看证书操作记录。');
      if(op.action==='install' && !next.installed)throw new Error('安装已结束，仍未检测到 Certbot。');
      if(op.action==='issue' && !next.available)throw new Error('签发已结束，仍未读取到域名证书。');
      if(mounted.current){
        if(op.action==='renew')setMessage(next.expires && next.expires===certificate?.expires?'续期检查已完成，证书到期时间未变。':'续期检查已完成。');
        else setMessage(op.action==='install'?'Certbot 已安装':'证书已签发，可用于此站点。');
      }
      return;
    }
    if(tool==='nginx-apply'){
      if(code!==0)throw new Error('应用配置失败，请查看上方终端诊断。');
      if(pendingApply.current)await applied(pendingApply.current,'配置已应用');
      return;
    }
    const next=await readStatus(true);
    if(code!==0)throw new Error('安装程序退出，退出码 '+code+'。');
    if(next && !next.installed)throw new Error('安装程序已结束，仍未检测到 Nginx。');
  });});
  const blocked=busy || installer.running;
  const failure=useRef<HTMLPreElement>(null);
  useEffect(()=>{
    if(error || installer.error)failure.current?.scrollIntoView({block:'nearest'});
  },[error,installer.error]);

  function edit(values:Partial<typeof draft>) {
    setDraft({...draft,...values});setPreview(undefined);setMessage('');setError('');
  }
  function editPathProxy(values:Partial<NonNullable<Site['pathProxy']>>) {
    if(draft.pathProxy)edit({pathProxy:{...draft.pathProxy,...values}});
  }
  async function save(mode:'preview'|'apply') {
    if(installer.running)return;
    const config={domain:draft.domain.trim(),port:Number(draft.port),
      upstream:draft.type==='static'?'':draft.upstream.trim(),
      ...(draft.type==='static' && {root:draft.root.trim(),spa:draft.spa,pathProxy:draft.pathProxy}),
      ...(draft.https && {tls:{certificate:draft.certificate.trim(),key:draft.key.trim()}})};
    if(mode==='preview'){
      await perform(async()=>{
        const result=await request({kind:'preview',...config});
        if(mounted.current && result.kind==='preview')setPreview(result);
      });
      return;
    }
    if(!preview || preview.before===preview.after)return;
    await applyChange({kind:'apply',...config,expected:preview.before});
  }
  async function applyChange(change:Apply) {
    const elevate=await perform(async()=>{
      const result=await request(change);
      if(!mounted.current)return;
      if(result.kind==='sudoRequired')return true;
      if(result.kind==='result')await applied(change,result.output);
    });
    if(elevate && mounted.current){
      pendingApply.current=change;
      await installer.apply(change);
    }
  }
  async function toggleSite() {
    if(!site || blocked)return;
    const availability:NonNullable<Apply['availability']>=site.enabled?'disable':'enable';
    const config={domain:site.domain,port:site.port,upstream:site.upstream,root:site.root,spa:site.spa,pathProxy:site.pathProxy,tls:site.tls,availability} as const;
    const check=await perform(()=>request({kind:'preview',...config}));
    if(check?.kind==='preview' && mounted.current)await applyChange({kind:'apply',...config,expected:check.before});
  }
  function openPage(value:Page,secret?:string) {
    if(!site)return;
    setPage(value);setError('');setMessage('');setOutput('');
    if(secret===undefined)setLogAuth(false);
    if(value==='config')return;
    if(value==='certificate'){
      setCertificate(undefined);
      void perform(()=>readCertificate(site.domain));return;
    }
    void perform(async()=>{
      const reply=await request(value==='probe' ? {kind:'probe',domain:site.domain,port:site.port} : {kind:'logs',domain:site.domain,channel:value},secret);
      if(!mounted.current)return;
      if(reply.kind==='sudoRequired')setLogAuth(true);
      if(reply.kind==='result'){setLogAuth(false);setOutput(reply.output || (value==='probe'?'响应正文为空':'暂无日志'));}
    });
  }
  function useCertificate(path:string,key:string) {
    edit({https:true,port:(!draft.https && draft.port==='80')?'443':draft.port,certificate:path,key});
    setPage('config');setMessage('证书路径已填入。预览并应用配置后即可启用 HTTPS。');
  }
  const ready=!!draft.domain.trim() && (draft.type==='static'?!!draft.root.trim() && (!draft.pathProxy || Boolean(draft.pathProxy.prefix.trim() && draft.pathProxy.upstream.trim())):!!draft.upstream.trim()) &&
    (!draft.https || (!!draft.certificate.trim() && !!draft.key.trim()));
  const stateText=!status ? '检测中' : !status.installed ? '未安装' : status.running ? '运行中' : '未运行';
  return <Dialog title="Nginx 管理" wide closeLabel={installer.running?undefined:'关闭'}
    onClose={()=>{if(!busy)close();}} onDismiss={()=>{if(!blocked)close();}}
    headerAction={installer.running && <button className="dialog-close btn btn-ghost btn-sm" onClick={close}>停止并关闭</button>}>
    <div className="nginx-panel">
      <div className="nginx-host"><Icon name="server" size={16}/><strong title={host}>{host}</strong>
        {status?.version && <code>{status.version}</code>}
        <span className="nginx-state" data-running={status?.running}><i/>{!status && error?'检测失败':stateText}</span>
        <button className="btn btn-icon btn-ghost btn-sm" aria-label="刷新 Nginx 状态" title="刷新 Nginx 状态" disabled={blocked} onClick={()=>void perform(async()=>{const next=await readStatus();if(site && next?.sites.includes(site.domain))await readSite(site.domain,true);})}><Icon name="refresh" size={14}/></button>
      </div>
      {status && !status.installed && <section className="nginx-install">
        <h3>安装 Nginx</h3>{status.installCommand ? <><code>{status.installCommand}</code>
          <button className="btn btn-primary" disabled={blocked} onClick={()=>void installer.start('nginx',status.installCommand!)}><Icon name="download" size={14}/>{installer.running?'正在安装…':'安装 Nginx'}</button></> : <p>当前主机未检测到可用的包管理器。</p>}
      </section>}
      {installer.console && <details className="nginx-console" open={installer.running || Boolean(installer.exitCode)}>
        <summary>{installer.name==='nginx-apply'?'配置操作记录':installer.name==='nginx-certificate'?'证书操作记录':'安装记录'}</summary>{installer.console}
      </details>}
      {status?.installed && <>
        <div className="nginx-entry"><Icon name="file" size={14}/><span>配置入口</span><code>{status.config}</code></div>
        {status.managementIssue ? <p className="notice" role="status">{status.managementIssue}</p> : <div className="nginx-work" data-sidebar={status.sites.length>0}>
          {status.sites.length>0 && <nav className="nginx-sites" aria-label="托管站点"><header><h3>站点</h3>
            <button className="btn btn-ghost btn-icon btn-sm" aria-label="新增站点" title="新增站点" disabled={blocked} onClick={()=>showSite()}><Icon name="plus" size={14}/></button></header>
            {status.sites.map(domain=><button className="nginx-site" key={domain} disabled={blocked} aria-pressed={site?.domain===domain}
              aria-label={domain} title={domain} onClick={()=>void perform(()=>readSite(domain))}><span>{domain}</span>{status.disabledSites?.includes(domain) && <small>已停用</small>}</button>)}
          </nav>}
          <section className="nginx-detail"><header className="nginx-site-heading"><h3>{site?.domain || '新增站点'}</h3>
            {site && <button type="button" className="btn btn-secondary btn-sm" disabled={blocked} onClick={()=>void toggleSite()}>{site.enabled?'停用站点':'启用站点'}</button>}</header>
            {site && <div className="nginx-tabs" role="group" aria-label="站点操作">{(Object.keys(actions) as Page[]).map(key=><button type="button" key={key} disabled={blocked} aria-pressed={page===key} onClick={()=>openPage(key)}>{actions[key]}</button>)}</div>}
            {page==='config' ? <form className="nginx-form" onSubmit={event=>{event.preventDefault();void save('preview');}}>
              <label>域名<input className="input" required value={draft.domain} disabled={blocked || !!site} placeholder="app.example.com" onChange={e=>edit({domain:e.target.value})}/></label>
              <div className="nginx-address">
                <label>站点类型<select className="input" value={draft.type} disabled={blocked} onChange={e=>edit({type:e.target.value})}>
                  <option value="proxy">反向代理</option><option value="static">静态站点</option></select></label>
                <label>协议<select className="input" value={draft.https?'https':'http'} disabled={blocked} onChange={e=>{
                  const https=e.target.value==='https';
                  edit({https,port:draft.port===(draft.https?'443':'80')?(https?'443':'80'):draft.port});
                }}><option value="http">HTTP</option><option value="https">HTTPS</option></select></label>
                <label>监听端口<input className="input" required type="number" min={1} max={65535} value={draft.port} disabled={blocked} onChange={e=>edit({port:e.target.value})}/></label>
              </div>
              {draft.type==='static' ? <><label>站点目录<input className="input" required placeholder="/srv/www/site" value={draft.root} disabled={blocked} onChange={e=>edit({root:e.target.value})}/></label>
                <label className="nginx-checkbox"><input type="checkbox" checked={draft.spa} disabled={blocked} onChange={e=>edit({spa:e.target.checked})}/>单页应用回退 <code>/index.html</code></label>
                {draft.pathProxy ? <fieldset className="nginx-route">
                  <legend>路径代理</legend>
                  <div className="nginx-route-match"><label>路径前缀<input className="input" required value={draft.pathProxy.prefix} disabled={blocked} onChange={e=>editPathProxy({prefix:e.target.value})}/></label>
                    <label>转发方式<select className="input" value={draft.pathProxy.stripPrefix?'strip':'keep'} disabled={blocked} onChange={e=>editPathProxy({stripPrefix:e.target.value==='strip'})}>
                      <option value="keep">保留前缀</option><option value="strip">去掉前缀</option></select></label></div>
                  <label>代理上游<input className="input" type="url" required placeholder="http://127.0.0.1:3000" value={draft.pathProxy.upstream} disabled={blocked} onChange={e=>editPathProxy({upstream:e.target.value.trim()})}/></label>
                  <button className="btn btn-ghost btn-sm" disabled={blocked} type="button" onClick={()=>edit({pathProxy:undefined})}>移除路径代理</button>
                </fieldset> : <button className="btn btn-secondary btn-sm nginx-add-route" type="button" disabled={blocked} onClick={()=>edit({pathProxy:{prefix:'/api/',upstream:'',stripPrefix:false}})}>
                  <Icon name="plus" size={14}/>添加路径代理</button>}</> :
                <label>上游地址<input className="input" required type="url" placeholder="http://127.0.0.1:3000" value={draft.upstream} disabled={blocked} onChange={e=>edit({upstream:e.target.value})}/></label>}
              {draft.https && <div className="nginx-key-paths"><label>证书路径<input className="input" required placeholder="/etc/ssl/site/fullchain.pem" value={draft.certificate} disabled={blocked} onChange={e=>edit({certificate:e.target.value})}/></label>
                <label>私钥路径<input className="input" required placeholder="/etc/ssl/site/privkey.pem" value={draft.key} disabled={blocked} onChange={e=>edit({key:e.target.value})}/></label>
                {!site && <p className="nginx-cert-hint">首次申请证书，可先将站点以 HTTP 应用到 80 端口，再打开「证书」。</p>}</div>}
              {preview && <ConfigDiff {...preview}/>}
              <div className="nginx-form-actions"><button type="submit" className={'btn '+(preview?'btn-secondary':'btn-primary')} disabled={blocked || !ready}>{preview?'重新预览':'预览配置'}</button>
                {preview && <button type="button" className="btn btn-primary" disabled={blocked || preview.before===preview.after} onClick={()=>void save('apply')}>检查并应用</button>}</div>
            </form> : page==='certificate' && site ? <NginxCertificatePage key={site.domain} site={site} info={certificate} blocked={blocked}
              refresh={()=>void perform(()=>readCertificate(site.domain))}
              run={op=>{setMessage('');setError('');certificateAction.current=op;void installer.certificate(op);}}
              useCertificate={useCertificate}/> : logAuth ? <form className="nginx-form" onSubmit={e=>{
              e.preventDefault();const field=password.current;
              if(field){const secret=field.value;field.value='';openPage(page,secret);}
            }}>
              <label>sudo 密码<input type="password" autoFocus autoComplete="off" required ref={password} disabled={blocked} className="input"/></label>
              <div className="nginx-form-actions"><button type="button" className="btn btn-secondary" disabled={blocked} onClick={()=>openPage('config')}>取消</button>
                <button type="submit" className="btn btn-primary" disabled={blocked}>读取日志</button></div>
            </form> : <pre className="nginx-output" aria-label={page==='probe'?'测试结果':actions[page]+'内容'}>{busy?'正在读取…':output}</pre>}
            {message && <div className="nginx-feedback" role="status"><Icon name="circleCheck" size={14}/><span>{message}</span></div>}
          </section>
        </div>}
      </>}
      {(error || installer.error) && <pre ref={failure} className="nginx-failure" role="alert">{error || displayError(installer.error)}</pre>}
    </div>
  </Dialog>;
}
