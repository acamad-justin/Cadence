import type { ProjectPlanPayload, ProjectPlanPhase, ProjectPlanTask } from '@/domain/types';
import { formatEstimate } from '@/domain/phases';
import { PriorityBadge } from '@/components/ui/Badges';

function normalize(value: string | undefined) {
  return (value ?? '').trim().toLowerCase();
}

function matches(ref: string | undefined, record: { refKey?: string; title: string }) {
  const key = normalize(ref);
  return Boolean(key && (key === normalize(record.refKey) || key === normalize(record.title)));
}

function referenceLabel(ref: string, records: Array<{ refKey?: string; title: string }>) {
  const matching = records.filter((record) => matches(ref, record));
  return matching.length === 1 ? matching[0]!.title : matching.length > 1 ? ref + ' (ambiguous)' : ref + ' (not found)';
}

export function groupPlanTasks(plan: ProjectPlanPayload) {
  const groups = plan.phases.map((phase) => ({
    phase,
    tasks: plan.tasks.filter((task) => {
      const candidates = plan.phases.filter((p) => matches(task.phaseRef, p));
      return candidates.length === 1 && candidates[0] === phase;
    }),
  }));
  const unplanned = plan.tasks.filter((task) => !groups.some((group) => group.tasks.includes(task)));
  return { groups, unplanned };
}

function Prerequisites({ refs, records }: { refs?: string[]; records: Array<{ refKey?: string; title: string }> }) {
  if (!refs?.length) return null;
  return (
    <div className="text-xs text-(--ink-secondary) mt-1">
      <span className="font-medium">Requires: </span>
      {refs.map((ref, index) => <span key={index}>{index ? '; ' : ''}{referenceLabel(ref, records)}</span>)}
    </div>
  );
}

function TaskPreview({ task, plan }: { task: ProjectPlanTask; plan: ProjectPlanPayload }) {
  return (
    <li className="py-3 px-3 min-w-0 border-t border-(--border-default)">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-(--ink-primary) min-w-0 wrap-break-word">{task.title}</p>
        <PriorityBadge priority={task.priority ?? 'medium'} />
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-(--ink-secondary)">
        <span>Role: {task.responsibleRole || 'Unspecified'}</span>
        <span>Estimate: {formatEstimate(task.estimatedHours, task.estimateUnit)}</span>
      </div>
      {task.supportingRoles?.length ? <p className="mt-1 text-xs text-(--ink-secondary)">Support: {task.supportingRoles.join(', ')}</p> : null}
      <Prerequisites refs={task.dependsOn} records={plan.tasks} />
      {task.description || task.acceptanceCriteria ? (
        <details className="mt-2 text-xs text-(--ink-secondary)">
          <summary className="cursor-pointer text-(--accent-text) font-medium">Task details</summary>
          {task.description ? <p className="mt-2 whitespace-pre-wrap wrap-break-word">{task.description}</p> : null}
          {task.acceptanceCriteria ? <p className="mt-2 whitespace-pre-wrap wrap-break-word"><strong>Acceptance criteria: </strong>{task.acceptanceCriteria}</p> : null}
        </details>
      ) : null}
    </li>
  );
}

function PhasePreview({ phase, tasks, plan }: { phase?: ProjectPlanPhase; tasks: ProjectPlanTask[]; plan: ProjectPlanPayload }) {
  return (
    <section className="border border-(--border-default) rounded overflow-hidden bg-(--bg-surface)">
      <div className="px-3 py-3 bg-(--bg-subtle)">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="text-sm font-semibold wrap-break-word text-(--ink-primary)">{phase?.title ?? 'Unplanned tasks'}</h4>
          {phase ? <PriorityBadge priority={phase.priority ?? 'medium'} /> : null}
        </div>
        <p className="text-xs mt-1 text-(--ink-secondary)">{tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}{phase?.estimatedTimespan ? ' | ' + phase.estimatedTimespan : ''}</p>
        {phase?.objective ? <p className="text-xs mt-1 text-(--ink-secondary) wrap-break-word">{phase.objective}</p> : null}
        <Prerequisites refs={phase?.dependsOn} records={plan.phases} />
      </div>
      <ul>{tasks.map((task, index) => <TaskPreview key={index} task={task} plan={plan} />)}</ul>
    </section>
  );
}

export function ProjectPlanPreview({ plan }: { plan: ProjectPlanPayload }) {
  const { groups, unplanned } = groupPlanTasks(plan);
  return (
    <div className="space-y-3" aria-label="Proposed plan structure">
      <section className="border-y border-(--border-default) py-2">
        <h4 className="text-xs font-semibold text-(--ink-primary)">Role slots in plan</h4>
        {plan.roles.length ? (
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-(--ink-secondary)">
            {plan.roles.map((role, i) => <li key={i} className="wrap-break-word"><strong>{role.name}</strong>{role.description ? ': ' + role.description : ''}</li>)}
          </ul>
        ) : <p className="mt-1 text-xs text-(--ink-secondary)">No additional role definitions.</p>}
        <p className="mt-1 text-xs text-(--ink-secondary)">A role with one eligible teammate automatically assigns the owner. Vacant or shared roles need a choice. Reviewers and QA owners remain unassigned.</p>
      </section>
      {groups.map((group, index) => <PhasePreview key={index} {...group} plan={plan} />)}
      {unplanned.length ? <PhasePreview tasks={unplanned} plan={plan} /> : null}
    </div>
  );
}
