'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';

import {
  PROJECT_LIFECYCLE_LABELS,
  PROJECT_ROLE_LABELS,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_STATUS_ORDER,
  type ProjectStatus,
  type ProjectWorkspaceData,
  type TaskPriority,
  type TaskStatus,
} from '@/domain/types';
import { formatApprovalCandidateLabel } from '@/domain/task-coverage';
import { apiRequest, formatRelativeTime, formatShortDate } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { DemoTag, HealthBadge } from '@/components/ui/Badges';
import { CadenceProgressRail } from '@/components/ui/CadenceMark';
import { CheckIcon, FilterIcon, PlusIcon } from '@/components/ui/Icons';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { ProjectResponsibilitiesBoard } from '@/features/responsibilities/ProjectResponsibilitiesBoard';
import {
  ProjectLaunchGuide,
  setProjectGuideDismissed,
  useProjectGuideDismissed,
} from './ProjectLaunchGuide';
import { ProjectRoadmap } from './ProjectRoadmap';
import { ProjectTemplateModal } from './ProjectTemplateModal';
import { BulkAssignmentModal, type BulkAssignmentFocus } from './BulkAssignmentModal';
import { RoleReadinessSummary } from './RoleReadinessSummary';
import { conflictingApprovalTask, roleReadinessBreakdown } from '@/domain/readiness';
import { missingAssignment } from '@/domain/bulk-assignment';
import { isDeliveryRoleVacant } from '@/domain/role-staffing';
import { TaskBoard } from './TaskBoard';
import { TaskListTable } from './TaskListTable';

type ProjectTab = 'roadmap' | 'tasks' | 'responsibilities' | 'overview';

