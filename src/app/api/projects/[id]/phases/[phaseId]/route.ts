import { updatePhaseSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string; phaseId: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id, phaseId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = updatePhaseSchema.parse(body);
    const phase = await repo.updateProjectPhase(id, phaseId, parsed, actor);
    return ok(phase);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const { id, phaseId } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    await repo.deleteProjectPhase(id, phaseId, actor);
    return ok({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
