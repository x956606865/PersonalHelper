import assert from 'node:assert/strict';

export async function checkTransactions({idle,pool,cli,psql,remote,id,snapshot,until}){
  const query='SELECT status FROM ops.orders WHERE id=$1';
  const read=async client=>(await client.query(query,[42])).rows[0].status;
  const backend=()=>psql(remote,`SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel MCP ${id}' AND state='idle in transaction'`);
  assert.equal((await idle.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')).command,'BEGIN');
  const first=await read(idle),pid=backend();
  assert.match(pid,/^\d+$/);assert.equal(first,'等待复核');
  psql(remote,"UPDATE ops.orders SET status='已发货' WHERE id=42");
  const outside=await read(pool),second=await read(idle);
  assert.equal(outside,'已发货');assert.equal(second,first);assert.equal(backend(),pid);
  assert.equal((await idle.query('COMMIT')).command,'COMMIT');
  const afterCommit=await read(idle);
  assert.equal(afterCommit,outside);

  const afterAdmin=snapshot();
  const {stdout,stderr}=await cli([
    '\\set ON_ERROR_STOP off',
    'BEGIN;',
    "UPDATE ops.orders SET status='错误写入' WHERE id=42;",
    '\\echo write :SQLSTATE',
    'SELECT status FROM ops.orders WHERE id=42;',
    '\\echo failed_tx :SQLSTATE',
    'ROLLBACK;',
    '\\echo rollback :SQLSTATE',
    'SELECT status FROM ops.orders WHERE id=42;',
    '\\echo recovered :SQLSTATE',
  ].join('\n'));
  assert.match(stderr,/SELECT/);assert.deepEqual(stdout.trim().split('\n'),['write 42000','failed_tx 25P02','rollback 00000','已发货','recovered 00000']);
  assert.equal(snapshot(),afterAdmin);

  await idle.query('START TRANSACTION READ ONLY');
  await read(idle);
  const deniedBackend=backend();
  assert.match(deniedBackend,/^\d+$/);
  await assert.rejects(idle.query('SELECT phone FROM ops.orders WHERE id=$1',[42]),/permission denied/i);
  await until(()=>psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid='+deniedBackend)==='0','失败事务释放后端');
  await assert.rejects(read(idle),{code:'25P02'});
  assert.equal((await idle.query('COMMIT')).command,'ROLLBACK');
  assert.equal(await read(idle),afterCommit);
  await assert.rejects(idle.query('BEGIN READ WRITE'));
  return {pid:Number(pid),first,committedByAdmin:outside,second,afterCommit,psql:stdout.trim().split('\n'),
    deniedColumnAbortedTransaction:true,deniedBackendReleased:true,failedCommitRolledBack:true,unchangedAfterDeniedWrite:true};
}
