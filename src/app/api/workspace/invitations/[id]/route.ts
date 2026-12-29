import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const updated = await repo.revokeInvitation(id, actor);
    return ok(updated);
  } catch (error) {
    return handleApiError(error);
  }
}
