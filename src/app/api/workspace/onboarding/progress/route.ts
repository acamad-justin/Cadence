import { updateOnboardingSchema } from '@/domain/schemas';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody } from '@/lib/http';

export async function GET() {
  try {
    const { repo } = await requireAuthenticatedContext();
    const workspace = await repo.getWorkspace();
    return ok({
      onboardingStep: workspace.onboardingStep,
      onboardingCompletedAt: workspace.onboardingCompletedAt,
      onboardingProjectId: workspace.onboardingProjectId,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const body = await readJsonBody(request);
    const parsed = updateOnboardingSchema.parse(body);
    const workspace = await repo.updateOnboarding(parsed, actor);
    return ok(workspace);
  } catch (error) {
    return handleApiError(error);
  }
}
