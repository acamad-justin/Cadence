import {z} from 'zod';
import {requireAuthenticatedContext} from '@/lib/auth';
import {handleApiError,ok,errorResponse,readJsonBody} from '@/lib/http';
import {makeDigest} from '@/integrations/operational';
import {integrationAvailability,sendConfiguredDigest} from '@/integrations/server';
export async function GET() {
  try {
    const {actor,repo,mode}=await requireAuthenticatedContext();
    if(actor.workspaceRole!=='admin') return errorResponse(403,'FORBIDDEN','Only Admins can preview and send digests.');
    const data=await repo.getExecutiveDashboard(actor);
    return ok({text:makeDigest(data.totals),...integrationAvailability(actor.workspaceId,mode)});
  } catch(e){return handleApiError(e);}
}
export async function POST(request:Request) {
  try {
    const {actor,repo,mode}=await requireAuthenticatedContext();
    if(actor.workspaceRole!=='admin') return errorResponse(403,'FORBIDDEN','Only Admins can send digests.');
    const {approvedText}=z.object({approvedText:z.string().min(1).max(2000)}).parse(await readJsonBody(request));
    const text=makeDigest((await repo.getExecutiveDashboard(actor)).totals);
    if(approvedText!==text) return errorResponse(409,'DIGEST_CHANGED','The counts changed. Refresh and review the new preview before sending.');
    return ok(await sendConfiguredDigest(text,actor.workspaceId,mode));
  } catch(e){return handleApiError(e);}
}
