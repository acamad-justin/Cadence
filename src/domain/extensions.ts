import type { ProjectRole, Task, WorkspaceMember } from './types';
import { canManageProject } from './permissions';

export interface TaskExtensionRequest {
  id: string;
  taskId: string;
  requesterId: string | null;
  requesterName: string;
  originalDueDate: string;
  proposedDueDate: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedByName: string | null;
  decidedById: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
}

export interface TaskExtensionState {
  requests: TaskExtensionRequest[];
  canRequest: boolean;
  canDecide: boolean;
}

export interface CreateExtensionInput {
  proposedDueDate: string;
  reason: string;
}

export interface DecideExtensionInput {
  requestId: string;
  decision: 'approved' | 'rejected';
  reason: string;
}

export function validExtensionDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function canRequestExtension(task: Pick<Task, 'primaryOwnerId' | 'status' | 'dueDate'>, actor: WorkspaceMember) {
  return task.primaryOwnerId === actor.id && actor.workspaceRole !== 'viewer' && task.status !== 'done' && !!task.dueDate;
}

export function canDecideExtension(
  task: Pick<Task, 'primaryOwnerId'>,
  actor: WorkspaceMember,
  projectRole: ProjectRole | null,
  request: TaskExtensionRequest | undefined,
) {
  return !!request && request.status === 'pending' && request.requesterId !== actor.id && task.primaryOwnerId !== actor.id && canManageProject(actor, projectRole);
}

export function mapTaskExtension(row: Record<string, unknown>): TaskExtensionRequest {
  const optional = (value: unknown) => value == null ? null : String(value);
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    requesterId: optional(row.requester_id),
    requesterName: String(row.requester_name),
    originalDueDate: String(row.original_due_date),
    proposedDueDate: String(row.proposed_due_date),
    reason: String(row.reason),
    status: String(row.status) as TaskExtensionRequest['status'],
    createdAt: String(row.created_at),
    decidedByName: optional(row.decided_by_name),
    decidedById: optional(row.decided_by_id),
    decisionReason: optional(row.decision_reason),
    decidedAt: optional(row.decided_at),
  };
}
