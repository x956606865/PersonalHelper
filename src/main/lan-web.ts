import { ATTACHMENT_MAX_BYTES } from '../contracts/task-notes';
import { boardOperations, changesBoard, runBoardOperation } from './pinboard-operations';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { hostname } from 'node:os';
import { networks, onSubnet } from './clipboard-lan';
import { validHistoryQuery } from '../contracts/shared-clipboard';
import type { WebAccess } from '../contracts/lan-web';
import type { Pinboard } from './pinboard';
import type { SharedClipboard } from './shared-clipboard';

const assets: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/web.js': ['web.js', 'text/javascript; charset=utf-8'],
  '/web.css': ['web.css', 'text/css; charset=utf-8'],
  '/felt.jpg': ['felt.jpg', 'image/jpeg'],
};

export class LanWeb {
  private readonly boardStreams = new Map<http.ServerResponse,string>();
  boardChanged(except?: string) {
    for (const [stream,client] of this.boardStreams) if (!except || client !== except) stream.write(': changed\n\n');
  }
  private code: string | null = null;
  private readonly server: http.Server;
  private readonly clipboardStreams = new Set<http.ServerResponse>();
  clipboardChanged() {
    for (const stream of this.clipboardStreams) stream.write(': changed\n\n');
  }
  private error: string | null = null;
  constructor(private clipboard: SharedClipboard | undefined, private board: Pinboard, private preferenceFile: string,
    private wallChanged: (wallId: number) => void, private panelRequest: (op: string, input: unknown) => Promise<unknown>) {
    try {
      readFileSync(preferenceFile);
      this.code = randomBytes(6).toString('hex');
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    this.server = http.createServer((req, res) => {
      void this.handle(req,res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end('请求未完成');
      });
    });
  }
  start(port = 47197) {
    this.server.on('error', (err: NodeJS.ErrnoException) => {
      if (port && err.code === 'EADDRINUSE') {
        port = 0; this.server.listen(port,'0.0.0.0'); return;
      }
      this.error = '网页服务启动失败，请检查网络权限';
    });
    this.server.listen(port,'0.0.0.0');
  }
  access(): WebAccess {
    const endpoint = this.server.address();
    const ips = networks().map(net => net.address);
    const urls = endpoint && typeof endpoint === 'object' ? (ips.length ? ips : ['127.0.0.1']).map(ip => 'http://' + ip + ':' + endpoint.port) : [];
    return { urls, code: this.code, error: this.error };
  }
  requireCode(enabled: boolean): WebAccess {
    if (enabled && !this.code) {
      writeFileSync(this.preferenceFile, 'enabled');
      this.code = randomBytes(6).toString('hex');
    } else if (!enabled && this.code) {
      unlinkSync(this.preferenceFile);
      this.code = null;
    }
    for (const stream of this.clipboardStreams) stream.end();
    for (const stream of this.boardStreams.keys()) stream.end();
    return this.access();
  }
  close() {
    this.server.close();
    this.server.closeAllConnections();
  }
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    const remote = req.socket.remoteAddress ?? '';
    if (remote !== '127.0.0.1' && !onSubnet(remote, networks())) { res.writeHead(403).end(); return; }
    const host = req.headers.host?.split(':')[0]?.toLowerCase();
    const name = hostname().toLowerCase();
    if (![req.socket.localAddress, 'localhost', name, name.split('.')[0] + '.local'].includes(host ?? '')) {
      res.writeHead(403).end(); return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const {pathname, searchParams} = url;
    if (req.method === 'GET' && Object.hasOwn(assets,pathname)) {
      const [file,type] = assets[pathname]!;
      const content = await readFile(path.join(__dirname,'../web',file));
      res.writeHead(200,{'Content-Type':type}).end(content);
      return;
    }
    // Only the local web UI may issue browser writes, including when the access code is off.
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) { res.writeHead(403).end(); return; }
    const file = /^\/api\/board\/files\/(\d+)$/.exec(pathname);
    const downloadForm = !!file && req.method === 'POST' && req.headers['content-type']?.split(';', 1)[0] === 'application/x-www-form-urlencoded';
    let authorization = req.headers.authorization;
    if (downloadForm) {
      let body = '';
      for await (const chunk of req) {
        if (body.length + chunk.length > 256) { res.writeHead(413).end(); return; }
        body += chunk.toString();
      }
      authorization = 'Bearer ' + (new URLSearchParams(body).get('code') ?? '');
    }
    if (this.code && authorization !== 'Bearer ' + this.code) { res.writeHead(401).end(); return; }
    const json = (value: unknown) => res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value));
    if ((pathname.startsWith('/api/history') || pathname.startsWith('/api/clipboard/')) && !this.clipboard) {
      res.writeHead(503).end(); return;
    }
    if (this.clipboard) {
      if (req.method === 'GET' && pathname === '/api/clipboard/changes') {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        this.clipboardStreams.add(res);
        res.once('close', () => this.clipboardStreams.delete(res));
        res.write(': connected\n\n');
        return;
      }
      if (req.method === 'GET' && pathname === '/api/clipboard/state') { json(this.clipboard.state()); return; }
      if (req.method === 'POST' && pathname === '/api/clipboard/send') {
        try { json(await this.clipboard.send()); }
        catch (error) {
          res.writeHead(422,{'Content-Type':'text/plain; charset=utf-8'}).end(error instanceof Error ? error.message : '同步失败');
        }
        return;
      }
      if (req.method === 'PUT' && pathname === '/api/clipboard/auto') {
        const enabled = searchParams.get('enabled');
        if (enabled !== 'true' && enabled !== 'false') { res.writeHead(400).end(); return; }
        await this.clipboard.setAuto(enabled === 'true');
        res.writeHead(204).end(); return;
      }
      if (req.method === 'DELETE' && pathname === '/api/history') {
        this.clipboard.clear(); res.writeHead(204).end(); return;
      }
    }
    if (req.method === 'GET' && pathname === '/api/history') {
      const query = {limit: Number(searchParams.get('limit') ?? 24), kind: searchParams.get('kind') ?? undefined,
        search: searchParams.get('search') ?? undefined, before: searchParams.has('before') ? Number(searchParams.get('before')) : undefined};
      if (!validHistoryQuery(query)) { res.writeHead(400).end(); return; }
      json(this.clipboard!.list(query)); return;
    }
    const entry = /^\/api\/history\/(\d+)$/.exec(pathname);
    if (req.method === 'DELETE' && entry) {
      this.clipboard!.remove(Number(entry[1])); res.writeHead(204).end(); return;
    }
    if (req.method === 'GET' && entry) {
      try {
        const clip = this.clipboard!.entry(Number(entry[1]));
        res.writeHead(200,{'Content-Type':clip.kind === 'png' ? 'image/png' : 'text/plain; charset=utf-8'}).end(clip.bytes);
      } catch { res.writeHead(404).end(); }
      return;
    }
    if (req.method === 'GET' && pathname === '/api/walls') { json(this.board.walls()); return; }
    const client = searchParams.get('client') ?? '';
    if (req.method === 'GET' && pathname === '/api/board/changes') {
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      this.boardStreams.set(res,client);
      res.once('close', () => this.boardStreams.delete(res));
      res.write(': connected\n\n'); return;
    }
    if (file && (req.method === 'GET' || downloadForm)) {
      try {
        const ref = this.board.reference(Number(file[1]));
        if (ref) {
          const handle = await open(ref.path, 'r');
          try {
            const stat = await handle.stat();
            if (!stat.isFile()) throw new Error('文件已移动');
            res.writeHead(200, {'Content-Type':'application/octet-stream', 'Content-Length':stat.size,
              'Content-Disposition':"attachment; filename*=UTF-8''" + encodeURIComponent(ref.name)});
            await pipeline(handle.createReadStream(), res);
          } finally { await handle.close(); }
          return;
        }
        const {name,bytes} = this.board.fileContent(Number(file[1]));
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''" + encodeURIComponent(name)}).end(bytes);
      } catch { if (!res.headersSent) res.writeHead(404).end(); else res.destroy(); }
      return;
    }
    if (file && req.method === 'POST' && req.headers['content-type'] === 'application/octet-stream') {
      if (Number(req.headers['content-length']) > ATTACHMENT_MAX_BYTES) { res.writeHead(413).end(); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > ATTACHMENT_MAX_BYTES) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const wallId = Number(file[1]);
      try {
        const position = searchParams.has('x') && searchParams.has('y') ? {x:Number(searchParams.get('x')),y:Number(searchParams.get('y'))} : null;
        const pin = this.board.addFile(wallId,searchParams.get('name'),Buffer.concat(chunks,size),position);
        this.wallChanged(wallId); this.boardChanged(client); json(pin);
      } catch (error) {
        res.writeHead(422,{'Content-Type':'text/plain; charset=utf-8'}).end(error instanceof Error ? error.message : '文件保存失败');
      }
      return;
    }
    const content = /^\/api\/board\/content\/(\d+)$/.exec(pathname);
    if (req.method === 'GET' && content) {
      try {
        const pin = this.board.content(Number(content[1]));
        res.writeHead(200,{'Content-Type':pin.png ? 'image/png' : 'text/plain; charset=utf-8'}).end(pin.png ?? pin.text);
      } catch { res.writeHead(404).end(); }
      return;
    }
    if (req.method === 'POST' && pathname.startsWith('/api/board/') && req.headers['content-type'] === 'application/json') {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 24 * 1024 ** 2) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      try {
        const args: unknown = JSON.parse(Buffer.concat(chunks).toString());
        if (!Array.isArray(args)) throw new Error('无效的参数');
        const name = pathname.slice('/api/board/'.length);
        if (name.startsWith('panel/')) { json(await this.panelRequest(name.slice(6),args[0])); return; }
        if (name === 'addPhoto' && typeof args[0] === 'number' && typeof args[1] === 'string') {
          const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(args[1]);
          if (!match) throw new Error('无效的图片');
          json(this.board.addPhoto(args[0],Buffer.from(match[2]!,'base64'),match[1]!));
          this.wallChanged(0); this.boardChanged(client); return;
        }
        const op = boardOperations.find(key => key === name && key !== 'copy' && key !== 'paste');
        if (!op) { res.writeHead(404).end(); return; }
        const value = await runBoardOperation(this.board, op, args);
        if (changesBoard(op)) { this.wallChanged(0); this.boardChanged(client); }
        json(value ?? null);
      } catch (error) {
        res.writeHead(422,{'Content-Type':'text/plain; charset=utf-8'}).end(error instanceof Error ? error.message : '墙面操作失败');
      }
      return;
    }
    res.writeHead(404).end();
  }
}
