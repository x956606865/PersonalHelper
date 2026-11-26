import assert from 'node:assert/strict';
import pty from 'node-pty';

export async function checkCancel({bin,env,idle,psql,remote,id,blocker,until}){
  const terminal=pty.spawn(bin,['-XAtqw','-v','PROMPT1=qa-%p%R> ','-P','pager=off'],{
    env:{...env,TERM:'dumb',PSQL_HISTORY:'/dev/null'},cols:120,rows:30,
  });
  let output='';
  terminal.onData(data=>{output+=data;});
  const exited=new Promise(resolve=>terminal.onExit(resolve));
  const readService='SELECT name FROM ops.services WHERE id=1';
  const slow='SELECT status FROM ops.orders WHERE id=42';
  const runs=[];
  async function command(sql,expected){
    output='';
    terminal.write(sql+'\r');
    return until(()=>output.match(expected),'psql 回包 '+expected);
  }
  try{
    const [,frontendPid]=await until(()=>output.match(/qa-(\d+)=>/),'psql 就绪');
    for(const inTransaction of [false,true]){
      if(inTransaction)await command('BEGIN;',/qa-\d+=>/);
      output='';
      terminal.write(slow+';\r');
      const pid=Number(await until(()=>psql(remote,`SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel MCP ${id}'
        AND wait_event='advisory' AND ${blocker}=ANY(pg_blocking_pids(pid))`),'查询等待测试锁'));
      const poolPid=idle.processID;
      assert.equal((await idle.query(readService)).rows[0].name,'运单服务');
      const start=Date.now();
      terminal.write('\x03');
      await until(()=>output.includes('客户端已取消查询。'),'psql Ctrl+C');
      await command('\\echo state :SQLSTATE',/state 57014/);
      await until(()=>psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid='+pid)==='0','已取消的查询后端退出');
      const elapsedMs=Date.now()-start;
      assert.ok(elapsedMs<10000);
      assert.equal(psql(remote,"SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted AND pid="+blocker),'1');
      if(inTransaction){
        await command(readService+';',/请先 ROLLBACK/);
        await command('\\echo state :SQLSTATE',/state 25P02/);
        await command('ROLLBACK;',/qa-\d+=>/);
      }
      await command(readService+';',new RegExp('运单服务\\s+qa-'+frontendPid+'=>'));
      assert.equal((await idle.query(readService)).rows[0].name,'运单服务');
      assert.equal(idle.processID,poolPid);
      runs.push({inTransaction,psqlSession:Number(frontendPid),poolSession:poolPid,backend:pid,blocker,elapsedMs,
        cancelState:'57014',lockStillHeld:true,psqlRead:'运单服务',poolRead:'运单服务',...(inTransaction?{abortedState:'25P02',rolledBack:true}:{})});
    }
    return runs;
  }finally{
    terminal.write('\\q\r');
    terminal.kill();
    await exited;
  }
}
