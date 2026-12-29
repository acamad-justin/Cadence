import { createCanvasSchema } from '@/domain/canvas';
import { handleApiError, timedOk, readJsonBody } from '@/lib/http';
import { requireCanvas } from '@/lib/canvas-auth';
export async function GET(request:Request) {
 const t=performance.now();
 try { const {actor,canvas}=await requireCanvas(request); const a=performance.now(); return timedOk(await canvas.list(actor),t,a,actor); } catch(e){return handleApiError(e);}
}
export async function POST(request:Request) {
 const t=performance.now();
 try { const {actor,canvas}=await requireCanvas(request); const a=performance.now(); const input=createCanvasSchema.parse(await readJsonBody(request)); return timedOk(await canvas.create(actor,input.title),t,a,actor); } catch(e){return handleApiError(e);}
}
