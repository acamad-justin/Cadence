import { addLinkSchema } from '@/domain/schemas';
import type { TaskStatus } from '@/domain/types';
import { AppError } from './errors';
import type { TransitionTaskOptions } from './repository';

export function parseReviewEvidence(
  input: TransitionTaskOptions['evidenceLink'],
  currentStatus: TaskStatus,
  targetStatus: TaskStatus
): { label: string; url: string } | null {
  if (input == null) return null;
  if (currentStatus !== 'in_progress' || targetStatus !== 'review') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Evidence can only be attached when submitting work for Review.');
  }
  const parsed = addLinkSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid evidence link.');
  }
  return { label: parsed.data.label, url: new URL(parsed.data.url).href };
}
