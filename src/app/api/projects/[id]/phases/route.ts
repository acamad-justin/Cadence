import { createPhaseSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo } = await requireAuthenticatedContext();
    const phases = await repo.listProjectPhases(id);
    return ok(phases);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createPhaseSchema.parse(body);
    const phase = await repo.createProjectPhase(id, parsed, actor);
    return created(phase);
  } catch (error) {
    return handleApiError(error);
  }
}
