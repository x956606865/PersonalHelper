import dgram from 'node:dgram';
import http from 'node:http';
import { hostname, networkInterfaces } from 'node:os';
import { isUtf8 } from 'node:buffer';
import { clipBytes, type SendResult } from '../contracts/shared-clipboard';
import type { Clip } from './clipboard-store';

const protocol = 'rei-clipboard/1';
const route = '/rei-clipboard/v1/item';
const discoveryPort = 47196;
const heartbeatMs = 3000;
const numberIP = (ip: string) => ip.split('.').reduce((n, octet) => (n << 8) | Number(octet), 0) >>> 0;
const dotted = (n: number) => [24,16,8,0].map(shift => (n >>> shift) & 255).join('.');
type Network = { address: string; netmask: string };
export function networks(): Network[] {
  return Object.values(networkInterfaces()).flatMap(group => (group ?? []).filter(n => n.family === 'IPv4' && !n.internal));
}

export function onSubnet(address: string, interfaces: Network[]) {
    return /^\d+\.\d+\.\d+\.\d+$/.test(address) && interfaces.some(net => {
      const mask = numberIP(net.netmask);
      return (numberIP(address) & mask) === (numberIP(net.address) & mask);
    });
}

type Peer = { id: string; name: string; address: string; port: number; seen: number; routes: Map<string,number>; tail: Promise<boolean> };
export class ClipboardLan {
  private udp?: dgram.Socket;
  private tcp?: http.Server;
  private timer?: ReturnType<typeof setInterval>;
  private peers = new Map<string, Peer>();
  private interfaces: Network[] = [];
  private listening = false;
  private udpReady = false;
  private deviceName = hostname().slice(0,120) || 'Rei';
  error: string | null = null;

