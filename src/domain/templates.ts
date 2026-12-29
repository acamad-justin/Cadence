import type { ProjectPlanPayload, ProjectPlanPhase, ProjectPlanRole, ProjectPlanTask, ProjectRoleSlot, TaskPriority } from './types';

/**
 * Optional reference preset illustrating a three-phase remediation structure.
 * Never auto-inserted into new projects; users must explicitly load and confirm it.
 */
export const EXAMPLE_REMEDIATION_PLAN: ProjectPlanPayload = {
  roles: [
    { name: 'Project Lead', description: 'Coordinates priorities, dependencies, and launch readiness.' },
    { name: 'Backend', description: 'API reliability, data rules, and server validation.' },
    { name: 'Frontend', description: 'User-facing workflows, responsive states, and accessibility.' },
    { name: 'Database', description: 'Schema migrations, constraints, and indexing.' },
    { name: 'QA', description: 'Independent verification, regression tests, and sign-off.' },
  ],
  phases: [
    {
      refKey: 'phase-a',
      title: 'Phase A: Release Blockers',
      objective: 'Resolve critical correctness, security, and crash issues required before release.',
      estimatedTimespan: '2-3 weeks',
      priority: 'urgent',
      dependsOn: [],
    },
    {
      refKey: 'phase-b',
      title: 'Phase B: Pilot Readiness',
      objective: 'Complete operational workflows and user feedback items needed for pilot teams.',
      estimatedTimespan: '3-4 weeks',
      priority: 'high',
      dependsOn: ['Phase A: Release Blockers'],
    },
    {
      refKey: 'phase-c',
      title: 'Phase C: Maintainability',
      objective: 'Strengthen automated coverage, documentation, and query performance.',
      estimatedTimespan: '2-3 weeks',
      priority: 'medium',
      dependsOn: ['Phase B: Pilot Readiness'],
    },
  ],
  tasks: [
    {
      refKey: 'a-1',
      title: 'Audit critical authorization and validation paths',
      phaseRef: 'Phase A: Release Blockers',
      responsibleRole: 'Backend',
      supportingRoles: ['QA'],
      priority: 'urgent',
      description: 'Verify every mutation checks permissions and rejects malformed payloads.',
      acceptanceCriteria: 'Automated regression tests cover unauthorized and invalid inputs.',
      estimatedHours: 8,
      estimateUnit: 'hours',
      dependsOn: [],
    },
    {
      refKey: 'a-2',
      title: 'Harden database constraints for critical transitions',
      phaseRef: 'Phase A: Release Blockers',
      responsibleRole: 'Database',
      supportingRoles: ['Backend'],
      priority: 'high',
      description: 'Add forward-only migration enforcing relational and status integrity.',
      acceptanceCriteria: 'Migration runs cleanly on an existing snapshot without data loss.',
      estimatedHours: 6,
      estimateUnit: 'hours',
      dependsOn: ['a-1'],
    },
    {
      refKey: 'b-1',
      title: 'Streamline primary pilot onboarding workflow',
      phaseRef: 'Phase B: Pilot Readiness',
      responsibleRole: 'Frontend',
      supportingRoles: ['QA'],
      priority: 'high',
      description: 'Guide first-time pilot users cleanly with empty, loading, and error states.',
      acceptanceCriteria: 'Keyboard and mobile layouts pass smoke checks with no overflow.',
      estimatedHours: 10,
      estimateUnit: 'hours',
      dependsOn: ['a-1'],
    },
    {
      refKey: 'b-2',
      title: 'Execute end-to-end pilot regression script',
      phaseRef: 'Phase B: Pilot Readiness',
      responsibleRole: 'QA',
      supportingRoles: ['Project Lead'],
      priority: 'high',
      description: 'Verify core journeys with realistic test accounts before pilot sign-off.',
      acceptanceCriteria: 'All release blockers closed and QA checklist recorded.',
      estimatedHours: 6,
      estimateUnit: 'hours',
      dependsOn: ['a-2', 'b-1'],
    },
    {
      refKey: 'c-1',
      title: 'Add runbook and query performance review',
      phaseRef: 'Phase C: Maintainability',
      responsibleRole: 'Backend',
      supportingRoles: ['Database'],
      priority: 'medium',
      description: 'Document operational procedures and inspect slow query paths.',
      acceptanceCriteria: 'Runbook published and key indexes verified.',
      estimatedHours: 6,
      estimateUnit: 'hours',
      dependsOn: ['b-2'],
    },
  ],
};

export function resolvePlanRoleOwners(slots: Pick<ProjectRoleSlot, 'id' | 'name' | 'assignees'>[]) {
  const owners = new Map<string, { ownerId: string; ownerName: string; roleName: string }>();
  for (const slot of slots) {
    const eligible = slot.assignees.filter(member => member.workspaceRole !== 'viewer');
    if (eligible.length === 1) {
      owners.set(slot.name.trim().toLowerCase(), {
        ownerId: eligible[0]!.id,
        ownerName: eligible[0]!.displayName,
        roleName: slot.name,
      });
    }
  }
  return owners;
}

