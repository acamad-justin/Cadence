import type { ProjectRoleSlot, WorkspaceMember } from './types';

export function isObserverRoleSlot(slot: Pick<ProjectRoleSlot, 'name'>): boolean {
  const name = slot.name.trim().toLowerCase();
  return ['stakeholder', 'observer', 'read-only observer', 'read only observer', 'readonly observer', 'read_only_observer', 'readonly_observer'].includes(name);
}

export function canAssignRoleSlotMember(
  slot: Pick<ProjectRoleSlot, 'name'>,
  workspaceRole: WorkspaceMember['workspaceRole'],
): boolean {
  return workspaceRole !== 'viewer' || isObserverRoleSlot(slot);
}

// Observer roles never satisfy delivery staffing. Historical viewer assignments remain visible.
export function isDeliveryRoleStaffed(slot: Pick<ProjectRoleSlot, 'name' | 'assignees'>): boolean {
  return !isObserverRoleSlot(slot) && slot.assignees.some((a) => a.workspaceRole !== 'viewer');
}

export function isDeliveryRoleVacant(slot: Pick<ProjectRoleSlot, 'name' | 'assignees' | 'openTaskCount'>): boolean {
  return (!isObserverRoleSlot(slot) || slot.openTaskCount > 0) && !isDeliveryRoleStaffed(slot);
}