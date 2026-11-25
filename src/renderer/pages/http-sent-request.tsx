import type {SentRequest} from '../../contracts/http-history';

function HeaderTable({rows,label}:{rows:SentRequest['headers'];label:string}){
  return <table className="http-header-table" aria-label={label}><tbody>{rows.map(([key,value],i)=>
    <tr key={i}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody></table>;
}

export function SentRequestView({request}:{request:SentRequest}){
  const main:SentRequest['headers']=[],transport:SentRequest['headers']=[];
  for(const row of request.headers){
    const group=/^(?:connection|sec-fetch-mode|accept|accept-language|accept-encoding|content-length|user-agent)$/i.test(row[0])?transport:main;
    group.push(row);
  }
  return <section className="http-sent-request" aria-label="实际请求快照">
    <div className="http-sent-target"><strong>{request.environmentName}</strong><span className="http-method">{request.method}</span><code>{request.url}</code></div>
    <div><h3>请求头</h3>
      <HeaderTable rows={main} label="实际请求头"/>
      {!!transport.length && <details><summary>其他请求头（{transport.length}）</summary>
        <HeaderTable rows={transport} label="其他请求头"/></details>}
    </div>
    <div><h3>请求体</h3>
      {request.binary?<div className="http-sent-file"><strong>{request.binary.name}</strong><span>{request.binary.bytes.toLocaleString()} 字节</span></div>:request.multipart?<table className="http-header-table" aria-label="已发送表单"><tbody>{request.multipart.map((part,i)=>
        <tr key={i}><th scope="row">{part.name}</th><td>{part.file?'文件 · ':part.mediaType==='application/json'?'JSON · ':''}{part.value}</td></tr>)}</tbody></table>:
        request.body?<pre>{request.body}</pre>:<span className="http-muted">无正文</span>}
    </div>
  </section>;
}
