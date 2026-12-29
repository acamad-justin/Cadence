import { canManageInvitations, canManageProject } from '@/domain/permissions';
import { suggestNextAssignments } from '@/domain/team-suggestions';
import type { MemberCapacitySummary, TaskListItem } from '@/domain/types';
import { PLANNED_INTEGRATION_ADAPTERS } from '@/integrations/registry';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

export async function GET() {
  try {
    const { repo, actor } = await requireAuthenticatedContext();
    const [workspace, members, projects, invitations, dashboard, allTasks, slotAssignmentsByMember] = await Promise.all([
      repo.getWorkspace(),
      repo.listMembers(),
      repo.listProjects(actor),
      canManageInvitations(actor) ? repo.listInvitations() : Promise.resolve([]),
      repo.getExecutiveDashboard(actor),
      repo.listTasks(),
      repo.listRoleSlotAssignmentsByMember(),
    ]);

    const rolesByMember: Record<
      string,
      Array<{ projectId: string; projectKey: string; projectName: string; role: string; roleNames: string[] }>
    > = {};
    for (const m of members) {
      const roleMap = await repo.getProjectRolesForMember(m.id);
      const assignedSlots = slotAssignmentsByMember[m.id] ?? [];
      rolesByMember[m.id] = projects
        .filter((p) => roleMap[p.id])
        .map((p) => ({
          projectId: p.id,
          projectKey: p.key,
          projectName: p.name,
          role: roleMap[p.id]!,
          roleNames: assignedSlots.filter((s) => s.projectId === p.id).map((s) => s.slotName),
        }));
    }

    const capacityByMember: Record<string, MemberCapacitySummary> = {};
    for (const c of dashboard.capacity) {
      capacityByMember[c.member.id] = c;
    }

    const activeTasksByMember: Record<string, TaskListItem[]> = {};
    for (const m of members) {
      activeTasksByMember[m.id] = [];
    }
    for (const task of allTasks as TaskListItem[]) {
      if (task.status === 'done') continue;
      const involved = new Set<string>();
      if (task.primaryOwnerId) involved.add(task.primaryOwnerId);
      if (task.status === 'review' && task.reviewerId) involved.add(task.reviewerId);
      if (task.status === 'qa' && task.qaOwnerId) involved.add(task.qaOwnerId);
      for (const s of task.supporters) involved.add(s.id);
      for (const mid of involved) {
        if (!activeTasksByMember[mid]) activeTasksByMember[mid] = [];
        activeTasksByMember[mid]!.push(task);
      }
    }

    const manageableProjects = new Set(projects.filter(p => canManageProject(actor,p.actorProjectRole)).map(p=>p.id));
    const nextAssignmentsByMember: Record<string, TaskListItem[]> = {};
    for(const m of members) nextAssignmentsByMember[m.id] = suggestNextAssignments(m,capacityByMember[m.id],allTasks,slotAssignmentsByMember[m.id] ?? [],manageableProjects);
    return ok({
      workspace,
      nextAssignmentsByMember,
      members,
      rolesByMember,
      projects: projects.map((p) => ({
        id: p.id,
        key: p.key,
        name: p.name,
        canManage: canManageProject(actor, p.actorProjectRole),
      })),
      capacityByMember,
      activeTasksByMember,
      invitations,
      canManageInvitations: canManageInvitations(actor),
      integrations: PLANNED_INTEGRATION_ADAPTERS,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
