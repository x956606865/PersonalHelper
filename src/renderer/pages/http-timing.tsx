import type {HttpTiming} from '../../contracts/http-history';

export function HttpTimingDetails({timing,elapsed}:{timing:HttpTiming;elapsed:number}){
  const phases=[
    {name:'获取 Token',ms:timing.oauthMs,reused:timing.oauthReused},
    {name:'等待响应头',ms:timing.headersMs},
    {name:'接收正文',ms:timing.bodyMs},
  ];
  return <section className="http-timing" aria-label="耗时明细"><dl>
    {phases.map(({name,ms,reused})=>ms===undefined?null:<div key={name}>
      <dt>{name}</dt><dd>
        <span className="http-timing-track" aria-hidden="true"><i style={{width:100*ms/(elapsed||1)+'%'}}/></span>
        <span>{reused?'已复用':ms+' ms'}</span>
      </dd>
    </div>)}
  </dl></section>;
}
