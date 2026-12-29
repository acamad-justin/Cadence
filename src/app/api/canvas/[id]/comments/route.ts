import { z } from 'zod';
import { canvasCommentSchema } from '@/domain/canvas';
import { handleApiError, timedOk, readJsonBody } from '@/lib/http';
import { requireCanvas } from '@/lib/canvas-auth';
export async function POST(request:Request,context:{params:Promise<{id:string}>}) {
 const t=performance.now();
 try {const {actor,canvas}=await requireCanvas(request); const a=performance.now(); const id=z.string().uuid().parse((await context.params).id); const input=canvasCommentSchema.parse(await readJsonBody(request)); return timedOk(await canvas.comment(actor,id,input),t,a,actor);} catch(e){return handleApiError(e);}
}
