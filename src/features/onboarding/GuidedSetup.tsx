'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';

import type { ExecutiveDashboardData } from '@/domain/types';
import { apiRequest } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { CheckIcon } from '@/components/ui/Icons';
import { ModalDialog } from '@/components/ui/ModalDialog';

export const SETUP_SKIPPED_KEY = 'cadence_setup_skipped';

interface GuidedSetupProps {
  data: ExecutiveDashboardData;
  onSkip: () => void;
  onProjectCreated: () => Promise<void>;
}

export function GuidedSetup({ data, onSkip, onProjectCreated }: GuidedSetupProps) {
  const { session, notifyDataChanged, openCreateTask } = useSession();
  const actorRole = session?.actor?.workspaceRole ?? 'viewer';
  const canCreateProject = actorRole === 'admin' || actorRole === 'lead';
  const isDemoLeadOrAdmin = session?.mode === 'demo' && canCreateProject;

  const [createOpen, setCreateOpen] = useState(false);
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const firstProject = data.projects[0] ?? null;
  const totalTasks = data.totals.openTaskCount + data.totals.doneTaskCount;

  const step1Done = data.projects.length > 0;
  const step2Done = data.totals.memberCount > 1;
  const step3Done = data.projects.some((p) => p.memberCount > 1);
  const step4Done = totalTasks > 0;
  const step5Done =
    data.totals.doneTaskCount > 0 ||
    data.totals.reviewQueueCount > 0 ||
    data.totals.qaQueueCount > 0 ||
    data.recentActivity.some(
      (e) =>
        e.action === 'status_changed' ||
        e.action === 'checkin_posted' ||
        e.action === 'review_approved' ||
        e.action === 'qa_passed'
    );

  const steps = [
    {
      number: 1,
      title: 'Create your first project',
      description: 'Give work a shared home with its own goal, milestones, and team responsibilities.',
      done: step1Done,
      optional: false,
      action: step1Done ? (
        <Link href={`/projects/${firstProject!.id}`} className="cadence-btn-secondary text-xs">
          Open {firstProject!.key}
        </Link>
      ) : canCreateProject ? (
        <button type="button" onClick={() => setCreateOpen(true)} className="cadence-btn-primary text-xs">
          Create Project
        </button>
      ) : (
        <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Ask a workspace Admin or Lead to create a project.
        </span>
      ),
    },
    {
      number: 2,
      title: 'Add or invite team members',
      description: 'Add people to your directory so you can assign tasks and balance capacity.',
      done: step2Done,
      optional: false,
      action: (
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/team?add=1" className={step1Done && !step2Done ? 'cadence-btn-primary text-xs' : 'cadence-btn-secondary text-xs'}>
            {step2Done ? 'Manage Team' : 'Add Members'}
          </Link>
          {canCreateProject ? (
            <Link href="/settings?tab=access" className="text-xs underline" style={{ color: 'var(--ink-secondary)' }}>
              Send invitations
            </Link>
          ) : null}
        </div>
      ),
    },
    {
      number: 3,
      title: 'Assign project roles and responsibilities',
      description: 'Choose who handles Backend, Frontend, Database, QA, Design, or Flexible work inside the project.',
      done: step3Done,
      optional: true,
      action: firstProject ? (
        <Link
          href={`/projects/${firstProject.id}?tab=members`}
          className={step1Done && step2Done && !step3Done ? 'cadence-btn-primary text-xs' : 'cadence-btn-secondary text-xs'}
        >
          Assign Roles
        </Link>
      ) : (
        <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Available after creating a project.
        </span>
      ),
    },
    {
      number: 4,
      title: 'Create and assign the first task',
      description: 'Start with a title, assignee, and optional due date. Add details later when needed.',
      done: step4Done,
      optional: false,
      action: firstProject && actorRole !== 'viewer' ? (
        <button
          type="button"
          onClick={() => openCreateTask(firstProject.id)}
          className={step1Done && !step4Done ? 'cadence-btn-primary text-xs' : 'cadence-btn-secondary text-xs'}
        >
          Add Task
        </button>
      ) : (
        <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Available after creating a project.
        </span>
      ),
    },
    {
      number: 5,
      title: 'Start tracking progress',
      description: 'Move tasks through Review and QA, post updates, and keep blockers visible early.',
      done: step5Done,
      optional: true,
      action: firstProject ? (
        <Link href={`/projects/${firstProject.id}?tab=tasks`} className="cadence-btn-secondary text-xs">
          Open Task Board
        </Link>
      ) : (
        <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Available once tasks exist.
        </span>
      ),
    },
  ];

  const completedCount = steps.filter((s) => s.done).length;

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          key: key.toUpperCase(),
          name,
          summary,
          targetDate: targetDate || null,
        }),
      });
      setKey('');
      setName('');
      setSummary('');
      setTargetDate('');
      setCreateOpen(false);
      notifyDataChanged();
      await onProjectCreated();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6 py-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight" style={{ color: 'var(--ink-primary)' }}>
            Welcome to Cadence
          </h1>
          <p className="text-sm mt-1 max-w-xl" style={{ color: 'var(--ink-secondary)' }}>
            Set up your workspace in a few short steps. You can skip optional steps and come back anytime.
          </p>
        </div>
        <button type="button" onClick={onSkip} className="cadence-btn-secondary text-xs">
          Skip setup for now
        </button>
      </div>

      <div className="cadence-surface p-4 flex items-center justify-between gap-4">
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
              Setup progress
            </span>
            <span className="font-mono-tabular" style={{ color: 'var(--ink-secondary)' }}>
              {completedCount} of {steps.length} complete
            </span>
          </div>
          <div className="h-1.5 rounded-sm overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
            <div
              className="h-full transition-all"
              style={{ width: `${Math.round((completedCount / steps.length) * 100)}%`, backgroundColor: 'var(--accent-fill)' }}
            />
          </div>
        </div>
      </div>

      <ol className="cadence-surface divide-y divide-(--border-default)" aria-label="Workspace setup checklist">
        {steps.map((step) => (
          <li key={step.number} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <span
                className="w-7 h-7 rounded flex items-center justify-center shrink-0 text-xs font-mono-tabular font-semibold mt-0.5"
                style={{
                  backgroundColor: step.done ? 'var(--status-ok-bg)' : 'var(--bg-subtle)',
                  color: step.done ? 'var(--status-ok-text)' : 'var(--ink-secondary)',
                  border: `1px solid ${step.done ? 'var(--status-ok-border)' : 'var(--border-default)'}`,
                }}
                aria-hidden="true"
              >
                {step.done ? <CheckIcon className="w-3.5 h-3.5" /> : step.number}
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {step.title}
                  </h2>
                  {step.optional ? (
                    <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      Optional
                    </span>
                  ) : null}
                  {step.done ? (
                    <span className="text-[11px] font-medium" style={{ color: 'var(--status-ok-text)' }}>
                      Completed
                    </span>
                  ) : null}
                </div>
                <p className="text-xs mt-1 max-w-lg" style={{ color: 'var(--ink-secondary)' }}>
                  {step.description}
                </p>
              </div>
            </div>
            <div className="sm:shrink-0 pl-10 sm:pl-0">{step.action}</div>
          </li>
        ))}
      </ol>

      {isDemoLeadOrAdmin ? (
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Exploring locally? You can load optional sample projects and tasks in{' '}
          <Link href="/settings?tab=demo" className="underline" style={{ color: 'var(--accent-text)' }}>
            Settings
          </Link>
          .
        </p>
      ) : null}

      <ModalDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Project"
        description="Only workspace Admins and Leads can create new projects."
      >
        <form onSubmit={(e) => void handleCreateProject(e)} className="space-y-4">
          {formError ? (
            <div
              className="p-3 rounded text-xs"
              role="alert"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                color: 'var(--status-danger-text)',
                border: '1px solid var(--status-danger-border)',
              }}
            >
              {formError}
            </div>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="gs-key" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Key (2-8 chars) *
              </label>
              <input
                id="gs-key"
                required
                minLength={2}
                maxLength={8}
                placeholder="APP"
                value={key}
                onChange={(e) => setKey(e.target.value.toUpperCase())}
                className="cadence-input w-full font-mono-tabular uppercase"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="gs-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Project Name *
              </label>
              <input
                id="gs-name"
                required
                minLength={2}
                maxLength={80}
                placeholder="Customer Portal"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="cadence-input w-full"
              />
            </div>
          </div>
          <div>
            <label htmlFor="gs-summary" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Goal *
            </label>
            <textarea
              id="gs-summary"
              required
              minLength={4}
              maxLength={400}
              rows={3}
              placeholder="What this project should deliver"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="cadence-input w-full"
            />
          </div>
          <div>
            <label htmlFor="gs-date" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Target Date
            </label>
            <input
              id="gs-date"
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="cadence-input w-full sm:w-56"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => setCreateOpen(false)} className="cadence-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="cadence-btn-primary">
              {submitting ? 'Creating...' : 'Create Project'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
