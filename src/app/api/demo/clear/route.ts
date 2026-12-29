import { cookies } from 'next/headers';

import { getDemoSqliteRepository, getRuntimeMode } from '@/db';
import { canManageInvitations } from '@/domain/permissions';
import { DEMO_ACTOR_COOKIE, requireAuthenticatedContext } from '@/lib/auth';
import { errorResponse, handleApiError, ok } from '@/lib/http';

export async function POST() {
  try {
    if (getRuntimeMode() !== 'demo') {
      return errorResponse(403, 'DEMO_MODE_DISABLED', 'Clearing sample data is available only in local synthetic demo mode.');
    }

    const { actor } = await requireAuthenticatedContext();
    if (!canManageInvitations(actor)) {
      return errorResponse(403, 'FORBIDDEN', 'Only authorized Admin or Lead personas can clear sample data.');
    }

    const repo = getDemoSqliteRepository();
    const result = await repo.clearSampleData(actor);

    if (result.actorSwitchedToId) {
      const cookieStore = await cookies();
      cookieStore.set(DEMO_ACTOR_COOKIE, result.actorSwitchedToId, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 14,
      });
    }

    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
