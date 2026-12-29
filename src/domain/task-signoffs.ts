import type { ActivityEvent, TaskDetail } from './types';

const workflowActions = new Set(['status_changed', 'review_approved', 'review_changes_requested', 'qa_passed', 'qa_rejected']);

export interface SignoffRecord {
  id: string;
  actorName: string;
  createdAt: string;
  result: string | null;
}

/** A decision is current only if the recorded transition chain leads to the task's current stage. */
export function getTaskSignoffs(task: Pick<TaskDetail, 'status' | 'statusChangedAt' | 'activity' | 'workflowActivity' | 'checkins'>) {
  const events = (task.workflowActivity ?? task.activity).filter((event) => workflowActions.has(event.action))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const matches = (event: ActivityEvent | undefined, from: string, to: string, action?: string) =>
    Boolean(event && event.metadata.from === from && event.metadata.to === to && (!action || event.action === action));
  const record = (event: ActivityEvent | undefined, result?: string | null): SignoffRecord | null => event ? {
    id: event.id,
    actorName: event.actorName,
    createdAt: event.createdAt,
    result: result ?? (typeof event.metadata.note === 'string' ? event.metadata.note.replace(/^Verification:\s*/i, '').trim() || null : null),
  } : null;
  const currentTransition = events[0];
  // Avoid treating an older decision as current for directly edited, reopened, or partially recorded tasks.
  const anchored = Boolean(currentTransition && currentTransition.metadata.to === task.status &&
    Date.parse(currentTransition.createdAt) >= Date.parse(task.statusChangedAt));
  let reviewEvent: ActivityEvent | undefined;
  let qaEvent: ActivityEvent | undefined;
  let submissionEvent: ActivityEvent | undefined;
  if (anchored) {
    if (task.status === 'review' && matches(events[0], 'in_progress', 'review')) submissionEvent = events[0];
    if (task.status === 'qa' && matches(events[0], 'review', 'qa', 'review_approved')) {
      reviewEvent = events[0];
      if (matches(events[1], 'in_progress', 'review')) submissionEvent = events[1];
    }
    if (task.status === 'done' && matches(events[0], 'qa', 'done', 'qa_passed')) {
      qaEvent = events[0];
      if (matches(events[1], 'review', 'qa', 'review_approved')) {
        reviewEvent = events[1];
        if (matches(events[2], 'in_progress', 'review')) submissionEvent = events[2];
      }
    }
  }
  const submissionSummary = submissionEvent && typeof submissionEvent.metadata.submission_summary === 'string'
    ? submissionEvent.metadata.submission_summary.trim() : null;
  const submissionCheckin = submissionEvent && task.checkins.find((checkin) => checkin.nextAction === 'Review submitted work.' &&
    checkin.authorMemberId === submissionEvent.actorMemberId &&
    Math.abs(Date.parse(checkin.createdAt) - Date.parse(submissionEvent.createdAt)) < 2000);
  const submission = submissionSummary || submissionCheckin
    ? record(submissionEvent, submissionSummary || submissionCheckin?.summary || null) : null;
  const historicalDecisionCount = events.filter((event) =>
    ['review_approved', 'qa_passed'].includes(event.action) && event.id !== reviewEvent?.id && event.id !== qaEvent?.id).length;
  return { submission, review: record(reviewEvent), qa: record(qaEvent), historicalDecisionCount };
}