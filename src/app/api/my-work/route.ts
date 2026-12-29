import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, timedOk } from '@/lib/http';

export async function GET() {
  const startedAt = performance.now();
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const authenticatedAt = performance.now();
    const data = await repo.getMyWork(actor);
    return timedOk(data, startedAt, authenticatedAt, actor);
  } catch (error) {
    return handleApiError(error);
  }
}
