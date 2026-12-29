import type { ActivityEvent, MyWorkData, Task, WorkspaceMember } from './types';

export interface InboxWorkData {
  member: WorkspaceMember;
  myTasks: Task[];
  reviewQueue: Task[];
  qaQueue: Task[];
  blockersOwned: Task[];
  pendingExtensionDecisions: MyWorkData['pendingExtensionDecisions'];
}

export type InboxCategory = 'assignment' | 'review' | 'qa' | 'blocker' | 'extension' | 'deadline';
export interface InboxItem {
  id: string;
  category: InboxCategory;
  title: string;
  detail: string;
  taskId: string;
  createdAt: string;
  severity: 'urgent' | 'normal';
  focusSection?: 'extensions' | 'review' | 'dependencies' | 'gates';
}

export interface InboxPayload {
  items: InboxItem[];
  readIds: string[];
  readState: 'server' | 'browser';
}

export function buildInbox(work: InboxWorkData, activity: ActivityEvent[], localeDate = new Date().toISOString().slice(0, 10)): InboxItem[] {
  if (work.member.workspaceRole === 'viewer') return [];
  const actorId = work.member.id;
  const result = new Map<string, InboxItem>();
  const add = (item: InboxItem) => result.set(item.id, item);
  const taskItem = (task: Task, category: InboxCategory, detail: string, suffix: string, urgent = false, focusSection?: InboxItem['focusSection']) => add({
    id: category + ':' + task.id + ':' + suffix,
    category,
    title: task.key + ' · ' + task.title,
    detail, taskId: task.id, createdAt: task.statusChangedAt || task.updatedAt,
    severity: urgent ? 'urgent' : 'normal', focusSection,
  });

  // Only present work the signed-in teammate can act on. No workspace-wide push.
  for (const t of work.myTasks) {
    if (t.primaryOwnerId === actorId && ['backlog', 'ready', 'in_progress'].includes(t.status)) {
      taskItem(t, 'assignment', t.status === 'backlog' ? 'Assigned to you · Backlog' : 'Assigned to you · ' + (t.status === 'ready' ? 'Ready to start' : 'In progress'), actorId);
      if (t.dueDate && t.dueDate < localeDate) taskItem(t, 'deadline', 'Past due · ' + t.dueDate, t.dueDate, true);
    }
  }
  for (const t of work.reviewQueue) if (t.reviewerId === actorId && t.status === 'review') taskItem(t, 'review', 'Waiting for your review', t.statusChangedAt, t.priority === 'urgent', 'review');
  for (const t of work.qaQueue) if (t.qaOwnerId === actorId && t.status === 'qa') taskItem(t, 'qa', 'Waiting for your QA decision', t.statusChangedAt, t.priority === 'urgent', 'review');
  for (const t of work.blockersOwned) if (t.isBlocked && t.blockerOwnerId === actorId) taskItem(t, 'blocker', t.blockerNextAction || t.blockerReason || 'This blocker needs your action.', t.blockedSince ?? t.updatedAt, true);
  for (const req of work.pendingExtensionDecisions) add({
    id: 'extension:pending:' + req.taskId + ':' + req.createdAt,
    category: 'extension', title: req.taskKey + ' · ' + req.taskTitle,
    detail: req.requesterName + ' requests a new deadline: ' + req.proposedDueDate,
    taskId: req.taskId, createdAt: req.createdAt, severity: 'urgent', focusSection: 'extensions',
  });
  // Use the matching request authored by this member, not current ownership (a task may have been reassigned).
  const mine = new Set(activity.filter(e => e.actorMemberId === actorId && e.metadata.extensionStatus === 'pending' && typeof e.metadata.extensionRequestId === 'string').map(e => e.metadata.extensionRequestId));
  for (const e of activity) {
    const decision = e.metadata.extensionStatus;
    if (e.workspaceId !== work.member.workspaceId || !e.taskId || !mine.has(e.metadata.extensionRequestId) || (decision !== 'approved' && decision !== 'rejected')) continue;
    add({id: 'extension:decision:' + e.id, category:'extension', title:(e.taskKey ?? 'Task') + ' · Extension ' + decision,
      detail: e.summary, taskId:e.taskId, createdAt:e.createdAt, severity:'normal', focusSection:'extensions'});
  }
  return [...result.values()].sort((a,b) => Number(b.severity === 'urgent') - Number(a.severity === 'urgent') || b.createdAt.localeCompare(a.createdAt)).slice(0,100);
}
