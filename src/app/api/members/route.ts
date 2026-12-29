import { createMemberSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, readJsonBody } from '@/lib/http';

export async function POST(request: Request) {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = createMemberSchema.parse(body);
    const member = await repo.createMember(parsed, actor);
    return created(member);
  } catch (error) {
    return handleApiError(error);
  }
}
