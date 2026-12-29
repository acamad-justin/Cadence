import {z} from 'zod';
import {requireAuthenticatedContext} from '@/lib/auth';
import {handleApiError,ok,readJsonBody,errorResponse} from '@/lib/http';
import {fetchPullStatus} from '@/integrations/server';
type Context={params:Promise<{id:string}>};
export async function POST(request:Request,context:Context) {
  try {
    const {actor,repo,mode}=await requireAuthenticatedContext();
    const {id}=await context.params;
    const {linkId}=z.object({linkId:z.string().min(1)}).parse(await readJsonBody(request));
    const task=await repo.getTaskDetail(id,actor);
    if(!task || task.workspaceId!==actor.workspaceId) return errorResponse(404,'TASK_NOT_FOUND','Task not found.');
    if(actor.workspaceRole==='viewer' || (!['admin','lead'].includes(actor.workspaceRole) && !task.projectMembers.some(m=>m.id===actor.id))) return errorResponse(403,'FORBIDDEN','Only project participants can check repository status.');
    const link=task.links.find(x=>x.id===linkId && x.kind==='github_pr');
    if(!link) return errorResponse(400,'INVALID_LINK','Choose a GitHub pull request already attached to this task.');
    return ok(await fetchPullStatus(link.url,actor.workspaceId,mode));
  } catch(e){return handleApiError(e);}
}
