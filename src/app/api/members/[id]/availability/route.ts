import { updateAvailabilitySchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = updateAvailabilitySchema.parse(body);
    const updated = await repo.updateMemberAvailability(id, parsed, actor);
    return ok(updated);
  } catch (error) {
    return handleApiError(error);
  }
}
