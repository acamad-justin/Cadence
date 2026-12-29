import { PROJECT_ROLE_LABELS, WORKSPACE_ROLE_LABELS, type ProjectSummary, type WorkspaceRole } from './types';

export function projectDirectoryRole(
  project: Pick<ProjectSummary, 'actorRoleNames' | 'actorProjectRole'>,
  access: WorkspaceRole,
): string {
  const responsibility = project.actorRoleNames?.length
    ? project.actorRoleNames.join(', ')
    : project.actorProjectRole ? PROJECT_ROLE_LABELS[project.actorProjectRole] : null;
  if (access === 'viewer') return responsibility ? responsibility + ' · Viewer (read-only)' : 'Viewer (read-only)';
  return responsibility ?? 'Workspace ' + WORKSPACE_ROLE_LABELS[access];
}

export function projectDirectoryCopy(canCreate: boolean) {
  return canCreate
    ? {
        subtitle: 'Find a project, check progress, or start a new plan.',
        emptyDescription: 'Create your first project to organize milestones, team responsibilities, and tasks.',
      }
    : {
        subtitle: 'Find a project and check progress.',
        emptyDescription: 'Projects will appear here when a workspace Admin or Lead creates them.',
      };
}

export function canShowProjectLaunchGuide(permissions: { canManageProject: boolean; canMutateTasks: boolean }): boolean {
  return permissions.canManageProject || permissions.canMutateTasks;
}
