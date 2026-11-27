import type {ComposeContainerImpact} from '../contracts/terminal-docker';

const actions:Record<string,{label:string;priority:number}>={
  Recreated:{label:'重建',priority:4}, Created:{label:'创建',priority:3},
  Removed:{label:'移除',priority:4}, Restarted:{label:'重启',priority:3}, Stopped:{label:'停止',priority:2}, Started:{label:'启动',priority:1},
};

export function composeContainerImpact(output:string) {
  const warnings=new Set<string>();
  const containers=new Map<string,{label:string;priority:number}>();
  for(const line of output.trim().split('\n').filter(Boolean)){
    let event;
    try {event=JSON.parse(line);}catch{throw new Error('无法解析 Compose 预演结果：'+line.slice(0,240));}
    if(event?.level==='warning' && typeof event.msg==='string'){warnings.add(event.msg);continue;}
    if(event?.level==='info' || event?.level==='debug')continue;
    if(event?.level==='error')throw new Error('Compose 预演失败：'+String(event.msg??'未知错误'));
    if(typeof event?.id!=='string')throw new Error('Compose 未返回可识别的预演结果。');
    const match=/^(?:DRY-RUN MODE\s*-\s*)?Container (.+)$/.exec(event.id);
    if(!match || event.status==='Working')continue;
    if(typeof event.text!=='string' || !event.text.trim())throw new Error('Compose 缺少容器预演结果：'+match[1]);
    const state=event.text.replace(/^DRY-RUN MODE\s*-\s*/,'').trim();
    if(['Running','Healthy','Waiting'].includes(state))continue;
    const action=Object.hasOwn(actions,state)?actions[state]!:{label:state,priority:0};
    const name=match[1]!;
    if(!containers.has(name) || containers.get(name)!.priority<action.priority)containers.set(name,action);
  }
  const impact:ComposeContainerImpact[]=[...containers].sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true})).map(([name,{label}])=>({name,action:label}));
  return {containers:impact,warnings:[...warnings]};
}
