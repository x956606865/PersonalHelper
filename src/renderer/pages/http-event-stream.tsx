import type {HttpStreamEvent} from '../../contracts/http-client';

const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});

export function EventStreamView({events,state}:{events:HttpStreamEvent[];state:string}){
  return <div className="http-stream">
    <div className="http-stream-title"><h3>SSE 事件</h3><span role="status">{state} · {events.length} 条</span></div>
    <div className="http-stream-scroll"><table aria-label="SSE 事件">
      <thead><tr><th scope="col">接收时间</th><th scope="col">事件名</th><th scope="col">正文</th></tr></thead>
      <tbody>{events.map((event,index)=><tr key={index}>
        <td><time dateTime={new Date(event.receivedAt).toISOString()}>{clock.format(event.receivedAt)}</time></td>
        <td>{event.name}</td><td>{event.data}</td>
      </tr>)}</tbody>
    </table></div>
  </div>;
}
