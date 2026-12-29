'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

import {
  PROJECT_LIFECYCLE_LABELS,
  PROJECT_SETUP_STEPS,
  type ProjectSetupStep,
  type ProjectReadinessCheck,
  type ProjectWorkspaceData,
} from '@/domain/types';
import { conflictingApprovalTask, isProjectSetupStepComplete, roleReadinessBreakdown } from '@/domain/readiness';
import { missingAssignment } from '@/domain/bulk-assignment';
import { BulkAssignmentModal, type BulkAssignmentFocus } from './BulkAssignmentModal';
import { RoleReadinessSummary } from './RoleReadinessSummary';
import { createWizardActionGate, createWizardRequestGuard, parseSetupStep, resolveWizardStep } from './wizard-navigation';
import { apiRequest, formatShortDate } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { CheckIcon, PlusIcon } from '@/components/ui/Icons';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { ProjectResponsibilitiesBoard } from '@/features/responsibilities/ProjectResponsibilitiesBoard';
import { ProjectRoadmap } from '@/features/projects/ProjectRoadmap';
import { ProjectTemplateModal } from '@/features/projects/ProjectTemplateModal';

export function ProjectLaunchWizard({ projectId }: { projectId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { notifyDataChanged, openCreateTask, openTask, dataVersion } = useSession();

  const [data, setData] = useState<ProjectWorkspaceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [launchCommitted, setLaunchCommitted] = useState(false);
  const launchCommittedRef = useRef(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [assignmentFocus, setAssignmentFocus] = useState<BulkAssignmentFocus | null>(null);
  const [highlightRoleId, setHighlightRoleId] = useState<string | null>(null);

  const [requestedStep, setRequestedStep] = useState<ProjectSetupStep | null>(null);
  const urlStep = parseSetupStep(searchParams.get('step'));
  const step = resolveWizardStep(requestedStep, urlStep, data?.project.setupStep);
  const requestGuard = useRef(createWizardRequestGuard());
  const actionGate = useRef(createWizardActionGate());
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [requireReviewEvidence, setRequireReviewEvidence] = useState(false);

  const load = useCallback(async () => {
    const isCurrent = requestGuard.current.start();
    try {
      const ws = await apiRequest<ProjectWorkspaceData>(`/api/projects/${projectId}`);
      if (!isCurrent()) return;
      setData(ws);
      setName(ws.project.name);
      setSummary(ws.project.summary);
      setTargetDate(ws.project.targetDate ?? '');
      setRequireReviewEvidence(ws.project.requireReviewEvidence);
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : 'Unable to load project setup.');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    const guard = requestGuard.current;
    let active = true;
    void Promise.resolve().then(() => { if (active) return load(); });
    return () => {
      active = false;
      guard.invalidate();
    };
  }, [load, dataVersion]);

  useEffect(() => {
    // Clear the local step only after Next.js confirms the requested URL.
    // A stale router render or a delayed project request must never reset it.
    if (!urlStep) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) setRequestedStep(current => current === urlStep ? null : current);
    });
    return () => { active = false; };
  }, [urlStep]);

  const navigateToStep = (nextStep: ProjectSetupStep) => {
    setRequestedStep(nextStep);
    router.replace(`/projects/${projectId}/setup?step=${nextStep}`, { scroll: false });
  };

  const persistStep = async (nextStep: ProjectSetupStep) => {
    if (nextStep === step) return;
    await actionGate.current.run(setSaving, async () => {
      setError(null);
      try {
        if (data?.permissions.canManageProject) {
          await apiRequest(`/api/projects/${projectId}`, {
            method: 'PATCH',
            body: JSON.stringify({ setupStep: nextStep }),
          });
          // Await current readiness at the stages where launch decisions are made.
          if (nextStep === 'readiness' || nextStep === 'launch') await load();
        }
        navigateToStep(nextStep);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to save this setup step. Please try again.');
      }
    });
  };

  const handleSaveDetails = async (e: FormEvent) => {
    e.preventDefault();
    await actionGate.current.run(setSaving, async () => {
      setError(null);
      try {
        await apiRequest(`/api/projects/${projectId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            summary,
            targetDate: targetDate || null,
            requireReviewEvidence,
            setupStep: 'responsibilities',
          }),
        });
        notifyDataChanged();
        navigateToStep('responsibilities');
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to save project details.');
      }
    });
  };

  const handleLaunch = async () => {
    if (launchCommittedRef.current || !data?.project.readiness.readyToLaunch || data.project.setupCompletedAt) return;
    await actionGate.current.run(setSaving, async () => {
      setError(null);
      try {
        await apiRequest(`/api/projects/${projectId}`, {
          method: 'PATCH',
          body: JSON.stringify({ completeSetup: true }),
        });
        launchCommittedRef.current = true;
        setLaunchCommitted(true);
        notifyDataChanged();
        router.push(`/projects/${projectId}`);
      } catch (err) {
        await load();
        setError(err instanceof Error ? err.message : 'Unable to launch project.');
      }
    });
  };

  if (loading && !data) return <LoadingState label="Loading project launch setup..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <ErrorState message="Project not found." />;
  if (!data.permissions.canManageProject) return <EmptyState title="Project setup is managed by a project lead or workspace manager" description="You can view project readiness and delivery progress in the project overview." action={<Link href={`/projects/${projectId}?tab=overview`} className="cadence-btn-secondary">View project overview</Link>} />;

  const { project, phases, tasks, permissions, roleSlots } = data;
  const roleBreakdown = roleReadinessBreakdown(roleSlots);
  const missingAssignmentsCount = tasks.filter(missingAssignment).length;
  const alreadyLaunched = Boolean(project.setupCompletedAt) && ['active', 'completed'].includes(project.lifecycleStage);
  const currentIndex = PROJECT_SETUP_STEPS.findIndex((s) => s.id === step);
  const goPrev = () => {
    const prev = PROJECT_SETUP_STEPS[Math.max(0, currentIndex - 1)];
    if (prev) void persistStep(prev.id);
  };
  const goNext = () => {
    const next = PROJECT_SETUP_STEPS[Math.min(PROJECT_SETUP_STEPS.length - 1, currentIndex + 1)];
    if (next) void persistStep(next.id);
  };

  function readinessAction(check: ProjectReadinessCheck) {
    if (!permissions.canManageProject && check.required) return null;
    const action = () => {
      if (check.id === 'details') return void persistStep('details');
      if (check.id === 'roadmap') return void persistStep('tasks');
      if (check.id === 'staffing') {
        setHighlightRoleId(roleBreakdown.incomplete[0]?.id ?? null);
        return void persistStep('responsibilities');
      }
      if (!tasks.length) return void persistStep('tasks');
      if (check.id === 'ownership') return setAssignmentFocus('owners');
      if (check.id === 'gates') {
        if (tasks.some(task => task.status !== 'done' && (!task.reviewerId || !task.qaOwnerId))) return setAssignmentFocus('coverage');
        const conflicting = tasks.find(conflictingApprovalTask);
        if (conflicting) return openTask(conflicting.id, { focusSection: 'gates' });
      }
    };
    if (check.id === 'criteria' || check.id === 'blockers') return <Link href={check.href} className="cadence-btn-secondary text-xs shrink-0">{check.actionLabel}</Link>;
    return <button type="button" onClick={action} disabled={saving} className="cadence-btn-secondary text-xs shrink-0">{tasks.length === 0 && ['ownership', 'gates'].includes(check.id) ? 'Add tasks first' : check.actionLabel}</button>;
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs tabular-nums" style={{ color: 'var(--accent-text)' }}>
            {project.key} · {PROJECT_LIFECYCLE_LABELS[project.lifecycleStage]}
          </p>
          <h1 className="text-3xl font-semibold tracking-tight leading-tight mt-0.5" style={{ color: 'var(--ink-primary)' }}>
            {alreadyLaunched ? `Setup for ${project.name}` : `Launch ${project.name}`}
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-secondary)' }}>
            Configure roles, phases, tasks, and review coverage before delivery starts. You can resume planning anytime; all required checks must pass before launch.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {permissions.canManageProject ? (
            <button type="button" onClick={() => setTemplateOpen(true)} className="cadence-btn-secondary text-xs">
              Import template / plan
            </button>
          ) : null}
          <Link href={`/projects/${projectId}`} className="cadence-btn-secondary text-xs">
            {alreadyLaunched ? 'Open project' : 'Continue planning in project'}
          </Link>
        </div>
      </header>

      {/* Step Indicator */}
      <nav aria-label="Project launch steps" aria-busy={saving} className="overflow-x-auto pb-1">
        <ol className="flex items-center gap-2 min-w-max">
          {PROJECT_SETUP_STEPS.map((s) => {
            const active = s.id === step;
            const completed = isProjectSetupStepComplete(s.id, project, project.readiness, phases.length);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => void persistStep(s.id)}
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-3 py-2 rounded text-xs transition-colors cadence-tap-target"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    border: `1px solid ${active ? 'var(--accent-fill)' : 'var(--border-default)'}`,
                    color: active ? 'var(--accent-text)' : completed ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                    fontWeight: active ? 600 : 400,
                  }}
                  aria-current={active ? 'step' : undefined}
                  aria-label={`${s.number}. ${s.label}${completed ? ' (complete)' : s.id === 'phases' ? ' (not planned)' : ' (not complete)'}`}
                >
                  <span className="tabular-nums text-[11px]">
                    {completed ? <CheckIcon className="w-3.5 h-3.5" /> : s.number}
                  </span>
                  <span>{s.label}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {saving ? <p role="status" className="text-xs" style={{ color: 'var(--ink-secondary)' }}>Saving setup changes…</p> : null}
      {error ? (
        <p className="p-3 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
          {error}
        </p>
      ) : null}

      {/* Step Content */}
      <section className="cadence-surface p-5 sm:p-6 space-y-5">
        {step === 'details' ? (
          <form onSubmit={(e) => void handleSaveDetails(e)} className="space-y-4 max-w-xl">
            <h2 className="text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
              01. Project details
            </h2>
            <div>
              <label htmlFor="launch-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Project name *
              </label>
              <input
                id="launch-name"
                required
                minLength={2}
                maxLength={80}
                value={name}
                disabled={!permissions.canManageProject}
                onChange={(e) => setName(e.target.value)}
                className="cadence-input w-full"
              />
            </div>
            <div>
              <label htmlFor="launch-summary" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Objective / outcome *
              </label>
              <textarea
                id="launch-summary"
                required
                minLength={4}
                maxLength={400}
                rows={3}
                value={summary}
                disabled={!permissions.canManageProject}
                onChange={(e) => setSummary(e.target.value)}
                className="cadence-input w-full"
              />
            </div>
            <div>
              <label htmlFor="launch-target" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Target date (optional)
              </label>
              <input
                id="launch-target"
                type="date"
                value={targetDate}
                disabled={!permissions.canManageProject}
                onChange={(e) => setTargetDate(e.target.value)}
                className="cadence-input w-full sm:w-56"
              />
            </div>
            <label className="flex items-start gap-2.5 text-xs pt-1">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={requireReviewEvidence}
                disabled={!permissions.canManageProject}
                onChange={(e) => setRequireReviewEvidence(e.target.checked)}
              />
              <span>
                <span className="font-medium block" style={{ color: 'var(--ink-primary)' }}>
                  Require evidence link before Review
                </span>
                <span style={{ color: 'var(--ink-secondary)' }}>
                  When enabled, owners must attach at least one PR, document, design, or URL before submitting work for Review.
                </span>
              </span>
            </label>
            <div className="sticky bottom-0 z-10 flex justify-end gap-2 py-3" style={{ borderTop: '1px solid var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
              {permissions.canManageProject ? (
                <button type="submit" disabled={saving} className="cadence-btn-primary text-xs">
                  {saving ? 'Saving...' : 'Save & continue'}
                </button>
              ) : (
                <button type="button" onClick={goNext} disabled={saving} className="cadence-btn-primary text-xs">
                  Next
                </button>
              )}
            </div>
          </form>
        ) : null}

        {step === 'responsibilities' ? (
          <div className="space-y-4">
            <RoleReadinessSummary slots={roleSlots} />
            <ProjectResponsibilitiesBoard
              projectId={projectId}
              highlightRoleId={highlightRoleId}
              canManage={permissions.canManageProject}
              onOpenTask={openTask}
              onChange={() => void load()}
            />
            <div className="sticky bottom-0 z-10 flex justify-between gap-2 py-3 -mx-5 px-5 sm:-mx-6 sm:px-6" style={{ borderTop: '1px solid var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
              <button type="button" onClick={goPrev} disabled={saving} className="cadence-btn-secondary text-xs">Back</button>
              <button type="button" onClick={goNext} disabled={saving} className="cadence-btn-primary text-xs">{saving ? 'Saving...' : 'Next: Phases'}</button>
            </div>
          </div>
        ) : null}

        {step === 'phases' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                Phases are optional. Group work into objectives and priorities, or continue to tasks. Phases can overlap.
              </p>
              {permissions.canManageProject ? (
                <button type="button" onClick={() => setTemplateOpen(true)} className="cadence-btn-secondary text-xs">
                  Load template or import
                </button>
              ) : null}
            </div>
            <ProjectRoadmap
              projectId={projectId}
              phases={phases}
              tasks={tasks}
              canManageProject={permissions.canManageProject}
              canMutateTasks={permissions.canMutateTasks}
              onAddTask={(phaseId) => openCreateTask(projectId, phaseId)}
              onOpenTask={openTask}
              onRefresh={async () => {
                notifyDataChanged();
                await load();
              }}
            />
            <div className="sticky bottom-0 z-10 flex justify-between gap-2 py-3 -mx-5 px-5 sm:-mx-6 sm:px-6" style={{ borderTop: '1px solid var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
              <button type="button" onClick={goPrev} disabled={saving} className="cadence-btn-secondary text-xs">Back</button>
              <button type="button" onClick={goNext} disabled={saving} className="cadence-btn-primary text-xs">{saving ? 'Saving...' : 'Next: Tasks'}</button>
            </div>
          </div>
        ) : null}

        {step === 'tasks' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  04. Tasks and assignments
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                  Plan tasks against vacant roles now, then assign individual owners, reviewers, and QA coverage when ready.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {permissions.canManageProject && missingAssignmentsCount > 0 ? <button type="button" onClick={() => setAssignmentFocus('all')} className="cadence-btn-secondary text-xs">Assign missing ({missingAssignmentsCount})</button> : null}
                {permissions.canMutateTasks && <button type="button" onClick={() => openCreateTask(projectId, null)} className="cadence-btn-primary text-xs"><PlusIcon className="w-3.5 h-3.5" /><span>Add Task</span></button>}
              </div>
            </div>
            {tasks.length === 0 ? (
              <p className="text-sm py-4" style={{ color: 'var(--ink-muted)' }}>
                No tasks planned yet. Add your first task or import a template.
              </p>
            ) : (
              <ul className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-default)', borderBottom: '1px solid var(--border-default)' }}>
                {tasks.map((t) => (
                  <li key={t.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <button type="button" onClick={() => openTask(t.id)} className="tabular-nums font-semibold underline mr-2" style={{ color: 'var(--accent-text)' }}>
                        {t.key}
                      </button>
                      <span style={{ color: 'var(--ink-primary)' }}>{t.title}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3" style={{ color: 'var(--ink-secondary)' }}>
                      <span>{t.primaryOwner?.displayName ?? 'Needs owner'}</span>
                      <span>{t.reviewer ? `Rev: ${t.reviewer.displayName}` : 'No reviewer'}</span>
                      <span>{t.qaOwner ? `QA: ${t.qaOwner.displayName}` : 'No QA'}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="sticky bottom-0 z-10 flex justify-between gap-2 py-3 -mx-5 px-5 sm:-mx-6 sm:px-6" style={{ borderTop: '1px solid var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
              <button type="button" onClick={goPrev} disabled={saving} className="cadence-btn-secondary text-xs">Back</button>
              <button type="button" onClick={goNext} disabled={saving} className="cadence-btn-primary text-xs">{saving ? 'Saving...' : 'Next: Readiness check'}</button>
            </div>
          </div>
        ) : null}

        {step === 'readiness' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
                05. Readiness check
              </h2>
              <span className="tabular-nums text-xs font-semibold" style={{ color: project.readiness.readyToLaunch ? 'var(--status-ok-text)' : 'var(--status-warn-text)' }}>
                {project.readiness.met} of {project.readiness.total} required checks met
              </span>
            </div>
            <RoleReadinessSummary slots={roleSlots} />
            <ul className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-default)', borderBottom: '1px solid var(--border-default)' }}>
              {project.readiness.checks.map((c) => (
                <li key={c.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="font-semibold"
                        style={{
                          color: c.met
                            ? 'var(--status-ok-text)'
                            : c.required
                              ? 'var(--status-warn-text)'
                              : 'var(--ink-secondary)',
                        }}
                      >
                        {c.met ? 'Done' : c.required ? 'Required' : 'Advisory'}
                      </span>
                      <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>{c.label}</span>
                    </div>
                    <p style={{ color: 'var(--ink-secondary)' }}>{c.detail}</p>
                  </div>
                  {!c.met ? readinessAction(c) : null}
                </li>
              ))}
            </ul>
            <div className="sticky bottom-0 z-10 flex justify-between gap-2 py-3 -mx-5 px-5 sm:-mx-6 sm:px-6" style={{ borderTop: '1px solid var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
              <button type="button" onClick={goPrev} disabled={saving} className="cadence-btn-secondary text-xs">Back</button>
              <button type="button" onClick={goNext} disabled={saving} className="cadence-btn-primary text-xs">{saving ? 'Saving...' : 'Next: Launch'}</button>
            </div>
          </div>
        ) : null}

        {step === 'launch' ? (
          <div className="space-y-4 max-w-xl">
            <h2 className="text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {alreadyLaunched ? `06. ${project.name} is ${PROJECT_LIFECYCLE_LABELS[project.lifecycleStage].toLowerCase()}` : `06. Launch ${project.name}`}
            </h2>
            <p className="text-sm" style={{ color: 'var(--ink-secondary)' }}>
              {alreadyLaunched
                ? 'Setup is complete. Current readiness is shown separately from the original launch.'
                : project.readiness.readyToLaunch
                ? 'All required checks are satisfied. Launching marks this project Active and takes your team directly to the workspace.'
                : `${project.readiness.met} of ${project.readiness.total} required checks are met. This project stays in Planning until you resolve the required items.`}
            </p>
            {!alreadyLaunched && !project.readiness.readyToLaunch ? (
              <ul className="space-y-2 text-xs" aria-label="Required items before launch">
                {project.readiness.checks.filter((check) => check.required && !check.met).map((check) => (
                  <li key={check.id} className="flex flex-wrap items-center justify-between gap-2 py-2" style={{ borderBottom: '1px solid var(--border-default)' }}>
                    <span style={{ color: 'var(--status-warn-text)' }}>{check.detail}</span>
                    {readinessAction(check)}
                  </li>
                ))}
              </ul>
            ) : null}
            <dl className="grid grid-cols-2 gap-3 text-xs p-4 rounded" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
              <div>
                <dt style={{ color: 'var(--ink-muted)' }}>Phases</dt>
                <dd className="tabular-nums font-semibold mt-0.5">{phases.length}</dd>
              </div>
              <div>
                <dt style={{ color: 'var(--ink-muted)' }}>Tasks planned</dt>
                <dd className="tabular-nums font-semibold mt-0.5">{tasks.length}</dd>
              </div>
              <div>
                <dt style={{ color: 'var(--ink-muted)' }}>Target date</dt>
                <dd className="tabular-nums font-semibold mt-0.5">{formatShortDate(project.targetDate)}</dd>
              </div>
              <div>
                <dt style={{ color: 'var(--ink-muted)' }}>Evidence required</dt>
                <dd className="font-semibold mt-0.5">{project.requireReviewEvidence ? 'Yes (link before Review)' : 'Optional'}</dd>
              </div>
            </dl>
            <div className="sticky bottom-0 z-10 flex justify-between gap-2 py-3 -mx-5 px-5 sm:-mx-6 sm:px-6" style={{ borderTop: '1px solid var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
              <button type="button" onClick={goPrev} disabled={saving} className="cadence-btn-secondary text-xs">Back</button>
              {alreadyLaunched ? (
                <Link href={`/projects/${projectId}`} className="cadence-btn-primary text-xs">Open project</Link>
              ) : (
                <button type="button" disabled={saving || launchCommitted || !permissions.canManageProject || !project.readiness.readyToLaunch} onClick={() => void handleLaunch()} className="cadence-btn-primary text-xs">
                  {saving || launchCommitted ? 'Launching...' : 'Launch project'}
                </button>
              )}
            </div>
          </div>
        ) : null}
      </section>

      {assignmentFocus && <BulkAssignmentModal data={data} focus={assignmentFocus} onClose={() => setAssignmentFocus(null)} onApplied={async () => { notifyDataChanged(); await load(); }} />}
      <ProjectTemplateModal
        open={templateOpen}
        onClose={() => setTemplateOpen(false)}
        projectId={projectId}
        projectName={project.name}
        onApplied={async () => {
          notifyDataChanged();
          await load();
        }}
      />
    </div>
  );
}
