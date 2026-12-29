import { createRoleSlotSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo } = await requireAuthenticatedContext();
    const slots = await repo.listProjectRoleSlots(id);
    return ok(slots);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createRoleSlotSchema.parse(body);
    const slot = await repo.createProjectRoleSlot(id, parsed, actor);
    return created(slot);
  } catch (error) {
    return handleApiError(error);
  }
}
