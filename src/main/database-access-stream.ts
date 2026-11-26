import type {FieldDef} from 'pg';

export type WireRows=(string|null)[][];
type BatchWriter=(fields:FieldDef[],rows:WireRows)=>Promise<void>;
type Page={suspended:boolean;count:number};

// One producer owns the upstream cursor. Execute grants row credit, while Flush
// and frontend idle time do not fetch anything from PostgreSQL.
export class WireStream {
  private remaining=Infinity;
  private count=0;
  private stopped=false;
  private resume?:()=>void;
  private reply?:(page:Page)=>void;
  private reject?:(error:unknown)=>void;
  private failure?:unknown;
  private completion?:Promise<void>;
  constructor(private write:BatchWriter){}
  async fetch(limit:number,start:()=>Promise<void>):Promise<Page>{
    if(this.failure)throw this.failure;
    this.remaining=limit || Infinity;
    return new Promise<Page>((resolve,reject)=>{
      this.reply=resolve;
      this.reject=reject;
      if(this.completion){this.resume?.();return;}
      this.completion=start().then(
        ()=>this.reply?.({suspended:false,count:this.count}),
        error=>{this.failure=error;this.reject?.(error);},
      );
    });
  }
  async batchSize(){
    if(!this.remaining && !this.stopped){
      await new Promise<void>(resolve=>{this.resume=resolve;this.reply?.({suspended:true,count:this.count});});
      this.resume=undefined;
    }
    return this.stopped?0:Math.min(64,this.remaining);
  }
  async deliver(fields:FieldDef[],rows:WireRows){
    await this.write(fields,rows);
    this.count+=rows.length;
    this.remaining-=rows.length;
  }
  interrupt(){this.stopped=true;this.resume?.();}
  async close(){this.interrupt();await this.completion;}
}
