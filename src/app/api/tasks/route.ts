import { createTaskSchema, projectRoleSchema, taskPrioritySchema, taskStatusSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, errorResponse, handleApiError, ok, readJsonBody } from '@/lib/http';

export async function GET(request: Request) {
  try {
    const { repo } = await requireAuthenticatedContext();
    const { searchParams } = new URL(request.url);

    const statusParam = searchParams.get('status');
    const priorityParam = searchParams.get('priority');
    const roleParam = searchParams.get('role');

    const tasks = await repo.listTasks({
      projectId: searchParams.get('projectId') || undefined,
      status: statusParam ? taskStatusSchema.parse(statusParam) : undefined,
      priority: priorityParam ? taskPrioritySchema.parse(priorityParam) : undefined,
      ownerId: searchParams.get('ownerId') || undefined,
      primaryOwnerOnly: searchParams.get('primaryOwnerOnly') === 'true',
      milestoneId: searchParams.get('milestoneId') || undefined,
      phaseId: searchParams.get('phaseId') || undefined,
      responsibleRoleId: searchParams.get('responsibleRoleId') || undefined,
      blockedOnly: searchParams.get('blockedOnly') === 'true',
      search: searchParams.get('search') || undefined,
      role: roleParam ? projectRoleSchema.parse(roleParam) : undefined,
    });

    return ok(tasks);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createTaskSchema.parse(body);
    if (parsed.status === 'in_progress' && parsed.primaryOwnerId !== actor.id) {
      return errorResponse(403, 'FORBIDDEN', 'Create the task as Ready so its assigned owner can start work. A lead can make a recorded status override afterward.');
    }
    const task = await repo.createTask(parsed, actor);
    return created(task);
  } catch (error) {
    return handleApiError(error);
  }
}
