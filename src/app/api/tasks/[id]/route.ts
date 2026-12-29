import { updateTaskSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { errorResponse, handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const detail = await repo.getTaskDetail(id, actor);
    if (!detail) return errorResponse(404, 'TASK_NOT_FOUND', 'Task not found.');
    return ok(detail);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = updateTaskSchema.parse(body);
    const existing = await repo.getTaskDetail(id, actor);
    if (!existing) return errorResponse(404, 'TASK_NOT_FOUND', 'Task not found.');
    if (!existing.permissions.canAssignApprovalGates &&
        ((parsed.primaryOwnerId !== undefined && parsed.primaryOwnerId !== existing.primaryOwnerId) ||
         (parsed.dueDate !== undefined && parsed.dueDate !== existing.dueDate))) {
      return errorResponse(403, 'FORBIDDEN', 'Only a project lead or workspace Admin/Lead may reassign the owner or change the due date. Request an extension instead.');
    }
    const updated = await repo.updateTask(id, parsed, actor);
    return ok(updated);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    await repo.deleteTask(id, actor);
    return ok({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
