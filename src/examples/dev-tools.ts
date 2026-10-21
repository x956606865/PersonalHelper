import { base64Decode, base64Encode, convertLocalTime, decodeJwt, fromTimestamp, generateUuids, hash, hmac, parseUuid,
  toTimestamp, urlEncode, zonesAt } from '../tools';
import type { ToolResult } from '../tools';

/** What a tools page would show for one input in each tool; every call is local and synchronous except hashing. */
export async function runDevToolsExample(log: (line: string) => void = console.log): Promise<Record<string, unknown>> {
  const show = <T>(label: string, result: ToolResult<T>): T | null => {
    log(`${label}: ${result.ok ? JSON.stringify(result.value) : `错误 ${result.error.code}：${result.error.message}`}`);
    return result.ok ? result.value : null;
  };
  const now = Date.parse('2026-10-21T08:00:00.000Z');
  const report: Record<string, unknown> = {};
  const ids = show('UUID v7 ×3', generateUuids({ version: 7, count: 3 }, { now: () => now }));
  report.uuidTime = ids ? show('解析第一个', parseUuid(ids[0]!))?.timestamp : null;
  const encoded = show('Base64', base64Encode('你好，reiPanel 🐈'));
  report.base64RoundTrip = encoded ? show('Base64 解码', base64Decode(encoded)) : null;
  report.badBase64 = show('Base64 错误输入', base64Decode('Zm9v!mFy'));
  report.url = show('URL 编码', urlEncode('a b&c=中'));
  report.sha256 = show('SHA-256', await hash('abc', 'SHA-256'))?.hex;
  report.hmac = show('HMAC-SHA256', await hmac('what do ya want for nothing?', { value: 'Jefe' }, 'SHA-256'))?.hex;
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  report.jwtIat = show('JWT', decodeJwt(jwt, () => now))?.times.iat?.instant;
  report.timestamp = show('时间戳 → 东京', fromTimestamp('1700000000', { timeZone: 'Asia/Tokyo' }))?.local;
  report.gap = show('纽约夏令时缺口', toTimestamp('2026-03-08 02:30', { timeZone: 'America/New_York' }))?.adjusted;
  report.world = show('世界时钟', zonesAt(now, ['Asia/Shanghai', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles']))
    ?.map(zone => `${zone.timeZone} ${zone.local} ${zone.offset}${zone.dst ? ' 夏令时' : ''}`);
  report.meeting = show('东京 10:00 在各地', convertLocalTime('2026-10-22 10:00', 'Asia/Tokyo', ['Asia/Shanghai', 'America/New_York']))
    ?.targets.map(zone => `${zone.timeZone} ${zone.local}`);
  return report;
}
