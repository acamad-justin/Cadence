import { getDemoSqliteRepository, getRuntimeMode } from '@/db';
import { canManageInvitations } from '@/domain/permissions';
import { requireAuthenticatedContext } from '@/lib/auth';
import { errorResponse, handleApiError, ok } from '@/lib/http';

export async function GET() {
  try {
    if (getRuntimeMode() !== 'demo') {
      return errorResponse(403, 'DEMO_MODE_DISABLED', 'Demo data controls are available only in local synthetic demo mode.');
    }

    const { actor } = await requireAuthenticatedContext();
    if (!canManageInvitations(actor)) {
      return errorResponse(403, 'FORBIDDEN', 'Only authorized Admin or Lead personas can view demo data controls.');
    }

    const repo = getDemoSqliteRepository();
    const status = await repo.getDemoDataStatus();
    return ok(status);
  } catch (error) {
    return handleApiError(error);
  }
}
