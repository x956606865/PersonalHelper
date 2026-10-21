import net from 'node:net';
import type { ServicePortStatus } from '../contracts/services';

// SERVICE-R30 / KTD7: a TCP connect to either loopback address, never a process lookup.
export type PortProbe = 'connected' | 'refused' | 'unavailable' | 'error';
export const PORT_PROBE_TIMEOUT_MS = 500;
// Errors that mean "this address family is not usable here", e.g. IPv6 disabled.
const UNAVAILABLE = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH']);

export function probePort(host: '127.0.0.1' | '::1', port: number, timeoutMs = PORT_PROBE_TIMEOUT_MS): Promise<PortProbe> {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = (result: PortProbe) => { clearTimeout(timer); socket.destroy(); resolve(result); };
    const timer = setTimeout(() => done('error'), timeoutMs);
    socket.once('connect', () => done('connected'));
    socket.once('error', (error: NodeJS.ErrnoException) =>
      done(error.code === 'ECONNREFUSED' ? 'refused' : UNAVAILABLE.has(error.code ?? '') ? 'unavailable' : 'error'));
  });
}

/** Listening if either address accepts; not listening only when IPv4 refuses and IPv6 refuses or is unusable. */
export function combinePortProbes(ipv4: PortProbe, ipv6: PortProbe): ServicePortStatus['state'] {
  if (ipv4 === 'connected' || ipv6 === 'connected') return 'listening';
  return ipv4 === 'refused' && (ipv6 === 'refused' || ipv6 === 'unavailable') ? 'not_listening' : 'unknown';
}

export async function checkPort(port: number): Promise<ServicePortStatus['state']> {
  const [ipv4, ipv6] = await Promise.all([probePort('127.0.0.1', port), probePort('::1', port)]);
  return combinePortProbes(ipv4, ipv6);
}
