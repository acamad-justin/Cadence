import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { groupPlanTasks, ProjectPlanPreview } from '@/features/projects/ProjectPlanPreview';
import type { ProjectPlanPayload } from '@/domain/types';

const plan: ProjectPlanPayload = {
  roles: [{ name: 'Backend' }, { name: 'QA' }],
  phases: [
    { refKey: 'a', title: 'Release blockers', estimatedTimespan: '2 weeks' },
    { refKey: 'b', title: 'Pilot readiness', dependsOn: ['a'] },
  ],
  tasks: [
    { refKey: 'one', title: 'Enforce access rules', phaseRef: 'A', responsibleRole: 'Backend', estimatedHours: 40, estimateUnit: 'weeks', priority: 'urgent', acceptanceCriteria: 'Reject unauthorised access' },
    { title: 'Verify access rules', phaseRef: 'Pilot readiness', responsibleRole: 'QA', dependsOn: ['one'] },
    { title: 'Unplanned task', phaseRef: 'missing' },
  ],
};

describe('project plan preview', () => {
  it('groups by phase title or reference and keeps unplanned tasks visible', () => {
    const grouped = groupPlanTasks(plan);
    expect(grouped.groups.map((g) => g.tasks.map((t) => t.title))).toEqual([['Enforce access rules'], ['Verify access rules']]);
    expect(grouped.unplanned.map((t) => t.title)).toEqual(['Unplanned task']);
  });

  it('displays role, estimate, priority, phase and task dependency names, and details', () => {
    const html = renderToStaticMarkup(createElement(ProjectPlanPreview, { plan }));
    for (const term of ['Release blockers', 'Pilot readiness', 'Enforce access rules', 'Verify access rules', 'Backend', 'QA', '2 weeks', '1w', 'Urgent', 'Requires:', 'Unplanned tasks', 'Reject unauthorised access', 'Acceptance criteria']) {
      expect(html).toContain(term);
    }
    expect(html).not.toContain('one (not found)');
  });

  it('does not duplicate a task under ambiguous phase aliases', () => {
    const ambiguous: ProjectPlanPayload = { ...plan, phases: [{ title: 'A' }, { title: 'B', refKey: 'A' }] };
    const grouped = groupPlanTasks(ambiguous);
    expect(grouped.groups.flatMap((g) => g.tasks)).toEqual([]);
    expect(grouped.unplanned).toEqual(plan.tasks);
  });
});
