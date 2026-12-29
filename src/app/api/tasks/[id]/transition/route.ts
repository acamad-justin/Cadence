import { transitionTaskSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = transitionTaskSchema.parse(body);
    const updated = await repo.transitionTask(id, parsed.targetStatus, parsed.note, actor, {
      allowDependencyOverride: parsed.allowDependencyOverride,
      submissionSummary: parsed.submissionSummary,
      evidenceLink: parsed.evidenceLink ?? null,
    });
    return ok(updated);
  } catch (error) {
    return handleApiError(error);
  }
}
