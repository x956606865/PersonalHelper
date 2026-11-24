import type {HttpResponseSize} from '../../contracts/http-history';

export function HttpSizeDetails({size,truncated}:{size:HttpResponseSize;truncated:boolean}){
  const exact=(value:number)=>value.toLocaleString('zh-CN')+' 字节';
  return <section className="http-size" aria-label="响应大小明细"><dl>
    <div><dt>{truncated?'已保留正文（已截断）':'解码后正文'}</dt><dd>{exact(size.capturedBytes)}</dd></div>
    <div><dt>服务器声明的 Content-Length</dt><dd>{size.declaredBytes===undefined?'未声明':exact(size.declaredBytes)}</dd></div>
  </dl></section>;
}
