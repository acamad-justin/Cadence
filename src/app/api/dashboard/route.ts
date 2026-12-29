import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, timedOk } from '@/lib/http';

export async function GET() {
  const startedAt = performance.now();
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const authenticatedAt = performance.now();
    const dashboard = await repo.getExecutiveDashboard(actor);
    return timedOk(dashboard, startedAt, authenticatedAt, actor);
  } catch (error) {
    return handleApiError(error);
  }
}
