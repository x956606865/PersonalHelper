import type {PausedRows} from '../../contracts/http-client';
import {queryParts} from '../../contracts/http-environment';

type Pair=[string,string];
export interface PairRow {pair:Pair;enabled:boolean;raw?:string}
type Paused=PausedRows['query'];

function insertPaused(rows:PairRow[],paused:Paused){
  // Index in the complete list, including earlier paused rows.
  for(const {index,pair,raw} of paused)rows.splice(index,0,{pair,raw,enabled:false});
  return rows;
}

export function pairRows(pairs:Pair[],paused:Paused=[]){
  return insertPaused(pairs.map(pair=>({pair,enabled:true})),paused);
}
export type BlankQueryRow={index:number;enabled:boolean};
export function queryRows(url:string,paused:Paused,blanks:BlankQueryRow[]=[]){
  const {query}=queryParts(url);
  const rows:PairRow[]=query?query.split('&').map(raw=>({
    pair:new URLSearchParams('?'+raw).entries().next().value??['',''],raw,enabled:true,
  })):[];
  insertPaused(rows,paused);
  for(const {index,enabled} of blanks)rows.splice(index,0,{pair:['',''],enabled});
  return rows;
}
// A newly added row is editable UI state. Preserve literal segments pasted in the URL.
export function splitQueryRows(rows:PairRow[]){
  const blanks:BlankQueryRow[]=[];
  const filled=rows.filter(({pair,raw,enabled},index)=>{
    if(raw!==undefined || pair[0] || pair[1])return true;
    blanks.push({index,enabled});
    return false;
  });
  return {...splitRows(filled),blanks};
}
export function splitRows(rows:PairRow[]){
  const active:PairRow[]=[],paused:Paused=[];
  rows.forEach((row,index)=>{
    if(row.enabled)active.push(row);
    else paused.push({index,pair:row.pair,raw:row.raw});
  });
  return {active,paused};
}
