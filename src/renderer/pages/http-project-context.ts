import {createContext,useContext,type ReactNode} from 'react';
import type {HttpClient} from '../../contracts/http-client';

export const HttpProjectContext=createContext<{id:string;client:HttpClient;picker:ReactNode}|null>(null);

export function useHttpProject(){
  const project=useContext(HttpProjectContext);
  if(!project)throw new Error('接口工作区缺少所属项目。');
  return project;
}