  constructor(private id: string, private receive: (clip: Clip, name: string) => Promise<void>, private changed: () => void,
    private options = { port: discoveryPort, networks }) {}
  get names() { return Array.from(this.peers.values(), p => p.name); }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), heartbeatMs);
  }
  private tick() {
    this.interfaces = this.options.networks();
    const now = Date.now();
    for (const [id, peer] of this.peers) {
      for (const [address,seen] of peer.routes) if (now - seen > heartbeatMs * 3 || !this.onLink(address)) peer.routes.delete(address);
      if (!peer.routes.has(peer.address) && peer.routes.size) peer.address = peer.routes.keys().next().value!;
      if (now - peer.seen > heartbeatMs * 3 || !this.onLink(peer.address)) { this.peers.delete(id); this.changed(); }
    }
    if (!this.tcp) this.listenTCP();
    if (!this.udp) this.listenUDP();
    if (this.listening && this.udpReady) {
      this.report(this.interfaces.length ? null : '没有可用的局域网连接');
      this.announce();
    }
  }
  private report(message: string | null) {
    if (this.error === message) return;
    this.error = message; this.changed();
  }
  private onLink(address: string) {
    return onSubnet(address, this.interfaces);
  }
  private listenUDP() {
    const socket = this.udp = dgram.createSocket({type:'udp4',reuseAddr:true});
    socket.on('error', () => {
      if (this.udp !== socket) return;
      this.report('无法发现局域网设备，请检查本地网络权限和防火墙');
      this.udpReady = false; this.udp = undefined; socket.close();
    });
    socket.on('message', (bytes, remote) => {
      if (bytes.length > 1024 || !this.onLink(remote.address)) return;
      let msg;
      try { msg = JSON.parse(bytes.toString()); } catch { return; }
      if (!msg || msg.protocol !== protocol || typeof msg.id !== 'string' || !/^[a-f0-9-]{36}$/.test(msg.id) ||
        msg.id === this.id || typeof msg.name !== 'string' || !msg.name.length || msg.name.length > 120 ||
        !Number.isInteger(msg.port) || msg.port < 1 || msg.port > 65535) return;
      const old = this.peers.get(msg.id);
      const seen = Date.now();
      const update = !old || old.name !== msg.name;
      if (old) {
        old.routes.set(remote.address,seen);
        Object.assign(old,{name:msg.name,port:msg.port,seen});
      } else this.peers.set(msg.id,{id:msg.id,name:msg.name,address:remote.address,port:msg.port,seen,
        routes:new Map([[remote.address,seen]]),tail:Promise.resolve(true)});
      if (!old) this.announce();
      if (update) this.changed();
    });
    socket.bind(this.options.port,'0.0.0.0',() => {
      if (this.udp !== socket) return;
      socket.setBroadcast(true); this.udpReady = true; this.announce();
    });
  }
  private announce() {
    const endpoint = this.tcp?.address();
    if (!this.udpReady || !endpoint || typeof endpoint === 'string') return;
    const bytes = Buffer.from(JSON.stringify({protocol,id:this.id,name:this.deviceName,port:endpoint.port}));
    for (const net of this.interfaces) {
      const broadcast = dotted(numberIP(net.address) | ~numberIP(net.netmask));
      this.udp?.send(bytes,this.options.port,broadcast,err => {
        if (err && this.udp) this.report('局域网发现失败，请检查网络权限和防火墙');
      });
    }
  }
  private listenTCP() {
    const server = this.tcp = http.createServer({requestTimeout:15000,headersTimeout:10000}, (req,res) => {
      res.setHeader('Connection','close');
      const host = req.socket.remoteAddress ?? '';
      const sender = req.headers['x-rei-device'];
      const peer = typeof sender === 'string' ? this.peers.get(sender) : undefined;
      if (!peer || !this.onLink(host) || !peer.routes.has(host) || req.method !== 'POST' || req.url !== route) {
        res.writeHead(403).end(); return;
      }
      const kind = req.headers['content-type'] === 'image/png' ? 'png' :
        req.headers['content-type'] === 'text/plain; charset=utf-8' ? 'text' : null;
      const size = Number(req.headers['content-length']);
      if (!kind || !Number.isInteger(size) || size <= 0 || size > clipBytes[kind]) { res.writeHead(413).end(); return; }
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const bytes = Buffer.concat(chunks);
        if (bytes.length !== size || (kind === 'text' && !isUtf8(bytes))) { res.writeHead(400).end(); return; }
        await this.receive({kind,bytes},peer.name);
        res.writeHead(204).end();
      })().catch(() => { if (!res.destroyed) res.writeHead(422).end(); });
    });
    server.maxConnections = 16;
    server.on('error', () => {
      if (this.tcp !== server) return;
      this.report('无法监听局域网剪贴板连接');
      this.listening = false; this.tcp = undefined; server.close();
    });
    server.listen(0,'0.0.0.0',() => { this.listening = true; this.announce(); });
  }

  async send(clip: Clip): Promise<SendResult> {
    const deliveries = [...this.peers.values()].map(peer => {
      const push = () => new Promise<boolean>(resolve => {
        if (this.peers.get(peer.id) !== peer || !this.onLink(peer.address)) { resolve(false); return; }
        const req = http.request({ method:'POST', hostname:peer.address, port:peer.port, path:route, agent:false,
          headers:{'x-rei-device':this.id,'Content-Type':clip.kind === 'png' ? 'image/png' : 'text/plain; charset=utf-8',
            'Content-Length':clip.bytes.length} }, res => {
          res.resume(); resolve(res.statusCode === 204);
        });
        req.on('error',() => resolve(false));
        req.setTimeout(8000,() => req.destroy());
        req.end(clip.bytes);
      });
      peer.tail = peer.tail.then(push);
      return peer.tail;
    });
    const results = await Promise.all(deliveries);
    return {delivered:results.filter(Boolean).length,total:results.length};
  }
  close() {
    clearInterval(this.timer); this.peers.clear(); this.udpReady = false; this.listening = false;
    this.udp?.close(); this.udp = undefined;
    this.tcp?.close(); this.tcp?.closeAllConnections(); this.tcp = undefined;
  }
}
