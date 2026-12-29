import { z } from 'zod';
import { handleApiError, timedOk } from '@/lib/http';
import { requireCanvas } from '@/lib/canvas-auth';
type Context = {params:Promise<{taskId:string}>};
export async function GET(request:Request,context:Context) {
 const t=performance.now();
 try {const {actor,canvas}=await requireCanvas(request); const a=performance.now(); const taskId=z.string().uuid().parse((await context.params).taskId); return timedOk(await canvas.taskState(actor,taskId),t,a,actor);} catch(e){return handleApiError(e);}
}
export async function POST(request:Request,context:Context) {
 const t=performance.now();
 try {const {actor,canvas}=await requireCanvas(request); const a=performance.now(); const taskId=z.string().uuid().parse((await context.params).taskId); const {task}=await canvas.taskState(actor,taskId); return timedOk(await canvas.create(actor,(task.key+' • '+task.title).slice(0,100),taskId),t,a,actor);} catch(e){return handleApiError(e);}
}
