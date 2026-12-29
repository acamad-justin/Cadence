'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { useCallback, useEffect, useState, type FormEvent } from 'react';

import {
  AVAILABILITY_LABELS,
  PRIMARY_PROJECT_ROLES,
  PROJECT_ROLE_LABELS,
  WORKSPACE_ROLE_LABELS,
  type AvailabilityStatus,
  type MemberCapacitySummary,
  type ProjectRole,
  type TaskListItem,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceRole,
} from '@/domain/types';
import { apiRequest } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { LoadBandBadge, StatusBadge } from '@/components/ui/Badges';
import { PlusIcon } from '@/components/ui/Icons';
import { MemberAvatar } from '@/components/ui/MemberAvatar';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';

interface TeamPayload {
  workspace: Workspace;
  members: WorkspaceMember[];
  rolesByMember: Record<
    string,
    Array<{ projectId: string; projectKey: string; projectName: string; role: ProjectRole; roleNames?: string[] }>
  >;
  projects: Array<{ id: string; key: string; name: string; canManage: boolean }>;
  capacityByMember: Record<string, MemberCapacitySummary>;
  activeTasksByMember: Record<string, TaskListItem[]>;
  canManageInvitations: boolean;
}

function formatRoleNames(r: { role: ProjectRole; roleNames?: string[] }): string {
  return r.roleNames && r.roleNames.length > 0 ? r.roleNames.join(', ') : PROJECT_ROLE_LABELS[r.role];
}

function roleOptionsFor(currentRole?: ProjectRole): ProjectRole[] {
  if (currentRole && !PRIMARY_PROJECT_ROLES.includes(currentRole)) {
    return [...PRIMARY_PROJECT_ROLES, currentRole];
  }
  return [...PRIMARY_PROJECT_ROLES];
}

