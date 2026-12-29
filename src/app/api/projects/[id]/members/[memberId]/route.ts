import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string; memberId: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { id, memberId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    await repo.removeProjectMember(id, memberId, actor);
    return ok({ removed: true });
  } catch (error) {
    return handleApiError(error);
  }
}
