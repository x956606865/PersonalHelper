import { z } from 'zod';
import type { ImageBinding } from '../contracts/ai';
import { aiHubMixContentHeaders, aiHubMixOrigin } from './aihubmix';
import { fetchHttpResponse } from './chatgpt-auth';

const stickerBrief = [
  'Design one die-cut journal sticker for a small pinboard. The user supplies the subject, mood, colours and optional lettering.',
  'Use their requested style. Otherwise use a warm hand-drawn illustration with simple shapes, a limited palette and a readable silhouette.',
  'Compose all requested elements as one compact motif, centered in a square with at least 10% clear margin on every side. Show the entire silhouette.',
  'Use a clean continuous contour. The app adds the white paper rim after cutting. Include lettering only when explicitly requested, verbatim.',
  'Exclude backgrounds, scenery, sheets of variations, checkerboards, cast shadows, frames and mockups.',
].join('\n');
const matte = 'Use a perfectly flat, untextured magenta (#FF00FF) background extending to every edge and through any holes in the silhouette. Reserve chroma magenta for the background; use rose or coral for pink artwork.';
const imageBlock = z.object({type:z.literal('image'), mime_type:z.enum(['image/png','image/jpeg','image/webp']), data:z.string().min(1)});

function detail(value:unknown) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

async function readImageReply(response:Response, key:string) {
  const body = await response.json().catch(() => null);
  if (response.ok && !body?.error) return body;

  const error = body?.error;
  const code = detail(error?.code) || detail(body?.code);
  const message = detail(error?.message) || detail(body?.message) || detail(error);
  // AiHubMix can append "(tid: req_...)" to the provider's message.
  const tid = detail(error?.tid) || detail(body?.tid) || detail(response.headers.get('tid')) || detail(response.headers.get('x-tid'))
    || message.match(/\btid\s*[:：=]\s*([\w.-]+)/i)?.[1];
  const lines = ['生图服务返回 HTTP ' + response.status];
  if (code) lines.push('code: ' + code);
  if (message) lines.push('message: ' + message);
  else if (response.status === 401 || response.status === 403) lines.push('凭据无效或权限不足，请重新连接。');
  if (tid) lines.push('tid: ' + tid);
  throw new Error(lines.join('\n').replaceAll(key,'[已隐藏]'));
}

export async function generateSticker(binding:ImageBinding & {key:string}, description:string, signal:AbortSignal) {
  const {provider,model,key} = binding;
  if (provider !== 'Google Gemini') {
    const baseUrl = provider === 'OpenAI 兼容' ? binding.baseUrl : 'https://api.openai.com/v1';
    const transparent = provider === 'OpenAI' && model !== 'gpt-image-2' && !model.startsWith('gpt-image-2-20');
    const prompt = [stickerBrief, transparent ? 'Deliver a transparent PNG with an alpha channel.' : matte,
      'Subject brief: ' + JSON.stringify(description)].join('\n');
    const origin = provider === 'OpenAI 兼容' ? aiHubMixOrigin(baseUrl) : undefined;
    if (origin && model.startsWith('gemini-')) {
      const response = await fetchHttpResponse(origin + '/gemini/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
        method:'POST',signal,headers:{'x-goog-api-key':key,'Content-Type':'application/json'},
        body:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],
          generationConfig:{responseModalities:['TEXT','IMAGE'],imageConfig:{aspectRatio:'1:1'}}}),
      });
      const body = await readImageReply(response,key);
      const inline = z.object({mimeType:z.enum(['image/png','image/jpeg','image/webp']),data:z.string().min(1)});
      for (const candidate of body?.candidates ?? []) {
        for (const part of candidate.content?.parts ?? []) {
          const image = inline.safeParse(part.inlineData);
          if (image.success && !part.thought) return 'data:' + image.data.mimeType + ';base64,' + image.data.data;
        }
      }
      throw new Error('Gemini 没有返回图片，请调整描述后重试。');
    }
    const imageBase = origin ? origin + '/ai/v1' : baseUrl;
    const gptImage = model.startsWith('gpt-image-') || model === 'chatgpt-image-latest';
    const response = await fetchHttpResponse(imageBase + '/images/generations', {
      method:'POST', signal, headers:{Authorization:'Bearer ' + key, 'Content-Type':'application/json'},
      body:JSON.stringify({
        model, prompt,
        ...((gptImage || provider === 'OpenAI') && {n:1, size:'1024x1024'}),
        ...(gptImage && (origin ? {extra:{quality:'low'}} : {quality:'low'})),
        ...(provider === 'OpenAI' && {output_format:'png'}),
        ...(transparent && {background:'transparent'}),
      }),
    });
    const body = await readImageReply(response,key);
    const images = z.array(z.object({b64_json:z.string().nullish(),url:z.string().nullish(),content_url:z.string().nullish()}))
      .safeParse(origin ? body?.output : body?.data);
    const image = images.success ? images.data[0] : undefined;
    if (image?.b64_json) return 'data:image/png;base64,' + image.b64_json;
    const imageUrl = origin ? image?.content_url : image?.url;
    if (provider === 'OpenAI 兼容' && imageUrl) {
      const url = URL.parse(imageUrl,origin);
      if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('生图服务返回的图片地址无效。');
      const download = await fetchHttpResponse(url.href, {signal,headers:origin ? aiHubMixContentHeaders(url,key) : undefined});
      if (!download.ok) await readImageReply(download,key);
      return 'data:image/png;base64,' + Buffer.from(await download.arrayBuffer()).toString('base64');
    }
  } else {
    const response = await fetchHttpResponse('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method:'POST', signal, headers:{'x-goog-api-key':key, 'Api-Revision':'2026-05-20', 'Content-Type':'application/json'},
      body:JSON.stringify({model, system_instruction:stickerBrief + '\n' + matte, input:description, response_format:{type:'image',aspect_ratio:'1:1'}}),
    });
    const result = z.object({steps:z.array(z.object({type:z.string(),content:z.array(z.unknown()).optional()}))}).safeParse(await readImageReply(response,key));
    if (result.success) for (const step of result.data.steps) {
      if (step.type !== 'model_output') continue;
      for (const part of step.content ?? []) {
        const image = imageBlock.safeParse(part);
        if (image.success) return 'data:' + image.data.mime_type + ';base64,' + image.data.data;
      }
    }
  }
  throw new Error('生图服务没有返回图片，请调整描述或检查绑定的模型。');
}
