import { assignRoleSlotTasksSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; slotId: string }> }
) {
  try {
    const { id, slotId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = assignRoleSlotTasksSchema.parse(body);
    const result = await repo.assignRoleSlotTasks(id, slotId, parsed.memberId, parsed.taskIds, actor);
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
