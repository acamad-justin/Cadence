import { addDependencySchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = addDependencySchema.parse(body);
    const updated = await repo.addDependency(id, parsed.dependsOnTaskId, actor);
    return created(updated);
  } catch (error) {
    return handleApiError(error);
  }
}
