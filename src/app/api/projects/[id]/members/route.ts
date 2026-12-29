import { upsertProjectMemberSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = upsertProjectMemberSchema.parse(body);
    const pm = await repo.upsertProjectMember(id, parsed.memberId, parsed.projectRole, actor);
    return ok(pm);
  } catch (error) {
    return handleApiError(error);
  }
}
