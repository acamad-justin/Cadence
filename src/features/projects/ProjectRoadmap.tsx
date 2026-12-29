'use client';

import { useEffect, useState, type FormEvent } from 'react';

import { formatEstimate } from '@/domain/phases';
import {
  PHASE_STATUS_LABELS,
  TASK_PRIORITY_LABELS,
  type PhaseStatus,
  type ProjectPhaseSummary,
  type TaskListItem,
  type TaskPriority,
} from '@/domain/types';
import { apiRequest, formatShortDate } from '@/lib/api-client';
import { BlockedBadge, PriorityBadge, StatusBadge } from '@/components/ui/Badges';
import { CadenceProgressRail } from '@/components/ui/CadenceMark';
import { ChevronDownIcon, MoreDotsIcon, PlusIcon } from '@/components/ui/Icons';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { EmptyState } from '@/components/ui/StateViews';

interface ProjectRoadmapProps {
  projectId: string;
  phases: ProjectPhaseSummary[];
  tasks: TaskListItem[];
  canManageProject: boolean;
  canMutateTasks: boolean;
  highlightPhaseId?: string | null;
  openCreatePhaseNonce?: number;
  onAddTask: (phaseId: string | null) => void;
  onOpenTask: (taskId: string) => void;
  onRefresh: () => Promise<void>;
}

function phaseBadgeStyle(status: PhaseStatus) {
  const tone =
    status === 'completed'
      ? 'ok'
      : status === 'active'
        ? 'info'
        : status === 'blocked'
          ? 'danger'
          : 'neutral';
  return {
    backgroundColor: `var(--status-${tone}-bg)`,
    color: `var(--status-${tone}-text)`,
    border: `1px solid var(--status-${tone}-border)`,
    borderRadius: '3px',
  };
}

