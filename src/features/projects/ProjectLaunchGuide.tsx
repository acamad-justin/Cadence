'use client';

import { useState, useSyncExternalStore } from 'react';

import { canShowProjectLaunchGuide } from '@/domain/project-directory';
import { CheckIcon } from '@/components/ui/Icons';

interface ProjectLaunchGuideProps {
  projectId: string;
  phaseCount: number;
  taskCount: number;
  unownedOpenCount: number;
  missingCoverageCount: number;
  startedTaskCount: number;
  canManageProject: boolean;
  canMutateTasks: boolean;
  onAddPhase: () => void;
  onAddTask: () => void;
  onOpenResponsibilities: () => void;
  onStartFirstTask: () => void;
}

const STORAGE_PREFIX = 'cadence_guide_dismissed:';

function subscribeGuideDismissed(callback: () => void) {
  window.addEventListener('storage', callback);
  window.addEventListener('cadence:guide-pref', callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener('cadence:guide-pref', callback);
  };
}

export function setProjectGuideDismissed(projectId: string, dismissed: boolean) {
  try {
    if (dismissed) {
      window.localStorage.setItem(`${STORAGE_PREFIX}${projectId}`, '1');
    } else {
      window.localStorage.removeItem(`${STORAGE_PREFIX}${projectId}`);
    }
    window.dispatchEvent(new Event('cadence:guide-pref'));
  } catch {
    // Storage may be blocked in strict browsing modes.
  }
}

export function useProjectGuideDismissed(projectId: string): boolean {
  return useSyncExternalStore(
    subscribeGuideDismissed,
    () => {
      try {
        return window.localStorage.getItem(`${STORAGE_PREFIX}${projectId}`) === '1';
      } catch {
        return false;
      }
    },
    () => false
  );
}

export function ProjectLaunchGuide({
  projectId,
  phaseCount,
  taskCount,
  unownedOpenCount,
  missingCoverageCount,
  startedTaskCount,
  canManageProject,
  canMutateTasks,
  onAddPhase,
  onAddTask,
  onOpenResponsibilities,
  onStartFirstTask,
}: ProjectLaunchGuideProps) {
  const dismissed = useProjectGuideDismissed(projectId);
  const [locallyHidden, setLocallyHidden] = useState(false);

  const step1Done = phaseCount > 0;
  const step2Done = taskCount > 0;
  const step3Done = taskCount > 0 && unownedOpenCount === 0 && missingCoverageCount === 0;
  const step4Done = startedTaskCount > 0;
  const allDone = step2Done && step3Done && step4Done;

  if (!canShowProjectLaunchGuide({ canManageProject, canMutateTasks }) || allDone || dismissed || locallyHidden) return null;

  const steps = [
    {
      id: 'phases',
      code: '01',
      label: 'Plan phases (optional)',
      done: step1Done,
      detail: step1Done ? `${phaseCount} planned` : 'Not planned · optional',
      actionLabel: 'Add phase',
      onAction: onAddPhase,
      available: canManageProject,
    },
    {
      id: 'tasks',
      code: '02',
      label: 'Add tasks',
      done: step2Done,
      detail: step2Done ? `${taskCount} created` : 'Break work into deliverables',
      actionLabel: 'Add task',
      onAction: onAddTask,
      available: canMutateTasks,
    },
    {
      id: 'owners',
      code: '03',
      label: 'Assign owners and coverage',
      done: step3Done,
      detail: !step2Done
        ? 'Waiting for tasks'
        : unownedOpenCount > 0
          ? `${unownedOpenCount} need an owner`
          : missingCoverageCount > 0 ? `${missingCoverageCount} need approval coverage` : 'All open tasks assigned',
      actionLabel: 'Assign missing',
      onAction: onOpenResponsibilities,
      available: canManageProject,
    },
    {
      id: 'delivery',
      code: '04',
      label: 'Start delivery',
      done: step4Done,
      detail: step4Done ? `${startedTaskCount} active or done` : 'Move first task to In Progress',
      actionLabel: 'Start task',
      onAction: onStartFirstTask,
      available: canMutateTasks && step2Done,
    },
  ];

  const nextStep = steps.find((s) => !s.done && s.id !== 'phases') ?? null;

  return (
    <section
      className="py-3.5 px-4 space-y-3"
      style={{
        backgroundColor: 'var(--bg-subtle)',
        borderTop: '1px solid var(--border-default)',
        borderBottom: '1px solid var(--border-default)',
      }}
      aria-label="Project launch guide"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
            Getting this project moving
          </span>
          <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Optional sequence. Skip or revisit anytime.
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            setLocallyHidden(true);
            setProjectGuideDismissed(projectId, true);
          }}
          className="text-xs underline cadence-tap-target"
          style={{ color: 'var(--ink-secondary)' }}
        >
          Dismiss guide
        </button>
      </div>

      <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {steps.map((step) => {
          const isNext = nextStep?.id === step.id;
          return (
            <li
              key={step.id}
              className="flex flex-col gap-1.5 pl-3"
              style={{
                borderLeft: `2px solid ${
                  step.done
                    ? 'var(--status-ok-border)'
                    : isNext
                      ? 'var(--accent-fill)'
                      : 'var(--border-strong)'
                }`,
              }}
            >
              <div className="flex items-center gap-2 text-xs">
                {step.done ? (
                  <span
                    className="w-4 h-4 rounded-sm inline-flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: 'var(--status-ok-bg)',
                      color: 'var(--status-ok-text)',
                    }}
                    aria-hidden="true"
                  >
                    <CheckIcon className="w-3 h-3" />
                  </span>
                ) : (
                  <span
                    className="tabular-nums text-[11px] font-medium"
                    style={{ color: isNext ? 'var(--accent-text)' : 'var(--ink-muted)' }}
                  >
                    {step.code}
                  </span>
                )}
                <span
                  className="font-medium"
                  style={{ color: step.done ? 'var(--ink-secondary)' : 'var(--ink-primary)' }}
                >
                  {step.label}
                </span>
              </div>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                {step.detail}
              </p>
              {!step.done && step.available && (isNext || step.id === 'phases') ? (
                <button
                  type="button"
                  onClick={step.onAction}
                  className="self-start text-xs font-medium underline pt-0.5"
                  style={{ color: 'var(--accent-text)' }}
                >
                  {step.actionLabel}
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
