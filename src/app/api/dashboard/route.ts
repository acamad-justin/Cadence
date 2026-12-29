import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

export async function GET() {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const dashboard = await repo.getExecutiveDashboard(actor);
    return ok(dashboard);
  } catch (error) {
    return handleApiError(error);
  }
}
