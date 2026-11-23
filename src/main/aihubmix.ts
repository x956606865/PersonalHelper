import { z } from 'zod';
import { requestHttp } from './chatgpt-auth';

const origins = new Set(['https://aihubmix.com','https://api.inferera.com']);
export function aiHubMixOrigin(baseUrl:string) {
  const url = new URL(baseUrl);
  if (origins.has(url.origin) && ['','/v1','/ai/v1'].includes(url.pathname.replace(/\/+$/, ''))) return url.origin;
}

export async function aiHubMixImageModels(origin:string) {
  const response = await requestHttp(origin + '/api/v1/models?type=image_generation');
  const list = z.object({data:z.array(z.object({model_id:z.string().min(1)}))}).safeParse(await response.json());
  if (!list.success) throw new Error('无法读取 AiHubMix 生图模型目录。');
  return list.data.data.map(entry => entry.model_id);
}

export function aiHubMixContentHeaders(url:URL,key:string) {
  if (origins.has(url.origin) && url.pathname.startsWith('/ai/v1/images/')) return {Authorization:'Bearer ' + key};
}
