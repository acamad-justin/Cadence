import { z } from 'zod';
import { saveCanvasSchema } from '@/domain/canvas';
import { handleApiError, timedOk, readJsonBody } from '@/lib/http';
import { requireCanvas } from '@/lib/canvas-auth';
type Context = {params:Promise<{id:string}>};
export async function GET(request:Request,context:Context) {
 const t=performance.now();
 try {const {actor,canvas}=await requireCanvas(request); const a=performance.now(); const id=z.string().uuid().parse((await context.params).id); return timedOk(await canvas.get(actor,id),t,a,actor);} catch(e){return handleApiError(e);}
}
export async function PATCH(request:Request,context:Context) {
 const t=performance.now();
 try {const {actor,canvas}=await requireCanvas(request); const a=performance.now(); const id=z.string().uuid().parse((await context.params).id); const input=saveCanvasSchema.parse(await readJsonBody(request)); return timedOk(await canvas.save(actor,id,input),t,a,actor);} catch(e){return handleApiError(e);}
}
