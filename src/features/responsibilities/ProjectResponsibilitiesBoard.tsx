'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';

import {
  WORKSPACE_ROLE_LABELS,
  type ProjectRoleSlot,
  type WorkspaceMember,
} from '@/domain/types';
import { formatApprovalCandidateLabel } from '@/domain/task-coverage';
import { apiRequest } from '@/lib/api-client';
import { MemberAvatar } from '@/components/ui/MemberAvatar';
import { CloseIcon, MoreDotsIcon, PlusIcon } from '@/components/ui/Icons';
import { ModalDialog } from '@/components/ui/ModalDialog';

interface ProjectResponsibilitiesBoardProps {
  projectId: string;
  canManage: boolean;
  highlightRoleId?: string | null;
  onOpenTask?: (taskId: string) => void;
  onChange?: (slots: ProjectRoleSlot[]) => void;
}

interface PendingTaskAssignPrompt {
  slotId: string;
  slotName: string;
  memberId: string;
  memberName: string;
  tasks: ProjectRoleSlot['waitingTasks'];
  selectedIds: string[];
}

export function ProjectResponsibilitiesBoard({
  projectId,
  canManage,
  highlightRoleId = null,
  onOpenTask,
  onChange,
}: ProjectResponsibilitiesBoardProps) {
  const [slots, setSlots] = useState<ProjectRoleSlot[]>([]);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dragMemberId, setDragMemberId] = useState<string | null>(null);
  const [dragOverSlotId, setDragOverSlotId] = useState<string | null>(null);

  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');
  const [addingRole, setAddingRole] = useState(false);

  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [menuOpensUp, setMenuOpensUp] = useState(false);
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [editingSlotName, setEditingSlotName] = useState('');
  const [selectBySlot, setSelectBySlot] = useState<Record<string, string>>({});
  const [pendingTaskPrompt, setPendingTaskPrompt] = useState<PendingTaskAssignPrompt | null>(null);

  const load = useCallback(async () => {
    try {
      const [slotList, team] = await Promise.all([
        apiRequest<ProjectRoleSlot[]>(`/api/projects/${projectId}/roles`),
        apiRequest<{ members: WorkspaceMember[] }>('/api/team'),
      ]);
      setSlots(slotList);
      setMembers(team.members);
      setError(null);
      onChange?.(slotList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load project responsibilities.');
    } finally {
      setLoading(false);
    }
  }, [projectId, onChange]);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<ProjectRoleSlot[]>(`/api/projects/${projectId}/roles`),
      apiRequest<{ members: WorkspaceMember[] }>('/api/team'),
    ])
      .then(([slotList, team]) => {
        if (!active) return;
        setSlots(slotList);
        setMembers(team.members);
        setError(null);
        onChange?.(slotList);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load project responsibilities.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, onChange]);

  useEffect(() => {
    if (!openMenuId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    const onClick = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('[data-role-menu]')) {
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
    if (!highlightRoleId || loading) return;
    const el = document.getElementById(`role-row-${highlightRoleId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightRoleId, loading]);

  const assignMember = async (slotId: string, memberId: string) => {
    if (!canManage || !memberId) return;
    const slotBefore = slots.find((s) => s.id === slotId);
    const member = members.find((m) => m.id === memberId);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<ProjectRoleSlot>(`/api/projects/${projectId}/roles/${slotId}/assignments`, {
        method: 'POST',
        body: JSON.stringify({ memberId }),
      });
      setSelectBySlot((prev) => ({ ...prev, [slotId]: '' }));
      await load();

      // Deliberately offer to assign waiting unowned tasks when filling a role (never auto-assign silently)
      const waitingTasks = updated.waitingTasks ?? slotBefore?.waitingTasks ?? [];
      if (waitingTasks.length > 0 && member && member.workspaceRole !== 'viewer') {
        setPendingTaskPrompt({
          slotId,
          slotName: updated.name,
          memberId: member.id,
          memberName: member.displayName,
          tasks: waitingTasks,
          selectedIds: waitingTasks.map((t) => t.id),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign teammate.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAssignWaitingTasks = async () => {
    if (!pendingTaskPrompt || pendingTaskPrompt.selectedIds.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ assignedCount: number }>(
        `/api/projects/${projectId}/roles/${pendingTaskPrompt.slotId}/assign-tasks`,
        {
          method: 'POST',
          body: JSON.stringify({
            memberId: pendingTaskPrompt.memberId,
            taskIds: pendingTaskPrompt.selectedIds,
          }),
        }
      );
      setNotice(
        `Assigned ${res.assignedCount} waiting ${pendingTaskPrompt.slotName} task${res.assignedCount === 1 ? '' : 's'} to ${pendingTaskPrompt.memberName}.`
      );
      setPendingTaskPrompt(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign waiting tasks.');
    } finally {
      setBusy(false);
    }
  };

  const unassignMember = async (slotId: string, memberId: string) => {
    if (!canManage) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/projects/${projectId}/roles/${slotId}/assignments/${memberId}`, {
        method: 'DELETE',
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove assignment.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddRole = async (e: FormEvent) => {
    e.preventDefault();
    if (!newRoleName.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/projects/${projectId}/roles`, {
        method: 'POST',
        body: JSON.stringify({ name: newRoleName.trim(), description: newRoleDesc.trim() }),
      });
      setNewRoleName('');
      setNewRoleDesc('');
      setAddingRole(false);
      setNotice('Added custom role slot.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add role.');
    } finally {
      setBusy(false);
    }
  };

  const handleRenameRole = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingSlotId || !editingSlotName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/projects/${projectId}/roles/${editingSlotId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: editingSlotName.trim() }),
      });
      setEditingSlotId(null);
      setEditingSlotName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to rename role.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRole = async (slotId: string) => {
    setOpenMenuId(null);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/projects/${projectId}/roles/${slotId}`, { method: 'DELETE' });
      setNotice('Removed unused role slot.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove role slot.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <p className="text-sm py-4" style={{ color: 'var(--ink-secondary)' }} role="status">
        Loading project responsibilities...
      </p>
    );
  }

  const assignedMemberIds = new Set(slots.flatMap((s) => s.assignees.map((a) => a.id)));
  const unassignedPeople = members.filter((m) => !assignedMemberIds.has(m.id));
  const vacantSlots = slots.filter((s) => s.assignees.length === 0);
  const staffedSlots = slots.filter((s) => s.assignees.length > 0);

  const renderSlotRow = (slot: ProjectRoleSlot) => {
    const isVacant = slot.assignees.length === 0;
    const isDropActive = dragOverSlotId === slot.id;
    const isHighlighted = highlightRoleId === slot.id;
    const canDeleteSlot = canManage && slot.assignees.length === 0 && slot.taskCount === 0;
    const availableToAdd = members.filter((m) => !slot.assignees.some((a) => a.id === m.id));
    const isEditing = editingSlotId === slot.id;
    const waitingTasks = slot.waitingTasks ?? [];

    return (
      <li
        key={slot.id}
        id={`role-row-${slot.id}`}
        onDragOver={(e) => {
          if (!canManage) return;
          e.preventDefault();
          if (dragOverSlotId !== slot.id) setDragOverSlotId(slot.id);
        }}
        onDragLeave={() => {
          if (dragOverSlotId === slot.id) setDragOverSlotId(null);
        }}
        onDrop={(e) => {
          if (!canManage) return;
          e.preventDefault();
          const droppedId = e.dataTransfer.getData('text/plain') || dragMemberId;
          setDragOverSlotId(null);
          setDragMemberId(null);
          if (droppedId) void assignMember(slot.id, droppedId);
        }}
        className="cadence-role-row py-4 px-4 grid gap-4 items-start transition-colors min-w-0"
        style={{
          borderLeft: `2px solid ${
            isDropActive || isHighlighted
              ? 'var(--accent-fill)'
              : isVacant && waitingTasks.length > 0
                ? 'var(--status-warn-border)'
                : isVacant
                  ? 'var(--border-strong)'
                  : 'var(--status-ok-border)'
          }`,
          backgroundColor: isDropActive || isHighlighted ? 'var(--accent-soft)' : 'transparent',
        }}
      >
        {/* Role label & waiting work */}
        <div className="space-y-1 min-w-0 [overflow-wrap:anywhere]">
          {isEditing ? (
            <form onSubmit={(e) => void handleRenameRole(e)} className="flex flex-wrap items-center gap-1.5">
              <input
                autoFocus
                required
                minLength={2}
                maxLength={60}
                value={editingSlotName}
                onChange={(e) => setEditingSlotName(e.target.value)}
                className="cadence-input text-xs py-1 min-h-8.5 flex-1 min-w-0"
                aria-label="Rename role"
              />
              <button type="submit" disabled={busy} className="cadence-btn-primary text-xs py-1 px-2.5 min-h-8.5">
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditingSlotId(null)}
                className="cadence-btn-secondary text-xs py-1 px-2 min-h-8.5"
              >
                Cancel
              </button>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {slot.name}
              </h4>
              {isVacant ? (
                <span
                  className="text-xs font-medium"
                  style={{ color: waitingTasks.length > 0 ? 'var(--status-warn-text)' : 'var(--ink-muted)' }}
                >
                  Vacant
                </span>
              ) : null}
            </div>
          )}
          {slot.description ? (
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              {slot.description}
            </p>
          ) : null}
          {waitingTasks.length > 0 ? (
            <div className="pt-1 space-y-0.5">
              <p className="text-xs font-medium" style={{ color: 'var(--status-warn-text)' }}>
                {waitingTasks.length} waiting task{waitingTasks.length === 1 ? '' : 's'} without an owner:
              </p>
              <ul className="space-y-0.5">
                {waitingTasks.slice(0, 4).map((wt) => (
                  <li key={wt.id} className="text-xs">
                    {onOpenTask ? (
                      <button
                        type="button"
                        onClick={() => onOpenTask(wt.id)}
                        className="text-left hover:underline"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <span className="font-mono-tabular mr-1" style={{ color: 'var(--accent-text)' }}>{wt.key}</span>
                        {wt.title}
                      </button>
                    ) : (
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        <span className="font-mono-tabular mr-1" style={{ color: 'var(--accent-text)' }}>{wt.key}</span>
                        {wt.title}
                      </span>
                    )}
                  </li>
                ))}
                {waitingTasks.length > 4 ? (
                  <li className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    +{waitingTasks.length - 4} more waiting
                  </li>
                ) : null}
              </ul>
            </div>
          ) : slot.openTaskCount > 0 ? (
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              {slot.openTaskCount} open task{slot.openTaskCount === 1 ? '' : 's'}
            </p>
          ) : null}
        </div>

        {/* Assigned people */}
        <div className="min-w-0">
          {slot.assignees.length === 0 ? (
            <p className="text-xs py-1" style={{ color: 'var(--ink-muted)' }}>
              {canManage ? 'Drop a teammate here or assign on the right.' : 'No one assigned yet.'}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {slot.assignees.map((person) => (
                <span
                  key={person.id}
                  className="inline-flex max-w-full min-w-0 items-center gap-1.5 pl-1.5 pr-2 py-1 rounded text-xs"
                  style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}
                >
                  <MemberAvatar name={person.displayName} size="xs" />
                  <span className="font-medium min-w-0 [overflow-wrap:anywhere]">{person.displayName}</span>
                  {canManage ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void unassignMember(slot.id, person.id)}
                      className="p-0.5 rounded hover:bg-(--bg-hover)"
                      style={{ color: 'var(--ink-muted)' }}
                      aria-label={`Remove ${person.displayName} from ${slot.name}`}
                    >
                      <CloseIcon className="w-3 h-3" />
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Accessible assignment + contextual role menu */}
        <div className="cadence-role-actions min-w-0 flex flex-wrap items-center justify-end gap-2">
          {canManage && availableToAdd.length > 0 ? (
            <>
              <select
                aria-label={`Assign teammate to ${slot.name}`}
                value={selectBySlot[slot.id] ?? ''}
                disabled={busy}
                onChange={(e) => setSelectBySlot((prev) => ({ ...prev, [slot.id]: e.target.value }))}
                className="cadence-input text-xs py-1 min-h-8.5 flex-1 basis-32 min-w-0 max-w-full"
              >
                <option value="">Assign teammate...</option>
                {availableToAdd.map((m) => (
                  <option key={m.id} value={m.id}>{formatApprovalCandidateLabel(m.displayName, null, slots.filter(s => s.assignees.some(a => a.id === m.id)).map(s => s.name))}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || !selectBySlot[slot.id]}
                onClick={() => void assignMember(slot.id, selectBySlot[slot.id]!)}
                className="cadence-btn-secondary text-xs py-1 px-2.5 min-h-8.5"
              >
                Assign
              </button>
            </>
          ) : null}

          {canManage && !isEditing ? (
            <div className="relative shrink-0" data-role-menu>
              <button
                type="button"
                onClick={(event) => {
                  const anchor = event.currentTarget.getBoundingClientRect();
                  const scrollPanel = event.currentTarget.closest('main')?.getBoundingClientRect();
                  const availableBelow = (scrollPanel?.bottom ?? window.innerHeight) - anchor.bottom;
                  const availableAbove = anchor.top - (scrollPanel?.top ?? 0);
                  setMenuOpensUp(availableBelow < 100 && availableAbove > availableBelow);
                  setOpenMenuId((cur) => (cur === slot.id ? null : slot.id));
                }}
                className="cadence-btn-secondary px-2 py-1 min-h-8.5"
                aria-haspopup="menu"
                aria-expanded={openMenuId === slot.id}
                aria-label={`More actions for ${slot.name}`}
              >
                <MoreDotsIcon className="w-4 h-4" />
              </button>
              {openMenuId === slot.id ? (
                <div
                  role="menu"
                  className={`absolute right-0 w-44 rounded p-1 z-20 space-y-0.5 ${menuOpensUp ? "bottom-full mb-1" : "top-full mt-1"}`}
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-strong)',
                    boxShadow: 'var(--shadow-overlay)',
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenuId(null);
                      setEditingSlotId(slot.id);
                      setEditingSlotName(slot.name);
                    }}
                    className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover)"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    Rename role
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busy || !canDeleteSlot}
                    title={canDeleteSlot ? undefined : 'Unassign people and move tasks before removing this role.'}
                    onClick={() => void handleDeleteRole(slot.id)}
                    className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover) disabled:opacity-50"
                    style={{ color: 'var(--status-danger-text)' }}
                  >
                    Remove unused role
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <div className="cadence-responsibilities space-y-6 min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="font-editorial text-xl font-medium" style={{ color: 'var(--ink-primary)' }}>
            Staffing Plan
          </h2>
          <p className="text-xs max-w-2xl" style={{ color: 'var(--ink-secondary)' }}>
            {staffedSlots.length} staffed · {vacantSlots.length} vacant. Responsibility labels organize delivery and never grant elevated workspace or approval permissions.
          </p>
        </div>
        {canManage && !addingRole ? (
          <button type="button" onClick={() => setAddingRole(true)} className="cadence-btn-secondary">
            <PlusIcon className="w-3.5 h-3.5" />
            <span>Add Role</span>
          </button>
        ) : null}
      </div>

      {error ? (
        <p className="p-3 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="p-3 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)', border: '1px solid var(--status-ok-border)' }}>
          {notice}
        </p>
      ) : null}

      {/* Focused modal prompt after filling a role with waiting tasks */}
      <ModalDialog
        open={Boolean(pendingTaskPrompt)}
        onClose={() => setPendingTaskPrompt(null)}
        title={
          pendingTaskPrompt
            ? `Assign waiting ${pendingTaskPrompt.slotName} tasks to ${pendingTaskPrompt.memberName}?`
            : 'Assign waiting tasks'
        }
        description="Nothing is assigned automatically. Select which unowned tasks should move to this teammate now."
      >
        {pendingTaskPrompt ? (
          <div className="space-y-4">
            <ul className="space-y-2 max-h-64 overflow-y-auto">
              {pendingTaskPrompt.tasks.map((t) => {
                const checked = pendingTaskPrompt.selectedIds.includes(t.id);
                return (
                  <li key={t.id}>
                    <label className="flex items-start gap-2.5 text-xs p-2 rounded hover:bg-(--bg-hover)" style={{ border: '1px solid var(--border-default)' }}>
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={checked}
                        onChange={() =>
                          setPendingTaskPrompt((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  selectedIds: checked
                                    ? prev.selectedIds.filter((id) => id !== t.id)
                                    : [...prev.selectedIds, t.id],
                                }
                              : null
                          )
                        }
                      />
                      <span className="min-w-0">
                        <span className="font-mono-tabular font-semibold mr-1.5" style={{ color: 'var(--accent-text)' }}>
                          {t.key}
                        </span>
                        <span style={{ color: 'var(--ink-primary)' }}>{t.title}</span>
                        {t.phaseTitle ? (
                          <span className="block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            Phase: {t.phaseTitle}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingTaskPrompt(null)}
                className="cadence-btn-secondary text-xs"
              >
                Keep unassigned for now
              </button>
              <button
                type="button"
                disabled={busy || pendingTaskPrompt.selectedIds.length === 0}
                onClick={() => void handleConfirmAssignWaitingTasks()}
                className="cadence-btn-primary text-xs"
              >
                Assign {pendingTaskPrompt.selectedIds.length} task{pendingTaskPrompt.selectedIds.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        ) : null}
      </ModalDialog>

      {addingRole && canManage ? (
        <form
          onSubmit={(e) => void handleAddRole(e)}
          className="p-4 rounded flex flex-wrap gap-2.5 items-end"
          style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-strong)' }}
        >
          <div className="flex-1 basis-44 min-w-0">
            <label htmlFor="new-role-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Custom role name *
            </label>
            <input
              id="new-role-name"
              required
              minLength={2}
              maxLength={60}
              value={newRoleName}
              onChange={(e) => setNewRoleName(e.target.value)}
              placeholder="e.g. Security, Mobile, Documentation"
              className="cadence-input w-full text-xs"
            />
          </div>
          <div className="flex-1 basis-48 min-w-0">
            <label htmlFor="new-role-desc" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Description (optional)
            </label>
            <input
              id="new-role-desc"
              maxLength={300}
              value={newRoleDesc}
              onChange={(e) => setNewRoleDesc(e.target.value)}
              placeholder="Scope of responsibility"
              className="cadence-input w-full text-xs"
            />
          </div>
          <button type="button" onClick={() => setAddingRole(false)} className="cadence-btn-secondary text-xs">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="cadence-btn-primary text-xs">
            Save Role
          </button>
        </form>
      ) : null}

      {/* Unassigned teammates pool */}
      <section className="py-3 space-y-2" style={{ borderTop: '1px solid var(--border-default)', borderBottom: '1px solid var(--border-default)' }} aria-label="Unassigned team members">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
            Unassigned People ({unassignedPeople.length})
          </h3>
          {canManage && unassignedPeople.length > 0 ? (
            <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              Drag onto a role row, or use the dropdown on any role.
            </span>
          ) : null}
        </div>
        {unassignedPeople.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            Everyone in the workspace holds at least one role on this project. People can still hold multiple roles using the dropdowns below.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {unassignedPeople.map((m) => (
              <div
                key={m.id}
                draggable={canManage}
                onDragStart={(e) => {
                  setDragMemberId(m.id);
                  e.dataTransfer.setData('text/plain', m.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onDragEnd={() => {
                  setDragMemberId(null);
                  setDragOverSlotId(null);
                }}
                className={`inline-flex max-w-full min-w-0 flex-wrap items-center gap-2 px-2.5 py-1.5 rounded text-xs ${canManage ? 'cursor-grab active:cursor-grabbing' : ''}`}
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--ink-primary)',
                }}
              >
                <MemberAvatar name={m.displayName} size="xs" />
                <span className="font-medium min-w-0 [overflow-wrap:anywhere]">{m.displayName}</span>
                <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {WORKSPACE_ROLE_LABELS[m.workspaceRole]}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Vacant roles first */}
      {vacantSlots.length > 0 ? (
        <section className="space-y-1.5" aria-label="Vacant roles">
          <h3 className="text-xs font-semibold" style={{ color: 'var(--status-warn-text)' }}>
            Vacant Roles ({vacantSlots.length})
          </h3>
          <ul className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-strong)', borderBottom: '1px solid var(--border-default)' }}>
            {vacantSlots.map(renderSlotRow)}
          </ul>
        </section>
      ) : null}

      {/* Staffed roles */}
      {staffedSlots.length > 0 ? (
        <section className="space-y-1.5" aria-label="Staffed roles">
          <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
            Staffed Roles ({staffedSlots.length})
          </h3>
          <ul className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-strong)', borderBottom: '1px solid var(--border-default)' }}>
            {staffedSlots.map(renderSlotRow)}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
