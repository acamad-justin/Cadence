import { applyProjectPlanSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = applyProjectPlanSchema.parse(body);
    const result = await repo.applyProjectPlan(id, parsed, actor);
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
