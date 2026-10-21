import { base64ToBytes } from './encoding';
import { decodeUtf8, fail, ok, utf8Bytes } from './result';
import type { ToolResult } from './result';

export interface JwtClaimTime { seconds: number; instant: string }
export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  /** The third segment as written; it is never checked. */
  signature: string;
  signatureVerified: false;
  times: { exp: JwtClaimTime | null; iat: JwtClaimTime | null; nbf: JwtClaimTime | null };
  /** Null when the claim is absent. */
  expired: boolean | null;
  notYetValid: boolean | null;
}

const SEGMENT = /^[A-Za-z0-9_-]*$/;
const PARTS = ['头部', '载荷'] as const;

function segmentJson(segment: string, index: 0 | 1): ToolResult<Record<string, unknown>> {
  const label = PARTS[index];
  if (!SEGMENT.test(segment)) return fail('invalid-input', `${label}含有 Base64URL 以外的字符。`);
  const bytes = base64ToBytes(segment); if (!bytes.ok) return fail('invalid-input', `${label}不是有效的 Base64URL。`);
  const text = decodeUtf8(bytes.value); if (!text.ok) return fail('invalid-input', `${label}不是有效的 UTF-8 文本。`);
  try {
    const value: unknown = JSON.parse(text.value);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? ok(value as Record<string, unknown>) : fail('invalid-input', `${label}不是 JSON 对象。`);
  } catch { return fail('invalid-input', `${label}不是有效的 JSON。`); }
}

function claimTime(value: unknown): JwtClaimTime | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const ms = value * 1000, date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : { seconds: value, instant: date.toISOString() };
}

/** R4: decodes header and payload only; the signature is shown as-is and never verified. */
export function decodeJwt(token: string, now: () => number = Date.now): ToolResult<DecodedJwt> {
  const size = utf8Bytes(token); if (!size.ok) return size;
  const parts = token.trim().replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) return fail('invalid-input', `JWT 应由三段组成，当前为 ${parts.length} 段。`);
  const header = segmentJson(parts[0]!, 0); if (!header.ok) return header;
  const payload = segmentJson(parts[1]!, 1); if (!payload.ok) return payload;
  if (!SEGMENT.test(parts[2]!)) return fail('invalid-input', '签名含有 Base64URL 以外的字符。');
  const times = { exp: claimTime(payload.value.exp), iat: claimTime(payload.value.iat), nbf: claimTime(payload.value.nbf) };
  const current = now();
  return ok({ header: header.value, payload: payload.value, signature: parts[2]!, signatureVerified: false, times,
    expired: times.exp ? current >= times.exp.seconds * 1000 : null,
    notYetValid: times.nbf ? current < times.nbf.seconds * 1000 : null });
}
