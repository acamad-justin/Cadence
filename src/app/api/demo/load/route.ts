import { getDemoSqliteRepository, getRuntimeMode } from '@/db';
import { canManageInvitations } from '@/domain/permissions';
import { requireAuthenticatedContext } from '@/lib/auth';
import { errorResponse, handleApiError, ok } from '@/lib/http';

export async function POST() {
  try {
    if (getRuntimeMode() !== 'demo') {
      return errorResponse(403, 'DEMO_MODE_DISABLED', 'Loading sample data is available only in local synthetic demo mode.');
    }

    const { actor } = await requireAuthenticatedContext();
    if (!canManageInvitations(actor)) {
      return errorResponse(403, 'FORBIDDEN', 'Only authorized Admin or Lead personas can load sample data.');
    }

    const repo = getDemoSqliteRepository();
    const result = await repo.loadSampleData(actor);
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
