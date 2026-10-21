// Shared shape for the developer tools (TOOLS-R4): plain values, never thrown errors, no Node APIs.

export type ToolErrorCode = 'too-large' | 'invalid-count' | 'invalid-option' | 'invalid-input' | 'not-utf8';
export interface ToolError { code: ToolErrorCode; message: string; /** 0-based character offset of the first bad input, when known. */ position?: number }
export type ToolResult<T> = { ok: true; value: T } | { ok: false; error: ToolError };

export const ok = <T>(value: T): ToolResult<T> => ({ ok: true, value });
export const fail = <T>(code: ToolErrorCode, message: string, position?: number): ToolResult<T> =>
  ({ ok: false, error: position === undefined ? { code, message } : { code, message, position } });

/** A1: text inputs are capped at 1 MB of UTF-8 so a pasted log cannot freeze the page. */
export const TOOL_INPUT_LIMIT_BYTES = 1024 * 1024;

const encoder = new TextEncoder();
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

/** UTF-8 bytes of the input, or an error when it exceeds the limit. Lone surrogates encode as U+FFFD. */
export function utf8Bytes(text: string): ToolResult<Uint8Array<ArrayBuffer>> {
  // Each UTF-16 unit is at most 3 UTF-8 bytes, so short inputs skip the encode-then-measure path.
  if (text.length * 3 > TOOL_INPUT_LIMIT_BYTES) {
    const bytes = encoder.encode(text);
    return bytes.byteLength > TOOL_INPUT_LIMIT_BYTES ? fail('too-large', '输入超过 1 MB。') : ok(bytes);
  }
  return ok(encoder.encode(text));
}

export function decodeUtf8(bytes: Uint8Array): ToolResult<string> {
  try { return ok(strictDecoder.decode(bytes)); }
  catch { return fail('not-utf8', '解码结果不是有效的 UTF-8 文本。'); }
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}
