import type { DemoClearConflicts } from './types';

export interface DemoConflictGroup {
  id: string;
  title: string;
  counts: Array<{ label: string; count: number }>;
  guidance: string;
  links: Array<{ label: string; href: string }>;
  preserveHistory: boolean;
}

/** The groups describe distinct references, not a unique record total. */
export function getDemoClearGuidance(c: DemoClearConflicts): DemoConflictGroup[] {
  const group = (
    id: string, title: string, counts: Array<[string, number]>, guidance: string,
    links: DemoConflictGroup['links'], preserveHistory: boolean,
  ): DemoConflictGroup => ({
    id, title, counts: counts.filter(([, count]) => count > 0).map(([label, count]) => ({ label, count })), guidance, links, preserveHistory,
  });
  return [
    group('assignments', 'Assignments and planning links', [
      ['Tasks, project memberships, or supporters assigned to sample teammates', c.assignedToSampleMembers],
      ['Project role assignments referencing sample records', c.roleAssignmentsWithSampleRecords],
      ['Task dependencies referencing sample tasks', c.dependenciesWithSampleTasks],
      ['Phase dependencies referencing sample phases', c.phaseDependenciesWithSamplePhases],
      ['Supporting roles referencing sample records', c.supportingRolesWithSampleRecords],
      ['Task milestone, phase, or role references', c.tasksWithSamplePlanningReferences],
    ], 'On retained projects, assign owners, reviewers, QA, supporters and role slots to real planning profiles. Review dependencies and replace only those that no longer apply. Do not remove dependencies or staffing simply to make the clear button work. Recheck after intentional corrections.', [
      { label: 'Review team', href: '/team' }, { label: 'Review projects', href: '/projects' },
    ], false),
    group('sample-project-work', 'Work saved inside sample projects or tasks', [
      ['User-created tasks in sample projects', c.tasksInSampleProjects],
      ['Milestones in sample projects', c.milestonesInSampleProjects],
      ['Custom role slots in sample projects', c.customRolesInSampleProjects],
      ['Roadmap phases in sample projects', c.customPhasesInSampleProjects],
      ['Member assignments in sample projects', c.membershipsInSampleProjects],
      ['Supporter assignments on sample tasks', c.supportersOnSampleTasks],
    ], 'These records belong to sample projects or tasks. Cadence does not move their complete history between projects automatically. Leave this workspace intact and use a fresh test workspace if you need a clean start.', [{ label: 'Review projects', href: '/projects' }], true),
    group('history', 'Evidence, authored history and saved records', [
      ['Evidence links on sample tasks', c.linksOnSampleTasks],
      ['Progress updates on sample tasks', c.checkinsOnSampleTasks],
      ['Activity on sample projects or tasks', c.activityOnSampleRecords],
      ['Records authored by sample teammates', c.authoredBySampleMembers],
      ['Deadline extension requests or decisions referencing sample records', c.extensionsWithSampleRecords],
      ['Templates with sample source or author references', c.templatesWithSampleRecords],
    ], 'These references cannot safely be cleared by reassigning tasks. Changing or removing authorship, approval decisions, check-ins, evidence or history is not a supported fix. Keep this database and its records intact; start with a separate test workspace instead.', [], true),
    group('canvas', 'Canvas boards and comments', [
      ['Boards linked to sample tasks or created/updated by sample teammates', c.canvasBoardsWithSampleRecords],
      ['Comments authored by sample teammates', c.canvasCommentsBySampleMembers],
    ], 'Clearing would detach a canvas from its task or remove its author identity. Keep the original boards and comments intact; use a fresh test workspace instead.', [{ label: 'Open Canvas', href: '/canvas' }], true),
  ].filter(entry => entry.counts.length > 0);
}
