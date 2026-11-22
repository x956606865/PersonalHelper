import { z } from 'zod';
import { requestHttp } from './chatgpt-auth';

const stickerBrief = [
  'Design one die-cut journal sticker for a small pinboard. The user supplies the subject, mood, colours and optional lettering.',
  'Use their requested style. Otherwise use a warm hand-drawn illustration with simple shapes, a limited palette and a readable silhouette.',
  'Compose all requested elements as one compact motif, centered in a square with at least 10% clear margin on every side. Show the entire silhouette.',
  'Use a clean continuous contour. The app adds the white paper rim after cutting. Include lettering only when explicitly requested, verbatim.',
  'Exclude backgrounds, scenery, sheets of variations, checkerboards, cast shadows, frames and mockups.',
].join('\n');
const matte = 'Use a perfectly flat, untextured magenta (#FF00FF) background extending to every edge and through any holes in the silhouette. Reserve chroma magenta for the background; use rose or coral for pink artwork.';
const imageBlock = z.object({type:z.literal('image'), mime_type:z.enum(['image/png','image/jpeg','image/webp']), data:z.string().min(1)});

export async function generateSticker(binding:{provider:'OpenAI'|'Google Gemini'; model:string; key:string}, description:string, signal:AbortSignal) {
  const {provider,model,key} = binding;
  if (provider === 'OpenAI') {
    const transparent = model !== 'gpt-image-2' && !model.startsWith('gpt-image-2-20');
    const prompt = [stickerBrief, transparent ? 'Deliver a transparent PNG with an alpha channel.' : matte,
      'Subject brief: ' + JSON.stringify(description)].join('\n');
    const response = await requestHttp('https://api.openai.com/v1/images/generations', {
      method:'POST', signal, headers:{Authorization:'Bearer ' + key, 'Content-Type':'application/json'},
      body:JSON.stringify({model, prompt, n:1, size:'1024x1024', output_format:'png', ...(transparent && {background:'transparent'})}),
    });
    const result = z.object({data:z.array(z.object({b64_json:z.string().min(1)})).nonempty()}).safeParse(await response.json());
    if (result.success) return 'data:image/png;base64,' + result.data.data[0]!.b64_json;
  } else {
    const response = await requestHttp('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method:'POST', signal, headers:{'x-goog-api-key':key, 'Api-Revision':'2026-05-20', 'Content-Type':'application/json'},
      body:JSON.stringify({model, system_instruction:stickerBrief + '\n' + matte, input:description, response_format:{type:'image',aspect_ratio:'1:1'}}),
    });
    const result = z.object({steps:z.array(z.object({type:z.string(),content:z.array(z.unknown()).optional()}))}).safeParse(await response.json());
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
