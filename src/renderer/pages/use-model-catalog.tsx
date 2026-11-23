import { useEffect, useState } from 'react';
import type { AiAction } from '../../contracts/ai';
import { api } from '../lib/bridge';

type CatalogRequest = Extract<AiAction,{kind:'listCapabilityModels'|'listProviderModels'}> | {kind:'testChat'; clientId:string};
export function useModelCatalog(request:CatalogRequest | undefined) {
  const [attempt,setAttempt] = useState(0);
  const [result,setResult] = useState<{request:CatalogRequest; attempt:number; models:string[]; imageModels?:string[]; error?:string}>();
  useEffect(() => {
    if (!request) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const {models = [], imageModels} = await api.ai.request(request);
        if (active) setResult({request,attempt,models,imageModels});
      } catch (error) {
        if (active) setResult({request,attempt,models:[],error:String(error).replace(/^Error: (?:Error invoking remote method '[^']+': Error: )?/, '')});
      }
    },400);
    return () => { active = false; clearTimeout(timer); };
  },[request,attempt]);
  const current = result?.request === request && result?.attempt === attempt ? result : undefined;
  return {models:current?.models ?? [], imageModels:current?.imageModels ?? [], loading:!!request && !current, error:current?.error,
    empty:!!current && !current.error && !current.models.length, retry:() => setAttempt(i => i+1)};
}

export function CatalogFeedback({catalog}: {catalog:ReturnType<typeof useModelCatalog>}) {
  if (!catalog.error && !catalog.empty) return null;
  return <div className="ai-actions" role="status"><span className="muted">{catalog.error ?? '供应商返回的模型列表为空。'} 可手动输入模型 ID。</span>
    <button className="btn btn-ghost btn-sm" type="button" onClick={catalog.retry}>重新拉取</button></div>;
}