export function TeamAccessView() {
  const router = useRouter();
  const { dataVersion, notifyDataChanged, refreshSession, openTask } = useSession();
  const [data, setData] = useState<TeamPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [assignProjectId, setAssignProjectId] = useState('');
  const [assignRole, setAssignRole] = useState<ProjectRole>('backend');
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignMsg, setAssignMsg] = useState<string | null>(null);

  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [returnProjectId, setReturnProjectId] = useState<string | null>(null);
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberTitle, setMemberTitle] = useState('');
  const [memberRole, setMemberRole] = useState<WorkspaceRole>('member');
  const [memberAvailability, setMemberAvailability] = useState<AvailabilityStatus>('available');
  const [memberCapacity, setMemberCapacity] = useState('32');
  const [memberBusy, setMemberBusy] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberSuccess, setMemberSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('add') === '1') {
      Promise.resolve().then(() => {
        setReturnProjectId(params.get('project'));
        setAddMemberOpen(true);
      });
    }
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const payload = await apiRequest<TeamPayload>('/api/team');
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load team directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<TeamPayload>('/api/team')
      .then((payload) => {
        if (!active) return;
        setError(null);
        setData(payload);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load team directory.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dataVersion]);

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    setMemberBusy(true);
    setMemberError(null);
    setMemberSuccess(null);
    try {
      const addedMember = await apiRequest<WorkspaceMember>('/api/members', {
        method: 'POST',
        body: JSON.stringify({
          displayName: memberName,
          email: memberEmail,
          title: memberTitle,
          workspaceRole: memberRole,
          availabilityStatus: memberAvailability,
          weeklyCapacityHours: Number(memberCapacity),
        }),
      });
      setMemberSuccess(`Added ${memberName} to the team.`);
      setMemberName('');
      setMemberEmail('');
      setMemberTitle('');
      setMemberRole('member');
      setMemberAvailability('available');
      setMemberCapacity('32');
      setAddMemberOpen(false);
      await refreshSession();
      notifyDataChanged();
      const returnProject = data?.projects.find((project) => project.id === returnProjectId && project.canManage);
      if (returnProject) {
        router.push('/projects/' + encodeURIComponent(returnProject.id) + '?tab=members&member=' + encodeURIComponent(addedMember.id));
      } else {
        await load();
      }
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Unable to add member.');
    } finally {
      setMemberBusy(false);
    }
  };

  const handleAssignProjectRole = async (projectId: string, memberId: string, projectRole: ProjectRole) => {
    setAssignBusy(true);
    setAssignError(null);
    setAssignMsg(null);
    try {
      await apiRequest(`/api/projects/${projectId}/members`, {
        method: 'POST',
        body: JSON.stringify({ memberId, projectRole }),
      });
      setAssignMsg('Project responsibility updated.');
      setAssignProjectId('');
      notifyDataChanged();
      await load();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Unable to update project role.');
    } finally {
      setAssignBusy(false);
    }
  };

  const handleRemoveFromProject = async (projectId: string, memberId: string) => {
    setAssignBusy(true);
    setAssignError(null);
    setAssignMsg(null);
    try {
      await apiRequest(`/api/projects/${projectId}/members/${memberId}`, { method: 'DELETE' });
      setAssignMsg('Removed from project.');
      notifyDataChanged();
      await load();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Unable to remove member from project.');
    } finally {
      setAssignBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading team..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const returnProject = data.projects.find((project) => project.id === returnProjectId && project.canManage);
  const selectedMember = selectedMemberId ? data.members.find((m) => m.id === selectedMemberId) ?? null : null;
  const selectedRoles = selectedMember ? data.rolesByMember[selectedMember.id] ?? [] : [];
  const selectedCapacity = selectedMember ? data.capacityByMember[selectedMember.id] ?? null : null;
  const selectedTasks = selectedMember ? data.activeTasksByMember[selectedMember.id] ?? [] : [];
  const manageableUnassignedProjects = selectedMember
    ? data.projects.filter((p) => p.canManage && !selectedRoles.some((r) => r.projectId === p.id))
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-editorial text-3xl font-medium leading-tight" style={{ color: 'var(--ink-primary)' }}>
            Team
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-secondary)' }}>
            People, project responsibilities, account state, availability, and capacity. Select a person to view details.
          </p>
        </div>
        {data.canManageInvitations ? (
          <button
            type="button"
            onClick={() => {
              setMemberError(null);
              setAddMemberOpen(true);
            }}
            className="cadence-btn-primary text-xs"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            <span>Add Member</span>
          </button>
        ) : null}
      </div>

      {returnProject ? (
        <Link
          href={'/projects/' + encodeURIComponent(returnProject.id) + '?tab=members'}
          className="text-xs underline"
          style={{ color: 'var(--accent-text)' }}
        >
          Back to {returnProject.name} members
        </Link>
      ) : null}

      {memberSuccess ? (
        <p className="p-2.5 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)', border: '1px solid var(--status-ok-border)' }}>
          {memberSuccess}
        </p>
      ) : null}

      {data.members.length === 0 ? (
        <EmptyState
          title="No team members yet"
          description="Add team members so you can assign project responsibilities and tasks."
        />
      ) : (
        <div className="cadence-surface overflow-hidden">
          <div className="hidden md:block overflow-x-auto">
            <table className="cadence-table">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Projects & Roles</th>
                  <th>Current Work</th>
                  <th>Availability</th>
                  <th>Capacity</th>
                </tr>
              </thead>
              <tbody>
                {data.members.map((m) => {
                  const roles = data.rolesByMember[m.id] ?? [];
                  const cap = data.capacityByMember[m.id];
                  return (
                    <tr
                      key={m.id}
                      onClick={() => {
                        setSelectedMemberId(m.id);
                        setAssignError(null);
                        setAssignMsg(null);
                      }}
                      className="cursor-pointer"
                    >
                      <td>
                        <div className="flex items-center gap-2.5">
                          <MemberAvatar name={m.displayName} size="sm" />
                          <div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedMemberId(m.id);
                                setAssignError(null);
                                setAssignMsg(null);
                              }}
                              className="text-xs font-semibold hover:underline text-left"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {m.displayName}
                            </button>
                            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                              {m.title || WORKSPACE_ROLE_LABELS[m.workspaceRole]}
                              {' · '}
                              {m.authUserId ? 'Active account' : 'Planning profile'}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="text-xs max-w-72" style={{ color: 'var(--ink-secondary)' }}>
                        {roles.length === 0 ? (
                          <span style={{ color: 'var(--ink-muted)' }}>No project assigned</span>
                        ) : (
                          roles.map((r) => `${r.projectKey}: ${formatRoleNames(r)}`).join(' · ')
                        )}
                      </td>
                      <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                        {cap ? (
                          <span>
                            {cap.activeInProgressCount} active · {cap.waitingReviewQaCount} waiting · {cap.reviewQueueCount + cap.qaQueueCount} queue
                            {cap.upcomingDeadlineCount > 0 ? ` · ${cap.upcomingDeadlineCount} due soon` : ''}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>Read-only viewer</span>
                        )}
                      </td>
                      <td className="text-xs whitespace-nowrap">{AVAILABILITY_LABELS[m.availabilityStatus]}</td>
                      <td className="whitespace-nowrap">
                        {cap ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <LoadBandBadge band={cap.loadBand} />
                              <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                {cap.committedHours}h / {cap.effectiveCapacityHours}h
                              </span>
                            </div>
                            <p className="font-mono-tabular text-[11px]" style={{ color: cap.remainingCapacityHours < 0 ? 'var(--status-danger-text)' : 'var(--ink-muted)' }}>
                              {cap.remainingCapacityHours >= 0
                                ? `~${cap.remainingCapacityHours}h free`
                                : `${Math.abs(cap.remainingCapacityHours)}h over`}
                              {cap.unestimatedActiveCount > 0 ? ` · +${cap.unestimatedActiveCount} unestimated` : ''}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="md:hidden divide-y divide-(--border-default)">
            {data.members.map((m) => {
              const roles = data.rolesByMember[m.id] ?? [];
              const cap = data.capacityByMember[m.id];
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMemberId(m.id);
                      setAssignError(null);
                      setAssignMsg(null);
                    }}
                    className="w-full text-left p-3.5 space-y-1.5 hover:bg-(--bg-hover)"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <MemberAvatar name={m.displayName} size="sm" />
                        <div>
                          <p className="text-xs font-semibold">{m.displayName}</p>
                          <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>{AVAILABILITY_LABELS[m.availabilityStatus]}</p>
                        </div>
                      </div>
                      {cap ? <LoadBandBadge band={cap.loadBand} /> : null}
                    </div>
                    <p className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                      {roles.length === 0 ? 'No project assigned' : roles.map((r) => `${r.projectKey}: ${formatRoleNames(r)}`).join(' · ')}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Person Detail Slide-Over Drawer */}
      <SlideOverDrawer
        open={Boolean(selectedMember)}
        onClose={() => setSelectedMemberId(null)}
        title={selectedMember?.displayName ?? 'Team Member'}
        subtitle={selectedMember ? `${selectedMember.title || 'Team Member'} · ${selectedMember.email}` : undefined}
        headerBadge={selectedCapacity ? <LoadBandBadge band={selectedCapacity.loadBand} /> : undefined}
      >
        {selectedMember ? (
          <div className="space-y-5">
            {assignError ? (
              <p className="p-2.5 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>
                {assignError}
              </p>
            ) : null}
            {assignMsg ? (
              <p className="p-2.5 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)' }}>
                {assignMsg}
              </p>
            ) : null}

            <div className="grid grid-cols-2 gap-3 text-xs p-3.5 rounded" style={{ border: '1px solid var(--border-default)' }}>
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>Workspace Access</p>
                <p className="font-semibold mt-0.5">{WORKSPACE_ROLE_LABELS[selectedMember.workspaceRole]}</p>
                <p className="mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                  {selectedMember.authUserId ? 'Active account' : 'Planning profile (not linked to sign-in)'}
                </p>
              </div>
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>Availability</p>
                <p className="font-semibold mt-0.5">{AVAILABILITY_LABELS[selectedMember.availabilityStatus]}</p>
              </div>
              {selectedCapacity ? (
                <>
                  <div>
                    <p style={{ color: 'var(--ink-muted)' }}>Committed / Effective (est.)</p>
                    <p className="font-mono-tabular font-medium mt-0.5">
                      {selectedCapacity.committedHours}h / {selectedCapacity.effectiveCapacityHours}h
                    </p>
                    <p className="font-mono-tabular mt-0.5" style={{ color: selectedCapacity.remainingCapacityHours < 0 ? 'var(--status-danger-text)' : 'var(--ink-muted)' }}>
                      {selectedCapacity.remainingCapacityHours >= 0
                        ? `~${selectedCapacity.remainingCapacityHours}h free`
                        : `${Math.abs(selectedCapacity.remainingCapacityHours)}h over`}
                    </p>
                  </div>
                  <div>
                    <p style={{ color: 'var(--ink-muted)' }}>Waiting for review/QA</p>
                    <p className="font-mono-tabular font-medium mt-0.5">
                      {selectedCapacity.waitingReviewQaCount} task(s) ({selectedCapacity.waitingReviewQaReserveHours}h reserve)
                    </p>
                    {selectedCapacity.unestimatedActiveCount > 0 ? (
                      <p className="mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        +{selectedCapacity.unestimatedActiveCount} unestimated active task(s)
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>

            {/* Project Responsibilities */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                Project Responsibilities
              </h3>
              {selectedRoles.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Not assigned to any project yet.</p>
              ) : (
                <ul className="space-y-2">
                  {selectedRoles.map((r) => {
                    const projectMeta = data.projects.find((p) => p.id === r.projectId);
                    const canManage = Boolean(projectMeta?.canManage);
                    return (
                      <li key={r.projectId} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded text-xs" style={{ border: '1px solid var(--border-default)' }}>
                        <div className="min-w-0">
                          <span className="font-medium">
                            <span className="font-mono-tabular mr-1" style={{ color: 'var(--accent-text)' }}>{r.projectKey}</span>
                            {r.projectName}
                          </span>
                          <p className="text-[11px] mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                            Assigned role(s): <strong style={{ color: 'var(--ink-primary)' }}>{formatRoleNames(r)}</strong>
                            {' · '}
                            <Link
                              href={`/projects/${r.projectId}?tab=responsibilities`}
                              onClick={() => setSelectedMemberId(null)}
                              className="underline"
                              style={{ color: 'var(--accent-text)' }}
                            >
                              Edit role slots
                            </Link>
                          </p>
                        </div>
                        {canManage ? (
                          <div className="flex items-center gap-2">
                            <select
                              aria-label={`Role on ${r.projectName}`}
                              value={r.role}
                              disabled={assignBusy}
                              onChange={(e) => void handleAssignProjectRole(r.projectId, selectedMember.id, e.target.value as ProjectRole)}
                              className="cadence-input text-xs py-1 min-h-8.5"
                            >
                              {roleOptionsFor(r.role).map((role) => (
                                <option key={role} value={role}>{PROJECT_ROLE_LABELS[role]}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={assignBusy}
                              onClick={() => void handleRemoveFromProject(r.projectId, selectedMember.id)}
                              className="cadence-btn-secondary text-xs py-1 min-h-8.5"
                            >
                              Remove
                            </button>
                          </div>
                        ) : (
                          <span style={{ color: 'var(--ink-secondary)' }}>{formatRoleNames(r)}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {manageableUnassignedProjects.length > 0 ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (assignProjectId) {
                      void handleAssignProjectRole(assignProjectId, selectedMember.id, assignRole);
                    }
                  }}
                  className="flex flex-wrap gap-2 pt-2"
                  style={{ borderTop: '1px solid var(--border-default)' }}
                >
                  <select
                    aria-label="Assign to project"
                    value={assignProjectId}
                    onChange={(e) => setAssignProjectId(e.target.value)}
                    className="cadence-input text-xs flex-1 min-w-44"
                  >
                    <option value="">Assign to project...</option>
                    {manageableUnassignedProjects.map((p) => (
                      <option key={p.id} value={p.id}>{p.key}: {p.name}</option>
                    ))}
                  </select>
                  <select
                    aria-label="Project responsibility"
                    value={assignRole}
                    onChange={(e) => setAssignRole(e.target.value as ProjectRole)}
                    className="cadence-input text-xs"
                  >
                    {PRIMARY_PROJECT_ROLES.map((role) => (
                      <option key={role} value={role}>{PROJECT_ROLE_LABELS[role]}</option>
                    ))}
                  </select>
                  <button type="submit" disabled={assignBusy || !assignProjectId} className="cadence-btn-primary text-xs">
                    Assign
                  </button>
                </form>
              ) : null}
            </section>

            {/* Current Open Tasks */}
            <section className="space-y-2">
              <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                Current Open Tasks ({selectedTasks.length})
              </h3>
              {selectedTasks.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No open tasks assigned right now.</p>
              ) : (
                <ul className="space-y-1.5">
                  {selectedTasks.map((t) => (
                    <li key={t.id} className="p-2.5 rounded text-xs flex items-center justify-between gap-2" style={{ border: '1px solid var(--border-default)' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMemberId(null);
                          openTask(t.id);
                        }}
                        className="text-left hover:underline min-w-0 truncate"
                      >
                        <span className="font-mono-tabular font-semibold mr-1.5" style={{ color: 'var(--accent-text)' }}>{t.key}</span>
                        <span>{t.title}</span>
                      </button>
                      <StatusBadge status={t.status} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : null}
      </SlideOverDrawer>

      {/* Add Member Modal */}
      <ModalDialog
        open={addMemberOpen && data.canManageInvitations}
        onClose={() => setAddMemberOpen(false)}
        title="Add Member"
        description={returnProject ? "Add a workspace member, then choose their responsibility in the project. Email invitations are managed in Settings." : "Creates a member record in the workspace directory. Use Settings > Access to issue email invitations."}
      >
        <form onSubmit={(e) => void handleAddMember(e)} className="space-y-3">
          {memberError ? (
            <p className="p-2.5 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
              {memberError}
            </p>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="am-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Display Name *
              </label>
              <input
                id="am-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={memberName}
                onChange={(e) => setMemberName(e.target.value)}
                placeholder="Alex Rivera"
                className="cadence-input w-full text-xs"
              />
            </div>
            <div>
              <label htmlFor="am-email" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Email *
              </label>
              <input
                id="am-email"
                type="email"
                required
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                placeholder="alex@example.org"
                className="cadence-input w-full text-xs"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="am-title" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Title
              </label>
              <input
                id="am-title"
                type="text"
                maxLength={80}
                value={memberTitle}
                onChange={(e) => setMemberTitle(e.target.value)}
                placeholder="Developer"
                className="cadence-input w-full text-xs"
              />
            </div>
            <div>
              <label htmlFor="am-role" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Workspace Access
              </label>
              <select
                id="am-role"
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value as WorkspaceRole)}
                className="cadence-input w-full text-xs"
              >
                <option value="member">Member</option>
                <option value="lead">Lead</option>
                <option value="admin">Admin</option>
                <option value="viewer">Viewer (read-only)</option>
              </select>
            </div>
            <div>
              <label htmlFor="am-capacity" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Weekly Hours
              </label>
              <input
                id="am-capacity"
                type="number"
                min={0}
                max={60}
                step={1}
                value={memberCapacity}
                onChange={(e) => setMemberCapacity(e.target.value)}
                className="cadence-input w-full text-xs tabular-nums"
              />
            </div>
          </div>
          <div>
            <label htmlFor="am-availability" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Availability
            </label>
            <select
              id="am-availability"
              value={memberAvailability}
              onChange={(e) => setMemberAvailability(e.target.value as AvailabilityStatus)}
              className="cadence-input w-full sm:w-56 text-xs"
            >
              {(['available', 'focused', 'limited', 'out_of_office'] as const).map((st) => (
                <option key={st} value={st}>{AVAILABILITY_LABELS[st]}</option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => setAddMemberOpen(false)} className="cadence-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={memberBusy} className="cadence-btn-primary">
              {memberBusy ? 'Adding...' : 'Add Member'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
