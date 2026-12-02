import type {Project,ProjectPage} from '../../contracts/organization';
import type {Result} from '../../contracts/result';
import {api} from './bridge';

export async function listAllProjects(status: 'active' | 'all' = 'all'):Promise<Result<Project[]>> {
  let cursor:ProjectPage['nextCursor']=null;
  const projects:Project[]=[];
  do {
    const result=await api.projects.list({status,limit:200,cursor});
    if(!result.ok)return result;
    projects.push(...result.value.items);
    cursor=result.value.nextCursor;
  } while(cursor);
  return {ok:true,value:projects};
}