export function previewPlanOwners(plan: ProjectPlanPayload, slots: Pick<ProjectRoleSlot, 'id' | 'name' | 'assignees'>[]) {
  const owners = resolvePlanRoleOwners(slots);
  const used = new Set(plan.tasks.filter(task => task.title.trim().length >= 3).map(task => task.responsibleRole?.trim().toLowerCase() ?? ''));
  return {
    autoAssignedTasks: plan.tasks.filter(task => task.title.trim().length >= 3 && owners.has(task.responsibleRole?.trim().toLowerCase() ?? '')).length,
    suggestedOwners: [...owners.entries()].filter(([role]) => used.has(role)).map(([, owner]) => ({ roleName: owner.roleName, ownerName: owner.ownerName })),
  };
}

function parsePriority(raw: string | undefined): TaskPriority {
  const val = (raw ?? '').trim().toLowerCase();
  if (val === 'urgent' || val === 'high' || val === 'medium' || val === 'low') return val;
  return 'medium';
}

type PlanGraphNode = { title: string; refKey?: string; dependsOn?: string[] };

function planKey(value: string): string {
  return value.trim().toLowerCase();
}

function validatePlanGraph(nodes: PlanGraphNode[], kind: 'Phase' | 'Task', minTitleLength: number, errors: string[]): Map<string, number> {
  const aliases = new Map<string, number>();
  const ambiguous = new Set<string>();
  nodes.forEach((node, index) => {
    const title = node.title.trim();
    if (title.length < minTitleLength) {
      errors.push(`${kind} "${title || '(empty)'}" needs a title of at least ${minTitleLength} characters.`);
    }
    for (const key of new Set([planKey(title), planKey(node.refKey ?? '')].filter(Boolean))) {
      if (aliases.has(key) && aliases.get(key) !== index) {
        if (!ambiguous.has(key)) errors.push(`${kind} reference "${key}" is ambiguous. Use unique titles and reference keys.`);
        ambiguous.add(key);
      } else {
        aliases.set(key, index);
      }
    }
  });

  const edges: number[][] = nodes.map((node, index) => {
    const targets = new Set<number>();
    for (const raw of node.dependsOn ?? []) {
      const key = planKey(raw);
      if (ambiguous.has(key)) {
        errors.push(`${kind} "${node.title}" references ambiguous prerequisite "${raw}".`);
        continue;
      }
      const target = aliases.get(key);
      if (target === undefined) {
        errors.push(`${kind} "${node.title}" references unknown prerequisite "${raw}".`);
      } else if (target === index) {
        errors.push(`${kind} "${node.title}" cannot depend on itself.`);
      } else if (targets.has(target)) {
        errors.push(`${kind} "${node.title}" repeats prerequisite "${raw}".`);
      } else {
        targets.add(target);
      }
    }
    return [...targets];
  });

  const state = new Map<number, 'visiting' | 'done'>();
  function visitsCycle(index: number): boolean {
    if (state.get(index) === 'visiting') return true;
    if (state.get(index) === 'done') return false;
    state.set(index, 'visiting');
    if (edges[index]!.some(visitsCycle)) return true;
    state.set(index, 'done');
    return false;
  }
  if (nodes.some((_, index) => visitsCycle(index))) {
    errors.push(`${kind} dependencies contain a circular loop. Remove the cycle and retry.`);
  }
  for (const alias of ambiguous) aliases.delete(alias);
  return aliases;
}

export function validateProjectPlan(plan: ProjectPlanPayload): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (plan.phases.length === 0 && plan.tasks.length === 0) {
    errors.push('Add at least one phase or task before applying a plan.');
  }
  const phaseKeys = validatePlanGraph(plan.phases, 'Phase', 2, errors);
  validatePlanGraph(plan.tasks, 'Task', 3, errors);

  for (const t of plan.tasks) {
    if (t.phaseRef?.trim() && !phaseKeys.has(planKey(t.phaseRef))) {
      errors.push(`Task "${t.title}" references an unknown or ambiguous phase "${t.phaseRef}".`);
    }
    if (!t.responsibleRole?.trim()) {
      warnings.push(`Task "${t.title}" has no responsible role assigned yet.`);
    }
    if (!t.acceptanceCriteria?.trim()) {
      warnings.push(`Task "${t.title}" has no acceptance criteria yet.`);
    }
  }

  return { errors, warnings: warnings.slice(0, 8) };
}


/**
 * Parses either a JSON plan payload or a lightweight Markdown outline:
 *   # Phase A: Release Blockers (2-3 weeks) [urgent]
 *   - Audit auth paths | role: Backend | priority: urgent | est: 8h
 *   - Harden constraints | role: Database | est: 6h | after: Audit auth paths
 */
