import assert from 'node:assert/strict';
import test from 'node:test';
import net from 'node:net';
import { checkPort, combinePortProbes, probePort } from '../src/main/service-ports';

const listen = (host: string) => new Promise<net.Server>((resolve, reject) => {
  const server = net.createServer(socket => socket.destroy());
  server.once('error', reject);
  server.listen(0, host, () => resolve(server));
});
const portOf = (server: net.Server) => (server.address() as net.AddressInfo).port;
const close = (server: net.Server) => new Promise<void>(resolve => server.close(() => resolve()));

test('either loopback address counts as listening; refusal on both is not listening; anything else is unknown', () => {
  assert.equal(combinePortProbes('connected', 'refused'), 'listening');
  assert.equal(combinePortProbes('refused', 'connected'), 'listening');
  assert.equal(combinePortProbes('refused', 'refused'), 'not_listening');
  assert.equal(combinePortProbes('refused', 'unavailable'), 'not_listening');
  assert.equal(combinePortProbes('error', 'refused'), 'unknown');
  assert.equal(combinePortProbes('refused', 'error'), 'unknown');
});

test('real sockets: IPv4 and IPv6 listeners are seen, a closed port is not, and nothing is left open', async () => {
  const ipv4 = await listen('127.0.0.1');
  assert.equal(await checkPort(portOf(ipv4)), 'listening');
  let ipv6: net.Server | null = null;
  try { ipv6 = await listen('::1'); } catch { /* IPv6 loopback disabled on this machine. */ }
  if (ipv6) {
    assert.equal(await probePort('::1', portOf(ipv6)), 'connected');
    assert.equal(await checkPort(portOf(ipv6)), 'listening');
    await close(ipv6);
  }
  const freed = portOf(ipv4);
  await close(ipv4);
  assert.equal(await checkPort(freed), 'not_listening');
});
