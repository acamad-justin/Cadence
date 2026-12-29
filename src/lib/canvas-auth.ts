import { requireAuthenticatedContext } from '@/lib/auth';
import { actorResourceScope } from '@/lib/api-client';
import { AppError } from '@/db/errors';
export async function requireCanvas(request: Request) {
  const ctx = await requireAuthenticatedContext();
  const expected = request.headers.get('X-Cadence-Expected-Scope');
  if (expected && expected !== actorResourceScope(ctx.actor)) throw new AppError(409,'SESSION_CHANGED','Your workspace session changed.');
  if (!ctx.repo.canvas) throw new AppError(503,'CANVAS_UNAVAILABLE','Canvas storage is not configured.');
  return { actor: ctx.actor, canvas: ctx.repo.canvas };
}
