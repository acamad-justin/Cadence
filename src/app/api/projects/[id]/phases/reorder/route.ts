import { reorderPhasesSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = reorderPhasesSchema.parse(body);
    const phases = await repo.reorderProjectPhases(id, parsed.phaseIds, actor);
    return ok(phases);
  } catch (error) {
    return handleApiError(error);
  }
}
