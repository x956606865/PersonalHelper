import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import Database from 'better-sqlite3';
import { safeStorage } from 'electron';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { projectAgentServerName,type ProjectAgentOptions } from '../contracts/project-agent';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

/** The authenticated credential selects the project before any tools are registered. */
export class ProjectAgentMcp {
  private store?: Database.Database;
  private http?: Server;
  private address = '';
  private changes: Promise<unknown> = Promise.resolve();

  constructor(private file: string, private register: (server: McpServer, projectId: string, manageApis: boolean) => Promise<void> | void) {}

  private db() {
    if (!this.store) {
      closeSync(openSync(this.file, 'a', 0o600));
      this.store = new Database(this.file);
      this.store.exec(`CREATE TABLE IF NOT EXISTS credentials(project_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, secret BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS project_services(project_id TEXT PRIMARY KEY, options TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS document_only(project_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS endpoint(id INTEGER PRIMARY KEY CHECK(id=1), port INTEGER NOT NULL);`);
    }
    return this.store;
  }

  private change<T>(action: () => Promise<T>): Promise<T> {
    const next = this.changes.then(action);
    this.changes = next.catch(() => {});
    return next;
  }

  private async listen() {
    if (this.http) return;
    const db = this.db();
    const saved = db.prepare<[], {port:number}>('SELECT port FROM endpoint WHERE id=1').get();
    const http = createServer(async (req, res) => {
      if (req.headers.host !== this.address || req.headers.origin !== undefined || req.url !== '/mcp') {
        res.writeHead(403).end(); return;
      }
      const auth = req.headers.authorization;
      const grant = auth?.startsWith('Bearer ') && db.prepare<[string], {project_id:string}>(
        'SELECT project_id FROM credentials WHERE token_hash=?').get(digest(auth.slice(7)));
      if (!grant) { res.writeHead(401).end(); return; }
      if (req.method !== 'POST') { res.writeHead(405, {Allow:'POST'}).end(); return; }
      const mcp = new McpServer({name:projectAgentServerName(grant.project_id),version:'1.0.0'});
      const transport = new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      res.once('close', () => { void mcp.close().catch(() => {}); });
      try {
        await this.register(mcp, grant.project_id, this.managesApis(grant.project_id));
        await mcp.connect(transport);
        await transport.handleRequest(req, res);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(saved?.port ?? 0, '127.0.0.1', () => { http.off('error', reject); resolve(); });
    });
    const address = http.address();
    if (!address || typeof address === 'string') { http.close(); throw new Error('无法启动项目 MCP。'); }
    try {
      if (!saved) db.prepare('INSERT INTO endpoint VALUES (1,?)').run(address.port);
      this.address = '127.0.0.1:' + address.port;
      this.http = http;
    } catch (error) { http.close(); throw error; }
  }

  restore() {
    return this.change(async () => {
      if (existsSync(this.file) && this.db().prepare('SELECT 1 FROM credentials LIMIT 1').get()) await this.listen();
    });
  }
  projects():string[]{
    return existsSync(this.file)?this.db().prepare<[],{project_id:string}>('SELECT project_id FROM credentials').all().map(r=>r.project_id):[];
  }
  managesApis(projectId: string) {
    return this.savedServices(projectId)?.manageApis ?? (!existsSync(this.file) || !this.db().prepare('SELECT 1 FROM document_only WHERE project_id=?').get(projectId));
  }
  savedServices(id:string):ProjectAgentOptions|undefined {
    if(!existsSync(this.file))return;
    const row=this.db().prepare<[string],{options:string}>('SELECT options FROM project_services WHERE project_id=?').get(id);
    return row ? JSON.parse(row.options) as ProjectAgentOptions : undefined;
  }
  setServices(id:string,options:ProjectAgentOptions){
    this.db().prepare('INSERT OR REPLACE INTO project_services VALUES (?,?)').run(id,JSON.stringify(options));
  }
  enabled(projectId: string) {
    return Boolean(this.http && this.db().prepare('SELECT 1 FROM credentials WHERE project_id=?').get(projectId));
  }
  enable(projectId: string) {
    return this.change(async () => {
      await this.listen();
      if (this.enabled(projectId)) return;
      const token = randomBytes(32).toString('base64url');
      const secret = await safeStorage.encryptStringAsync(token);
      this.db().prepare('INSERT INTO credentials VALUES (?,?,?)').run(projectId, digest(token), secret);
    });
  }
  disable(projectId: string) {
    return this.change(async () => {
      if (!existsSync(this.file)) return;
      this.db().prepare('DELETE FROM credentials WHERE project_id=?').run(projectId);
      if (!this.db().prepare('SELECT 1 FROM credentials LIMIT 1').get()) await this.stopListening();
    });
  }
  async clientConfig(projectId: string) {
    if (!this.enabled(projectId)) throw new Error('请先启用该项目的 MCP。');
    const grant = this.db().prepare<[string], {secret: Buffer}>('SELECT secret FROM credentials WHERE project_id=?').get(projectId)!;
    const token = (await safeStorage.decryptStringAsync(grant.secret)).result;
    return JSON.stringify({mcpServers:{[projectAgentServerName(projectId)]:{
      type:'http',url:'http://' + this.address + '/mcp',headers:{Authorization:'Bearer ' + token},
    }}},null,2);
  }
  private async stopListening() {
    const http = this.http;
    this.http = undefined;
    this.address = '';
    if (!http) return;
    const closed = new Promise<void>(resolve => http.close(() => resolve()));
    http.closeAllConnections();
    await closed;
  }
  shutdown() {
    return this.change(async () => {
      await this.stopListening();
      this.store?.close();
      this.store = undefined;
    });
  }
}
