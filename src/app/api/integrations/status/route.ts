import {requireAuthenticatedContext} from '@/lib/auth';
import {handleApiError,ok} from '@/lib/http';
import {integrationAvailability} from '@/integrations/server';
export async function GET() {
  try {const {actor,mode}=await requireAuthenticatedContext();return ok(integrationAvailability(actor.workspaceId,mode));} catch(e){return handleApiError(e);}
}
