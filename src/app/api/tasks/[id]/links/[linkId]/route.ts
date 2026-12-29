import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string; linkId: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { id, linkId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    await repo.removeLink(id, linkId, actor);
    return ok({ removed: true });
  } catch (error) {
    return handleApiError(error);
  }
}
