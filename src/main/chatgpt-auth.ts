import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { net } from 'electron';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { z } from 'zod';
import { PRODUCT_NAME } from '../contracts/product';

const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
const directScope = 'chatgpt.tokens.use.direct';
const scope = 'openid profile email offline_access resource.invoke ' + directScope;
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), {
  [customFetch]: (url, options) => net.fetch(url, { ...options, credentials: 'omit' }),
});
const random = () => randomBytes(32).toString('base64url');
export const sessionSchema = z.object({
  access: z.string(), refresh: z.string(), idToken: z.string(), expires: z.number(), scope: z.string(),
});
export type Session = z.infer<typeof sessionSchema>;
interface Registration { clientId: string; subject: string; email?: string; session?: Session }

export function fetchHttpResponse(url: string, init: RequestInit = {}) {
  return net.fetch(url, {
    ...init, credentials: 'omit', redirect: 'error', signal: init.signal ?? AbortSignal.timeout(15000),
  }).catch(() => { throw new Error('无法连接服务，请检查地址和网络后重试。'); });
}

export async function requestHttp(url: string, init: RequestInit = {}) {
  const response = await fetchHttpResponse(url,init);
  if (response.ok) return response;
  if (response.status === 401 || response.status === 403) throw new Error('凭据无效或权限不足，请重新连接。');
  throw new Error('服务返回 HTTP ' + response.status + '。');
}

async function tokenRequest(fields: Record<string, string>, previous?: Session): Promise<Session> {
  const response = await requestHttp(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...fields, resource }),
  });
  const parsed = z.object({
    access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), id_token: z.string().min(1).optional(),
    expires_in: z.number().positive(), scope: z.string().optional(), token_type: z.string(),
  }).safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error('授权服务返回了无效的凭据，请重新登录。');
  const data = parsed.data;
  const granted = data.scope ?? previous?.scope ?? '';
  const refresh = data.refresh_token ?? previous?.refresh;
  // A refresh is not a new sign-in. Retain the ID token validated at sign-in.
  const idToken = previous?.idToken ?? data.id_token;
  if (data.token_type.toLowerCase() !== 'bearer' || !idToken || !refresh || !granted.split(/\s+/).includes(directScope))
    throw new Error('未取得 ChatGPT 套餐授权，请重新登录并允许使用套餐。');
  return { access: data.access_token, idToken, refresh, scope: granted, expires: Date.now() + data.expires_in * 1000 };
}

export function renew(clientId: string, session: Session) {
  return tokenRequest({ grant_type: 'refresh_token', client_id: clientId, refresh_token: session.refresh }, session);
}
export async function revoke(clientId: string, session: Session) {
  await requestHttp(issuer + '/api/accounts/oauth/revoke', { method: 'POST', body: new URLSearchParams({
    token: session.refresh, token_type_hint: 'refresh_token', client_id: clientId,
  }) });
}

export async function signIn(hostId: string, saved: Registration | undefined, open: (url: string) => Promise<void>, signal: AbortSignal) {
  const state = random(), nonce = random(), verifier = random();
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('无法启动本地登录回调。');
    const redirect = 'http://127.0.0.1:' + address.port + '/auth/callback';
    const params = new URLSearchParams({
      client_id: saved?.clientId ?? 'dynamic_agent_client', response_type: 'code', scope, resource,
      ext_agent_host_id: hostId, redirect_uri: redirect, nonce, state, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    if (!saved) params.set('agent_name_hint', PRODUCT_NAME);
    if (saved?.email) params.set('login_hint', saved.email);
    if (saved?.session) params.set('id_token_hint', saved.session.idToken);
    const { clientId, code } = await new Promise<{ clientId: string; code: string }>((resolve, reject) => {
      const cancel = () => reject(new Error('登录已取消或超时，请重试。'));
      if (signal.aborted) return cancel();
      signal.addEventListener('abort', cancel, { once: true });
      server.on('request', (req, res) => {
        const url = URL.parse(req.url ?? '/', redirect);
        if (!url || req.method !== 'GET' || url.origin !== new URL(redirect).origin || url.pathname !== '/auth/callback' || url.searchParams.get('state') !== state) {
          res.writeHead(400).end(); return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          .end('请返回 Rei 工作台查看登录结果。');
        if (url.searchParams.has('error')) return reject(new Error('登录未获授权，请在需要时重试。'));
        const clientId = url.searchParams.get('client_id') ?? saved?.clientId;
        const code = url.searchParams.get('code');
        if (!clientId || clientId === 'dynamic_agent_client' || !code || (saved && clientId !== saved.clientId))
          return reject(new Error('登录回调缺少有效的账号注册信息。'));
        resolve({ clientId, code });
      });
      void open(issuer + '/api/accounts/authorize?' + params).catch(() => reject(new Error('无法打开系统浏览器。')));
    });
    const session = await tokenRequest({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect });
    const { payload } = await jwtVerify(session.idToken, keys, {
      issuer, audience: clientId, algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'nonce'],
    }).catch(() => { throw new Error('无法验证 OpenAI 签名或身份，请重新登录。'); });
    if (!payload.sub || payload.nonce !== nonce || (saved && payload.sub !== saved.subject))
      throw new Error('登录身份与本次授权不一致。');
    signal.throwIfAborted();
    return { clientId, subject: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined, session };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
