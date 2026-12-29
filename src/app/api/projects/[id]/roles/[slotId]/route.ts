import { updateRoleSlotSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string; slotId: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id, slotId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = updateRoleSlotSchema.parse(body);
    const slot = await repo.updateProjectRoleSlot(id, slotId, parsed, actor);
    return ok(slot);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { id, slotId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    await repo.deleteProjectRoleSlot(id, slotId, actor);
    return ok({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
