import { z } from 'zod';
import { validExtensionDate } from '@/domain/extensions';
import { requireAuthenticatedContext } from '@/lib/auth';
import { created, handleApiError, ok, readJsonBody } from '@/lib/http';

type RouteContext = { params: Promise<{ id: string }> };
const requestSchema = z.object({
  proposedDueDate: z.string().refine(validExtensionDate, 'Choose a valid proposed date.'),
  reason: z.string().trim().min(4, 'Explain why you need an extension.').max(1000),
});
const decisionSchema = z.object({
  requestId: z.string().uuid(),
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(1000).default(''),
}).refine((v) => v.decision !== 'rejected' || v.reason.length >= 4, { message: 'Provide a reason for rejecting the extension.', path: ['reason'] });

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    return ok(await repo.getTaskExtensionState(id, actor));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const input = requestSchema.parse(await readJsonBody(request));
    await repo.requestTaskExtension(id, input, actor);
    return created(await repo.getTaskExtensionState(id, actor));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { id } = await context.params;
    const { repo, actor } = await requireAuthenticatedContext();
    const input = decisionSchema.parse(await readJsonBody(request));
    await repo.decideTaskExtension(id, input, actor);
    return ok(await repo.getTaskExtensionState(id, actor));
  } catch (error) {
    return handleApiError(error);
  }
}
