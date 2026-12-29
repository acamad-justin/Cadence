import { assignRoleSlotSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string; slotId: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id, slotId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = assignRoleSlotSchema.parse(body);
    const slot = await repo.assignMemberToRoleSlot(id, slotId, parsed.memberId, actor);
    return ok(slot);
  } catch (error) {
    return handleApiError(error);
  }
}
