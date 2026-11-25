import {useState,type DragEvent} from 'react';
import {insideFolder,type HttpFolder,type SavedRequest} from '../../contracts/http-client';

export type LibraryItem=HttpFolder|SavedRequest;
type Position='before'|'after'|'inside';
type Order=Record<string,string[]>;
const root='root';
const parentOf=(item:LibraryItem)=>'parentId' in item?item.parentId:item.folderId??null;

export function useLibraryDrag(projectId:string,enabled:boolean,parents:Map<string,string|null>,
  siblings:(parent:string|null)=>LibraryItem[],move:(item:LibraryItem,parent:string|null)=>Promise<void>,
  reveal:(parent:string|null)=>void,onError:(message:string)=>void){
  const key='http-library-order:'+projectId;
  const [order,setOrder]=useState<Order>(()=>JSON.parse(localStorage.getItem(key)??'{}'));
  const [source,setSource]=useState<LibraryItem>();
  const [marker,setMarker]=useState<{id:string;position:Position}>();
  const [saving,setSaving]=useState(false);

  function ordered(parent:string|null){
    const items=siblings(parent),ids=order[parent??root];
    if(!ids?.length)return items;
    const ranks=new Map(ids.map((id,i)=>[id,i]));
    return items.sort((a,b)=>(ranks.get(a.id)??ids.length)-(ranks.get(b.id)??ids.length));
  }
  function end(){setSource(undefined);setMarker(undefined);}
  function copyOrder(folder:HttpFolder,ids:Record<string,string>){
    const next={...order};
    for(const parent of parents.keys()){
      if(ids[parent])next[ids[parent]!]=ordered(parent).map(row=>ids[row.id]).filter((id):id is string=>!!id);
    }
    const adjacent=ordered(folder.parentId).map(row=>row.id);
    adjacent.splice(adjacent.indexOf(folder.id)+1,0,ids[folder.id]!);
    next[folder.parentId??root]=adjacent;
    setOrder(next);
    try{localStorage.setItem(key,JSON.stringify(next));}
    catch{onError('副本已创建，排列顺序未能保存到此设备。');}
  }
  function draggable(item:LibraryItem){
    return {draggable:enabled && !saving,onDragStart:(e:DragEvent)=>{
      e.dataTransfer.effectAllowed='move';
      e.dataTransfer.setData('application/x-reipanel-api-item',item.id);
      setSource(item);
    },onDragEnd:end};
  }
  function placement(e:DragEvent,target?:LibraryItem){
    if(!enabled || !source || source.id===target?.id)return;
    const rect=e.currentTarget.getBoundingClientRect();
    const fraction=(e.clientY-rect.top)/rect.height;
    const position:Position=!target || ('parentId' in target && fraction>=0.25 && fraction<=0.75)
      ?'inside':fraction<0.5?'before':'after';
    const parent=!target?null:position==='inside'?target.id:parentOf(target);
    if('parentId' in source && insideFolder(parent,source.id,parents))return;
    return {position,parent};
  }
  async function drop(item:LibraryItem,parent:string|null,position:Position,target?:LibraryItem){
    setSaving(true);
    try{
      const ids=ordered(parent).map(row=>row.id).filter(id=>id!==item.id);
      const index=position==='inside'?ids.length:ids.indexOf(target!.id)+(position==='after'?1:0);
      ids.splice(index,0,item.id);
      const oldParent=parentOf(item);
      const next={...order,[parent??root]:ids};
      if(oldParent!==parent){
        await move(item,parent);
        if(order[oldParent??root])next[oldParent??root]=order[oldParent??root]!.filter(id=>id!==item.id);
      }
      localStorage.setItem(key,JSON.stringify(next));setOrder(next);reveal(parent);
    }catch(error){onError(error instanceof Error?error.message:String(error));}
    finally{setSaving(false);}
  }
  function dropTarget(target?:LibraryItem){
    const id=target?.id??root;
    return {'data-drop':marker?.id===id?marker.position:undefined,onDragOver:(e:DragEvent)=>{
      const place=placement(e,target);
      if(!place)return;
      e.preventDefault();e.dataTransfer.dropEffect='move';
      if(marker?.id!==id || marker.position!==place.position)setMarker({id,position:place.position});
    },onDragLeave:(e:DragEvent)=>{
      if(marker?.id===id && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))setMarker(undefined);
    },onDrop:(e:DragEvent)=>{
      const place=placement(e,target);
      if(!place || !source)return;
      e.preventDefault();end();void drop(source,place.parent,place.position,target);
    }};
  }
  return {ordered,copyOrder,draggable,dropTarget,dragging:!!source};
}
