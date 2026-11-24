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
export function queryRows(url:string,paused:Paused){
  const {query}=queryParts(url);
  const rows:PairRow[]=query?query.split('&').map(raw=>({
    pair:new URLSearchParams('?'+raw).entries().next().value??['',''],raw,enabled:true,
  })):[];
  return insertPaused(rows,paused);
}
export function splitRows(rows:PairRow[]){
  const active:PairRow[]=[],paused:Paused=[];
  rows.forEach((row,index)=>{
    if(row.enabled)active.push(row);
    else paused.push({index,pair:row.pair,raw:row.raw});
  });
  return {active,paused};
}