export function parseBulkPlanText(raw: string): { plan: ProjectPlanPayload | null; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { plan: null, error: 'Paste a JSON plan or a Markdown phase/task outline first.' };
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<ProjectPlanPayload>;
      const roles: ProjectPlanRole[] = Array.isArray(parsed.roles)
        ? parsed.roles
            .filter((r): r is ProjectPlanRole => Boolean(r && typeof r.name === 'string' && r.name.trim()))
            .map((r) => ({ name: r.name.trim(), description: typeof r.description === 'string' ? r.description.trim() : '' }))
        : [];
      const phases: ProjectPlanPhase[] = Array.isArray(parsed.phases)
        ? parsed.phases
            .filter((p): p is ProjectPlanPhase => Boolean(p && typeof p.title === 'string' && p.title.trim()))
            .map((p) => ({
              refKey: typeof p.refKey === 'string' ? p.refKey.trim() : undefined,
              title: p.title.trim(),
              objective: typeof p.objective === 'string' ? p.objective.trim() : '',
              estimatedTimespan: typeof p.estimatedTimespan === 'string' ? p.estimatedTimespan.trim() : '',
              priority: parsePriority(p.priority),
              dependsOn: Array.isArray(p.dependsOn) ? p.dependsOn.map(String) : [],
            }))
        : [];
      const tasks: ProjectPlanTask[] = Array.isArray(parsed.tasks)
        ? parsed.tasks
            .filter((t): t is ProjectPlanTask => Boolean(t && typeof t.title === 'string' && t.title.trim()))
            .map((t) => ({
              refKey: typeof t.refKey === 'string' ? t.refKey.trim() : undefined,
              title: t.title.trim(),
              phaseRef: typeof t.phaseRef === 'string' ? t.phaseRef.trim() : undefined,
              responsibleRole: typeof t.responsibleRole === 'string' ? t.responsibleRole.trim() : undefined,
              supportingRoles: Array.isArray(t.supportingRoles) ? t.supportingRoles.map(String) : [],
              priority: parsePriority(t.priority),
              description: typeof t.description === 'string' ? t.description.trim() : '',
              acceptanceCriteria: typeof t.acceptanceCriteria === 'string' ? t.acceptanceCriteria.trim() : '',
              estimatedHours: typeof t.estimatedHours === 'number' && Number.isFinite(t.estimatedHours) ? t.estimatedHours : null,
              estimateUnit: t.estimateUnit === 'days' || t.estimateUnit === 'weeks' ? t.estimateUnit : 'hours',
              dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.map(String) : [],
            }))
        : [];
      return { plan: { roles, phases, tasks }, error: null };
    } catch {
      return { plan: null, error: 'Invalid JSON syntax. Check brackets, commas, and quotes.' };
    }
  }

  // Markdown outline parser
  const rolesSet = new Map<string, ProjectPlanRole>();
  const phases: ProjectPlanPhase[] = [];
  const tasks: ProjectPlanTask[] = [];
  let currentPhase: ProjectPlanPhase | null = null;

  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#')) {
      let header = line.replace(/^#+\s*/, '').trim();
      let priority: TaskPriority = 'medium';
      let timespan = '';
      const prioMatch = header.match(/\[(urgent|high|medium|low)\]/i);
      if (prioMatch) {
        priority = parsePriority(prioMatch[1]);
        header = header.replace(prioMatch[0], '').trim();
      }
      const spanMatch = header.match(/\(([^)]+)\)\s*$/);
      if (spanMatch) {
        timespan = spanMatch[1]!.trim();
        header = header.slice(0, spanMatch.index).trim();
      }
      if (header.length >= 2) {
        currentPhase = { title: header, objective: '', estimatedTimespan: timespan, priority, dependsOn: [] };
        phases.push(currentPhase);
      }
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const segments = line
        .replace(/^[-*]\s*/, '')
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean);
      const title = segments[0] ?? '';
      if (title.length < 3) continue;
      let responsibleRole: string | undefined;
      let priority: TaskPriority = 'medium';
      let estimatedHours: number | null = null;
      const dependsOn: string[] = [];

      for (const seg of segments.slice(1)) {
        const idx = seg.indexOf(':');
        if (idx === -1) continue;
        const key = seg.slice(0, idx).trim().toLowerCase();
        const val = seg.slice(idx + 1).trim();
        if (key === 'role' && val) {
          responsibleRole = val;
          if (!rolesSet.has(val.toLowerCase())) {
            rolesSet.set(val.toLowerCase(), { name: val });
          }
        } else if (key === 'priority') {
          priority = parsePriority(val);
        } else if (key === 'est' || key === 'estimate') {
          const num = parseFloat(val);
          if (Number.isFinite(num) && num >= 0.5) estimatedHours = Math.min(160, num);
        } else if (key === 'after' || key === 'depends') {
          for (const dep of val.split(',').map((s) => s.trim()).filter(Boolean)) {
            dependsOn.push(dep);
          }
        }
      }

      tasks.push({
        title,
        phaseRef: currentPhase?.title,
        responsibleRole,
        priority,
        estimatedHours,
        estimateUnit: 'hours',
        dependsOn,
      });
    }
  }

  if (phases.length === 0 && tasks.length === 0) {
    return {
      plan: null,
      error: 'No phases (# Heading) or tasks (- Task title) found in the outline.',
    };
  }

  return {
    plan: {
      roles: Array.from(rolesSet.values()),
      phases,
      tasks,
    },
    error: null,
  };
}
