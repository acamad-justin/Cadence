import { describe, expect, it } from 'vitest';
import type { ActivityEvent, TaskDetail, TaskStatus } from '../../src/domain/types';
import { getTaskSignoffs } from '../../src/domain/task-signoffs';

function event(id: string, action: ActivityEvent['action'], from: TaskStatus, to: TaskStatus, second: number, note: string | null = null): ActivityEvent {
  return {
    id, action, workspaceId: 'w', projectId: 'p', taskId: 't', taskKey: 'T-1', projectKey: 'P',
    actorMemberId: id, actorName: id, createdAt: new Date(second * 1000).toISOString(), summary: '',
    metadata: { from, to, note, submission_summary: to === 'review' && from === 'in_progress' ? 'Implemented and tested' : null },
  };
}
function task(status: TaskStatus, second: number, events: ActivityEvent[]): Pick<TaskDetail, 'status' | 'statusChangedAt' | 'workflowActivity' | 'activity' | 'checkins'> {
  return { status, statusChangedAt: new Date(second * 1000).toISOString(), workflowActivity: events, activity: [], checkins: [] };
}

describe('current task sign-offs', () => {
  const submission = event('Developer', 'status_changed', 'in_progress', 'review', 1);
  const review = event('Reviewer', 'review_approved', 'review', 'qa', 2, 'Verification: Reviewed and approved');
  const qa = event('QA', 'qa_passed', 'qa', 'done', 3, 'Verification: Test suite passed');
  it('shows the developer submission and exact reviewer verification in QA', () => {
    const result = getTaskSignoffs(task('qa', 2, [submission, review]));
    expect(result.submission?.result).toBe('Implemented and tested');
    expect(result.review).toMatchObject({ actorName: 'Reviewer', result: 'Reviewed and approved' });
    expect(result.qa).toBeNull();
  });
  it('shows both current completion decisions even when they are outside the generic activity feed', () => {
    const result = getTaskSignoffs(task('done', 3, [qa, review, submission]));
    expect(result.qa).toMatchObject({ actorName: 'QA', result: 'Test suite passed' });
    expect(result.review?.actorName).toBe('Reviewer');
    expect(result.historicalDecisionCount).toBe(0);
  });
  it('never labels completed-cycle approvals as current after reopening directly into QA', () => {
    const reopen = event('Lead', 'status_changed', 'done', 'qa', 4);
    const result = getTaskSignoffs(task('qa', 4, [reopen, qa, review, submission]));
    expect(result.review).toBeNull();
    expect(result.qa).toBeNull();
    expect(result.submission).toBeNull();
    expect(result.historicalDecisionCount).toBe(2);
  });
  it('a new submission after rejection requires a new review decision', () => {
    const rejection = event('Rejector', 'qa_rejected', 'qa', 'in_progress', 3);
    const resubmission = event('Developer 2', 'status_changed', 'in_progress', 'review', 4);
    const result = getTaskSignoffs(task('review', 4, [resubmission, rejection, review, submission]));
    expect(result.review).toBeNull();
    expect(result.submission?.actorName).toBe('Developer 2');
    expect(result.historicalDecisionCount).toBe(1);
  });
  it('does not infer a decision when the latest recorded transition predates current status', () => {
    const result = getTaskSignoffs(task('done', 9, [qa, review, submission]));
    expect(result.qa).toBeNull();
    expect(result.review).toBeNull();
  });
  it('shows legacy approval without inventing a result', () => {
    const legacy = event('Reviewer', 'review_approved', 'review', 'qa', 2);
    expect(getTaskSignoffs(task('qa', 2, [legacy, submission])).review?.result).toBeNull();
  });
});