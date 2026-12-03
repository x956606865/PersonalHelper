import type {AccessGrant} from '../contracts/database-access';
import type {TableColumn,TableDocument,TableSummary} from '../contracts/tables';

export const grantTableId='efedb752-85df-4bd5-90f0-b49383504500';
export const grantStatus={pending:'待审批',active:'已授权',denied:'已拒绝',revoked:'已撤销',released:'已归还',expired:'已过期'};
export const grantSource=(grant:AccessGrant)=>grant.source==='manual'?'手动签发':grant.projectReadonly?'项目只读':'MCP 申请';
export const canClean=(grant:AccessGrant)=>grant.roleState==='cleanupPending' && ['revoked','released','denied','expired'].includes(grant.status);
export function roleStatus(grant:AccessGrant){
  if(grant.account)return '已有账号';
  if(!grant.role)return '未签发';
  if(grant.roleState==='removed')return '已清理';
  if(canClean(grant))return '待清理';
  return grant.status==='pending'?'待签发':'生效中';
}
const fields=['授权状态','连接','库名','来源','角色状态','项目','创建时间'];
const columns:TableColumn[]=fields.map((name,index)=>({
  id:'efedb752-85df-4bd5-90f0-b4938350451'+index,name,type:'text',width:index===6?180:128,rollup:'none',
}));
export function grantTableSummary(count:number,updated:number):TableSummary{
  return {id:grantTableId,name:'数据库临时授权',group:'系统表',projectId:null,icon:'listChecks',
    rowCount:count,columnCount:columns.length,updatedAt:new Date(updated).toISOString()};
}
export function grantTableDocument(grants:AccessGrant[]):TableDocument{
  const rows=[...grants].sort((a,b)=>b.created-a.created).map((g,index)=>{
    const createdAt=new Date(g.created).toISOString();
    const values=[grantStatus[g.status],g.connection,g.database,grantSource(g),roleStatus(g),g.projectName??'—',new Date(g.created).toLocaleString('zh-CN',{hour12:false})];
    return {id:g.id,title:g.purpose.slice(0,300),note:g.purpose,createdAt,updatedAt:new Date(g.ended??g.decided??g.created).toISOString(),
      parentId:null,rank:String(index).padStart(12,'0'),collapsed:false,cells:Object.fromEntries(columns.map((c,i)=>[c.id,values[i]!]))};
  });
  const {rowCount,columnCount,...meta}=grantTableSummary(rows.length,grants.reduce((latest,g)=>Math.max(latest,g.ended??g.decided??g.created),0));
  return {...meta,version:1,createdAt:rows.at(-1)?.createdAt??meta.updatedAt,rows,columns,views:[{
    id:'efedb752-85df-4bd5-90f0-b49383504501',name:'全部授权',kind:'table',groupBy:[],boardColumnId:null,filters:[],sorts:[],hiddenColumnIds:[],titleWidth:320,
  }]};
}
