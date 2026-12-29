import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

export async function GET() {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const data = await repo.getMyWork(actor);
    return ok(data);
  } catch (error) {
    return handleApiError(error);
  }
}
