import { createMilestoneSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createMilestoneSchema.parse(body);
    const milestone = await repo.createMilestone({ ...parsed, projectId: id }, actor);
    return created(milestone);
  } catch (error) {
    return handleApiError(error);
  }
}
