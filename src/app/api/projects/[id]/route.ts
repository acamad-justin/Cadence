import { updateProjectSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { errorResponse, handleApiError, ok, readJsonBody, timedOk } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const startedAt = performance.now();
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const authenticatedAt = performance.now();
    const data = await repo.getProjectWorkspace(id, actor);
    if (!data) return errorResponse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    return timedOk(data, startedAt, authenticatedAt, actor);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = updateProjectSchema.parse(body);
    const project = await repo.updateProject(id, parsed, actor);
    return ok(project);
  } catch (error) {
    return handleApiError(error);
  }
}
