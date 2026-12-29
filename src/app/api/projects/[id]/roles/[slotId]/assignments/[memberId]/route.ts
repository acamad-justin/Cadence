import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string; slotId: string; memberId: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { id, slotId, memberId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const slot = await repo.unassignMemberFromRoleSlot(id, slotId, memberId, actor);
    return ok(slot);
  } catch (error) {
    return handleApiError(error);
  }
}
