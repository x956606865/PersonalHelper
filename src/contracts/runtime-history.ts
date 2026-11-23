// Times are recorded by the workbench clock on the Mac, including SSH pane events.
export type HistorySource='block'|'agent'|'service';
export interface HistoryQuery {from:number;to:number;keyword:string}
export interface HistoryRow {source:HistorySource|'live'; at:number; title:string; run:string; line:number; text:string}
export const historyLimit=12;
export function matchHistory(row:HistoryRow,q:HistoryQuery) {
  if (row.at<q.from || row.at>q.to) return;
  const needle=q.keyword.toLowerCase(), pos=needle?row.text.toLowerCase().indexOf(needle):0;
  if (pos<0 && !row.title.toLowerCase().includes(needle)) return;
  const start=Math.max(0,pos-180), end=start+900;
  return {...row,title:row.title.slice(0,250),text:(start?'…':'')+row.text.slice(start,end)+(row.text.length>end?'…':'')};
}
