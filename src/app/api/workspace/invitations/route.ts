import { canManageInvitations } from '@/domain/permissions';
import { createInvitationSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, errorResponse, handleApiError, ok, readJsonBody } from '@/lib/http';

export async function GET() {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    if (!canManageInvitations(actor)) {
      return errorResponse(403, 'FORBIDDEN', 'Only workspace Admins or Leads can view workspace invitations.');
    }
    const invitations = await repo.listInvitations();
    return ok(invitations);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createInvitationSchema.parse(body);
    const invitation = await repo.createInvitation(parsed, actor);
    return created(invitation);
  } catch (error) {
    return handleApiError(error);
  }
}
