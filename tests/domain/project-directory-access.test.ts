import { describe, expect, it } from 'vitest';
import { canShowProjectLaunchGuide, projectDirectoryCopy, projectDirectoryRole } from '@/domain/project-directory';

describe('project directory access clarity', () => {
  const unstaffed = { actorRoleNames: [], actorProjectRole: null };
  it('labels each workspace access tier instead of misidentifying observers as members', () => {
    expect(projectDirectoryRole(unstaffed, 'viewer')).toBe('Viewer (read-only)');
    expect(projectDirectoryRole(unstaffed, 'admin')).toBe('Workspace Admin');
    expect(projectDirectoryRole(unstaffed, 'lead')).toBe('Workspace Lead');
    expect(projectDirectoryRole(unstaffed, 'member')).toBe('Workspace Member');
  });
  it('retains multiple responsibilities and makes read-only access explicit', () => {
    const staffed = { actorRoleNames: ['Stakeholder', 'Advisor'], actorProjectRole: null };
    expect(projectDirectoryRole(staffed, 'viewer')).toMatch(/^Stakeholder, Advisor.+Viewer \(read-only\)$/);
    expect(projectDirectoryRole(staffed, 'admin')).toBe('Stakeholder, Advisor');
  });
  it('keeps creation prompts and launch steps away from read-only participants', () => {
    expect(projectDirectoryCopy(false).subtitle).not.toContain('start a new plan');
    expect(projectDirectoryCopy(false).emptyDescription).not.toContain('Create your first project');
    expect(projectDirectoryCopy(true).emptyDescription).toContain('Create your first project');
    expect(canShowProjectLaunchGuide({canManageProject: false, canMutateTasks: false})).toBe(false);
    expect(canShowProjectLaunchGuide({canManageProject: true, canMutateTasks: true})).toBe(true);
    expect(canShowProjectLaunchGuide({canManageProject: false, canMutateTasks: true})).toBe(true);
  });
});