export function ProjectWorkspace({ projectId }: { projectId: string }) {
  const { dataVersion, notifyDataChanged, openTask, openCreateTask } = useSession();
  const [data, setData] = useState<ProjectWorkspaceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ProjectTab>('roadmap');
  const [viewMode, setViewMode] = useState<'board' | 'list'>('board');
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [highlightPhaseId, setHighlightPhaseId] = useState<string | null>(null);
  const [highlightRoleId, setHighlightRoleId] = useState<string | null>(null);
  const [openCreatePhaseNonce, setOpenCreatePhaseNonce] = useState(0);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<TaskStatus | 'all' | 'approvals'>('all');
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | 'all'>('all');
  const [personFilter, setPersonFilter] = useState('all');
  const [personScope, setPersonScope] = useState<'assigned' | 'primary'>('assigned');
  const [phaseFilter, setPhaseFilter] = useState('all');
  const [roleSlotFilter, setRoleSlotFilter] = useState('all');
  const [blockedOnly, setBlockedOnly] = useState(false);

  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [milestoneModalOpen, setMilestoneModalOpen] = useState(false);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [bulkAssignmentsOpen, setBulkAssignmentsOpen] = useState<BulkAssignmentFocus | null>(null);
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplDesc, setTplDesc] = useState('');
  const [tplMsg, setTplMsg] = useState<string | null>(null);
  const [tplError, setTplError] = useState<string | null>(null);
  const [msTitle, setMsTitle] = useState('');
  const [msDesc, setMsDesc] = useState('');
  const [msDate, setMsDate] = useState('');
  const [msError, setMsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const guideDismissed = useProjectGuideDismissed(projectId);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    const statusParam = params.get('status');
    const blockedParam = params.get('blocked');
    const phaseParam = params.get('phase');
    const roleParam = params.get('role');
    const taskParam = params.get('task');
    const assignmentParam = params.get('assign');
    Promise.resolve().then(() => {
      if (tabParam === 'roadmap' || tabParam === 'tasks' || tabParam === 'responsibilities' || tabParam === 'overview') {
        setActiveTab(tabParam);
      } else if (tabParam === 'members') {
        setActiveTab('responsibilities');
      } else if (tabParam === 'milestones') {
        setActiveTab('overview');
      }
      if (phaseParam) {
        setHighlightPhaseId(phaseParam);
        setActiveTab('roadmap');
      }
      if (roleParam) {
        setHighlightRoleId(roleParam);
        setActiveTab('responsibilities');
      }
      if (statusParam === 'approvals') {
        setStatusFilter('approvals');
        setActiveTab('tasks');
      } else if (statusParam && TASK_STATUS_ORDER.includes(statusParam as TaskStatus)) {
        setStatusFilter(statusParam as TaskStatus);
        setActiveTab('tasks');
      }
      if (blockedParam === '1') {
        setBlockedOnly(true);
        setActiveTab('tasks');
      }
      if (assignmentParam === 'owners' || assignmentParam === 'coverage') setBulkAssignmentsOpen(assignmentParam);
      if (taskParam) {
        openTask(taskParam);
      }
    });
  }, [openTask]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const ws = await apiRequest<ProjectWorkspaceData>(`/api/projects/${projectId}`);
      setData(ws);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load project workspace.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let active = true;
    apiRequest<ProjectWorkspaceData>(`/api/projects/${projectId}`)
      .then((ws) => {
        if (!active) return;
        setError(null);
        setData(ws);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load project workspace.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, dataVersion]);

  const filteredTasks = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.tasks.filter((t) => {
      if (statusFilter === 'approvals') {
        if (t.status !== 'review' && t.status !== 'qa') return false;
      } else if (statusFilter !== 'all' && t.status !== statusFilter) {
        return false;
      }
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
      if (personFilter !== 'all') {
        const matches =
          personScope === 'primary'
            ? t.primaryOwnerId === personFilter
            : t.primaryOwnerId === personFilter ||
              t.reviewerId === personFilter ||
              t.qaOwnerId === personFilter ||
              t.supporters.some((s) => s.id === personFilter);
        if (!matches) return false;
      }
      if (phaseFilter === 'unplanned' && t.phaseId !== null) return false;
      if (phaseFilter !== 'all' && phaseFilter !== 'unplanned' && t.phaseId !== phaseFilter) return false;
      if (roleSlotFilter !== 'all' && t.responsibleRoleId !== roleSlotFilter) return false;
      if (blockedOnly && !(t.isBlocked && t.status !== 'done')) return false;
      if (q) {
        const hay = `${t.key} ${t.title} ${t.description} ${t.primaryOwner?.displayName ?? ''} ${t.responsibleRoleName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, search, statusFilter, priorityFilter, personFilter, personScope, phaseFilter, roleSlotFilter, blockedOnly]);

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) +
    (priorityFilter !== 'all' ? 1 : 0) +
    (personFilter !== 'all' ? 1 : 0) +
    (phaseFilter !== 'all' ? 1 : 0) +
    (roleSlotFilter !== 'all' ? 1 : 0) +
    (blockedOnly ? 1 : 0);

  const hasAnyFilter = activeFilterCount > 0 || Boolean(search.trim());

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setPersonFilter('all');
    setPersonScope('assigned');
    setPhaseFilter('all');
    setRoleSlotFilter('all');
    setBlockedOnly(false);
  };

  const handleProjectStatusChange = async (nextStatus: ProjectStatus) => {
    setStatusError(null);
    setStatusNotice(null);
    setBusy(true);
    try {
      await apiRequest(`/api/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setStatusNotice(`Project status updated to ${nextStatus.replace('_', ' ')}.`);
      notifyDataChanged();
      await load();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to update project status.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRequireEvidence = async (checked: boolean) => {
    setStatusError(null);
    setStatusNotice(null);
    setBusy(true);
    try {
      await apiRequest(`/api/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify({ requireReviewEvidence: checked }),
      });
      setStatusNotice(
        checked
          ? 'Review submissions now require at least one evidence link.'
          : 'Evidence links before Review are now optional.'
      );
      notifyDataChanged();
      await load();
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to update evidence setting.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTemplate = async (e: FormEvent) => {
    e.preventDefault();
    setTplError(null);
    setTplMsg(null);
    setBusy(true);
    try {
      await apiRequest('/api/templates', {
        method: 'POST',
        body: JSON.stringify({
          name: tplName.trim(),
          description: tplDesc.trim(),
          sourceProjectId: projectId,
        }),
      });
      setTplName('');
      setTplDesc('');
      setSaveTemplateOpen(false);
      setTplMsg('Saved project structure as a reusable template (member assignments excluded).');
    } catch (err) {
      setTplError(err instanceof Error ? err.message : 'Unable to save template.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateMilestone = async (e: FormEvent) => {
    e.preventDefault();
    setMsError(null);
    setBusy(true);
    try {
      await apiRequest(`/api/projects/${projectId}/milestones`, {
        method: 'POST',
        body: JSON.stringify({ title: msTitle, description: msDesc, targetDate: msDate, status: 'active' }),
      });
      setMsTitle('');
      setMsDesc('');
      setMsDate('');
      setMilestoneModalOpen(false);
      notifyDataChanged();
      await load();
    } catch (err) {
      setMsError(err instanceof Error ? err.message : 'Unable to create milestone.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading project workspace..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <EmptyState title="Project not found" description="Return to the projects directory." />;

  const { project, milestones, members, roleSlots, phases, permissions } = data;
  const missingAssignmentsCount = data.tasks.filter(missingAssignment).length;
  const hs = project.healthSummary;
  const startedTaskCount = data.tasks.filter((t) =>
    ['in_progress', 'review', 'qa', 'done'].includes(t.status)
  ).length;
  const incompletePhaseCount = phases.filter((ph) => ph.status !== 'completed').length;
  const projectCompletionBlocker =
    hs.openTasks > 0
      ? `${hs.openTasks} open task${hs.openTasks === 1 ? '' : 's'} remain.`
      : incompletePhaseCount > 0
        ? `${incompletePhaseCount} phase${incompletePhaseCount === 1 ? '' : 's'} remain incomplete.`
        : hs.totalTasks === 0
          ? 'Add and complete at least one task first.'
          : null;

  return (
    <div className={activeTab === 'tasks' ? 'cadence-task-workspace' : 'space-y-6'}>
      {/* Editorial Header */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--ink-muted)' }}>
            <Link href="/projects" className="hover:underline">Projects</Link>
            <span aria-hidden="true">/</span>
            <span className="tabular-nums">{project.key}</span>
          </div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-3xl font-semibold tracking-tight leading-tight" style={{ color: 'var(--ink-primary)' }}>
              {project.name}
            </h1>
            <span
              className="px-2 py-0.5 text-xs font-medium rounded"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)', border: '1px solid var(--border-default)' }}
            >
              {PROJECT_LIFECYCLE_LABELS[project.lifecycleStage]}
            </span>
            <HealthBadge health={hs.health} />
            {project.isDemo ? <DemoTag /> : null}
          </div>
          <p className="text-sm max-w-2xl" style={{ color: 'var(--ink-secondary)' }}>
            {project.summary}
          </p>
          <p className="text-xs pt-0.5" style={{ color: 'var(--ink-muted)' }}>
            Readiness {project.readiness.met}/{project.readiness.total}
            {' · '}
            Progress {hs.totalTasks === 0 ? 'no tasks yet' : `${hs.doneTasks}/${hs.totalTasks} done`}
            {' · '}
            {hs.reason}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {permissions.canManageProject && missingAssignmentsCount > 0 ? (
            <button type="button" onClick={() => setBulkAssignmentsOpen('all')} className="cadence-btn-secondary text-xs">Assign missing ({missingAssignmentsCount})</button>
          ) : null}
          {permissions.canManageProject ? (
            <button type="button" onClick={() => setTemplateModalOpen(true)} className="cadence-btn-secondary text-xs">
              Import template
            </button>
          ) : null}
          {permissions.canMutateTasks ? (
            <button type="button" onClick={() => openCreateTask(project.id, null)} className="cadence-btn-primary">
              <PlusIcon className="w-3.5 h-3.5" />
              <span>Add Task</span>
            </button>
          ) : null}
        </div>
      </header>

      {/* Resumable Setup Banner if project has not completed launch setup */}
      {!project.setupCompletedAt && permissions.canManageProject ? (
        <div
          className="p-4 rounded flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{
            backgroundColor: 'var(--accent-soft)',
            border: '1px solid var(--accent-fill)',
            color: 'var(--accent-text)',
          }}
        >
          <div>
            <p className="font-semibold">Project setup in progress ({project.readiness.met} of {project.readiness.total} required checks met)</p>
            <p className="mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
              {project.readiness.missingSummary ?? 'Finish the guided setup checklist to launch this project.'}
            </p>
          </div>
          <Link href={`/projects/${project.id}/setup`} className="cadence-btn-primary text-xs shrink-0">
            Resume setup
          </Link>
        </div>
      ) : (
        <ProjectLaunchGuide
          projectId={project.id}
          phaseCount={phases.length}
          taskCount={data.tasks.length}
          unownedOpenCount={project.unownedTaskCount}
          missingCoverageCount={data.tasks.filter(task => task.status !== 'done' && (!task.reviewerId || !task.qaOwnerId)).length}
          startedTaskCount={startedTaskCount}
          canManageProject={permissions.canManageProject}
          canMutateTasks={permissions.canMutateTasks}
          onAddPhase={() => {
            setActiveTab('roadmap');
            setOpenCreatePhaseNonce((n) => n + 1);
          }}
          onAddTask={() => openCreateTask(project.id, phases[0]?.id ?? null)}
          onOpenResponsibilities={() => setBulkAssignmentsOpen('all')}
          onStartFirstTask={() => {
            const firstReady = data.tasks.find((t) => (t.status === 'ready' || t.status === 'backlog') && t.primaryOwnerId) ?? data.tasks[0];
            if (firstReady) openTask(firstReady.id);
          }}
        />
      )}

      {/* Project Sections Tabs */}
      <nav
        className="flex gap-1 overflow-x-auto pb-px"
        style={{ borderBottom: '1px solid var(--border-default)' }}
        role="tablist"
        aria-label="Project sections"
      >
        {(
          [
            ['roadmap', `Roadmap (${phases.length})`],
            ['tasks', `Tasks (${data.tasks.length})`],
            ['responsibilities', `Responsibilities (${roleSlots.length})`],
            ['overview', 'Overview'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            onClick={() => setActiveTab(key)}
            className="px-3.5 py-2 text-sm whitespace-nowrap cadence-tap-target transition-colors"
            style={{
              color: activeTab === key ? 'var(--accent-text)' : 'var(--ink-secondary)',
              fontWeight: activeTab === key ? 600 : 400,
              borderBottom: activeTab === key ? '2px solid var(--accent-fill)' : '2px solid transparent',
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      {/* ROADMAP TAB */}
      {activeTab === 'roadmap' ? (
        <ProjectRoadmap
          projectId={project.id}
          phases={phases}
          tasks={data.tasks}
          canManageProject={permissions.canManageProject}
          canMutateTasks={permissions.canMutateTasks}
          highlightPhaseId={highlightPhaseId}
          openCreatePhaseNonce={openCreatePhaseNonce}
          onAddTask={(phaseId) => openCreateTask(project.id, phaseId)}
          onOpenTask={openTask}
          onRefresh={async () => {
            notifyDataChanged();
            await load();
          }}
        />
      ) : null}

      {/* TASKS TAB */}
      {activeTab === 'tasks' ? (
        data.tasks.length === 0 ? (
          <EmptyState
            title="No tasks in this project yet"
            description="Create the first task to start tracking ownership, progress, and reviews."
            action={
              permissions.canMutateTasks ? (
                <button type="button" onClick={() => openCreateTask(project.id, null)} className="cadence-btn-primary">
                  <PlusIcon className="w-3.5 h-3.5" />
                  <span>Add First Task</span>
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="cadence-task-pane">
            <section className="flex flex-wrap items-center gap-2 pb-3" style={{ borderBottom: '1px solid var(--border-default)' }} aria-label="Task search and filters">
              <div className="flex-1 min-w-48">
                <label htmlFor="pw-search" className="sr-only">Search tasks</label>
                <input
                  id="pw-search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search key, title, role, or owner..."
                  className="cadence-input w-full text-xs"
                />
              </div>

              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                className="cadence-btn-secondary text-xs"
                aria-expanded={filtersOpen}
              >
                <FilterIcon className="w-3.5 h-3.5" />
                <span>{activeFilterCount > 0 ? `Filters (${activeFilterCount})` : 'Filters'}</span>
              </button>

              {hasAnyFilter ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="text-xs underline px-1.5 cadence-tap-target"
                  style={{ color: 'var(--accent-text)' }}
                >
                  Clear filters
                </button>
              ) : null}

              <div className="inline-flex rounded overflow-hidden" style={{ border: '1px solid var(--border-strong)' }} role="group" aria-label="View layout">
                <button
                  type="button"
                  onClick={() => setViewMode('board')}
                  className="px-3 py-1.5 text-xs font-medium cadence-tap-target"
                  style={{
                    backgroundColor: viewMode === 'board' ? 'var(--accent-fill)' : 'var(--bg-surface)',
                    color: viewMode === 'board' ? 'var(--accent-on-fill)' : 'var(--ink-secondary)',
                  }}
                  aria-pressed={viewMode === 'board'}
                >
                  Board
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  className="px-3 py-1.5 text-xs font-medium cadence-tap-target"
                  style={{
                    backgroundColor: viewMode === 'list' ? 'var(--accent-fill)' : 'var(--bg-surface)',
                    color: viewMode === 'list' ? 'var(--accent-on-fill)' : 'var(--ink-secondary)',
                  }}
                  aria-pressed={viewMode === 'list'}
                >
                  List
                </button>
              </div>
            </section>

            {filtersOpen ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 p-4 rounded" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
                <div>
                  <label htmlFor="pw-f-status" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                    Stage
                  </label>
                  <select id="pw-f-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as TaskStatus | 'all' | 'approvals')} className="cadence-input w-full text-xs">
                    <option value="all">All stages</option>
                    <option value="approvals">Approvals (Review & QA)</option>
                    {TASK_STATUS_ORDER.map((s) => (
                      <option key={s} value={s}>{TASK_STATUS_LABELS[s]}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="pw-f-priority" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                    Priority
                  </label>
                  <select id="pw-f-priority" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value as TaskPriority | 'all')} className="cadence-input w-full text-xs">
                    <option value="all">All priorities</option>
                    {(['urgent', 'high', 'medium', 'low'] as const).map((pr) => (
                      <option key={pr} value={pr}>{TASK_PRIORITY_LABELS[pr]}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="pw-f-person" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                    Person
                  </label>
                  <div className="flex gap-2">
                    <select id="pw-f-person" value={personFilter} onChange={(e) => setPersonFilter(e.target.value)} className="cadence-input flex-1 text-xs min-w-0">
                      <option value="all">Anyone</option>
                      {members.map((m) => (
                        <option key={m.memberId} value={m.memberId}>{formatApprovalCandidateLabel(m.member.displayName, m.projectRole, m.roleSlots.map(slot => slot.name))}</option>
                      ))}
                    </select>
                    <select
                      aria-label="Person filter scope"
                      value={personScope}
                      onChange={(e) => setPersonScope(e.target.value as 'assigned' | 'primary')}
                      className="cadence-input text-xs"
                      disabled={personFilter === 'all'}
                    >
                      <option value="assigned">Assigned</option>
                      <option value="primary">Owner only</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="pw-f-phase" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                    Phase
                  </label>
                  <select id="pw-f-phase" value={phaseFilter} onChange={(e) => setPhaseFilter(e.target.value)} className="cadence-input w-full text-xs">
                    <option value="all">All phases</option>
                    <option value="unplanned">Unplanned</option>
                    {phases.map((ph) => (
                      <option key={ph.id} value={ph.id}>{ph.title}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="pw-f-role-slot" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                    Responsible role
                  </label>
                  <select id="pw-f-role-slot" value={roleSlotFilter} onChange={(e) => setRoleSlotFilter(e.target.value)} className="cadence-input w-full text-xs">
                    <option value="all">All roles</option>
                    {roleSlots.map((rs) => (
                      <option key={rs.id} value={rs.id}>
                        {rs.name}{isDeliveryRoleVacant(rs) ? ' (vacant)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={blockedOnly} onChange={(e) => setBlockedOnly(e.target.checked)} />
                    <span>Show blocked tasks only</span>
                  </label>
                </div>
              </div>
            ) : null}

            {filteredTasks.length === 0 ? (
              <EmptyState
                title="No tasks match these filters"
                description="Clear or adjust your filters to see project tasks."
                action={
                  <button type="button" onClick={clearFilters} className="cadence-btn-secondary text-xs">
                    Clear filters
                  </button>
                }
              />
            ) : (
              <div className="cadence-task-results">
                {viewMode === 'board' ? (
                  <TaskBoard tasks={filteredTasks} onOpenTask={openTask} />
                ) : (
                  <TaskListTable tasks={filteredTasks} onOpenTask={openTask} />
                )}
              </div>
            )}
          </div>
        )
      ) : null}

      {/* RESPONSIBILITIES TAB */}
      {activeTab === 'responsibilities' ? (
        <ProjectResponsibilitiesBoard
          projectId={project.id}
          canManage={permissions.canManageProject}
          highlightRoleId={highlightRoleId}
          onOpenTask={openTask}
          onChange={() => {
            notifyDataChanged();
          }}
        />
      ) : null}

      {/* OVERVIEW TAB */}
      {activeTab === 'overview' ? (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <section className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between gap-2 pb-2" style={{ borderBottom: '1px solid var(--border-strong)' }}>
                <h2 className="text-xl font-semibold tracking-tight">Readiness Checklist</h2>
                <span className="tabular-nums text-xs" style={{ color: 'var(--ink-secondary)' }}>
                  {project.readiness.met}/{project.readiness.total} met
                </span>
              </div>
              <RoleReadinessSummary slots={roleSlots} />
              <ul className="space-y-2.5">
                {project.readiness.checks.map((check) => (
                  <li key={check.id} className="flex items-start justify-between gap-3 text-sm">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className="mt-0.5 w-4 h-4 rounded-sm inline-flex items-center justify-center shrink-0 text-[10px]"
                        style={{
                          backgroundColor: check.met ? 'var(--status-ok-bg)' : check.required ? 'var(--status-warn-bg)' : 'var(--bg-subtle)',
                          color: check.met ? 'var(--status-ok-text)' : check.required ? 'var(--status-warn-text)' : 'var(--ink-secondary)',
                          border: `1px solid ${check.met ? 'var(--status-ok-border)' : check.required ? 'var(--status-warn-border)' : 'var(--border-default)'}`,
                        }}
                        aria-hidden="true"
                      >
                        {check.met ? <CheckIcon className="w-3 h-3" /> : check.required ? '!' : '·'}
                      </span>
                      <div className="min-w-0">
                        <p style={{ color: check.met ? 'var(--ink-secondary)' : 'var(--ink-primary)' }}>
                          <span className="font-medium">{check.label}</span>{' '}
                          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            ({check.required ? 'Required' : 'Advisory'})
                          </span>
                        </p>
                        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>{check.detail}</p>
                      </div>
                    </div>
                    {!check.met && permissions.canManageProject ? (
                      check.id === 'staffing' || check.id === 'ownership' || check.id === 'gates' ? (
                        <button type="button" className="text-xs underline shrink-0" style={{ color: 'var(--accent-text)' }} onClick={() => {
                          if (check.id === 'staffing') {
                            setHighlightRoleId(roleReadinessBreakdown(roleSlots).incomplete[0]?.id ?? null);
                            setActiveTab('responsibilities');
                          } else if (!data.tasks.length) {
                            openCreateTask(project.id, null);
                          } else if (check.id === 'ownership') {
                            setBulkAssignmentsOpen('owners');
                          } else if (data.tasks.some(task => task.status !== 'done' && (!task.reviewerId || !task.qaOwnerId))) {
                            setBulkAssignmentsOpen('coverage');
                          } else {
                            const conflict = data.tasks.find(conflictingApprovalTask);
                            if (conflict) openTask(conflict.id, { focusSection: 'gates' });
                          }
                        }}>{!data.tasks.length && check.id !== 'staffing' ? 'Add tasks first' : check.actionLabel}</button>
                      ) : <Link href={check.href} className="text-xs underline shrink-0" style={{ color: 'var(--accent-text)' }}>{check.actionLabel}</Link>
                    ) : null}
                  </li>
                ))}
              </ul>

              {guideDismissed ? (
                <button
                  type="button"
                  onClick={() => setProjectGuideDismissed(project.id, false)}
                  className="text-xs underline"
                  style={{ color: 'var(--accent-text)' }}
                >
                  Resume project launch guide
                </button>
              ) : null}
            </section>

            <section className="lg:col-span-5 space-y-4">
              <div className="pb-2" style={{ borderBottom: '1px solid var(--border-strong)' }}>
                <h2 className="text-xl font-semibold tracking-tight">Execution & Status</h2>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span style={{ color: 'var(--ink-secondary)' }}>Completed tasks</span>
                  <span className="tabular-nums font-medium">
                    {hs.totalTasks === 0 ? 'No tasks yet' : `${hs.doneTasks} of ${hs.totalTasks}`}
                  </span>
                </div>
                <CadenceProgressRail done={hs.doneTasks} total={hs.totalTasks} blocked={hs.blockedCount} />
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 text-xs">
                <div>
                  <p style={{ color: 'var(--ink-muted)' }}>Target Date</p>
                  <p className="tabular-nums font-medium mt-0.5">{formatShortDate(project.targetDate)}</p>
                </div>
                <div>
                  <p style={{ color: 'var(--ink-muted)' }}>Project Health</p>
                  <div className="mt-0.5"><HealthBadge health={hs.health} /></div>
                </div>
              </div>

              {permissions.canManageProject ? (
                <div className="pt-3 space-y-3" style={{ borderTop: '1px solid var(--border-default)' }}>
                  <div>
                    <label htmlFor="pw-project-status" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Project lifecycle status
                    </label>
                    <select
                      id="pw-project-status"
                      disabled={busy}
                      value={project.status}
                      onChange={(e) => void handleProjectStatusChange(e.target.value as ProjectStatus)}
                      className="cadence-input text-xs w-full sm:w-52"
                    >
                      <option value="active">Active</option>
                      <option value="on_hold">On hold</option>
                      <option value="completed" disabled={Boolean(projectCompletionBlocker)}>
                        Completed
                      </option>
                      <option value="archived">Archived</option>
                    </select>
                  </div>

                  <label className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      disabled={busy}
                      checked={project.requireReviewEvidence}
                      onChange={(e) => void handleToggleRequireEvidence(e.target.checked)}
                    />
                    <span>
                      <span className="font-medium block" style={{ color: 'var(--ink-primary)' }}>
                        Require evidence link before Review
                      </span>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        Owners must attach at least one PR, document, design, or URL before submitting for Review.
                      </span>
                    </span>
                  </label>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setTplName(`${project.name} Template`);
                        setTplError(null);
                        setSaveTemplateOpen(true);
                      }}
                      className="cadence-btn-secondary text-xs"
                    >
                      Save as template
                    </button>
                    <button
                      type="button"
                      onClick={() => setTemplateModalOpen(true)}
                      className="cadence-btn-secondary text-xs"
                    >
                      Apply template / import
                    </button>
                  </div>

                  {projectCompletionBlocker ? (
                    <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                      Completed unavailable: {projectCompletionBlocker}
                    </p>
                  ) : null}
                  {statusError ? (
                    <p className="text-xs" role="alert" style={{ color: 'var(--status-danger-text)' }}>{statusError}</p>
                  ) : null}
                  {statusNotice ? (
                    <p className="text-xs" role="status" style={{ color: 'var(--status-ok-text)' }}>{statusNotice}</p>
                  ) : null}
                  {tplMsg ? (
                    <p className="text-xs" role="status" style={{ color: 'var(--status-ok-text)' }}>{tplMsg}</p>
                  ) : null}
                </div>
              ) : null}
            </section>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-2 cadence-section-rule">
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 pb-1.5" style={{ borderBottom: '1px solid var(--border-default)' }}>
                <h2 className="text-sm font-semibold">Milestones ({milestones.length})</h2>
                {permissions.canManageProject ? (
                  <button type="button" onClick={() => setMilestoneModalOpen(true)} className="text-xs underline" style={{ color: 'var(--accent-text)' }}>
                    Add milestone
                  </button>
                ) : null}
              </div>
              {milestones.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No milestones scheduled yet.</p>
              ) : (
                <ul className="divide-y divide-(--border-default) text-sm">
                  {milestones.map((ms) => (
                    <li key={ms.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-medium">{ms.title}</span>
                      <span className="tabular-nums text-xs" style={{ color: 'var(--ink-muted)' }}>
                        {ms.doneTasks}/{ms.totalTasks} · {formatShortDate(ms.targetDate)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2 pb-1.5" style={{ borderBottom: '1px solid var(--border-default)' }}>
                <h2 className="text-sm font-semibold">Project Members ({members.length})</h2>
                <button type="button" onClick={() => setActiveTab('responsibilities')} className="text-xs underline" style={{ color: 'var(--accent-text)' }}>
                  Staffing plan
                </button>
              </div>
              {members.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No members assigned yet.</p>
              ) : (
                <ul className="divide-y divide-(--border-default) text-sm">
                  {members.slice(0, 8).map((pm) => (
                    <li key={pm.memberId} className="py-2 flex items-center justify-between gap-2">
                      <span className="font-medium">{pm.member.displayName}</span>
                      <span className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                        {pm.roleSlots.length > 0 ? pm.roleSlots.map((s) => s.name).join(', ') : PROJECT_ROLE_LABELS[pm.projectRole]}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {data.activity.length > 0 ? (
            <section className="space-y-2 cadence-section-rule pt-4">
              <h2 className="text-sm font-semibold">Recent Project Activity</h2>
              <ul className="divide-y divide-(--border-default)">
                {data.activity.slice(0, 8).map((ev) => (
                  <li key={ev.id} className="py-2 text-xs flex flex-wrap justify-between gap-2">
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      <strong style={{ color: 'var(--ink-primary)' }}>{ev.actorName}</strong>{' '}
                      {ev.taskId && ev.taskKey ? (
                        <button
                          type="button"
                          onClick={() => openTask(ev.taskId!)}
                          className="tabular-nums font-semibold underline mr-1"
                          style={{ color: 'var(--accent-text)' }}
                        >
                          {ev.taskKey}
                        </button>
                      ) : null}
                      {ev.summary}
                    </span>
                    <span className="tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                      {formatRelativeTime(ev.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}

      <ModalDialog open={milestoneModalOpen} onClose={() => setMilestoneModalOpen(false)} title="Add Milestone">
        <form onSubmit={(e) => void handleCreateMilestone(e)} className="space-y-3">
          {msError ? (
            <p className="text-xs p-2.5 rounded" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>
              {msError}
            </p>
          ) : null}
          <div>
            <label htmlFor="ms-title" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Title *</label>
            <input id="ms-title" required minLength={2} value={msTitle} onChange={(e) => setMsTitle(e.target.value)} className="cadence-input w-full" />
          </div>
          <div>
            <label htmlFor="ms-desc" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Description</label>
            <textarea id="ms-desc" rows={2} value={msDesc} onChange={(e) => setMsDesc(e.target.value)} className="cadence-input w-full" />
          </div>
          <div>
            <label htmlFor="ms-date" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Target Date *</label>
            <input id="ms-date" type="date" required value={msDate} onChange={(e) => setMsDate(e.target.value)} className="cadence-input w-full sm:w-56" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setMilestoneModalOpen(false)} className="cadence-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="cadence-btn-primary">Create Milestone</button>
          </div>
        </form>
      </ModalDialog>
      <ModalDialog open={saveTemplateOpen} onClose={() => setSaveTemplateOpen(false)} title="Save project as template" description="Saves roles, phases, dependencies, and task structure without copying real people or approval history.">
        <form onSubmit={(e) => void handleSaveTemplate(e)} className="space-y-3">
          {tplError ? (
            <p className="text-xs p-2.5 rounded" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>
              {tplError}
            </p>
          ) : null}
          <div>
            <label htmlFor="tpl-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Template name *</label>
            <input id="tpl-name" required minLength={2} maxLength={100} value={tplName} onChange={(e) => setTplName(e.target.value)} className="cadence-input w-full" />
          </div>
          <div>
            <label htmlFor="tpl-desc" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Description (optional)</label>
            <textarea id="tpl-desc" rows={2} maxLength={500} value={tplDesc} onChange={(e) => setTplDesc(e.target.value)} className="cadence-input w-full" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setSaveTemplateOpen(false)} className="cadence-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="cadence-btn-primary">{busy ? 'Saving...' : 'Save Template'}</button>
          </div>
        </form>
      </ModalDialog>

      {permissions.canManageProject && bulkAssignmentsOpen && <BulkAssignmentModal data={data} focus={bulkAssignmentsOpen} onClose={() => setBulkAssignmentsOpen(null)} onApplied={async () => { notifyDataChanged(); await load(); }} />}
      <ProjectTemplateModal
        open={templateModalOpen}
        onClose={() => setTemplateModalOpen(false)}
        projectId={project.id}
        projectName={project.name}
        onApplied={async () => {
          notifyDataChanged();
          await load();
        }}
      />
    </div>
  );
}
