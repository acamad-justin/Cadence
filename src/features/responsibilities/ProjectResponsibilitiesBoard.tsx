'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';

import {
  WORKSPACE_ROLE_LABELS,
  type ProjectRoleSlot,
  type WorkspaceMember,
} from '@/domain/types';
import { canAssignRoleSlotMember, isDeliveryRoleStaffed, isObserverRoleSlot } from '@/domain/role-staffing';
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
  const [personQuery, setPersonQuery] = useState('');
  const [roleQuery, setRoleQuery] = useState('');
  const [quickPersonId, setQuickPersonId] = useState<string | null>(null);
  const [quickRoleIds, setQuickRoleIds] = useState<string[]>([]);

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
    if (!slotBefore || !member) return;
    if (slotBefore.assignees.some(a => a.id === member.id)) return;
    if (!canAssignRoleSlotMember(slotBefore, member.workspaceRole)) {
      setError('Read-only viewers can only be assigned to Stakeholder or Observer roles.');
      return;
    }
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
      if (waitingTasks.length > 0 && member && member.workspaceRole !== 'viewer' && !isObserverRoleSlot(updated)) {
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

  const handleQuickAssign = async () => {
    if (!canManage || busy || !quickPersonId) return;
    const person = members.find(m => m.id === quickPersonId);
    if (!person) return;
    const selected = slots.filter(s => quickRoleIds.includes(s.id)
      && canAssignRoleSlotMember(s, person.workspaceRole)
      && !s.assignees.some(a => a.id === person.id));
    if (!selected.length) return;
    setQuickPersonId(null);
    setQuickRoleIds([]);
    if (selected.length === 1) {
      await assignMember(selected[0]!.id, person.id);
      return;
    }
    setBusy(true);
    setNotice(null);
    setError(null);
    let added = 0;
    let failure: string | null = null;
    try {
      for (const slot of selected) {
        await apiRequest<ProjectRoleSlot>(`/api/projects/${projectId}/roles/${slot.id}/assignments`, {
          method: 'POST',
          body: JSON.stringify({ memberId: person.id }),
        });
        added++;
      }
      setNotice(`Assigned ${person.displayName} to ${added} roles. Existing task ownership is unchanged.`);
    } catch (err) {
      failure = `Assigned ${added} of ${selected.length} roles. ${err instanceof Error ? err.message : 'Unable to finish assignment.'}`;
    } finally {
      await load();
      if (failure) setError(failure);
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
  const vacantSlots = slots.filter((s) => !isObserverRoleSlot(s) && !isDeliveryRoleStaffed(s));
  const staffedSlots = slots.filter(isDeliveryRoleStaffed);
  const observerSlots = slots.filter(isObserverRoleSlot);
  const roleNamesFor = (id: string) => slots.filter(s => s.assignees.some(a => a.id === id)).map(s => s.name);
  const people = [...members].filter(m => [m.displayName, m.title, WORKSPACE_ROLE_LABELS[m.workspaceRole], ...roleNamesFor(m.id)]
    .join(' ').toLowerCase().includes(personQuery.trim().toLowerCase()))
    .sort((a,b) => Number(assignedMemberIds.has(a.id)) - Number(assignedMemberIds.has(b.id)) || a.displayName.localeCompare(b.displayName));
  const roleMatches = (slot: ProjectRoleSlot) => slot.id === highlightRoleId || [slot.name, slot.description, ...slot.assignees.map(a => a.displayName)]
    .join(' ').toLowerCase().includes(roleQuery.trim().toLowerCase());
  const quickPerson = members.find(m => m.id === quickPersonId);
  const availableQuickRoles = quickPerson ? slots.filter(s => canAssignRoleSlotMember(s, quickPerson.workspaceRole)
    && !s.assignees.some(a => a.id === quickPerson.id)) : [];

  const renderSlotRow = (slot: ProjectRoleSlot) => {
    const observer = isObserverRoleSlot(slot);
    const isVacant = !observer && !isDeliveryRoleStaffed(slot);
    const isDropActive = dragOverSlotId === slot.id;
    const isHighlighted = highlightRoleId === slot.id;
    const canDeleteSlot = canManage && slot.assignees.length === 0 && slot.taskCount === 0;
    const availableToAdd = members.filter((m) => canAssignRoleSlotMember(slot, m.workspaceRole) && !slot.assignees.some((a) => a.id === m.id));
    const isEditing = editingSlotId === slot.id;
    const waitingTasks = slot.waitingTasks ?? [];

    return (
      <li
        key={slot.id}
        id={`role-row-${slot.id}`}
        onDragOver={(e) => {
          if (!canManage) return;
          const dragged = members.find((m) => m.id === dragMemberId);
          if (dragged && !canAssignRoleSlotMember(slot, dragged.workspaceRole)) return;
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
              {observer ? <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>Observer only</span> : null}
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
                        <span className="tabular-nums mr-1" style={{ color: 'var(--accent-text)' }}>{wt.key}</span>
                        {wt.title}
                      </button>
                    ) : (
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        <span className="tabular-nums mr-1" style={{ color: 'var(--accent-text)' }}>{wt.key}</span>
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
                  {person.workspaceRole === 'viewer' && !observer ? <span className="text-xs" style={{ color: 'var(--status-warn-text)' }}>Read-only · does not staff delivery</span> : null}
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
                  <option key={m.id} value={m.id}>{formatApprovalCandidateLabel(m.displayName, null, roleNamesFor(m.id), m.title)}</option>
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
          <h2 className="text-xl font-semibold tracking-tight" style={{ color: 'var(--ink-primary)' }}>
            Staffing Plan
          </h2>
          <p className="text-xs max-w-2xl" style={{ color: 'var(--ink-secondary)' }}>
            Responsibility labels organize delivery and never grant elevated workspace or approval permissions.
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

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs p-3 rounded" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }} aria-label="Staffing summary">
        <span><strong className="tabular-nums" style={{ color: 'var(--ink-primary)' }}>{staffedSlots.length}/{staffedSlots.length + vacantSlots.length}</strong> delivery roles staffed</span>
        <span style={{ color: vacantSlots.length ? 'var(--status-warn-text)' : 'var(--ink-muted)' }}><strong className="tabular-nums">{vacantSlots.length}</strong> vacant</span>
        <span><strong className="tabular-nums">{assignedMemberIds.size}</strong> assigned people</span>
        <span><strong className="tabular-nums">{unassignedPeople.length}</strong> unassigned people</span>
        {observerSlots.length > 0 ? <span><strong className="tabular-nums">{observerSlots.length}</strong> observer roles</span> : null}
      </div>

      <ModalDialog open={Boolean(quickPerson)} onClose={() => { if (!busy) setQuickPersonId(null); }}
        title={quickPerson ? `Assign roles to ${quickPerson.displayName}` : 'Assign roles'}
        description="Choose new project responsibilities. Existing roles and task ownership will stay unchanged.">
        {quickPerson ? (
          <div className="space-y-4">
            <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
              Current: {roleNamesFor(quickPerson.id).join(', ') || 'No project role'}
            </p>
            {availableQuickRoles.length ? (
              <ul className="space-y-1 max-h-72 overflow-y-auto">
                {availableQuickRoles.map(s => (
                  <li key={s.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 p-2 text-sm rounded hover:bg-(--bg-hover)">
                      <input type="checkbox" checked={quickRoleIds.includes(s.id)}
                        onChange={e => setQuickRoleIds(prev => e.target.checked ? [...prev, s.id] : prev.filter(id => id !== s.id))} />
                      <span className="flex-1 min-w-0 break-words">{s.name}</span>
                      <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>{isObserverRoleSlot(s) ? 'Observer' : isDeliveryRoleStaffed(s) ? 'Staffed' : 'Vacant'}</span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No additional eligible roles. Read-only viewers may join Stakeholder or Observer roles.</p>}
            <div className="flex flex-wrap justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
              <button type="button" onClick={() => setQuickPersonId(null)} className="cadence-btn-secondary">Cancel</button>
              <button type="button" disabled={!quickRoleIds.length || busy} onClick={() => void handleQuickAssign()} className="cadence-btn-primary">{quickRoleIds.length ? `Assign ${quickRoleIds.length} role${quickRoleIds.length === 1 ? '' : 's'}` : 'Assign roles'}</button>
            </div>
          </div>
        ) : null}
      </ModalDialog>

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
                        <span className="tabular-nums font-semibold mr-1.5" style={{ color: 'var(--accent-text)' }}>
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
              placeholder="e.g. Security, Mobile, Stakeholder"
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

      <div className="grid gap-6 min-w-0 grid-cols-1 @min-[840px]:grid-cols-[minmax(220px,1fr)_minmax(0,2.25fr)] items-start">
        {/* Every teammate remains available for multi-role assignments. */}
        <section className="min-w-0 space-y-3" aria-label="Project staffing people">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>People ({members.length})</h3>
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Unassigned teammates appear first. {canManage ? 'Drag a person onto a role or select Assign roles.' : 'View project responsibilities.'}</p>
          </div>
          <input value={personQuery} onChange={event => setPersonQuery(event.target.value)}
            className="cadence-input w-full text-xs" aria-label="Search staffing people" placeholder="Search people, title or role..." />
          <div className="max-h-72 @min-[840px]:max-h-[34rem] overflow-y-auto min-w-0 rounded" style={{ border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-surface)' }}>
            {people.length ? people.map(m => {
              const personRoles = roleNamesFor(m.id);
              const eligibleRoles = slots.filter(s => canAssignRoleSlotMember(s, m.workspaceRole));
              const canAddRole = eligibleRoles.some(s => !s.assignees.some(a => a.id === m.id));
              return (
                <article key={m.id} draggable={canManage && !busy}
                  onDragStart={e => {
                    setDragMemberId(m.id);
                    e.dataTransfer.setData('text/plain', m.id);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onDragEnd={() => { setDragMemberId(null); setDragOverSlotId(null); }}
                  className={`p-3 space-y-2 min-w-0 ${canManage ? 'cursor-grab active:cursor-grabbing' : ''}`}
                  style={{ borderBottom: '1px solid var(--border-default)' }}>
                  <div className="flex items-start gap-2.5 min-w-0">
                    <MemberAvatar name={m.displayName} size="xs" />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-xs break-words leading-snug" style={{ color: 'var(--ink-primary)' }}>{m.displayName}</p>
                      <p className="text-xs break-words mt-0.5" style={{ color: 'var(--ink-muted)' }}>{m.title?.trim() || WORKSPACE_ROLE_LABELS[m.workspaceRole]}{m.title?.trim() ? ` · ${WORKSPACE_ROLE_LABELS[m.workspaceRole]}` : ''}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {personRoles.length ? personRoles.map(name => (
                      <span key={name} className="rounded px-1.5 py-0.5 text-[11px] break-words max-w-full" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)', color: 'var(--ink-secondary)' }}>{name}</span>
                    )) : <span className="text-xs font-medium" style={{ color: 'var(--status-warn-text)' }}>No project role</span>}
                  </div>
                  {canManage ? (
                    <button type="button" disabled={busy || !canAddRole}
                      onClick={() => { setQuickPersonId(m.id); setQuickRoleIds([]); }}
                      className="cadence-btn-secondary px-2 py-1 min-h-8.5 text-xs"
                      aria-label={`Assign roles to ${m.displayName}`}>
                      {canAddRole ? 'Assign roles' : eligibleRoles.length ? 'All eligible roles assigned' : 'No eligible roles'}
                    </button>
                  ) : null}
                </article>
              );
            }) : <p className="p-4 text-xs" style={{ color: 'var(--ink-muted)' }}>No people match this search.</p>}
          </div>
          {canManage ? <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Read-only viewers can only join Stakeholder or Observer roles. Role assignments do not change workspace permissions.</p> : null}
        </section>

        {/* The inner role container controls row layout according to its own available width. */}
        <div className="min-w-0 space-y-4 [container-type:inline-size]">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>Roles ({slots.length})</h3>
            <input value={roleQuery} onChange={event => setRoleQuery(event.target.value)}
              className="cadence-input w-full text-xs" aria-label="Search staffing roles" placeholder="Search roles or assigned people..." />
          </div>
          {vacantSlots.filter(roleMatches).length > 0 ? (
            <section className="space-y-1.5" aria-label="Vacant roles">
              <h3 className="text-xs font-semibold" style={{ color: 'var(--status-warn-text)' }}>Vacant delivery roles ({vacantSlots.filter(roleMatches).length})</h3>
              <ul className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-strong)', borderBottom: '1px solid var(--border-default)' }}>{vacantSlots.filter(roleMatches).map(renderSlotRow)}</ul>
            </section>
          ) : null}
          {staffedSlots.filter(roleMatches).length > 0 ? (
            <section className="space-y-1.5" aria-label="Staffed roles">
              <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>Staffed delivery roles ({staffedSlots.filter(roleMatches).length})</h3>
              <ul className="divide-y divide-(--border-default)" style={{ borderTop: '1px solid var(--border-strong)', borderBottom: '1px solid var(--border-default)' }}>{staffedSlots.filter(roleMatches).map(renderSlotRow)}</ul>
            </section>
          ) : null}
          {observerSlots.filter(roleMatches).length > 0 ? (
            <section className="space-y-1.5" aria-label="Observer roles">
              <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>Observer roles ({observerSlots.filter(roleMatches).length})</h3>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Stakeholders and observers do not count toward delivery staffing.</p>
              <ul className="divide-y divide-(--border-default)">{observerSlots.filter(roleMatches).map(renderSlotRow)}</ul>
            </section>
          ) : null}
          {!slots.some(roleMatches) ? <p className="p-4 text-xs" style={{ color: 'var(--ink-muted)' }}>No roles match this search.</p> : null}
        </div>
      </div>
    </div>
  );
}
