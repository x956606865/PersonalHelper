import {historyLimit,matchHistory,type HistoryQuery,type HistoryRow} from '../contracts/runtime-history';
import type { LogCitation, LogContext } from '../contracts/ai';
import { diagnosticLocations } from '../contracts/diagnostic-locations';
import Database from 'better-sqlite3';
import type { Tool, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai';
import { blockOutputTools, blockPreview, runBlockOutputTool, type OutputLines } from './ai-block-output';

// An unnamed SQLite database uses private temporary storage, removed when the connection closes.
export class CommandOutputStore {
  private db?:Database.Database;

  conversation(owner:string, cwd:string) {
    if (!this.db) {
      this.db = new Database('');
      this.db.exec(`
        CREATE TABLE runs (id INTEGER PRIMARY KEY, owner TEXT, cwd TEXT, command TEXT, host TEXT, status TEXT, lines INTEGER DEFAULT 0);
        CREATE INDEX runs_owner ON runs(owner,cwd,id);
        CREATE TABLE output (run INTEGER, line INTEGER, text TEXT, at INTEGER, PRIMARY KEY(run,line)) WITHOUT ROWID;
      `);
    }
    return new CommandOutputs(this.db,owner,cwd);
  }

  close() { this.db?.close(); }
}

export const commandOutputTools:Tool[] = [
  {name:'list_command_outputs',description:'列出本次对话已结束的命令、运行编号和结果，最新在前。用 before_id 向前翻页。',parameters:{
    type:'object',properties:{before_id:{type:'integer',minimum:1}},additionalProperties:false}},
  ...blockOutputTools.map((tool,i) => ({
    ...tool, name:i === 0 ? 'search_command_output' : 'read_command_lines',
    description:'run_id 是本次对话中 run_command 或 rerun_command 返回的运行编号。' + tool.description.replace('当前命令块','这次运行').replace('当前块','这次运行'),
    parameters:{...tool.parameters,properties:{run_id:{type:'integer',minimum:1},...tool.parameters.properties},required:['run_id',...tool.parameters.required]},
  })),
];

export class CommandOutputs {
  constructor(private db:Database.Database, private owner:string, private cwd:string) {}

  // One CommandOutputs instance per generation. Offer links only to lines actually shown this turn.
  readonly citations = new Map<string,LogCitation>();

  private observe(runId:number,command:string) {
    return (line:number,text:string) => {
      const key = runId + ':' + line;
      const match = diagnosticLocations(text).next().value;
      const source = match ? {...match.location,column:match.hasColumn ? match.location.column : undefined} : undefined;
      if (source || !this.citations.has(key)) this.citations.set(key,{runId,command,line,source});
    };
  }

  context(runId:number,line:number):LogContext {
    const count = this.db.prepare('SELECT lines FROM runs WHERE owner=? AND cwd=? AND id=? AND status IS NOT NULL').pluck().get(this.owner,this.cwd,runId);
    if (typeof count !== 'number' || line > count) throw new Error('此会话中的日志原文已不可用。');
    const start = Math.max(1,line-2);
    return {start,lines:this.lines(runId,count).slice(start-1,Math.min(count,line+2))};
  }

  hasRuns() {
    return !!this.db.prepare('SELECT 1 FROM runs WHERE owner=? AND cwd=? AND status IS NOT NULL LIMIT 1').get(this.owner,this.cwd);
  }

  latestFailedCommand():string | undefined {
    const run = this.db.prepare('SELECT command,status FROM runs WHERE owner=? AND cwd=? AND status IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get(this.owner,this.cwd) as {command:string; status:string} | undefined;
    return run && /^退出 [1-9]\d*$/.test(run.status) ? run.command : undefined;
  }

  private lines(id:number,length:number):OutputLines {
    const rows = this.db.prepare('SELECT text FROM output WHERE run=? AND line BETWEEN ? AND ? ORDER BY line').pluck();
    return {length, slice:(start,end) => rows.all(id,start+1,end) as string[],
      from:start => rows.iterate(id,start+1,length) as Iterable<string>};
  }

  history(q:HistoryQuery,host:string):HistoryRow[] {
    const hits=this.db.prepare(`SELECT r.id, r.command, o.line, o.text, o.at FROM runs r JOIN output o ON o.run=r.id
      WHERE r.owner=? AND r.cwd=? AND r.host=? AND o.at BETWEEN ? AND ? AND (instr(lower(o.text),lower(?)) OR instr(lower(r.command),lower(?)))
      ORDER BY o.at DESC,r.id DESC,o.line DESC LIMIT ?`).all(this.owner,this.cwd,host,q.from,q.to,q.keyword,q.keyword,historyLimit+1) as {id:number;command:string;line:number;text:string;at:number}[];
    return hits.flatMap(r=>matchHistory({source:'agent',run:String(r.id),title:r.command,line:r.line,text:r.text,at:r.at},q)??[]);
  }
  start(command:string,host='mac') {
    const id = Number(this.db.prepare('INSERT INTO runs(owner,cwd,command,host) VALUES (?,?,?,?)').run(this.owner,this.cwd,command,host).lastInsertRowid);
    const insert = this.db.prepare('INSERT INTO output VALUES (?,?,?,?)');
    let length = 0, pending = '';
    const append = this.db.transaction((chunk:string) => {
      const parts = chunk.split('\n');
      parts[0] = pending + parts[0];
      pending = parts.pop()!;
      const at=Date.now();
      for (const line of parts) insert.run(id,++length,line.endsWith('\r') ? line.slice(0,-1) : line,at);
    });
    return {append, finish:(status:string) => {
      if (pending) insert.run(id,++length,pending,Date.now());
      this.db.prepare('UPDATE runs SET status=?,lines=? WHERE id=?').run(status,length,id);
      return 'run_id=' + id + '\n' + blockPreview(this.lines(id,length),this.observe(id,command));
    }, discard:this.db.transaction(() => {
      this.db.prepare('DELETE FROM output WHERE run=?').run(id);
      this.db.prepare('DELETE FROM runs WHERE id=?').run(id);
    })};
  }

  query(call:ToolCall, reads:string[]):ToolResultMessage {
    const result = (text:string,isError=false):ToolResultMessage => ({role:'toolResult',toolCallId:call.id,toolName:call.name,timestamp:Date.now(),isError,content:[{type:'text',text}]});
    if (call.name === 'list_command_outputs') {
      const before = call.arguments.before_id ?? Number.MAX_SAFE_INTEGER;
      if (typeof before !== 'number' || !Number.isSafeInteger(before) || before < 1) return result('需要有效的运行编号。',true);
      const runs = this.db.prepare('SELECT id AS run_id,command,status,lines FROM runs WHERE owner=? AND cwd=? AND id<? AND status IS NOT NULL ORDER BY id DESC LIMIT 20').all(this.owner,this.cwd,before);
      return result(JSON.stringify(runs));
    }
    const {run_id:id,...args} = call.arguments;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) return result('需要有效的运行编号。',true);
    const run = this.db.prepare('SELECT lines,command FROM runs WHERE owner=? AND cwd=? AND id=? AND status IS NOT NULL').get(this.owner,this.cwd,id) as {lines:number;command:string} | undefined;
    if (!run) return result('当前对话没有这次运行的输出。',true);
    const log:string[] = [];
    const reply = runBlockOutputTool(this.lines(id,run.lines),{...call,arguments:args},log,this.observe(id,run.command));
    const hit = reply.content[0];
    if (call.name === 'search_command_output' && hit?.type === 'text') {
      const first = /^(\d+): /.exec(hit.text);
      if (first) {
        const line = Number(first[1]);
        hit.text += '\n可用 read_command_lines 读取命中上下文（run_id=' + id + '，start_line=' + Math.max(1,line-2) + '，end_line=' + Math.min(run.lines,line+2) + '）。';
      }
    }
    for (const entry of log) reads.push('#' + id + ' ' + run.command + ' · ' + entry);
    return reply;
  }
}