function TaskRow({ task, onOpen }: { task: TaskListItem; onOpen: (id: string) => void }) {
  return (
    <li className="py-2.5 px-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-(--bg-hover) transition-colors">
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpen(task.id)}
            className="text-left text-sm font-medium hover:underline wrap-break-word"
            style={{ color: 'var(--ink-primary)' }}
          >
            <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>
              {task.key}
            </span>
            {task.title}
          </button>
          <StatusBadge status={task.status} />
          {task.isBlocked ? <BlockedBadge /> : null}
          {!task.primaryOwnerId && task.status !== 'done' ? (
            <span
              className="px-1.5 py-0.5 text-xs font-medium rounded-sm"
              style={{
                backgroundColor: 'var(--status-warn-bg)',
                color: 'var(--status-warn-text)',
                border: '1px solid var(--status-warn-border)',
              }}
            >
              Needs owner
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
          {task.responsibleRoleName ? (
            <span>
              {task.responsibleRoleName}
              {task.responsibleRoleVacant ? ' (vacant)' : ''}
            </span>
          ) : null}
          <span>{task.primaryOwner?.displayName ?? 'Unassigned'}</span>
          {task.estimatedHours !== null ? (
            <span className="font-mono-tabular">{formatEstimate(task.estimatedHours, task.estimateUnit)}</span>
          ) : null}
          {task.dueDate ? (
            <span className="font-mono-tabular">Due {formatShortDate(task.dueDate)}</span>
          ) : null}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <PriorityBadge priority={task.priority} />
      </div>
    </li>
  );
}

export function ProjectRoadmap({
  projectId,
  phases,
  tasks,
  canManageProject,
  canMutateTasks,
  highlightPhaseId = null,
  openCreatePhaseNonce = 0,
  onAddTask,
  onOpenTask,
  onRefresh,
}: ProjectRoadmapProps) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [unplannedCollapsed, setUnplannedCollapsed] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingPhase, setEditingPhase] = useState<ProjectPhaseSummary | null>(null);
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [estimatedTimespan, setEstimatedTimespan] = useState('');
  const [startDate, setStartDate] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [status, setStatus] = useState<PhaseStatus>('planned');
  const [dependsOnPhaseIds, setDependsOnPhaseIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  useEffect(() => {
    if (openCreatePhaseNonce > 0 && canManageProject) {
      Promise.resolve().then(() => {
        setEditingPhase(null);
        setTitle('');
        setObjective('');
        setEstimatedTimespan('');
        setStartDate('');
        setTargetDate('');
        setPriority('medium');
        setStatus('planned');
        setDependsOnPhaseIds([]);
        setModalError(null);
        setModalOpen(true);
      });
    }
  }, [openCreatePhaseNonce, canManageProject]);

  useEffect(() => {
    if (!openMenuId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    const onClick = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('[data-phase-menu]')) {
        setOpenMenuId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [openMenuId]);

  useEffect(() => {
    if (!highlightPhaseId) return;
    const el = document.getElementById(`phase-section-${highlightPhaseId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightPhaseId]);

  const toggleCollapse = (phaseId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(phaseId)) next.delete(phaseId);
      else next.add(phaseId);
      return next;
    });
  };

  const openCreateModal = () => {
    setEditingPhase(null);
    setTitle('');
    setObjective('');
    setEstimatedTimespan('');
    setStartDate('');
    setTargetDate('');
    setPriority('medium');
    setStatus('planned');
    setDependsOnPhaseIds([]);
    setModalError(null);
    setModalOpen(true);
  };

  const openEditModal = (phase: ProjectPhaseSummary) => {
    setOpenMenuId(null);
    setEditingPhase(phase);
    setTitle(phase.title);
    setObjective(phase.objective);
    setEstimatedTimespan(phase.estimatedTimespan);
    setStartDate(phase.startDate ?? '');
    setTargetDate(phase.targetDate ?? '');
    setPriority(phase.priority);
    setStatus(phase.status);
    setDependsOnPhaseIds(phase.dependsOnPhaseIds);
    setModalError(null);
    setModalOpen(true);
  };

  const handleSavePhase = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setModalError(null);
    try {
      const payload = {
        title: title.trim(),
        objective: objective.trim(),
        estimatedTimespan: estimatedTimespan.trim(),
        startDate: startDate || null,
        targetDate: targetDate || null,
        priority,
        status,
        dependsOnPhaseIds,
      };
      if (editingPhase) {
        await apiRequest(`/api/projects/${projectId}/phases/${editingPhase.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest(`/api/projects/${projectId}/phases`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save phase.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePhase = async (phase: ProjectPhaseSummary) => {
    setOpenMenuId(null);
    if (!window.confirm(`Delete phase "${phase.title}"? Any tasks inside it will move to Unplanned.`)) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/phases/${phase.id}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete phase.');
    } finally {
      setBusy(false);
    }
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    setOpenMenuId(null);
    const target = index + delta;
    if (target < 0 || target >= phases.length) return;
    const ids = phases.map((p) => p.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved!);
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/phases/reorder`, {
        method: 'POST',
        body: JSON.stringify({ phaseIds: ids }),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reorder phases.');
    } finally {
      setBusy(false);
    }
  };

  const unplannedTasks = tasks.filter((t) => !t.phaseId);
  const candidateDeps = phases.filter((p) => !editingPhase || p.id !== editingPhase.id);

  // Explain clearly why Completed may be blocked in the phase modal
  const phaseOpenCount = editingPhase ? editingPhase.totalTasks - editingPhase.doneTasks : 0;
  const incompletePrereqCount = dependsOnPhaseIds.filter(
    (did) => phases.find((p) => p.id === did)?.status !== 'completed'
  ).length;
  const completionBlockerReason = !editingPhase
    ? 'Create the phase and complete at least one task before marking it Completed.'
    : editingPhase.totalTasks === 0
      ? 'Add and complete at least one task in this phase before marking it Completed.'
      : phaseOpenCount > 0
        ? `${phaseOpenCount} task${phaseOpenCount === 1 ? ' is' : 's are'} still unfinished in this phase.`
        : incompletePrereqCount > 0
          ? `${incompletePrereqCount} prerequisite phase${incompletePrereqCount === 1 ? ' is' : 's are'} still incomplete.`
          : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-editorial text-xl font-medium" style={{ color: 'var(--ink-primary)' }}>
            Roadmap
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
            Custom phases may overlap or run in parallel. Progress comes strictly from completed tasks.
          </p>
        </div>
        {canManageProject ? (
          <button type="button" onClick={openCreateModal} className="cadence-btn-secondary">
            <PlusIcon className="w-3.5 h-3.5" />
            <span>Add Phase</span>
          </button>
        ) : null}
      </div>

      {error ? (
        <p className="p-3 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
          {error}
        </p>
      ) : null}

      {phases.length === 0 ? (
        <EmptyState
          title="No phases planned yet"
          description="Create phases tailored to this project to group tasks and dependencies. You can also add unplanned tasks right away."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {canManageProject ? (
                <button type="button" onClick={openCreateModal} className="cadence-btn-primary">
                  Add First Phase
                </button>
              ) : null}
              {canMutateTasks ? (
                <button type="button" onClick={() => onAddTask(null)} className="cadence-btn-secondary">
                  Add Unplanned Task
                </button>
              ) : null}
            </div>
          }
        />
      ) : (
        <div className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-strong)', borderBottom: '1px solid var(--border-default)' }}>
          {phases.map((phase, idx) => {
            const phaseTasks = tasks.filter((t) => t.phaseId === phase.id);
            const isCollapsed = collapsedIds.has(phase.id);
            const isHighlighted = highlightPhaseId === phase.id;
            const phaseNumber = String(idx + 1).padStart(2, '0');

            return (
              <section
                key={phase.id}
                id={`phase-section-${phase.id}`}
                className="py-5 space-y-3 pl-4 transition-colors"
                style={{
                  borderLeft: `2px solid ${
                    isHighlighted
                      ? 'var(--accent-fill)'
                      : phase.status === 'blocked' || phase.blockedCount > 0
                        ? 'var(--status-danger-border)'
                        : phase.status === 'completed'
                          ? 'var(--status-ok-border)'
                          : phase.status === 'active'
                            ? 'var(--accent-fill)'
                            : 'var(--border-default)'
                  }`,
                  backgroundColor: isHighlighted ? 'var(--accent-soft)' : 'transparent',
                }}
                aria-label={phase.title}
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => toggleCollapse(phase.id)}
                        className="inline-flex items-center gap-2 text-left cadence-tap-target"
                        aria-expanded={!isCollapsed}
                        aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${phase.title}`}
                      >
                        <ChevronDownIcon
                          className={`w-4 h-4 shrink-0 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                        />
                        <span className="font-mono-tabular text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {phaseNumber}
                        </span>
                        <h3 className="font-editorial text-lg font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {phase.title}
                        </h3>
                      </button>
                      <span className="px-2 py-0.5 text-xs font-medium" style={phaseBadgeStyle(phase.status)}>
                        {PHASE_STATUS_LABELS[phase.status]}
                      </span>
                      <PriorityBadge priority={phase.priority} />
                    </div>

                    {phase.objective ? (
                      <p className="text-sm max-w-2xl pl-6" style={{ color: 'var(--ink-secondary)' }}>
                        {phase.objective}
                      </p>
                    ) : null}

                    <div className="pl-6 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
                      <CadenceProgressRail
                        done={phase.doneTasks}
                        total={phase.totalTasks}
                        blocked={phase.blockedCount}
                        compact
                      />
                      {phase.estimatedTimespan ? (
                        <span className="font-mono-tabular">{phase.estimatedTimespan}</span>
                      ) : null}
                      {phase.startDate || phase.targetDate ? (
                        <span className="font-mono-tabular">
                          {phase.startDate ? formatShortDate(phase.startDate) : 'TBD'} to {phase.targetDate ? formatShortDate(phase.targetDate) : 'TBD'}
                        </span>
                      ) : null}
                      {phase.dependsOnPhaseTitles.length > 0 ? (
                        <span>Depends on: {phase.dependsOnPhaseTitles.join(', ')}</span>
                      ) : null}
                      {phase.unownedTaskCount > 0 ? (
                        <span style={{ color: 'var(--status-warn-text)' }}>
                          {phase.unownedTaskCount} need owner
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 pl-6 lg:pl-0">
                    {canMutateTasks ? (
                      <button
                        type="button"
                        onClick={() => onAddTask(phase.id)}
                        className="cadence-btn-secondary text-xs py-1 min-h-8.5"
                      >
                        <PlusIcon className="w-3.5 h-3.5" />
                        <span>Add Task</span>
                      </button>
                    ) : null}

                    {canManageProject ? (
                      <div className="relative" data-phase-menu>
                        <button
                          type="button"
                          onClick={() => setOpenMenuId((cur) => (cur === phase.id ? null : phase.id))}
                          className="cadence-btn-secondary px-2 py-1 min-h-8.5"
                          aria-haspopup="menu"
                          aria-expanded={openMenuId === phase.id}
                          aria-label={`More actions for ${phase.title}`}
                        >
                          <MoreDotsIcon className="w-4 h-4" />
                        </button>

                        {openMenuId === phase.id ? (
                          <div
                            role="menu"
                            className="absolute right-0 mt-1 w-44 rounded p-1 z-20 space-y-0.5"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              border: '1px solid var(--border-strong)',
                              boxShadow: 'var(--shadow-overlay)',
                            }}
                          >
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => openEditModal(phase)}
                              className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover)"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              Edit phase
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              disabled={busy || idx === 0}
                              onClick={() => void handleMove(idx, -1)}
                              className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover) disabled:opacity-50"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              Move up
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              disabled={busy || idx === phases.length - 1}
                              onClick={() => void handleMove(idx, 1)}
                              className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover) disabled:opacity-50"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              Move down
                            </button>
                            <div className="my-1" style={{ borderTop: '1px solid var(--border-default)' }} />
                            <button
                              type="button"
                              role="menuitem"
                              disabled={busy}
                              onClick={() => void handleDeletePhase(phase)}
                              className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover)"
                              style={{ color: 'var(--status-danger-text)' }}
                            >
                              Delete phase
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                {!isCollapsed ? (
                  <div className="pl-6">
                    {phaseTasks.length === 0 ? (
                      <p className="text-xs py-2" style={{ color: 'var(--ink-muted)' }}>
                        No tasks in this phase yet.
                      </p>
                    ) : (
                      <ul className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-default)' }}>
                        {phaseTasks.map((t) => (
                          <TaskRow key={t.id} task={t} onOpen={onOpenTask} />
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}

      {/* Unplanned tasks group */}
      {unplannedTasks.length > 0 || phases.length > 0 ? (
        <section className="space-y-2 pt-2" aria-label="Unplanned tasks">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2" style={{ borderBottom: '1px solid var(--border-default)' }}>
            <button
              type="button"
              onClick={() => setUnplannedCollapsed((v) => !v)}
              className="inline-flex items-center gap-2 cadence-tap-target"
              aria-expanded={!unplannedCollapsed}
            >
              <ChevronDownIcon
                className={`w-4 h-4 shrink-0 transition-transform ${unplannedCollapsed ? '-rotate-90' : ''}`}
              />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
                Unplanned
                <span className="font-mono-tabular font-normal ml-2" style={{ color: 'var(--ink-muted)' }}>
                  {unplannedTasks.length}
                </span>
              </h3>
            </button>
            {canMutateTasks ? (
              <button type="button" onClick={() => onAddTask(null)} className="cadence-btn-secondary text-xs py-1 min-h-8.5">
                <PlusIcon className="w-3.5 h-3.5" />
                <span>Add Task</span>
              </button>
            ) : null}
          </div>

          {!unplannedCollapsed ? (
            unplannedTasks.length === 0 ? (
              <p className="text-xs pl-6 py-1" style={{ color: 'var(--ink-muted)' }}>
                Every task is currently assigned to a phase.
              </p>
            ) : (
              <ul className="divide-y divide-(--border-default) pl-6">
                {unplannedTasks.map((t) => (
                  <TaskRow key={t.id} task={t} onOpen={onOpenTask} />
                ))}
              </ul>
            )
          ) : null}
        </section>
      ) : null}

      <ModalDialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingPhase ? 'Edit Phase' : 'Add Phase'}
        description="Define a custom phase for this project roadmap."
      >
        <form onSubmit={(e) => void handleSavePhase(e)} className="space-y-3.5">
          {modalError ? (
            <p className="p-2.5 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
              {modalError}
            </p>
          ) : null}
          <div>
            <label htmlFor="ph-title" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Phase title *
            </label>
            <input
              id="ph-title"
              required
              minLength={2}
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Phase A: Release blockers"
              className="cadence-input w-full"
            />
          </div>
          <div>
            <label htmlFor="ph-obj" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Objective
            </label>
            <textarea
              id="ph-obj"
              rows={2}
              maxLength={600}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="What must be true when this phase finishes?"
              className="cadence-input w-full text-xs"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor="ph-span" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Estimated timespan
              </label>
              <input
                id="ph-span"
                maxLength={60}
                value={estimatedTimespan}
                onChange={(e) => setEstimatedTimespan(e.target.value)}
                placeholder="e.g. 2-3 weeks"
                className="cadence-input w-full text-xs"
              />
            </div>
            <div>
              <label htmlFor="ph-priority" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Priority
              </label>
              <select id="ph-priority" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)} className="cadence-input w-full text-xs">
                {(['urgent', 'high', 'medium', 'low'] as const).map((pr) => (
                  <option key={pr} value={pr}>{TASK_PRIORITY_LABELS[pr]}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ph-status" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Status
              </label>
              <select id="ph-status" value={status} onChange={(e) => setStatus(e.target.value as PhaseStatus)} className="cadence-input w-full text-xs">
                {(['planned', 'active', 'blocked', 'completed'] as const).map((st) => (
                  <option key={st} value={st} disabled={st === 'completed' && Boolean(completionBlockerReason)}>
                    {PHASE_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {completionBlockerReason ? (
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              Note: Completed is unavailable right now. {completionBlockerReason}
            </p>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="ph-start" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Start date (optional)
              </label>
              <input id="ph-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="cadence-input w-full text-xs" />
            </div>
            <div>
              <label htmlFor="ph-target" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Target date (optional)
              </label>
              <input id="ph-target" type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} className="cadence-input w-full text-xs" />
            </div>
          </div>
          {candidateDeps.length > 0 ? (
            <div>
              <p className="text-xs font-medium mb-1.5" style={{ color: 'var(--ink-secondary)' }}>
                Depends on phases (optional)
              </p>
              <div className="flex flex-wrap gap-3 text-xs">
                {candidateDeps.map((p) => {
                  const checked = dependsOnPhaseIds.includes(p.id);
                  return (
                    <label key={p.id} className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setDependsOnPhaseIds((prev) =>
                            checked ? prev.filter((id) => id !== p.id) : [...prev, p.id]
                          )
                        }
                      />
                      <span>{p.title}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : null}
          <div className="flex justify-end gap-2 pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => setModalOpen(false)} className="cadence-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="cadence-btn-primary">
              {busy ? 'Saving...' : editingPhase ? 'Save Phase' : 'Create Phase'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
