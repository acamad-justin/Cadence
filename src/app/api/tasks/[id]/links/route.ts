import { addLinkSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = addLinkSchema.parse(body);
    const link = await repo.addLink(id, parsed, actor);
    return created(link);
  } catch (error) {
    return handleApiError(error);
  }
}
